// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { ActionCtx } from '../_generated/server';
import { runTurnHandler, type ConciergeReply } from '../concierge/model';
import { createHarness, createChatHarness } from '../testing/harness';
import type { InboundEvent } from './channels/adapter';
import { consumeChatAdmission } from './chatAdmission';
import { HOLDING_REPLY_DELAY_MS } from './worker';

vi.mock('../concierge/model', async importOriginal => ({
  ...await importOriginal<typeof import('../concierge/model')>(),
  runTurnHandler: vi.fn(),
}));

type Channel = 'facebook' | 'line' | 'whatsapp';
type Claim = { eventId: Id<'channelEvents'>; claimToken: string };
const QUIET = 2_500;
const RECIPIENT: Record<Channel, string> = { facebook: 'PSID-guest', line: 'U-guest', whatsapp: '66912345678' };
let t: ReturnType<typeof createHarness>;
let channel: Channel;
let sends: Array<{ text?: string; typing: boolean; messageId?: string }>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
  vi.stubEnv('QUIET_MS', String(QUIET));
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture-token');
  vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'fixture-token');
  vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'fixture-token');
  vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'fixture-phone');
  vi.mocked(runTurnHandler).mockResolvedValue({ response: 'One answer for everything', model: 'fixture' });
  channel = 'facebook';
  sends = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sends.push({ text: body.message?.text ?? body.text?.body ?? body.messages?.[0]?.text, messageId: body.message_id,
      typing: body.sender_action === 'typing_on' || String(url).endsWith('/loading/start') || !!body.typing_indicator });
    return new Response(body.message ? JSON.stringify({ message_id: `mid.${sends.length}` }) : '{}');
  }));
  t = await createChatHarness(convexTest);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function inbound(key: string, messageText: string | undefined, extra: Partial<Omit<InboundEvent, 'eventKey'>> = {}) {
  return { channel, events: [{ eventKey: key, recipient: RECIPIENT[channel], eventType: 'message' as const, ...(messageText ? { messageText } : {}),
    eventTimestamp: Date.now(), replyToken: `reply-${key}`, ...extra }] };
}
const say = (key: string, text: string | undefined, extra?: Partial<Omit<InboundEvent, 'eventKey'>>) => t.mutation(internal.messaging.ingress.accept, inbound(key, text, extra));
/** Moves the fake clock and lets every scheduled function that came due finish. */
async function wait(ms: number) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}
async function drain(ms = 10_000) {
  for (let elapsed = 0; elapsed < ms; elapsed += 250) await wait(250);
}
const events = () => t.run(ctx => ctx.db.query('channelEvents').collect());
const byKey = async (key: string) => (await events()).find(row => row.eventKey === key)!;
const keys = (...names: string[]) => Promise.all(names.map(byKey));
const turnEvents = () => vi.mocked(runTurnHandler).mock.calls.map(([, claim]) => claim.eventId);
const answers = () => sends.filter(send => send.text).map(send => send.text);
const session = async (key: string) => t.run(async ctx => ctx.db.get((await ctx.db.query('channelEvents').collect()).find(row => row.eventKey === key)!.sessionId!));
/** Moves the fake clock from inside a running function (a generation still in progress). */
const elapse = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** The next generation: `during` runs while the model is still writing (the guest adds lines, staff take over…). */
function generating(response: string, during: (ctx: ActionCtx, claim: Claim) => Promise<unknown>) {
  vi.mocked(runTurnHandler).mockImplementationOnce(async (ctx, claim) => {
    await during(ctx, claim);
    return { response, model: 'fixture' };
  });
}
/** A guest line that lands mid-generation. */
const lands = (ctx: ActionCtx, key: string, text: string | undefined, extra?: Partial<Omit<InboundEvent, 'eventKey'>>) =>
  ctx.runMutation(internal.messaging.ingress.accept, inbound(key, text, extra));

