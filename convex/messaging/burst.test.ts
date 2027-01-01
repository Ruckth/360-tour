// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { runTurnHandler } from '../concierge/model';
import { createHarness, createChatHarness } from '../testing/harness';
import type { InboundEvent } from './channels/adapter';
import { consumeChatAdmission } from './chatAdmission';

vi.mock('../concierge/model', async importOriginal => ({
  ...await importOriginal<typeof import('../concierge/model')>(),
  runTurnHandler: vi.fn(),
}));

type Channel = 'facebook' | 'line' | 'whatsapp';
const QUIET = 2_500;
const RECIPIENT: Record<Channel, string> = { facebook: 'PSID-guest', line: 'U-guest', whatsapp: '66912345678' };
let t: ReturnType<typeof createHarness>;
let channel: Channel;
let sends: Array<{ text?: string; typing: boolean; at: number }>;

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
    sends.push({
      text: body.message?.text ?? body.text?.body ?? body.messages?.[0]?.text,
      typing: body.sender_action === 'typing_on' || String(url).endsWith('/loading/start') || !!body.typing_indicator,
      at: Date.now(),
    });
    // Messenger answers each send with its message id (B records them in providerMessages).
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

/** WhatsApp typing needs a wamid key, as its webhook gives one. */
const keyFor = (key: string) => channel === 'whatsapp' ? `message:${key}` : key;
async function say(key: string, messageText: string | undefined, extra: Partial<Omit<InboundEvent, 'eventKey'>> = {}) {
  return await t.mutation(internal.messaging.ingress.accept, { channel, events: [{
    eventKey: keyFor(key), recipient: RECIPIENT[channel], eventType: 'message', ...(messageText ? { messageText } : {}), eventTimestamp: Date.now(),
    replyToken: `reply-${key}`, ...extra,
  }] });
}
/** Moves the fake clock and lets every scheduled function that came due finish. */
async function wait(ms: number) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}
/** Steps the clock so each scheduled run executes at its own time (runAllTimers would jump past the answer timers). */
async function drain(ms = 10_000) {
  for (let elapsed = 0; elapsed < ms; elapsed += 250) await wait(250);
}
const events = () => t.run(ctx => ctx.db.query('channelEvents').collect());
const byKey = async (key: string) => (await events()).find(row => row.eventKey === keyFor(key))!;
const keys = (...names: string[]) => Promise.all(names.map(byKey));
const turnEvents = () => vi.mocked(runTurnHandler).mock.calls.map(([, claim]) => claim.eventId);
const answers = () => sends.filter(send => send.text).map(send => send.text);
const claim = (eventId: Id<'channelEvents'>, token: string) => t.mutation(internal.messaging.worker.claim, { eventId, token });
const patchSession = async (key: string, patch: Record<string, unknown>) => {
  const { sessionId } = await byKey(key);
  await t.run(ctx => ctx.db.patch(sessionId!, patch));
};

it.each(['facebook', 'line', 'whatsapp'] as const)('answers three quick %s lines in one turn, with typing shown once at once', async name => {
  channel = name;
  const started = Date.now();
  await say('m1', 'Hi');
  await wait(0);
  // The guest sees typing straight away; no turn starts inside the window.
  expect(sends.filter(send => send.typing).map(send => send.at)).toEqual([started]);
  expect(runTurnHandler).not.toHaveBeenCalled();
  await wait(1_000);
  await say('m2', 'Is Villa A free next weekend?');
  expect(await say('m2', 'Is Villa A free next weekend?')).toEqual({ accepted: 0 }); // webhook retry
  await wait(1_000);
  await say('m3', 'And does it have a pool?');
  await drain();

  const [m1, m2, m3] = await keys('m1', 'm2', 'm3');
  expect(turnEvents()).toEqual([m3._id]);
  expect(answers()).toEqual(['One answer for everything']);
  // Later lines of the waiting burst show no typing of their own; the claimed turn shows it again.
  expect(sends.filter(send => send.typing && send.at < started + 4_000)).toHaveLength(1);
  expect([m1.status, m2.status]).toEqual(['coalesced', 'coalesced']);
  expect(m3).toMatchObject({ status: 'replied', coalescedCount: 2, attempts: 1 });
  // One admission token for the whole burst.
  expect([m1.admittedAt, m2.admittedAt]).toEqual([undefined, undefined]);
  expect(m3.admittedAt).toBeDefined();
  // The turn's history holds every line of the burst; the one answer follows them.
  const history = await t.query(internal.messaging.chat.getRecentMessages, { sessionId: m3.sessionId!, limit: 10, throughMessageId: m3.userMessageId });
  expect(history.map(row => row.content)).toEqual(['Hi', 'Is Villa A free next weekend?', 'And does it have a pool?', 'One answer for everything']);
  // The answer timers of all three lines have run without flagging the chat for staff.
  await drain(61_000);
  const session = await t.run(ctx => ctx.db.get(m3.sessionId!));
  expect(session?.inboxState).not.toBe('needs_staff');
  expect(session?.inboxSendError).toBeUndefined();
});

