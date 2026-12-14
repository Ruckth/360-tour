// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { createHarness } from '../testing/harness';
import { channelNewest, CHANNEL_EVENT_RETENTION_MS, EVENT_RETENTION_BATCH, PROVIDER_MESSAGE_FINAL_RETENTION_MS, PROVIDER_MESSAGE_RETENTION_MS, PROVIDER_RETENTION_BATCH } from './maintenance';
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 14)); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const DAY = 86_400_000;
const old = () => Date.now() - CHANNEL_EVENT_RETENTION_MS - DAY;
type EventFields = Partial<Omit<Doc<'channelEvents'>, '_id' | '_creationTime'>>;
const event = (key: string, fields: EventFields = {}) => ({ channel: 'line' as const, eventKey: key, eventType: 'message' as const, status: 'ignored' as const,
  processingStartedAt: old(), createdAt: old(), updatedAt: old(), ...fields });
const keys = (t: ReturnType<typeof createHarness>) => t.run(async ctx => (await ctx.db.query('channelEvents').collect()).map(row => row.eventKey).sort());
const scheduled = (t: ReturnType<typeof createHarness>) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').length);

it('deletes only orphaned ignored and coalesced events past 14 days', async () => {
  const t = createHarness(convexTest);
  await t.run(async ctx => {
    const sessionId = await ctx.db.insert('conversations', { channel: 'line', createdAt: old() });
    const guest = await ctx.db.insert('messages', { sessionId, role: 'user', content: 'Hi', timestamp: old() });
    const latestGuest = await ctx.db.insert('messages', { sessionId, role: 'user', content: 'Hi again', timestamp: old() });
    await ctx.db.insert('channelEvents', event('orphan-ignored', { sessionId, userMessageId: guest }));
    await ctx.db.insert('channelEvents', event('orphan-coalesced', { sessionId, status: 'coalesced' }));
    await ctx.db.insert('channelEvents', event('echo'));
    await ctx.db.insert('channelEvents', event('withheld', { sessionId, dispatchState: 'withheld', responseText: 'Draft reply' }));
    await ctx.db.insert('channelEvents', event('draft', { sessionId, staffDraft: { text: 'Draft', kind: 'proposal' } }));
    await ctx.db.insert('channelEvents', event('attachment', { sessionId, attachments: [{ type: 'image', mediaId: 'media-1' }] }));
    await ctx.db.insert('channelEvents', event('tools', { sessionId, toolResults: [{ key: '1', name: 'check', resultJson: '{}' }] }));
    // Meta: an event a providerMessages row points to is kept; its unreferenced sibling is not.
    const fb = await ctx.db.insert('conversations', { channel: 'facebook', createdAt: old() });
    const referenced = await ctx.db.insert('channelEvents', event('referenced', { channel: 'facebook', sessionId: fb }));
    await ctx.db.insert('providerMessages', { channel: 'facebook', providerMessageId: 'm.1', sessionId: fb, channelEventId: referenced, status: 'delivered', statusAt: Date.now(), createdAt: Date.now() });
    await ctx.db.insert('channelEvents', event('fb-orphan', { channel: 'facebook', sessionId: fb }));
    await ctx.db.insert('channelEvents', event('fb-head', { channel: 'facebook', sessionId: fb, status: 'replied', createdAt: Date.now() }));
    await ctx.db.insert('channelEvents', event('replied', { sessionId, status: 'replied' }));
    await ctx.db.insert('channelEvents', event('recent', { sessionId, createdAt: Date.now() - CHANNEL_EVENT_RETENTION_MS + DAY }));
    await ctx.db.insert('channelEvents', event('latest-guest', { sessionId, userMessageId: latestGuest }));
    const head = await ctx.db.insert('channelEvents', event('head', { sessionId }));
    await ctx.db.patch(sessionId, { latestGuestMessageId: latestGuest, lastDeliveryStatus: { _id: head, channel: 'line', eventType: 'message', status: 'ignored', createdAt: old(), updatedAt: old() } });
    // Another conversation's projected head, and the channel's newest event (Settings' "last event"), both old and ignored.
    const other = await ctx.db.insert('conversations', { channel: 'line', createdAt: old() });
    await ctx.db.insert('channelEvents', event('other-head', { sessionId: other }));
    await ctx.db.insert('channelEvents', event('ig-orphan', { channel: 'instagram' }));
    await ctx.db.insert('channelEvents', event('channel-newest', { channel: 'instagram', createdAt: old() + 1 }));
  });
  await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await keys(t)).toEqual(['attachment', 'channel-newest', 'draft', 'fb-head', 'head', 'latest-guest', 'other-head', 'recent', 'referenced', 'replied', 'tools', 'withheld'].sort());
});

it('works in bounded batches, rescheduling past protected rows until every channel is done', async () => {
  const t = createHarness(convexTest);
  const orphans = EVENT_RETENTION_BATCH * 2 + 50;
  await t.run(async ctx => {
    // Protected rows first in index order: a cursor moves past them instead of rescanning them forever.
    for (let i = 0; i < EVENT_RETENTION_BATCH + 10; i++) await ctx.db.insert('channelEvents', event(`kept-${i}`, { channel: 'facebook', createdAt: old() - 2 * DAY, dispatchState: 'withheld' }));
    for (let i = 0; i < orphans; i++) await ctx.db.insert('channelEvents', event(`orphan-${i}`, { channel: 'facebook', status: i % 2 ? 'coalesced' : 'ignored' }));
    await ctx.db.insert('channelEvents', event('now', { channel: 'facebook', status: 'replied', createdAt: Date.now() }));
    await ctx.db.insert('channelEvents', event('wa-orphan', { channel: 'whatsapp' }));
    await ctx.db.insert('channelEvents', event('wa-now', { channel: 'whatsapp', status: 'replied', createdAt: Date.now() }));
  });
  expect(await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {})).toBe(0);
  expect(await scheduled(t)).toBe(1);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const left = await keys(t);
  expect(left.filter(key => key.startsWith('orphan') || key === 'wa-orphan')).toEqual([]);
  expect(left).toHaveLength(EVENT_RETENTION_BATCH + 10 + 2);
  expect(await scheduled(t)).toBe(0);
});

