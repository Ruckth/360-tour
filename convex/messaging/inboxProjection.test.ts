// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { asAdmin, createChatHarness } from '../testing/harness';
import { acceptTestEvent } from '../testing/turn.test-support';
import { withDurableTool } from './claims';
import { clipText } from '../shared/clipText';
import { patchChannelEvent } from './inboxProjection';
beforeEach(async () => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** Everything the chat list (AdminSessionDetail's fallback) and server routing read from the projection. */
const SUMMARY_FIELDS = ['_id', 'channel', 'eventType', 'status', 'dispatchState', 'replyMode', 'messageText', 'postbackData', 'error', 'lineReplyStatus',
  'facebookReplyStatus', 'instagramReplyStatus', 'whatsappReplyStatus', 'accountId', 'pageId', 'instagramAccountId', 'phoneNumberId', 'createdAt', 'updatedAt', 'processedAt'];

it('writes the inbox projection 5 times per AI turn, with a compact summary only', async () => {
  const t = await createChatHarness(convexTest);
  const { eventId, sessionId } = await acceptTestEvent(t, 'facebook', { eventKey: 'turn', recipient: 'guest', accountId: 'page-1', eventType: 'message', messageText: 'Is the villa free?'.repeat(40), eventTimestamp: Date.now() });
  let last = JSON.stringify(await t.run(async ctx => (await ctx.db.get(sessionId!))?.lastDeliveryStatus));
  let writes = 1;
  const step = async (run: () => Promise<unknown>) => {
    await run();
    const now = JSON.stringify(await t.run(async ctx => (await ctx.db.get(sessionId!))?.lastDeliveryStatus));
    if (now !== last) writes++;
    last = now;
  };
  vi.advanceTimersByTime(3_000);
  const claimToken = 'turn-claim';
  await step(() => t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken }));
  await step(() => t.mutation(internal.messaging.worker.authorizeHoldingReply, { eventId, claimToken }));
  await step(() => t.mutation(internal.messaging.worker.holdingReplyShown, { eventId, index: 0, providerMessageIds: ['m.hold'] }));
  await step(() => t.run(ctx => withDurableTool(ctx, sessionId!, { eventId, claimToken, key: '1:check', name: 'check_availability' }, async () => ({ ok: true }))));
  await step(() => t.mutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text: 'Yes, it is free.', model: 'test', outcome: 'answered' }));
  await step(() => t.mutation(internal.messaging.worker.beginDispatch, { eventId, claimToken }));
  await step(() => t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken }));
  await step(() => t.mutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken }));
  await step(() => t.mutation(internal.messaging.worker.commitTurn, { eventId, claimToken, providerMessageIds: ['m.answer'] }));
  // Before P2-4 the full event was copied on every patch: 10 writes for this turn (insert, claim, holding reserve + ids, tool result,
  // prepare, begin, 2 lease extensions, commit). Now only insert, claim, prepare, begin and commit change a projected field.
  expect(writes).toBe(5);
  const projected = await t.run(async ctx => (await ctx.db.get(sessionId!))!.lastDeliveryStatus!);
  expect(SUMMARY_FIELDS).toEqual(expect.arrayContaining(Object.keys(projected)));
  expect(projected).toMatchObject({ _id: eventId, channel: 'facebook', eventType: 'message', status: 'replied', dispatchState: 'sent', replyMode: 'ai', accountId: 'page-1' });
  expect(projected.messageText).toHaveLength(200);
  expect(JSON.stringify(projected)).not.toMatch(/responseText|toolResults|claimToken|providerMessageIds|eventKey/);
});

