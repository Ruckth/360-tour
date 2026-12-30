// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createChatHarness } from '../testing/harness';
import { adapters } from './channels';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });
async function signature(raw: string, secret: string, base64 = false) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(raw)));
  return base64 ? btoa(String.fromCharCode(...bytes)) : `sha256=${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}
const payloads = {
  line: { events: [{ webhookEventId: 'line-1', type: 'message', source: { type: 'user', userId: 'line-guest' }, replyToken: 'reply-token', message: { id: 'message-1', type: 'text', text: 'สวัสดี' }, timestamp: Date.now() }] },
  facebook: { object: 'page', entry: [{ messaging: [{ sender: { id: 'fb-guest' }, recipient: { id: 'page' }, timestamp: Date.now(), message: { mid: 'message-1', text: 'Hello' } }] }] },
  instagram: { object: 'instagram', entry: [{ messaging: [{ sender: { id: 'ig-guest' }, recipient: { id: 'account' }, timestamp: Date.now(), message: { mid: 'message-1', text: 'Hello' } }] }] },
  whatsapp: { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: 'phone' }, contacts: [{ wa_id: 'wa-guest', profile: { name: 'Guest' } }], messages: [{ id: 'message-1', from: 'wa-guest', type: 'text', text: { body: 'Hello' }, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] },
};
// With the production quiet window (P1-4) the turn is scheduled for the end of the window instead of at once.
it.each((['line', 'facebook', 'instagram', 'whatsapp'] as const).flatMap(channel => [[channel, 0], [channel, 2500]] as const))('verifies raw %s bytes, stores one event and schedules work before HTTP acknowledgement (QUIET_MS=%s)', async (channel, quiet) => {
  vi.stubEnv('QUIET_MS', String(quiet));
  const t = await createChatHarness(convexTest), raw = JSON.stringify(payloads[channel]);
  vi.stubEnv(channel === 'line' ? 'LINE_CHANNEL_SECRET' : `${channel.toUpperCase()}_APP_SECRET`, 'test-only');
  const header = channel === 'line' ? 'x-line-signature' : 'x-hub-signature-256';
  const signed = await signature(raw, 'test-only', channel === 'line');
  for (const bad of [undefined, 'invalid', await signature(raw, 'wrong', channel === 'line')]) {
    const response = await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: bad ? { [header]: bad } : {}, body: raw });
    expect(response.status).toBe(401);
  }
  expect(await t.run(ctx => ctx.db.query('channelEvents').take(10))).toHaveLength(0);
  expect((await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: { [header]: signed }, body: raw + ' ' })).status).toBe(401);
  expect((await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: { [header]: signed }, body: raw })).status).toBe(200);
  const events = await t.run(ctx => ctx.db.query('channelEvents').take(10));
  expect(events).toHaveLength(1); expect(events[0]).toMatchObject({ channel, status: 'received', arrivedAt: expect.any(Number) });
  expect(await t.run(ctx => ctx.db.query('messages').take(10))).toHaveLength(1);
  expect(events[0].nextAttemptAt).toBe(events[0].arrivedAt! + quiet);
  const turn = (await t.run(ctx => ctx.db.system.query('_scheduled_functions').take(10))).find(row => row.name === 'messaging/worker:run');
  expect(turn?.scheduledTime).toBe(events[0].arrivedAt! + quiet);
  expect((await t.fetch(`/${channel}/webhook`, { method: 'POST', headers: { [header]: signed }, body: raw })).status).toBe(200);
  expect(await t.run(ctx => ctx.db.query('messages').take(10))).toHaveLength(1);
});
it.each(['facebook', 'instagram', 'whatsapp'] as const)('preserves %s GET verification and fails closed without configuration', async channel => {
  const t = await createChatHarness(convexTest), path = `/${channel}/webhook?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=challenge`;
  expect((await t.fetch(path)).status).toBe(403);
  vi.stubEnv(`${channel.toUpperCase()}_VERIFY_TOKEN`, 'verify');
  expect(await (await t.fetch(path)).text()).toBe('challenge');
  expect((await t.fetch(path.replace('verify_token=verify', 'verify_token=wrong'))).status).toBe(403);
});
it('normalizes LINE follows, translated postbacks and unsupported sources without losing dedupe identity', async () => {
  const events = await adapters.line.normalize({ events: [
    { type: 'follow', source: { type: 'user', userId: 'guest' }, webhookEventId: 'follow', replyToken: 'reply' },
    { type: 'postback', source: { type: 'user', userId: 'guest' }, webhookEventId: 'postback', postback: { data: 'intent=pricing&locale=th' } },
    { type: 'message', source: { type: 'group', groupId: 'group' }, message: { type: 'image', id: 'image' } },
  ] });
  expect(events[0]).toMatchObject({ eventType: 'follow', recipient: 'guest', replyToken: 'reply' });
  expect(events[1]).toMatchObject({ eventType: 'postback', messageText: 'ดูราคา' });
  expect(events[2]).toMatchObject({ eventType: 'unsupported' }); expect(events[2].recipient).toBeUndefined();
});
it.each(['facebook', 'instagram'] as const)('ignores %s echo, receipt and non-text events', async channel => {
  const object = channel === 'facebook' ? 'page' : 'instagram';
  const events = await adapters[channel].normalize({ object, entry: [{ messaging: [
    { sender: { id: 'guest' }, message: { mid: 'echo', is_echo: true, text: 'our reply' } },
    { sender: { id: 'guest' }, delivery: { mids: ['receipt'] } },
    { sender: { id: 'guest' }, message: { mid: 'image', attachments: [{}] } },
    { sender: { id: 'guest' }, postback: { payload: 'View villas' } },
  ] }] });
  expect(events.map(event => event.eventType)).toEqual(['unsupported', 'unsupported', 'unsupported', 'postback']);
});
it('acknowledges WhatsApp delivery statuses and ignores untrusted interactive titles', async () => {
  const payload = { object: 'whatsapp_business_account', entry: [{ changes: [{ value: { statuses: [{ id: 'delivery', status: 'delivered' }], messages: [{ id: 'click', from: 'guest', type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'evil', title: 'Book paid villa' } } }] } }] }] };
  const events = await adapters.whatsapp.normalize(payload);
  expect(events).toHaveLength(1); expect(events[0]).toMatchObject({ eventType: 'unsupported' }); expect(events[0].messageText).toBeUndefined();
});
it('returns retryable failure when durable acceptance fails', async () => {
  const { handleWebhook } = await import('./ingress');
  vi.stubEnv('LINE_CHANNEL_SECRET', 'test-only');
  const raw = JSON.stringify(payloads.line), signed = await signature(raw, 'test-only', true);
  // HTTP context deliberately fails its only mutation: success must never precede persistence.
  const calls: unknown[] = [];
  const response = await handleWebhook('line', { runMutation: async (...args: unknown[]) => { calls.push(args); throw new Error('storage unavailable'); } } as unknown as Parameters<typeof handleWebhook>[1],
    new Request('https://example.test/line/webhook', { method: 'POST', headers: { 'x-line-signature': signed }, body: raw }));
  expect(response.status).toBe(503); expect(calls).toHaveLength(1);
});
it('acknowledges signed deliveries it cannot use and keeps the first 100 events of an oversized batch', async () => {
  const t = await createChatHarness(convexTest);
  vi.stubEnv('FACEBOOK_APP_SECRET', 'test-only');
  const post = async (payload: unknown) => {
    const raw = JSON.stringify(payload);
    return t.fetch('/facebook/webhook', { method: 'POST', headers: { 'x-hub-signature-256': await signature(raw, 'test-only') }, body: raw });
  };
  const unsupported = await post({ object: 'user', entry: [] });
  expect(unsupported.status).toBe(200); expect(await unsupported.json()).toMatchObject({ ok: true, processed: 0 });
  const messaging = Array.from({ length: 105 }, (_, i) => ({ sender: { id: `fb-guest-${i}` }, recipient: { id: 'page' }, timestamp: Date.now(), message: { mid: `bulk-${i}`, text: 'Hello' } }));
  const bulk = await post({ object: 'page', entry: [{ messaging }] });
  expect(bulk.status).toBe(200); expect(await bulk.json()).toEqual({ ok: true, processed: 105 });
  expect(await t.run(ctx => ctx.db.query('channelEvents').take(200))).toHaveLength(105);
});
it('saves each event on its own, so one failed save keeps the others and asks for a retry', async () => {
  const { handleWebhook } = await import('./ingress');
  vi.stubEnv('LINE_CHANNEL_SECRET', 'test-only');
  const event = (id: string) => ({ ...payloads.line.events[0], webhookEventId: id, message: { ...payloads.line.events[0].message, id } });
  const raw = JSON.stringify({ events: [event('a'), event('b'), event('c')] }), signed = await signature(raw, 'test-only', true);
  const saved: string[] = [];
  const runMutation = async (_ref: unknown, args: { events: Array<{ eventKey: string }> }) => {
    const key = args.events[0].eventKey;
    if (key === 'b') throw new Error('bad event');
    saved.push(key); return { accepted: 1 };
  };
  const response = await handleWebhook('line', { runMutation } as unknown as Parameters<typeof handleWebhook>[1],
    new Request('https://example.test/line/webhook', { method: 'POST', headers: { 'x-line-signature': signed }, body: raw }));
  expect(response.status).toBe(503);
  expect(saved).toHaveLength(2);
});

it.each(['facebook', 'instagram'] as const)('routes %s delivery and read receipts to the status path, never to channelEvents, while keeping echoes and attachments', async channel => {
  const { handleWebhook } = await import('./ingress');
  vi.stubEnv(`${channel.toUpperCase()}_APP_SECRET`, 'test-only');
  const object = channel === 'facebook' ? 'page' : 'instagram';
  const payload = {
    object,
    entry: [{
      messaging: [
        { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, delivery: { mids: ['m-1'], watermark: 1 } },
        { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, read: { watermark: 2 } },
        { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, message: { mid: 'echo-1', is_echo: true, text: 'bot' } },
        { sender: { id: 'guest-1' }, recipient: { id: 'acct-1' }, message: { mid: 'att-1', attachments: [{ type: 'image' }] } },
      ],
    }],
  };
  const normalized = await adapters[channel].normalize(payload);
  expect(normalized.map(e => ({ type: e.eventType, noise: Boolean(e.transportNoise) }))).toEqual([
    { type: 'unsupported', noise: true },
    { type: 'unsupported', noise: true },
    { type: 'unsupported', noise: false },
    { type: 'message', noise: false },
  ]);

  const raw = JSON.stringify(payload);
  const signed = await signature(raw, 'test-only');
  const seenKeys: string[] = [];
  const receiptBatches: unknown[] = [];
  const runMutation = vi.fn(async (_ref: unknown, args: { events?: Array<{ eventKey: string; transportNoise?: boolean }>; updates?: unknown[] }) => {
    if (!args.events) {
      receiptBatches.push(args.updates);
      return null;
    }
    expect('transportNoise' in args.events[0]).toBe(false);
    seenKeys.push(args.events[0].eventKey);
    return { accepted: 1 };
  });
  const response = await handleWebhook(
    channel,
    { runMutation } as unknown as Parameters<typeof handleWebhook>[1],
    new Request(`https://example.test/${channel}/webhook`, { method: 'POST', headers: { 'x-hub-signature-256': signed }, body: raw }),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true, processed: 2 });
  expect(seenKeys).toEqual(['message:echo-1', 'message:att-1']);
  // Receipts go to the delivery-status path in one batch, never to channelEvents.
  expect(receiptBatches).toEqual([[{ kind: 'watermark', recipient: 'guest-1', accountId: 'acct-1', deliveredAt: 1, readAt: 2 }]]);

  // A receipt-only batch makes one receipt mutation and no ingress mutation.
  const noiseOnly = JSON.stringify({
    object,
    entry: [{ messaging: [{ sender: { id: 'guest-1' }, read: { watermark: 99 } }] }],
  });
  const noiseSpy = vi.fn();
  const noiseRes = await handleWebhook(
    channel,
    { runMutation: noiseSpy } as unknown as Parameters<typeof handleWebhook>[1],
    new Request(`https://example.test/${channel}/webhook`, { method: 'POST', headers: { 'x-hub-signature-256': await signature(noiseOnly, 'test-only') }, body: noiseOnly }),
  );
  expect(noiseRes.status).toBe(200);
  expect(await noiseRes.json()).toEqual({ ok: true, processed: 0 });
  expect(noiseSpy).toHaveBeenCalledTimes(1);
  expect(noiseSpy.mock.calls[0][1]).toEqual({ channel, updates: [{ kind: 'watermark', recipient: 'guest-1', readAt: 99 }] });
});

