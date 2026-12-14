// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import { createHarness } from '../testing/harness';
import { deliveryUpdates, statusAdvances } from './deliveryStatus';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-14T06:00:00Z')); });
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
const seconds = (ms: number) => String(Math.floor(ms / 1000));

/** One WhatsApp AI reply, accepted by the provider as two messages. */
async function sentWhatsAppReply() {
  const t = createHarness(convexTest);
  await t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: [{ eventKey: 'message:in-1', recipient: 'guest', accountId: 'phone', eventType: 'message', messageText: 'Hello', eventTimestamp: Date.now() }] });
  const event = (await t.run(ctx => ctx.db.query('channelEvents').take(1)))[0];
  await t.mutation(internal.messaging.worker.claim, { eventId: event._id, token: 'claim' });
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: event._id, claimToken: 'claim', text: 'Hi there', model: 'test' });
  await t.mutation(internal.messaging.worker.beginDispatch, { eventId: event._id, claimToken: 'claim' });
  await t.mutation(internal.messaging.worker.commitTurn, { eventId: event._id, claimToken: 'claim', providerMessageIds: ['wamid.A', 'wamid.B'] });
  return { t, event, sessionId: event.sessionId! };
}
const rows = (t: ReturnType<typeof createHarness>) => t.run(async ctx => Object.fromEntries((await ctx.db.query('providerMessages').take(10)).map(row => [row.providerMessageId, row])));

it('orders statuses forward only, and failed replaces only sent', () => {
  expect(statusAdvances('sent', 'delivered')).toBe(true);
  expect(statusAdvances('sent', 'read')).toBe(true);
  expect(statusAdvances('delivered', 'read')).toBe(true);
  expect(statusAdvances('read', 'delivered')).toBe(false);
  expect(statusAdvances('delivered', 'delivered')).toBe(false);
  expect(statusAdvances('sent', 'failed')).toBe(true);
  expect(statusAdvances('delivered', 'failed')).toBe(false);
  expect(statusAdvances('failed', 'read')).toBe(false);
});

it('parses WhatsApp statuses and one newest watermark per Messenger guest', () => {
  expect(deliveryUpdates('whatsapp', waStatuses(
    { id: 'wamid.A', status: 'read', timestamp: '1700000000' },
    { id: 'wamid.B', status: 'failed', timestamp: '1700000001', errors: [{ code: 131047, title: 'Re-engagement message' }] },
    { id: 'wamid.C', status: 'played' },
    { id: 'wamid.D', status: 'deleted' },
    { status: 'sent' },
  ))).toEqual([
    { kind: 'status', providerMessageId: 'wamid.A', status: 'read', at: 1_700_000_000_000 },
    { kind: 'status', providerMessageId: 'wamid.B', status: 'failed', at: 1_700_000_001_000, errorCode: 131047, errorTitle: 'Re-engagement message' },
    { kind: 'status', providerMessageId: 'wamid.C', status: 'read' },
  ]);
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
  expect(session?.inboxSendError).toContain('WhatsApp could not deliver this reply (Re-engagement message)');
  expect(session?.inboxSendError).toContain('Meta code 131047');
  expect(await t.run(ctx => ctx.db.get(event._id))).toMatchObject({ status: 'replied', dispatchState: 'rejected', error: session?.inboxSendError });
  // A retried or late status never revives a failed message.
  await post(t, 'whatsapp', waStatuses({ id: 'wamid.B', status: 'delivered' }));
  expect((await rows(t))['wamid.B'].status).toBe('failed');
  expect(await t.run(ctx => ctx.db.query('channelEvents').collect())).toHaveLength(1);
});

it.each(['facebook', 'instagram'] as const)('advances %s delivery and read watermarks only forward', async channel => {
  const t = createHarness(convexTest);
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
