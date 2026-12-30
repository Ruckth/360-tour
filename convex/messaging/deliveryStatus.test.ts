// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import { createHarness, createChatHarness } from '../testing/harness';
import { finishWithoutReply } from './inboxState';
import type { FunctionArgs } from 'convex/server';
import type { Id } from '../_generated/dataModel';
import { deliveryUpdates, recordProviderMessages, statusAdvances } from './deliveryStatus';

beforeEach(async () => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T06:00:00Z')); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function signature(raw: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('test-only'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return `sha256=${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}
async function post(t: ReturnType<typeof createHarness>, channel: 'facebook' | 'instagram' | 'whatsapp', payload: unknown) {
  vi.stubEnv(`${channel.toUpperCase()}_APP_SECRET`, 'test-only');
  const raw = JSON.stringify(payload);
  const response = await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: { 'x-hub-signature-256': await signature(raw) }, body: raw });
  expect(response.status).toBe(200);
}
const waStatuses = (...statuses: object[]) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'phone' }, statuses } }] }] });
const failed131026 = (id: string) => waStatuses({ id, status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] });
const seconds = (ms: number) => String(Math.floor(ms / 1000));

/** One WhatsApp AI reply, accepted by the provider as two messages. */
async function sentWhatsAppReply(made?: ReturnType<typeof createHarness>, providerMessageIds = ['wamid.A', 'wamid.B']) {
  const t = made ?? await createChatHarness(convexTest);
  await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: [{ eventKey: 'message:in-1', recipient: 'guest', accountId: 'phone', eventType: 'message', messageText: 'Hello', eventTimestamp: Date.now() }] });
  const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
  await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'claim' });
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'claim', text: 'Hi there', model: 'test' });
  await t.mutation(internal.messaging.worker.beginDispatch, { eventId: event._id, claimToken: 'claim' });
  await t.mutation(internal.messaging.worker.commitTurn, { eventId: event._id, claimToken: 'claim', providerMessageIds });
  return { t, event, sessionId: event.sessionId! };
}
const rows = (t: ReturnType<typeof createHarness>) => t.run(async ctx => Object.fromEntries((await ctx.db.query('providerMessages').take(50)).map(row => [row.providerMessageId, row])));

it('orders statuses forward only, and failed replaces sent or delivered but never read', () => {
  expect(statusAdvances('sent', 'delivered')).toBe(true);
  expect(statusAdvances('sent', 'read')).toBe(true);
  expect(statusAdvances('delivered', 'read')).toBe(true);
  expect(statusAdvances('read', 'delivered')).toBe(false);
  expect(statusAdvances('delivered', 'delivered')).toBe(false);
  expect(statusAdvances('sent', 'failed')).toBe(true);
  expect(statusAdvances('delivered', 'failed')).toBe(true);
  expect(statusAdvances('read', 'failed')).toBe(false);
  expect(statusAdvances('failed', 'read')).toBe(false);
});

it('parses WhatsApp statuses and one newest watermark per Messenger guest', () => {
  expect(deliveryUpdates('whatsapp', waStatuses(
    { id: 'wamid.A', status: 'read', timestamp: '1700000000' },
    { id: 'wamid.B', status: 'failed', timestamp: '1700000001', errors: [{ code: 131047, title: 'Re-engagement message' }] },
    { id: 'wamid.C', status: 'played' },
    { id: 'wamid.D', status: 'deleted' },
    { status: 'sent' },
    { id: 'wamid.E', status: 'failed', timestamp: { bad: true }, errors: [{ code: 131026, message: 'Message undeliverable' }] },
    { id: 'wamid.F', status: 'sent', timestamp: 'soon' },
  ))).toEqual([
    { kind: 'status', providerMessageId: 'wamid.A', status: 'read', at: 1_700_000_000_000 },
    { kind: 'status', providerMessageId: 'wamid.B', status: 'failed', at: 1_700_000_001_000, errorCode: 131047, errorTitle: 'Re-engagement message' },
    { kind: 'status', providerMessageId: 'wamid.C', status: 'read' },
    // Missing title falls back to the error message; non-numeric timestamps are ignored.
    { kind: 'status', providerMessageId: 'wamid.E', status: 'failed', errorCode: 131026, errorTitle: 'Message undeliverable' },
    { kind: 'status', providerMessageId: 'wamid.F', status: 'sent' },
  ]);
  // Only the `messages` field carries statuses.
  expect(deliveryUpdates('whatsapp', { entry: [{ changes: [{ field: 'account_update', value: { statuses: [{ id: 'x', status: 'read' }] } }] }] })).toEqual([]);
  expect(deliveryUpdates('facebook', { object: 'page', entry: [{ id: 'page', messaging: [
    { sender: { id: 'guest' }, recipient: { id: 'page' }, timestamp: 9, delivery: { mids: ['m'], watermark: 5 } },
    { sender: { id: 'guest' }, recipient: { id: 'page' }, timestamp: 9, delivery: { watermark: 3 } },
    { sender: { id: 'guest' }, recipient: { id: 'page' }, timestamp: 9, read: { watermark: 4 } },
    { sender: { id: 'guest' }, recipient: { id: 'page' }, message: { mid: 'in', text: 'hi' } },
  ] }] })).toEqual([{ kind: 'watermark', recipient: 'guest', accountId: 'page', deliveredAt: 5, readAt: 4 }]);
  // Instagram messaging_seen carries a mid, not a watermark: the event time is the watermark.
  expect(deliveryUpdates('instagram', { object: 'instagram', entry: [{ id: 'ig', messaging: [{ sender: { id: 'guest' }, recipient: { id: 'ig' }, timestamp: 7, read: { mid: 'x' } }] }] }))
    .toEqual([{ kind: 'watermark', recipient: 'guest', accountId: 'ig', readAt: 7 }]);
});