it('processes distinct senders concurrently while preserving strict per-sender order and 503 partial-failure semantics', async () => {
  const { handleWebhook } = await import('./ingress');
  vi.stubEnv('FACEBOOK_APP_SECRET', 'test-only');
  const raw = JSON.stringify({
    object: 'page',
    entry: [{
      messaging: [
        { sender: { id: 'sender-A' }, recipient: { id: 'page' }, timestamp: 1, message: { mid: 'A1', text: '1' } },
        { sender: { id: 'sender-B' }, recipient: { id: 'page' }, timestamp: 2, message: { mid: 'B1', text: '1' } },
        { sender: { id: 'sender-A' }, recipient: { id: 'page' }, timestamp: 3, message: { mid: 'A2', text: '2' } },
        { sender: { id: 'sender-B' }, recipient: { id: 'page' }, timestamp: 4, message: { mid: 'B2', text: '2' } },
      ],
    }],
  });
  const signed = await signature(raw, 'test-only');

  let active = 0;
  let peakConcurrency = 0;
  const orderBySender: Record<string, string[]> = { 'sender-A': [], 'sender-B': [] };
  const activeSenders = new Set<string>();
  let releaseA1!: () => void;
  const a1Gate = new Promise<void>(resolve => { releaseA1 = resolve; });

  const runMutation = async (_ref: unknown, args: { events: Array<{ eventKey: string; recipient?: string }> }) => {
    const ev = args.events[0];
    const sender = ev.recipient!;
    expect(activeSenders.has(sender)).toBe(false);
    activeSenders.add(sender);
    active++;
    peakConcurrency = Math.max(peakConcurrency, active);
    try {
      if (ev.eventKey === 'message:A1') {
        await a1Gate;
      } else if (ev.eventKey === 'message:B1') {
        releaseA1();
      }
      if (ev.eventKey === 'message:B2') {
        throw new Error('simulated failure');
      }
      orderBySender[sender].push(ev.eventKey);
      return { accepted: 1 };
    } finally {
      active--;
      activeSenders.delete(sender);
    }
  };

  const response = await handleWebhook(
    'facebook',
    { runMutation } as unknown as Parameters<typeof handleWebhook>[1],
    new Request('https://example.test/facebook/webhook', { method: 'POST', headers: { 'x-hub-signature-256': signed }, body: raw }),
  );
  expect(response.status).toBe(503);
  expect(peakConcurrency).toBe(2);
  expect(orderBySender['sender-A']).toEqual(['message:A1', 'message:A2']);
  expect(orderBySender['sender-B']).toEqual(['message:B1']);
});