it('regenerates once for a line that lands mid-generation and answers both, on one admission', async () => {
  const log = vi.spyOn(console, 'info');
  await say('m1', 'Hi');
  const { sessionId } = await byKey('m1');
  // Two replies left in this chat's hourly budget of 20: one for this turn, one for the next line.
  for (let spent = 0; spent < 18; spent++) await t.run(ctx => consumeChatAdmission(ctx, sessionId!));
  generating('Hello! How can I help?', ctx => lands(ctx, 'm2', 'Is Villa A free next weekend?'));
  await drain();

  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(answers()).toEqual(['One answer for everything']);
  expect(m1).toMatchObject({ status: 'coalesced' });
  expect(m1.claimToken).toBeUndefined();
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1, attempts: 1, admittedAt: m1.admittedAt, responseText: 'One answer for everything' });
  expect(m2.lateRegeneratedAt).toBeDefined();
  expect(log.mock.calls.some(([line]) => String(line).includes('"event":"late_regenerate"'))).toBe(true);
  // The answer follows both lines and closes the newest one.
  const history = await t.query(internal.messaging.chat.getRecentMessages, { sessionId: sessionId!, limit: 10 });
  expect(history.map(row => [row.role, row.content])).toEqual([['user', 'Hi'], ['user', 'Is Villa A free next weekend?'], ['assistant', 'One answer for everything']]);
  expect(history[2].replyToMessageId).toBe(m2.userMessageId);
  const rows = await t.run(ctx => ctx.db.query('providerMessages').collect());
  expect(rows).toEqual([expect.objectContaining({ channelEventId: m2._id, replyToMessageId: m2.userMessageId })]);
  await drain(61_000);
  const session = await t.run(ctx => ctx.db.get(sessionId!));
  expect(session?.inboxState).not.toBe('needs_staff');
  // The regeneration spent no admission: the budget's last reply is still there for the next line.
  await say('m3', 'Thanks!');
  await drain();
  expect(await byKey('m3')).toMatchObject({ status: 'replied' });
  log.mockRestore();
});

it('answers the regenerated turn through the real turn: guards read every line, the locale follows the burst', async () => {
  const actual = await vi.importActual<typeof import('../concierge/model')>('../concierge/model');
  channel = 'line';
  vi.mocked(runTurnHandler).mockImplementation(actual.runTurnHandler);
  vi.mocked(runTurnHandler).mockImplementationOnce(async (ctx, claim) => {
    await lands(ctx, 'm2', '20-22/12');
    return await actual.runTurnHandler(ctx, claim);
  });
  await say('m1', 'สวัสดีค่ะ มีสระว่ายน้ำไหม');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1, locale: 'th' });
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatch(/[฀-๿]/u);
  // With no AI key each draft records its question; only the regenerated turn's record, holding both lines, stays.
  const questions = (await t.run(ctx => ctx.db.query('chatUnknownQuestions').collect())).map(row => row.userQuestion);
  expect(questions).toEqual(['สวัสดีค่ะ มีสระว่ายน้ำไหม\n20-22/12']);
});

it('sends the draft when a booking tool ran, and the late line gets its own turn', async () => {
  generating('Your villa is booked', async (ctx, claim) => {
    await t.run(db => db.db.patch(claim.eventId, { toolResults: [{ key: 'call-1', name: 'create_booking', resultJson: '{"ok":true}' }] }));
    await lands(ctx, 'm2', 'Can I also bring a dog?');
  });
  await say('m1', 'Book Villa A for 20-22/12');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(answers()).toEqual(['Your villa is booked', 'One answer for everything']);
  expect(m1).toMatchObject({ status: 'replied', responseText: 'Your villa is booked' });
  expect(m2.status).toBe('replied');
  expect(m2.coalescedCount).toBeUndefined();
  expect(m2.lateRegeneratedAt).toBeUndefined();
});

it('regenerates at most once: a line that lands during the regeneration gets the next turn', async () => {
  generating('First draft', ctx => lands(ctx, 'm2', 'Is Villa A free?'));
  generating('Answer to both', ctx => lands(ctx, 'm3', 'And Villa B?'));
  await say('m1', 'Hi');
  await drain();
  const [m1, m2, m3] = await keys('m1', 'm2', 'm3');
  expect(turnEvents()).toEqual([m1._id, m2._id, m3._id]);
  expect(answers()).toEqual(['Answer to both', 'One answer for everything']);
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1 });
  expect(m3.status).toBe('replied');
  expect(m3.coalescedCount).toBeUndefined();
});