it('answers lines spaced beyond the window in separate turns', async () => {
  await say('m1', 'Hi');
  await wait(QUIET + 500);
  await say('m2', 'Is Villa A free?');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect(answers()).toHaveLength(2);
  expect([m1.status, m2.status]).toEqual(['replied', 'replied']);
  expect(m2.coalescedCount).toBeUndefined();
});

it('keeps the old immediate scheduling with QUIET_MS=0', async () => {
  vi.stubEnv('QUIET_MS', '0');
  await say('m1', 'Hi');
  await say('m2', 'Is Villa A free?');
  const [m1, m2] = await keys('m1', 'm2');
  expect([m1.nextAttemptAt, m2.nextAttemptAt]).toEqual([m1.arrivedAt, m2.arrivedAt]);
  const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(scheduled.filter(job => job.name.includes('worker')).map(job => job.scheduledTime)).toEqual([Date.now(), Date.now()]);
  expect(scheduled.some(job => job.name.includes('burst'))).toBe(false);
  await drain();
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect((await events()).map(row => row.status)).toEqual(['replied', 'replied']);
});

it('treats an invalid QUIET_MS as off and caps a long one at 10 s', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.stubEnv('QUIET_MS', 'soon');
  await say('m1', 'Hi');
  const m1 = await byKey('m1');
  expect(m1.nextAttemptAt).toBe(m1.arrivedAt);
  expect(warn).toHaveBeenCalled();
  vi.stubEnv('QUIET_MS', '60000');
  await say('m2', 'Hello?');
  const m2 = await byKey('m2');
  expect(m2.nextAttemptAt! - m2.arrivedAt!).toBe(10_000);
  warn.mockRestore();
});

it('never folds a postback, and keeps lines on either side of it in order', async () => {
  await say('t1', 'Hi');
  await say('t2', 'Which villa is best?');
  await say('p3', 'Book now', { eventType: 'postback', postbackData: 'intent=book' });
  await say('t4', 'For two people');
  await drain();
  const [t1, t2, p3, t4] = await keys('t1', 't2', 'p3', 't4');
  expect(turnEvents()).toEqual([t2._id, p3._id, t4._id]);
  expect(t1.status).toBe('coalesced');
  expect(t2).toMatchObject({ status: 'replied', coalescedCount: 1 });
  expect(p3.coalescedCount).toBeUndefined();
  expect(t4.coalescedCount).toBeUndefined();
  expect([p3.status, t4.status]).toEqual(['replied', 'replied']);
});

it('never folds across a yes, nor while the guest owes one', async () => {
  await say('m1', 'Hi');
  await say('m2', 'yes');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  // A proposal waits for the guest's yes: "make it 3 nights" + "please" must not merge into one confirmable turn.
  await patchSession('m1', { pendingBookingQuote: { propertySlug: 'villa-a', checkIn: '2026-12-20', checkOut: '2026-12-22', guests: 2,
    guestName: 'Guest', guestPhone: '66912345678', nights: 2, total: 100_00, currency: 'THB', createdAt: Date.now() } });
  await say('m3', 'make it 3 nights');
  await say('m4', 'please');
  await drain();
  const [m3, m4] = await keys('m3', 'm4');
  expect(turnEvents().slice(2)).toEqual([m3._id, m4._id]);
  expect((await events()).some(row => row.status === 'coalesced')).toBe(false);
});

