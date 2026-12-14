// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { ActionCtx } from '../_generated/server';
import { runTurnHandler, type ConciergeReply } from '../concierge/model';
import { createHarness } from '../testing/harness';
import type { InboundEvent } from './channels/adapter';
import { consumeChatAdmission } from './chatAdmission';
import { HOLDING_REPLY_DELAY_MS } from './worker';

vi.mock('../concierge/model', async importOriginal => ({
  ...await importOriginal<typeof import('../concierge/model')>(),
  runTurnHandler: vi.fn(),
}));

type Channel = 'facebook' | 'line';
type Claim = { eventId: Id<'channelEvents'>; claimToken: string };
const QUIET = 2_500;
const RECIPIENT: Record<Channel, string> = { facebook: 'PSID-guest', line: 'U-guest' };
let t: ReturnType<typeof createHarness>;
let channel: Channel;
let sends: Array<{ text?: string; typing: boolean }>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
  vi.stubEnv('QUIET_MS', String(QUIET));
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture-token');
  vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'fixture-token');
  vi.mocked(runTurnHandler).mockResolvedValue({ response: 'One answer for everything', model: 'fixture' });
  channel = 'facebook';
  sends = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    sends.push({ text: body.message?.text ?? body.messages?.[0]?.text, typing: body.sender_action === 'typing_on' || String(url).endsWith('/loading/start') });
    return new Response(body.message ? JSON.stringify({ message_id: `mid.${sends.length}` }) : '{}');
  }));
  t = createHarness(convexTest);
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
  // With no AI key the turn records its question: the regenerated one holds both lines.
  const questions = (await t.run(ctx => ctx.db.query('chatUnknownQuestions').collect())).map(row => row.userQuestion);
  expect(questions).toContain('สวัสดีค่ะ มีสระว่ายน้ำไหม\n20-22/12');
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

it.each(['0', 'off', 'OFF'])('keeps the old behaviour with LATE_REGENERATE=%s', async value => {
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