it.each(['0', 'off', 'OFF', 'false'])('keeps the old behaviour with LATE_REGENERATE=%s', async value => {
  vi.stubEnv('LATE_REGENERATE', value);
  generating('First draft', ctx => lands(ctx, 'm2', 'Is Villa A free?'));
  await say('m1', 'Hi');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(answers()).toEqual(['First draft', 'One answer for everything']);
  expect([m1.status, m2.status]).toEqual(['replied', 'replied']);
  expect(m2.lateRegeneratedAt).toBeUndefined();
});

it('keeps the old behaviour while burst coalescing is off (QUIET_MS=0)', async () => {
  vi.stubEnv('QUIET_MS', '0');
  generating('First draft', ctx => lands(ctx, 'm2', 'Is Villa A free?'));
  await say('m1', 'Hi');
  await drain();
  expect(answers()).toEqual(['First draft', 'One answer for everything']);
});

it('withholds the draft as before when staff take over mid-generation', async () => {
  generating('First draft', async (ctx, claim) => {
    await lands(ctx, 'm2', 'Is Villa A free?');
    const event = await t.run(db => db.db.get(claim.eventId));
    await t.run(db => db.db.patch(event!.sessionId!, { aiPaused: true }));
  });
  await say('m1', 'Hi');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(runTurnHandler).toHaveBeenCalledTimes(1);
  expect(answers()).toEqual([]);
  expect(m1).toMatchObject({ status: 'ignored', dispatchState: 'withheld', responseText: 'First draft' });
  expect(m2.status).toBe('ignored');
  expect(m2.lateRegeneratedAt).toBeUndefined();
});

it.each<[string, string | undefined, Partial<Omit<InboundEvent, 'eventKey'>>]>([
  ['a postback', 'Book now', { eventType: 'postback', postbackData: 'intent=book' }],
  ['a photo', undefined, { attachments: [{ type: 'image', mediaId: 'photo-1' }] }],
  ['a sticker', undefined, { attachments: [{ type: 'sticker', mediaId: 'sticker-1' }] }],
  ['a yes', 'yes', {}],
])('sends the draft when %s lands mid-generation, and a text after it keeps its own turn', async (_kind, text, extra) => {
  generating('First draft', async ctx => {
    await lands(ctx, 'x2', text, extra);
    await lands(ctx, 't3', 'Is Villa A free?');
  });
  await say('m1', 'Hi');
  await drain();
  const [m1, x2, t3] = await keys('m1', 'x2', 't3');
  expect(answers()[0]).toBe('First draft');
  expect(m1).toMatchObject({ status: 'replied', responseText: 'First draft' });
  expect(x2.status).not.toBe('coalesced');
  expect(t3.status).toBe('replied');
  expect(t3.lateRegeneratedAt).toBeUndefined();
  expect(turnEvents()[0]).toBe(m1._id);
  expect(turnEvents()).toContain(t3._id);
});

it('retries the new owner after a failed regeneration without a second admission or regeneration', async () => {
  await say('m1', 'Hi');
  const { sessionId } = await byKey('m1');
  // One reply left in the budget: a second admission on the retry would refuse the turn.
  for (let spent = 0; spent < 19; spent++) await t.run(ctx => consumeChatAdmission(ctx, sessionId!));
  generating('First draft', ctx => lands(ctx, 'm2', 'Is Villa A free?'));
  vi.mocked(runTurnHandler).mockRejectedValueOnce(new Error('model timeout'));
  await drain(20_000);
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id, m2._id]);
  expect(m1.status).toBe('coalesced');
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1, attempts: 2 });
  expect(answers()).toEqual(['One answer for everything']);
});

it('keeps one holding reply across the regeneration', async () => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(runTurnHandler).mockImplementationOnce(async () => {
    await held;
    return { response: 'First draft', model: 'fixture' } satisfies ConciergeReply;
  });
  await say('m1', 'มีห้องว่างไหมคะ');
  const m1 = await byKey('m1');
  vi.setSystemTime(m1.nextAttemptAt!);
  const turn = t.action(internal.messaging.worker.run, { eventId: m1._id });
  const advance = (ms: number) => t.action(async () => { await vi.advanceTimersByTimeAsync(ms); });
  while (!vi.mocked(runTurnHandler).mock.calls.length) await advance(1);
  await advance(HOLDING_REPLY_DELAY_MS);
  expect(answers()).toHaveLength(1); // the holding reply
  await say('m2', 'สำหรับ 2 คน');
  release();
  await turn;
  const [after1, m2] = await keys('m1', 'm2');
  expect(after1.status).toBe('coalesced');
  expect(m2).toMatchObject({ status: 'replied', holdingReplyReservedAt: after1.holdingReplyReservedAt });
  expect(answers()).toHaveLength(2);
  expect(answers()[1]).toBe('One answer for everything');
});