it('skips the projection for lease, counter and tool-result patches', async () => {
  const t = await createChatHarness(convexTest);
  const { eventId, sessionId } = await acceptTestEvent(t, 'whatsapp', { eventKey: 'lease', recipient: '66800000000', eventType: 'message' });
  const before = await t.run(ctx => ctx.db.get(sessionId!));
  const metrics = (patch: Parameters<typeof patchChannelEvent>[2]) => t.run(async ctx => {
    const start = await ctx.meta.getTransactionMetrics();
    await patchChannelEvent(ctx, eventId, patch);
    const end = await ctx.meta.getTransactionMetrics();
    return { written: end.documentsWritten.used - start.documentsWritten.used, read: end.documentsRead.used - start.documentsRead.used };
  });
  for (const patch of [{ leaseExpiresAt: Date.now() + 60_000, providerRequests: 2 }, { attempts: 3, nextAttemptAt: 1 }, { admittedAt: 1 }, { holdingReplyReservedAt: 1 },
    { toolResults: [{ key: 'k', name: 'n', resultJson: '{}' }] }]) {
    // Only the patched event itself: no session or head-event reads.
    expect(await metrics(patch)).toEqual({ written: 1, read: 1 });
  }
  expect(await t.run(ctx => ctx.db.get(sessionId!))).toEqual(before);
  expect(await metrics({ status: 'failed', error: 'x'.repeat(1_000), updatedAt: Date.now() + 1 })).toMatchObject({ written: 2 });
  expect((await t.run(ctx => ctx.db.get(sessionId!)))?.lastDeliveryStatus).toMatchObject({ status: 'failed', error: 'x'.repeat(400) });
});

it('reads and replaces projections written before P2-4 (the whole event)', async () => {
  const t = await createChatHarness(convexTest), admin = await asAdmin(t);
  const { eventId, sessionId } = await acceptTestEvent(t, 'line', { eventKey: 'legacy', recipient: 'guest', accountId: 'line-account', eventType: 'message' });
  await t.run(async ctx => {
    await ctx.db.patch(eventId, { responseText: 'private draft', claimToken: 'token' });
    await ctx.db.patch(sessionId!, { lastDeliveryStatus: await ctx.db.get(eventId) });
  });
  const listed = await admin.query(api.messaging.adminChat.listSessions, { status: 'all', empty: 'all' });
  expect(listed.sessions[0].latestLineEvent).toMatchObject({ _id: eventId, status: 'received', messageText: 'Hello', eventType: 'message' });
  expect(listed.sessions[0].latestLineEvent).not.toHaveProperty('responseText');
  await t.run(ctx => patchChannelEvent(ctx, eventId, { status: 'processing', updatedAt: Date.now() }));
  const projected = await t.run(async ctx => (await ctx.db.get(sessionId!))!.lastDeliveryStatus!);
  expect(projected).not.toHaveProperty('eventKey');
  expect(projected).toMatchObject({ _id: eventId as Id<'channelEvents'>, status: 'processing', accountId: 'line-account' });
});

const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

it('clips text without splitting an emoji, on the write path and the legacy read path', async () => {
  expect(clipText('a'.repeat(198) + '😀b', 200)).toBe('a'.repeat(198) + '😀');
  expect(clipText('a'.repeat(199) + '😀b', 200)).toBe('a'.repeat(199));
  expect(clipText('ab\uD800c', 10)).toBe('ab�c');
  const t = await createChatHarness(convexTest), admin = await asAdmin(t);
  const text = 'a'.repeat(199) + '😀 tail';
  const { eventId, sessionId } = await acceptTestEvent(t, 'line', { eventKey: 'emoji', recipient: 'guest', eventType: 'message', messageText: text });
  await t.run(ctx => patchChannelEvent(ctx, eventId, { status: 'failed', error: 'x'.repeat(399) + '😀 more', updatedAt: Date.now() + 1 }));
  const projected = await t.run(async ctx => (await ctx.db.get(sessionId!))!.lastDeliveryStatus!);
  expect(projected).toMatchObject({ messageText: 'a'.repeat(199), error: 'x'.repeat(399) });
  // A legacy full copy holding the whole text is clipped safely when listed.
  await t.run(async ctx => ctx.db.patch(sessionId!, { lastDeliveryStatus: await ctx.db.get(eventId) }));
  const listed = (await admin.query(api.messaging.adminChat.listSessions, { status: 'all', empty: 'all' })).sessions[0].latestLineEvent!;
  expect(listed).toMatchObject({ messageText: 'a'.repeat(199), error: 'x'.repeat(399) });
  expect(LONE.test(JSON.stringify(listed))).toBe(false);
});
