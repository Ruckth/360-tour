// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { runTurnHandler, type ConciergeReply } from '../concierge/model';
import { HOLDING_REPLY_COUNT, holdingReply } from '../shared/holdingReplyCopy';
import { guestSession, createChatHarness } from '../testing/harness';
import { adapters } from './channels';
import { HOLDING_REPLY_DELAY_MS, HOLDING_REPLY_TIMEOUT_MS } from './worker';

vi.mock('../concierge/model', async importOriginal => ({
  ...await importOriginal<typeof import('../concierge/model')>(),
  runTurnHandler: vi.fn(),
}));

const question = 'มีห้องว่างไหมคะ';
const thaiVariants = Array.from({ length: HOLDING_REPLY_COUNT }, (_, index) => holdingReply('th', index));
const answer = { response: 'มีห้องว่างค่ะ', model: 'fixture' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

async function queued(channel: 'facebook' | 'instagram' | 'whatsapp' | 'line' | 'web' = 'facebook', eventTimestamp = Date.now()) {
  const t = await createChatHarness(convexTest);
  if (channel === 'web') {
    const guest = await guestSession(t);
    await t.mutation(api.messaging.chat.sendMessage, { ...guest, clientMessageId: crypto.randomUUID(), content: question });
  } else {
    vi.stubEnv(channel === 'line' ? 'LINE_CHANNEL_ACCESS_TOKEN' : `${channel.toUpperCase()}_ACCESS_TOKEN`, 'fixture-token');
    if (channel === 'whatsapp') vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'fixture-phone');
    await t.mutation(internal.messaging.ingress.accept, { channel, events: [{
      eventKey: 'social-turn', recipient: channel === 'whatsapp' ? '66912345678' : 'U-guest', profileName: 'Guest',
      eventType: 'message', messageText: question, eventTimestamp, replyToken: 'fixture-reply-token',
    }] });
  }
  const event = await t.run(ctx => ctx.db.query('channelEvents').first());
  if (!event?.sessionId) throw new Error('Missing fixture turn');
  const { _id: eventId, sessionId } = event;
  return {
    t, eventId, sessionId,
    run: () => t.action(internal.messaging.worker.run, { eventId }),
    stored: () => t.run(ctx => ctx.db.get(eventId)),
    // Timer callbacks need the harness context when driven by the fake clock.
    advance: (ms: number) => t.action(async () => { await vi.advanceTimersByTimeAsync(ms); }),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function deferGeneration() {
  const started = deferred<void>();
  const result = deferred<ConciergeReply>();
  vi.mocked(runTurnHandler).mockImplementationOnce(() => {
    started.resolve();
    return result.promise;
  });
  return {
    started: started.promise,
    finish: () => result.resolve(answer),
    fail: result.reject,
  };
}

function captureSends(send: (text: string) => Promise<Response> = async () => new Response('{}')) {
  const messages: string[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith('/loading/start')) return new Response('{}');
    const body = JSON.parse(String(init?.body));
    if (body.sender_action || body.status === 'read') return new Response('{}');
    const text: string = body.message?.text ?? body.text?.body ?? body.messages?.[0]?.text;
    messages.push(text);
    return await send(text);
  }));
  return messages;
}