it('records each sent wamid and applies WhatsApp statuses forward only, idempotently, without channelEvents rows', async () => {
  const { t, sessionId } = await sentWhatsAppReply();
  expect(await rows(t)).toMatchObject({ 'wamid.A': { status: 'sent', channel: 'whatsapp', sessionId }, 'wamid.B': { status: 'sent' } });
  const readAt = Date.now() + 2_000;
  // Out of order: read arrives before delivered; an unknown id is a no-op.
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.A', status: 'read', timestamp: seconds(readAt) }, { id: 'wamid.unknown', status: 'failed', errors: [{ code: 131026 }] }));
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.A', status: 'delivered', timestamp: seconds(readAt - 1_000) }, { id: 'wamid.A', status: 'sent' }));
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.A', status: 'read', timestamp: seconds(readAt + 60_000) }));
  // A failure after read is impossible in order and must not alert staff.
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.A', status: 'failed', errors: [{ code: 131026 }] }));
  const after = await rows(t);
  expect(after['wamid.A']).toMatchObject({ status: 'read', statusAt: Math.floor(readAt / 1000) * 1000 });
  expect(after['wamid.A'].errorCode).toBeUndefined();
  expect(Object.keys(after)).toEqual(['wamid.A', 'wamid.B']);
  const session = await t.run(ctx => ctx.db.get(sessionId));
  expect(session).toMatchObject({ guestReadAt: Math.floor(readAt / 1000) * 1000, guestDeliveredAt: Math.floor(readAt / 1000) * 1000 });
  expect(session?.inboxReason).not.toBe('send_failed');
  expect(await t.run(ctx => ctx.db.query('channelEvents').collect())).toHaveLength(1);
});

it('surfaces an async WhatsApp failure to staff with its code and title', async () => {
  const { t, event, sessionId } = await sentWhatsAppReply();
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.B', status: 'failed', timestamp: seconds(Date.now()), errors: [{ code: 131047, title: 'Re-engagement message' }] }));
  expect((await rows(t))['wamid.B']).toMatchObject({ status: 'failed', errorCode: 131047, errorTitle: 'Re-engagement message' });
  const session = await t.run(ctx => ctx.db.get(sessionId));
  expect(session).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'send_failed', aiPaused: true });
  expect(session?.adminStatus).toBeUndefined();
  expect(session?.resolutionMessageId).toBeUndefined();
  // The code comes before the provider's title, so truncation never drops it.
  expect(session?.inboxSendError).toMatch(/^WhatsApp could not deliver this reply\. .*\(Meta code 131047\) Re-engagement message\.$/);
  expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ status: 'replied', dispatchState: 'rejected', error: session?.inboxSendError });
  // A retried or late status never revives a failed message.
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.B', status: 'delivered' }));
  expect((await rows(t))['wamid.B'].status).toBe('failed');
  expect(await t.run(ctx => ctx.db.query('channelEvents').collect())).toHaveLength(1);
});