it('keeps the line whose callback staff accepted as its own turn', async () => {
  await say('m1', 'Please call me back');
  const m1 = await byKey('m1');
  await patchSession('m1', { handoffAcceptedMessageId: m1.userMessageId });
  await say('m2', 'My number is 0812345678');
  await drain();
  const m2 = await byKey('m2');
  expect(turnEvents()).toEqual([m1._id, m2._id]);
  expect((await byKey('m1')).status).toBe('replied');
});

it('lets the newest line claim when the older run starts after it arrived', async () => {
  await say('m1', 'Hi');
  vi.setSystemTime(Date.now() + QUIET + 500); // the older run is late
  await say('m2', 'Is Villa A free?');
  const [m1, m2] = await keys('m1', 'm2');
  // The older run defers; the newest waits out its own window.
  expect(await claim(m1._id, 'old')).toBeNull();
  expect(await claim(m2._id, 'new')).toBeNull();
  expect((await byKey('m1')).status).toBe('received');
  vi.setSystemTime(Date.now() + QUIET);
  expect(await claim(m1._id, 'old')).toBeNull();
  expect(await claim(m2._id, 'new')).toMatchObject({ _id: m2._id, claimToken: 'new', coalescedCount: 1 });
  expect((await byKey('m1')).status).toBe('coalesced');
  // Duplicate runs of either line cannot start a second turn.
  expect(await claim(m1._id, 'again')).toBeNull();
  expect(await claim(m2._id, 'again')).toBeNull();
});

it('reschedules a newest line whose run wakes early instead of stranding the burst', async () => {
  await say('m1', 'Hi');
  await say('m2', 'Is Villa A free?');
  const m2 = await byKey('m2');
  const runsFor = async (eventId: Id<'channelEvents'>) => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
    .filter(job => job.name === 'messaging/worker:run' && job.args[0].eventId === eventId && job.state.kind === 'pending').map(job => job.scheduledTime);
  vi.setSystemTime(m2.nextAttemptAt! - 1_000);
  expect(await claim(m2._id, 'early')).toBeNull();
  expect(await runsFor(m2._id)).toEqual([m2.nextAttemptAt, m2.nextAttemptAt]);
  vi.setSystemTime(m2.nextAttemptAt! - 10);
  expect(await claim(m2._id, 'early')).toBeNull();
  expect(await runsFor(m2._id)).toContain(Date.now() + 50);
  vi.setSystemTime(m2.nextAttemptAt!);
  expect(await claim(m2._id, 'due')).toMatchObject({ claimToken: 'due', coalescedCount: 1 });
});

it('starts a new turn for a line that lands as the previous turn is claimed', async () => {
  await say('m1', 'Hi');
  vi.setSystemTime(Date.now() + QUIET);
  const m1 = await byKey('m1');
  expect(await claim(m1._id, 'first')).toMatchObject({ claimToken: 'first' });
  await say('m2', 'Is Villa A free?');
  const m2 = await byKey('m2');
  vi.setSystemTime(Date.now() + QUIET);
  expect(await claim(m2._id, 'second')).toBeNull();
  await t.mutation(internal.messaging.worker.prepareDispatch, { eventId: m1._id, claimToken: 'first', text: 'Hello', model: 'fixture' });
  await t.mutation(internal.messaging.worker.commitTurn, { eventId: m1._id, claimToken: 'first' });
  expect(await claim(m2._id, 'second')).toMatchObject({ claimToken: 'second' });
  expect((await byKey('m1')).status).toBe('replied');
  expect((await byKey('m2')).coalescedCount).toBeUndefined();
});

it('drops a whole burst together when staff take over, and a resume answers none of it', async () => {
  await say('m1', 'Hi');
  await say('m2', 'Is Villa A free?');
  await say('m3', 'Hello?');
  await patchSession('m1', { aiPaused: true });
  // Only the newest line's claim runs at the window's end; staff resume right after it.
  await wait(QUIET);
  expect((await events()).map(row => row.status)).toEqual(['ignored', 'ignored', 'ignored']);
  await patchSession('m1', { aiPaused: false });
  await drain();
  expect(runTurnHandler).not.toHaveBeenCalled();
  expect(answers()).toEqual([]);
});