it('recovers a turn whose worker died after the hand-over: the watchdog waits, the lease run answers', async () => {
  generating('First draft', ctx => lands(ctx, 'm2', 'Is Villa A free?'));
  // The regenerating worker dies: its claim is gone and nothing records a failure.
  generating('Lost', (_ctx, claim) => t.run(db => db.db.patch(claim.eventId, { claimToken: 'dead-worker' })));
  await say('m1', 'Hi');
  await drain(75_000);
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id, m2._id]);
  expect(m2).toMatchObject({ status: 'replied', attempts: 2, coalescedCount: 1 });
  expect(answers()).toEqual(['One answer for everything']);
  const chat = await session('m2');
  expect(chat?.aiPaused).not.toBe(true);
  expect(chat?.inboxState).not.toBe('needs_staff');
});

it('answers after a slow regeneration and one retry, past the 60 s answer watchdog', async () => {
  generating('First draft', async ctx => {
    await lands(ctx, 'm2', 'Is Villa A free?');
    await elapse(5_000);
  });
  // Slow: the watchdog of m2 (60 s after it arrived) fires while this still runs, then it fails once.
  vi.mocked(runTurnHandler).mockImplementationOnce(async () => {
    await elapse(56_000);
    throw new Error('model timeout');
  });
  await say('m1', 'Hi');
  await drain(20_000);
  const m2 = await byKey('m2');
  expect(m2).toMatchObject({ status: 'replied', attempts: 2 });
  // One holding reply covered the long wait; the answer follows it.
  expect(answers()).toHaveLength(2);
  expect(answers()[1]).toBe('One answer for everything');
  expect((await session('m2'))?.aiPaused).not.toBe(true);
});

it('still hands a stuck social turn to staff once its retries end or five minutes pass', async () => {
  vi.mocked(runTurnHandler).mockRejectedValue(new Error('model down'));
  await say('m1', 'Hi');
  await drain(120_000);
  // Every retry failed: reconciliation, not the watchdog, hands the chat to staff.
  expect(await byKey('m1')).toMatchObject({ status: 'reconciliation', attempts: 4 });
  expect(await session('m1')).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'send_failed', aiPaused: true });

  t = await createChatHarness(convexTest);
  await say('s1', 'Hello?');
  const s1 = await byKey('s1');
  vi.setSystemTime(s1.nextAttemptAt!);
  expect(await t.mutation(internal.messaging.worker.claim, { eventId: s1._id, token: 'stuck' })).toMatchObject({ status: 'processing' });
  const expire = () => t.mutation(internal.messaging.inboxLifecycle.expireAnswer, { sessionId: s1.sessionId!, messageId: s1.userMessageId! });
  await expire();
  expect((await session('s1'))?.inboxReason).toBe('answering');
  vi.setSystemTime(s1.arrivedAt! + 4 * 60_000);
  await expire();
  expect((await session('s1'))?.inboxReason).toBe('answering');
  vi.setSystemTime(s1.arrivedAt! + 5 * 60_000 + 1);
  await expire();
  expect(await session('s1')).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'send_failed' });
});

it('waits for a retry due soon, but hands the chat to staff at once when the next retry is minutes away', async () => {
  await say('s1', 'Hello?');
  const s1 = await byKey('s1');
  vi.setSystemTime(s1.nextAttemptAt!);
  await t.mutation(internal.messaging.worker.claim, { eventId: s1._id, token: 'turn' });
  const retryIn = (ms: number) => t.run(ctx => ctx.db.patch(s1._id, { status: 'received', claimToken: undefined, leaseExpiresAt: undefined, nextAttemptAt: Date.now() + ms }));
  const expire = () => t.mutation(internal.messaging.inboxLifecycle.expireAnswer, { sessionId: s1.sessionId!, messageId: s1.userMessageId! });
  await retryIn(30_000);
  await expire();
  expect((await session('s1'))?.inboxReason).toBe('answering');
  // A provider asked to wait about five minutes (retryAfterMs): the guest should not wait that long silently.
  await retryIn(300_000);
  await expire();
  expect(await session('s1')).toMatchObject({ inboxState: 'needs_staff', inboxReason: 'send_failed' });
});