it.each(['facebook', 'instagram', 'whatsapp'] as const)('orders the localized holding reply before the %s answer', async channel => {
  const { t, sessionId, run, stored, advance } = await queued(channel);
  await t.run(ctx => ctx.db.patch(sessionId, { lastHoldingReplyIndex: 0 }));
  const generation = deferGeneration();
  const holdingStarted = deferred<void>();
  const holdingResponse = deferred<Response>();
  const messages = captureSends(async text => {
    if (text === answer.response) return new Response('{}');
    holdingStarted.resolve();
    return await holdingResponse.promise;
  });
  const turn = run();
  await generation.started;
  await advance(HOLDING_REPLY_DELAY_MS - 1);
  expect(messages).toEqual([]);
  await advance(1);
  await holdingStarted.promise;

  const current = await stored();
  expect(current?.holdingReplyReservedAt).toBe(Date.now());
  expect(current).not.toHaveProperty('dispatchState');
  expect(current).not.toHaveProperty('deliveryStartedAt');
  expect(current).not.toHaveProperty('providerRequests');
  const [text] = messages;
  const index = thaiVariants.indexOf(text);
  expect(index).toBeGreaterThan(0);
  const messageCall = vi.mocked(fetch).mock.calls.find(call => {
    const payload = JSON.parse(String(call[1]?.body));
    return !payload.sender_action && payload.status !== 'read';
  });
  if (!messageCall) throw new Error('Expected a message request');
  const body = JSON.parse(String(messageCall[1]?.body));
  if (channel === 'whatsapp') expect(body).toMatchObject({ type: 'text' });
  else expect(body.message).toEqual({ text });

  generation.finish();
  await advance(1);
  expect(messages).toEqual([text]);
  expect(await stored()).toMatchObject({ responseText: answer.response, dispatchState: 'prepared' });
  holdingResponse.resolve(new Response('{}'));
  await turn;
  expect(messages).toEqual([text, answer.response]);
  expect(await stored()).toMatchObject({ status: 'replied', providerRequests: 1 });
  // Recorded only once the provider accepted it.
  expect((await t.run(ctx => ctx.db.get(sessionId)))?.lastHoldingReplyIndex).toBe(index);
  const history = await t.query(internal.messaging.chat.getRecentMessages, { sessionId, limit: 10 });
  expect(history.map(message => message.content)).toEqual([question, answer.response]);
});

it('sends a completed answer when a holding request runs out of its provider budget', async () => {
  const { run, stored, advance } = await queued();
  const generation = deferGeneration();
  const holdStarted = deferred<void>();
  let messageSends = 0;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    if (body.sender_action || body.status === 'read') return new Response('{}');
    messageSends++;
    if (body.message?.text === answer.response) return new Response('{}');
    holdStarted.resolve();
    return await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('Holding request timed out')), { once: true });
    });
  }));
  const turn = run();
  await generation.started;
  await advance(HOLDING_REPLY_DELAY_MS);
  await holdStarted.promise;
  generation.finish();
  await advance(HOLDING_REPLY_TIMEOUT_MS - 1);
  expect(await stored()).toMatchObject({ responseText: answer.response, dispatchState: 'prepared' });
  await advance(1);
  await turn;
  expect(messageSends).toBe(2);
  expect(await stored()).toMatchObject({ status: 'replied', attempts: 1, providerRequests: 1 });
});

it('cancels the holding reply when generation finishes early', async () => {
  const { run, stored, advance } = await queued();
  const generation = deferGeneration();
  const messages = captureSends();
  const turn = run();
  await generation.started;
  await advance(HOLDING_REPLY_DELAY_MS - 1);
  generation.finish();
  await turn;
  await advance(2);
  expect(messages).toEqual([answer.response]);
  expect(await stored()).not.toHaveProperty('holdingReplyReservedAt');
});

it.each(['takeover', 'maintenance', 'expired window'] as const)('blocks the holding reply during %s', async reason => {
  const now = Date.now();
  const { t, run, sessionId, stored, advance } = await queued('facebook', reason === 'expired window'
    ? now - adapters.facebook.replyWindowMs + HOLDING_REPLY_DELAY_MS
    : now);
  const generation = deferGeneration();
  const messages = captureSends();
  const turn = run();
  await generation.started;
  if (reason === 'takeover') await t.run(ctx => ctx.db.patch(sessionId, { aiPaused: true }));
  if (reason === 'maintenance') vi.stubEnv('ARCH_RESET_PAUSED', '1');
  await advance(HOLDING_REPLY_DELAY_MS);
  generation.finish();
  await turn;
  expect(messages).toEqual([]);
  expect(await stored()).not.toHaveProperty('holdingReplyReservedAt');
});

it('rejects holding authorization from a stale claim or after the answer is prepared', async () => {
  const { t, eventId, stored } = await queued();
  const worker = internal.messaging.worker;
  const claimToken = 'current';
  await t.mutation(worker.claim, { eventId, token: claimToken });
  expect(await t.mutation(worker.authorizeHoldingReply, { eventId, claimToken: 'stale' })).toBeNull();
  await t.mutation(worker.prepareDispatch, { eventId, claimToken, text: answer.response, model: answer.model });
  expect(await t.mutation(worker.authorizeHoldingReply, { eventId, claimToken })).toBeNull();
  expect(await stored()).not.toHaveProperty('holdingReplyReservedAt');
});