it('shows no typing once staff own the chat or admission would refuse, and surfaces a refused burst', async () => {
  await say('m1', 'Hi');
  await patchSession('m1', { aiPaused: true });
  await wait(0);
  expect(sends).toEqual([]);

  t = await createChatHarness(convexTest);
  await say('m1', 'Hi');
  const { sessionId } = await byKey('m1');
  for (let spent = 0; spent < 20; spent++) await t.run(ctx => consumeChatAdmission(ctx, sessionId!));
  await wait(0);
  expect(sends).toEqual([]);
  await say('m2', 'Is Villa A free?');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(runTurnHandler).not.toHaveBeenCalled();
  expect(m1.status).toBe('coalesced');
  expect(m2).toMatchObject({ status: 'failed', coalescedCount: 1 });
  expect(m2.error).toContain('admission');
  expect((await t.run(ctx => ctx.db.get(sessionId!)))?.inboxState).toBe('needs_staff');
});

it('retries the newest line after a failed turn and still answers the whole burst', async () => {
  vi.mocked(runTurnHandler).mockRejectedValueOnce(new Error('model timeout'));
  await say('m1', 'Hi');
  await say('m2', 'Is Villa A free?');
  await drain(20_000);
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m2._id, m2._id]);
  expect(m1.status).toBe('coalesced');
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1, attempts: 2 });
  expect(answers()).toEqual(['One answer for everything']);
});

it('answers at most six lines per turn; the seventh gets the next turn', async () => {
  for (let line = 1; line <= 7; line++) {
    await say(`l${line}`, `Line ${line}`);
    await wait(200);
  }
  await drain();
  const lines = await keys('l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7');
  expect(turnEvents()).toEqual([lines[5]._id, lines[6]._id]);
  expect(lines.slice(0, 5).map(row => row.status)).toEqual(Array(5).fill('coalesced'));
  expect(lines[5]).toMatchObject({ status: 'replied', coalescedCount: 5 });
  expect(lines[6].coalescedCount).toBeUndefined();
});

it('answers a Thai burst in Thai through the real turn, even when its last line has no Thai', async () => {
  const actual = await vi.importActual<typeof import('../concierge/model')>('../concierge/model');
  vi.mocked(runTurnHandler).mockImplementation(actual.runTurnHandler);
  channel = 'line';
  await say('m1', 'สวัสดีค่ะ อยากจองวิลล่า');
  await say('m2', '20-22/12');
  await drain();
  const [m1, m2] = await keys('m1', 'm2');
  expect(turnEvents()).toEqual([m2._id]);
  expect(m1.status).toBe('coalesced');
  expect(m2).toMatchObject({ status: 'replied', coalescedCount: 1, locale: 'th' });
  expect(answers()).toHaveLength(1);
  expect(answers()[0]).toMatch(/[฀-๿]/u);
});

it('follows the newest line when it asks for another language', async () => {
  channel = 'line';
  await say('m1', 'สวัสดีค่ะ');
  await say('m2', 'Can you answer in English please?');
  await drain();
  expect(await byKey('m2')).toMatchObject({ status: 'replied', coalescedCount: 1, locale: 'en' });
});

it('does not strand a burst when QUIET_MS is switched off part-way', async () => {
  await say('m1', 'Hi');
  await wait(1_000);
  await say('m2', 'Is Villa A free?');
  await wait(1_000);
  await say('m3', 'Hello?');
  await wait(2_000); // m1 and m2 have deferred to m3
  expect(runTurnHandler).not.toHaveBeenCalled();
  vi.stubEnv('QUIET_MS', '0');
  await drain();
  const [m1, m2, m3] = await keys('m1', 'm2', 'm3');
  expect(turnEvents()).toEqual([m1._id, m2._id, m3._id]);
  expect([m1.status, m2.status, m3.status]).toEqual(['replied', 'replied', 'replied']);
});