it('purges provider message ids past their window in batches', async () => {
  const t = createHarness(convexTest);
  const at = (days: number) => Date.now() - days * DAY;
  await t.run(async ctx => {
    const sessionId = await ctx.db.insert('conversations', { channel: 'whatsapp', createdAt: at(100) });
    const add = (id: string, status: Doc<'providerMessages'>['status'], createdAt: number) =>
      ctx.db.insert('providerMessages', { channel: 'whatsapp', providerMessageId: id, sessionId, status, statusAt: createdAt, createdAt });
    const final = PROVIDER_MESSAGE_FINAL_RETENTION_MS / DAY, any = PROVIDER_MESSAGE_RETENTION_MS / DAY;
    for (let i = 0; i < PROVIDER_RETENTION_BATCH + 5; i++) await add(`read-old-${i}`, 'read', at(final + 1));
    await add('failed-old', 'failed', at(final + 1));
    await add('read-new', 'read', at(final - 1));
    await add('delivered-mid', 'delivered', at(final + 1));
    await add('sent-mid', 'sent', at(any - 1));
    await add('delivered-old', 'delivered', at(any + 1));
    await add('sent-old', 'sent', at(any + 1));
  });
  expect(await t.mutation(internal.messaging.maintenance.purgeProviderMessages, {})).toBe(PROVIDER_RETENTION_BATCH);
  expect(await scheduled(t)).toBe(1);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const left = await t.run(async ctx => (await ctx.db.query('providerMessages').collect()).map(row => row.providerMessageId).sort());
  expect(left).toEqual(['delivered-mid', 'read-new', 'sent-mid']);
});

it('reads a channel\'s newest event only when nothing arrived since the cutoff, so live webhooks never conflict', async () => {
  const t = createHarness(convexTest);
  const cutoff = Date.now() - CHANNEL_EVENT_RETENTION_MS;
  const ids = await t.run(async ctx => ({
    quiet: await ctx.db.insert('channelEvents', event('quiet-newest', { channel: 'instagram' })),
    recent: await ctx.db.insert('channelEvents', event('recent', { createdAt: cutoff + DAY })),
    tip: await ctx.db.insert('channelEvents', event('tip', { createdAt: Date.now() })),
  }));
  const probe = (channel: 'line' | 'instagram' | 'web') => t.run(async ctx => {
    const start = await ctx.meta.getTransactionMetrics();
    const newest = await channelNewest(ctx, channel, cutoff);
    return { newest, read: (await ctx.meta.getTransactionMetrics()).documentsRead.used - start.documentsRead.used };
  });
  // Active channel: only the first event past the cutoff is read (a range that ends before the live tip).
  expect(await probe('line')).toEqual({ newest: undefined, read: 1 });
  expect(ids.tip).toBeDefined();
  expect(await probe('instagram')).toEqual({ newest: ids.quiet, read: 1 });
  expect(await probe('web')).toEqual({ newest: undefined, read: 0 });
});

it('stops both purges when MESSAGING_RETENTION is off, and ignores an out-of-range stage', async () => {
  const t = createHarness(convexTest);
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  await t.run(async ctx => {
    await ctx.db.insert('channelEvents', event('orphan'));
    await ctx.db.insert('channelEvents', event('now', { status: 'replied', createdAt: Date.now() }));
    const sessionId = await ctx.db.insert('conversations', { channel: 'whatsapp', createdAt: old() });
    await ctx.db.insert('providerMessages', { channel: 'whatsapp', providerMessageId: 'old', sessionId, status: 'read', statusAt: 0, createdAt: 0 });
  });
  vi.stubEnv('MESSAGING_RETENTION', 'off');
  expect(await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {})).toBe(0);
  expect(await t.mutation(internal.messaging.maintenance.purgeProviderMessages, {})).toBe(0);
  expect(info).toHaveBeenCalledWith('channelEvents retention is off (MESSAGING_RETENTION=off)');
  expect(await keys(t)).toEqual(['now', 'orphan']);
  expect(await scheduled(t)).toBe(0);
  for (const value of ['OFF', ' off', '0', 'False']) {
    vi.stubEnv('MESSAGING_RETENTION', value);
    expect(await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {})).toBe(0);
  }
  expect(await keys(t)).toEqual(['now', 'orphan']);
  vi.stubEnv('MESSAGING_RETENTION', 'on');
  expect(await t.mutation(internal.messaging.maintenance.purgeChannelEvents, { stage: 99 })).toBe(0);
  expect(await t.mutation(internal.messaging.maintenance.purgeChannelEvents, {})).toBe(1);
  expect(info).toHaveBeenCalledWith('channelEvents retention: line/ignored scanned 1, deleted 1');
  expect(await t.mutation(internal.messaging.maintenance.purgeProviderMessages, {})).toBe(1);
});