it("keeps the previous turn's unknown-question row when the discarded draft only repeated its question", async () => {
  const actual = await vi.importActual<typeof import('../concierge/model')>('../concierge/model');
  vi.mocked(runTurnHandler).mockImplementation(actual.runTurnHandler);
  // P runs without hand-overs; A arrives while it runs, asking the same question P records.
  vi.stubEnv('LATE_REGENERATE', 'off');
  vi.mocked(runTurnHandler).mockImplementationOnce(async (ctx, claim) => {
    await lands(ctx, 'a', 'Do you allow pets?');
    const reply = await actual.runTurnHandler(ctx, claim);
    vi.stubEnv('LATE_REGENERATE', 'on');
    return reply;
  });
  // B lands while A's draft repeats the question (its record is P's row); B then takes A's turn over.
  vi.mocked(runTurnHandler).mockImplementationOnce(async (ctx, claim) => {
    await lands(ctx, 'b', 'A small dog');
    return await actual.runTurnHandler(ctx, claim);
  });
  await say('p', 'Do you allow pets?');
  await drain();
  const [p, a, b] = await keys('p', 'a', 'b');
  expect(turnEvents()).toEqual([p._id, a._id, b._id]);
  expect(b).toMatchObject({ status: 'replied', coalescedCount: 1 });
  const questions = (await t.run(ctx => ctx.db.query('chatUnknownQuestions').collect())).map(row => row.userQuestion);
  expect(questions.sort()).toEqual(['Do you allow pets?', 'Do you allow pets?\nA small dog']);
});

it('keeps the draft on LINE when the late line is too old for its reply token to outlast a regeneration', async () => {
  channel = 'line';
  generating('First draft', async ctx => {
    await lands(ctx, 'm2', 'Is Villa A free?');
    await elapse(15_001);
  });
  await say('m1', 'Hi');
  await drain(30_000);
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(answers()).toEqual(['First draft', 'One answer for everything']);
  expect(m2.lateRegeneratedAt).toBeUndefined();
});

it("ignores the late line's own run when it fires during the first generation", async () => {
  generating('First draft', async ctx => {
    await lands(ctx, 'm2', 'Is Villa A free?');
    await elapse(QUIET + 500); // m2's own run comes due and defers to the running turn
  });
  await say('m1', 'Hi');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(m2).toMatchObject({ status: 'replied', attempts: 1, coalescedCount: 1 });
  expect(answers()).toEqual(['One answer for everything']);
});

it('re-arms the holding reply for the regeneration when the guest was sent none', async () => {
  generating('First draft', async (_ctx, claim) => {
    await lands(_ctx, 'm2', 'Is Villa A free?');
    // Reserved for the first draft but never sent (the hand-over stopped it before the request).
    await t.run(db => db.db.patch(claim.eventId, { holdingReplyReservedAt: Date.now() }));
  });
  vi.mocked(runTurnHandler).mockImplementationOnce(async () => {
    await elapse(HOLDING_REPLY_DELAY_MS + 100);
    return { response: 'One answer for everything', model: 'fixture' };
  });
  await say('m1', 'Hi');
  await drain();
  expect(answers()).toHaveLength(2);
  expect(answers()[1]).toBe('One answer for everything');
  expect(await byKey('m2')).toMatchObject({ status: 'replied' });
});

it('shows typing again for the regeneration, on the line that now owns the turn', async () => {
  channel = 'whatsapp';
  generating('First draft', ctx => lands(ctx, 'message:wamid.m2', 'Is Villa A free?'));
  await say('message:wamid.m1', 'Hi');
  await drain();
  expect(sends.filter(send => send.typing).map(send => send.messageId)).toContain('wamid.m2');
  expect(answers()).toEqual(['One answer for everything']);
});