const photo = { attachments: [{ type: 'image' as const, mediaId: 'photo-1' }] };
const sticker = { attachments: [{ type: 'sticker' as const, mediaId: 'sticker-1' }] };

it.each([
  ['a media-only line', photo],
  ['a sticker', sticker],
  ['a standby line', { standby: true }],
] as const)('ends a burst at %s, answering the texts on either side in order', async (_kind, extra) => {
  await say('t1', 'Hi');
  await say('x2', 'standby' in extra ? 'Handled by another app' : undefined, extra);
  await say('t3', 'Is Villa A free?');
  await drain();
  const [t1, x2, t3] = await keys('t1', 'x2', 't3');
  expect(turnEvents()).toEqual([t1._id, t3._id]);
  expect(x2.status).toBe('ignored');
  expect([t1.coalescedCount, t3.coalescedCount]).toEqual([undefined, undefined]);
  expect(answers()).toHaveLength(2);
});

it('keeps the chat with staff for a photo while the AI answers the texts around it', async () => {
  await say('t1', 'Hi');
  await say('x2', undefined, photo);
  await say('t3', 'Here is my slip');
  await drain();
  const [t1, t3] = await keys('t1', 't3');
  expect(turnEvents()).toEqual([t1._id, t3._id]);
  const session = await t.run(ctx => ctx.db.get(t1.sessionId!));
  expect(session?.staffAttentionMessageId).toBeDefined();
  expect(session?.inboxState).toBe('needs_staff');
});

it('folds a captioned photo as a text line', async () => {
  await say('t1', 'Hi');
  await say('t2', 'Is this villa free?', photo);
  await drain();
  const [t1, t2] = await keys('t1', 't2');
  expect(turnEvents()).toEqual([t2._id]);
  expect(t1.status).toBe('coalesced');
  expect(t2).toMatchObject({ status: 'replied', coalescedCount: 1 });
});

it('shows no typing for a line that gets no AI turn', async () => {
  await say('x1', undefined, photo);
  await say('x2', undefined, sticker);
  await wait(0);
  expect(sends).toEqual([]);
});

it('does not count a sticker acknowledgement as a burst line', async () => {
  await say('t1', 'Hi');
  await drain();
  // The burst turn runs for real; its unknown-question record shows which lines it answered.
  const actual = await vi.importActual<typeof import('../concierge/model')>('../concierge/model');
  vi.mocked(runTurnHandler).mockImplementation(actual.runTurnHandler);
  await say('s2', undefined, sticker); // an ongoing chat: kept as an acknowledgement
  await say('t3', 'Do you allow pets?');
  await say('t4', 'A small dog');
  await drain();
  const [s2, t4] = await keys('s2', 't4');
  expect((await t.run(ctx => ctx.db.get(s2.userMessageId!)))?.ack).toBe(true);
  expect(t4.coalescedCount).toBe(1);
  // The unknown-question record (no AI key) holds exactly the two burst lines, not the sticker.
  expect((await t.run(ctx => ctx.db.query('chatUnknownQuestions').collect())).map(row => row.userQuestion)).toContain('Do you allow pets?\nA small dog');
});

it('drops a burst when staff reply from a Meta app part-way through', async () => {
  await say('t1', 'Hi');
  await say('t2', 'Is Villa A free?');
  // Typed by a person (not an instant reply), so the echo pauses the AI.
  await patchSession('t1', { assignedAdminEmail: 'staff@example.test' });
  await say('e3', 'Hello, this is reception', { eventType: 'echo' });
  await drain();
  expect(runTurnHandler).not.toHaveBeenCalled();
  expect((await keys('t1', 't2')).map(row => row.status)).toEqual(['ignored', 'ignored']);
});

it("records the merged turn's reply in providerMessages", async () => {
  await say('t1', 'Hi');
  await say('t2', 'Is Villa A free?');
  await drain();
  const t2 = await byKey('t2');
  const rows = await t.run(ctx => ctx.db.query('providerMessages').collect());
  expect(rows).toEqual([expect.objectContaining({ channelEventId: t2._id, providerMessageId: t2.providerMessageIds![0], replyToMessageId: t2.userMessageId, status: 'sent' })]);
});