it.each(['facebook', 'instagram'] as const)('advances %s delivery and read watermarks only forward', async channel => {
  const t = await createChatHarness(convexTest);
  await t.mutation(internal.messaging.ingress.accept, { channel, events: [{ eventKey: 'message:in-1', recipient: 'guest', accountId: 'acct', eventType: 'message', messageText: 'Hello', eventTimestamp: Date.now() }] });
  const { sessionId } = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
  const receipts = (...messaging: object[]) => ({ object: channel === 'facebook' ? 'page' : 'instagram', entry: [{ id: 'acct', messaging }] });
  const at = Date.now();
  await post(t, channel, receipts(
    { sender: { id: 'guest' }, recipient: { id: 'acct' }, timestamp: at, delivery: { watermark: at - 500 } },
    { sender: { id: 'guest' }, recipient: { id: 'acct' }, timestamp: at, read: { watermark: at - 1_000 } },
    { sender: { id: 'other-guest' }, recipient: { id: 'acct' }, timestamp: at, read: { watermark: at } },
  ));
  // Older receipts arriving late leave the watermarks where they are.
  await post(t, channel, receipts({ sender: { id: 'guest' }, recipient: { id: 'acct' }, timestamp: at - 9_000, read: { watermark: at - 9_000 } }));
  expect(await t.run(ctx => ctx.db.get(sessionId!))).toMatchObject({ guestDeliveredAt: at - 500, guestReadAt: at - 1_000 });
  await post(t, channel, receipts({ sender: { id: 'guest' }, recipient: { id: 'acct' }, timestamp: at + 5_000, read: { watermark: at + 5_000 } }));
  expect(await t.run(ctx => ctx.db.get(sessionId!))).toMatchObject({ guestDeliveredAt: at + 5_000, guestReadAt: at + 5_000 });
  expect(await t.run(ctx => ctx.db.query('channelEvents').collect())).toHaveLength(1);
  expect(await t.run(ctx => ctx.db.query('conversations').collect())).toHaveLength(1);
});

it('removes provider message rows with the conversation', async () => {
  const { t, sessionId } = await sentWhatsAppReply();
  const { deleteSessionChildrenBatch } = await import('./sessionDeletion');
  await t.run(async ctx => {
    while (!await deleteSessionChildrenBatch(ctx, sessionId)) { /* next batch */ }
  });
  expect(await rows(t)).toEqual({});
});

it.each([
  ['a newer guest message arrived', async (t: ReturnType<typeof createHarness>) => {
    await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: [{ eventKey: 'message:in-2', recipient: 'guest', accountId: 'phone', eventType: 'message', messageText: 'Another question', eventTimestamp: Date.now() }] });
  }],
  ['staff replied after it', async (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) => {
    vi.setSystemTime(Date.now() + 1_000);
    await t.run(ctx => ctx.db.insert('messages', { sessionId, role: 'assistant', source: 'admin', content: 'Staff here', timestamp: Date.now() }));
  }],
  ['staff resolved it by hand', async (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) => {
    vi.setSystemTime(Date.now() + 1_000);
    await t.run(ctx => finishWithoutReply(ctx, sessionId));
  }],
  ['a staff send is in progress', async (t: ReturnType<typeof createHarness>, sessionId: Id<'conversations'>) => {
    await t.run(ctx => ctx.db.patch(sessionId, { inboxState: 'processing', inboxReason: 'sending' }));
  }],
] as const)('records a late failure but leaves the conversation alone when %s', async (_name, change) => {
  const { t, event, sessionId } = await sentWhatsAppReply();
  await change(t, sessionId);
  const before = await t.run(ctx => ctx.db.get(sessionId));
  await post(t, 'whatsapp', failed131026('wamid.A'));
  expect((await rows(t))['wamid.A']).toMatchObject({ status: 'failed', errorCode: 131026, errorTitle: 'Message undeliverable' });
  const after = await t.run(ctx => ctx.db.get(sessionId));
  // The turn's own event records the failure; the staff-facing conversation state does not move.
  const inbox = (row: typeof after) => ({ ...row, lastDeliveryStatus: undefined });
  expect(inbox(after)).toEqual(inbox(before));
  expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ dispatchState: 'rejected' });
});

it('keeps an uncertain turn uncertain and survives a deleted channel event', async () => {
  const { t, event } = await sentWhatsAppReply();
  await t.run(ctx => ctx.db.patch(event._id, { dispatchState: 'uncertain' }));
  await post(t, 'whatsapp', failed131026('wamid.A'));
  expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ dispatchState: 'uncertain' });
  await t.run(ctx => ctx.db.delete(event._id));
  await post(t, 'whatsapp', failed131026('wamid.B'));
  expect((await rows(t))['wamid.B'].status).toBe('failed');
});