it.each([400, 503])('does not resend a holding reply after a provider %s and generation retry', async status => {
  const { t, sessionId, run, stored, advance } = await queued();
  const holdingStarted = deferred<void>();
  const messages = captureSends(async text => {
    if (text === answer.response) return new Response('{}');
    holdingStarted.resolve();
    return Response.json({ error: { code: 100 } }, { status });
  });
  const first = deferGeneration();
  const attempt = run();
  await first.started;
  await advance(HOLDING_REPLY_DELAY_MS);
  await holdingStarted.promise;
  first.fail(new Error('Generation interrupted'));
  await attempt;
  const interrupted = await stored();
  expect(interrupted).toMatchObject({ status: 'received', attempts: 1, holdingReplyReservedAt: expect.any(Number) });

  vi.setSystemTime(interrupted!.nextAttemptAt!);
  const second = deferGeneration();
  const retry = run();
  await second.started;
  await advance(HOLDING_REPLY_DELAY_MS);
  second.finish();
  await retry;
  expect(messages).toEqual([expect.any(String), answer.response]);
  expect(await stored()).toMatchObject({ status: 'replied', attempts: 2, holdingReplyReservedAt: interrupted!.holdingReplyReservedAt });
  // The rejected line was never seen, so it does not count as the guest's last one.
  expect((await t.run(ctx => ctx.db.get(sessionId)))?.lastHoldingReplyIndex).toBeUndefined();
});

it('leaves the answer at least a minute of the reply window', async () => {
  const { run, advance } = await queued('facebook', Date.now() - adapters.facebook.replyWindowMs + HOLDING_REPLY_DELAY_MS + 30_000);
  const generation = deferGeneration();
  const messages = captureSends();
  const turn = run();
  await generation.started;
  await advance(HOLDING_REPLY_DELAY_MS);
  generation.finish();
  await turn;
  expect(messages).toEqual([answer.response]);
});

it('rechecks staff takeover right before the holding request', async () => {
  const { t, eventId, sessionId } = await queued();
  const worker = internal.messaging.worker;
  const claimToken = 'current';
  await t.mutation(worker.claim, { eventId, token: claimToken });
  expect(await t.mutation(worker.authorizeHoldingReply, { eventId, claimToken })).not.toBeNull();
  expect(await t.query(worker.holdingReplyAllowed, { eventId, claimToken })).toBe(true);
  await t.run(ctx => ctx.db.patch(sessionId, { aiPaused: true }));
  expect(await t.query(worker.holdingReplyAllowed, { eventId, claimToken })).toBe(false);
});

it('does not start an authorized holding request close to claim expiry', async () => {
  const { t, eventId } = await queued();
  const worker = internal.messaging.worker;
  const claimToken = 'current';
  await t.mutation(worker.claim, { eventId, token: claimToken });
  expect(await t.mutation(worker.authorizeHoldingReply, { eventId, claimToken })).not.toBeNull();
  await t.run(ctx => ctx.db.patch(eventId, { leaseExpiresAt: Date.now() + HOLDING_REPLY_TIMEOUT_MS }));
  expect(await t.query(worker.holdingReplyAllowed, { eventId, claimToken })).toBe(false);
});

it('uses the locale carried by a postback', async () => {
  const { t, eventId } = await queued();
  await t.run(ctx => ctx.db.patch(eventId, { eventType: 'postback', messageText: 'Airport transfer', postbackData: 'intent=airport&locale=th' }));
  const claimToken = 'current';
  await t.mutation(internal.messaging.worker.claim, { eventId, token: claimToken });
  const reserved = await t.mutation(internal.messaging.worker.authorizeHoldingReply, { eventId, claimToken });
  expect(thaiVariants).toContain(reserved?.text);
});

it.each(['line', 'web'] as const)('skips holding replies on slow %s turns', async channel => {
  const { run, stored, advance } = await queued(channel);
  const generation = deferGeneration();
  const messages = captureSends();
  const turn = run();
  await generation.started;
  await advance(HOLDING_REPLY_DELAY_MS);
  generation.finish();
  await turn;
  expect(messages).toEqual(channel === 'line' ? [answer.response] : []);
  expect(await stored()).toMatchObject({ status: 'replied' });
  expect(await stored()).not.toHaveProperty('holdingReplyReservedAt');
});