it('lets failed replace delivered (Meta can send both) but not read', async () => {
  const { t, sessionId } = await sentWhatsAppReply();
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.A', status: 'delivered' }, { id: 'wamid.B', status: 'read' }));
  await post(t, 'whatsapp', waStatuses(...['wamid.A', 'wamid.B'].map(id => ({ id, status: 'failed', errors: [{ code: 131026 }] }))));
  const after = await rows(t);
  expect(after['wamid.A'].status).toBe('failed');
  expect(after['wamid.B'].status).toBe('read');
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxReason: 'send_failed' });
});

it('retries a failure that beat its row once, then drops ids that never appear', async () => {
  const t = await createChatHarness(convexTest);
  const retries = async () => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(row => row.name === 'messaging/deliveryStatus:apply');
  await post(t, 'whatsapp', failed131026('wamid.late'));
  const [scheduled] = await retries();
  const args = scheduled.args[0] as FunctionArgs<typeof internal.messaging.deliveryStatus.apply>;
  expect(args).toMatchObject({ channel: 'whatsapp', retried: true, updates: [{ providerMessageId: 'wamid.late', status: 'failed' }] });
  // The send's row lands in the meantime (for example after the last part of a multipart reply).
  const { sessionId } = await sentWhatsAppReply(t, ['wamid.late']);
  await t.mutation(internal.messaging.deliveryStatus.apply, args);
  expect((await rows(t))['wamid.late'].status).toBe('failed');
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ inboxReason: 'send_failed' });
  // An id that is still unknown on the retry is dropped: nothing further is scheduled.
  await t.mutation(internal.messaging.deliveryStatus.apply, { ...args, updates: [{ kind: 'status', providerMessageId: 'wamid.other-app', status: 'failed' }] });
  expect(await retries()).toHaveLength(1);
});

it('keeps the guest’s number and WhatsApp id out of the retry’s arguments', async () => {
  const t = await createChatHarness(convexTest);
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.late', status: 'failed', recipient_id: '66810000001', recipient_user_id: 'TH.sampleuser', errors: [{ code: 131026 }] }));
  const args = JSON.stringify((await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(row => row.name === 'messaging/deliveryStatus:apply').map(row => row.args));
  expect(args).toContain('wamid.late');
  expect(args).not.toMatch(/66810000001|TH\.sampleuser/);
});

it('records holding-reply ids without linking the turn, so their failure never rejects the answer', async () => {
  const { t, event, sessionId } = await sentWhatsAppReply();
  await t.mutation(internal.messaging.worker.holdingReplyShown, { eventId: event._id, index: 1, providerMessageIds: ['wamid.hold'] });
  expect((await rows(t))['wamid.hold']).toMatchObject({ sessionId, status: 'sent' });
  expect((await rows(t))['wamid.hold'].channelEventId).toBeUndefined();
  await post(t, 'whatsapp', failed131026('wamid.hold'));
  expect((await rows(t))['wamid.hold'].status).toBe('failed');
  expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ dispatchState: 'sent' });
  expect((await t.run(ctx => ctx.db.get(sessionId)))?.inboxReason).not.toBe('send_failed');
});

it('bounds recorded ids per send', async () => {
  const { t, sessionId } = await sentWhatsAppReply();
  await t.run(ctx => recordProviderMessages(ctx, sessionId, [...Array.from({ length: 30 }, (_, i) => `wamid.n${i}`), 'x'.repeat(300), '']));
  expect(Object.keys(await rows(t)).filter(id => id.startsWith('wamid.n'))).toHaveLength(20);
});

it('finds legacy Messenger conversations without an account for watermarks', async () => {
  const t = await createChatHarness(convexTest);
  const sessionId = await t.run(ctx => ctx.db.insert('conversations', { channel: 'facebook', visitorId: 'facebook:guest', channelRecipientId: 'guest', createdAt: Date.now() }));
  const at = Date.now();
  await post(t, 'facebook', { object: 'page', entry: [{ id: 'page', messaging: [{ sender: { id: 'guest' }, recipient: { id: 'page' }, timestamp: at, read: { watermark: at } }] }] });
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ guestDeliveredAt: at, guestReadAt: at });
});
