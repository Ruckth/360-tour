// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { createHarness, createChatHarness } from '../testing/harness';
import type { InboundEvent } from './channels/adapter';
import { takeDraftBudget } from './chatAdmission';

// The real turn runs here; only the AI provider and the channel are stand-ins. `during` runs while the AI is writing.
type AiReply = { content?: string; tool?: string; args?: Record<string, unknown>; status?: number; during?: () => Promise<unknown> };
const QUIET = 2_000;
// The first test also loads every Convex module.
vi.setConfig({ testTimeout: 20_000 });
/** Real time, for work that is not on the fake clock. */
const realTimeout = setTimeout;
const breathe = () => new Promise(resolve => realTimeout(resolve, 5));
let t: ReturnType<typeof createHarness>;
let replies: AiReply[];
let asked: Array<{ at: number; lastLine: string }>;
let sends: Array<{ at: number; text: string }>;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
  vi.stubEnv('QUIET_MS', String(QUIET));
  vi.stubEnv('FACEBOOK_ACCESS_TOKEN', 'fixture-token');
  vi.stubEnv('AI_API_KEY', 'fixture-key');
  vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
  replies = [];
  asked = [];
  sends = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (!String(url).startsWith('https://ai.example.test')) {
      if (body.message?.text) sends.push({ at: Date.now(), text: body.message.text });
      return new Response(body.message ? JSON.stringify({ message_id: `mid.${sends.length}` }) : '{}');
    }
    const lines = (body.messages as Array<{ role: string; content: string }>).filter(row => row.role === 'user');
    asked.push({ at: Date.now(), lastLine: lines[lines.length - 1].content });
    const reply = replies.shift() ?? { content: 'The answer' };
    await reply.during?.();
    if (reply.status) return new Response('{}', { status: reply.status });
    return new Response(JSON.stringify({ choices: [{ message: reply.tool
      ? { content: null, tool_calls: [{ id: `call-${asked.length}`, type: 'function', function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } }] }
      : { content: `${reply.content} [[ANSWERED]]` } }] }));
  }));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  t = await createChatHarness(convexTest);
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const say = (key: string, text: string, extra: Partial<InboundEvent> = {}) => t.mutation(internal.messaging.ingress.accept, { channel: 'facebook',
  events: [{ eventKey: key, recipient: 'PSID-guest', eventType: 'message' as const, messageText: text, eventTimestamp: Date.now(), ...extra }] });
async function wait(ms: number) {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
}
async function drain(ms = 6_000) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) await wait(100);
}
const byKey = async (key: string) => (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(row => row.eventKey === key)!;
const patchSession = async (key: string, patch: Record<string, unknown>) => {
  const { sessionId } = await byKey(key);
  await t.run(ctx => ctx.db.patch(sessionId as Id<'conversations'>, patch));
};

it('sends the reply written during the quiet window as soon as the window closes, for one AI call', async () => {
  const start = Date.now();
  replies = [{ content: 'Yes, every villa has fast wifi.' }];
  await say('m1', 'Do the villas have wifi?');
  await wait(0);
  expect(asked).toEqual([{ at: start, lastLine: 'Do the villas have wifi?' }]);
  expect((await byKey('m1')).draft).toMatchObject({ state: 'ready', lines: 0, startedAt: start });
  await wait(QUIET - 100);
  expect(sends).toEqual([]);
  await drain();
  expect(asked).toHaveLength(1);
  expect(sends.map(send => send.text)).toEqual(['Yes, every villa has fast wifi.']);
  expect(sends[0].at - start).toBeLessThanOrEqual(QUIET + 100);
  const event = await byKey('m1');
  expect(event).toMatchObject({ status: 'replied', responseOutcome: 'answered', attempts: 1 });
  expect(event.draft).toBeUndefined();
});

it('waits for a draft that is still being written instead of asking again', async () => {
  const start = Date.now();
  replies = [{ content: 'Yes, there is a pool.', during: () => new Promise(resolve => setTimeout(resolve, 3_000)) }];
  await say('m1', 'Is there a pool at the villas?');
  vi.advanceTimersByTime(0);
  while (!asked.length) await breathe();
  while (!sends.length && Date.now() - start < 9_000) {
    await vi.advanceTimersByTimeAsync(50);
    await breathe();
  }
  expect(asked).toHaveLength(1);
  expect(sends.map(send => send.text)).toEqual(['Yes, there is a pool.']);
  expect(sends[0].at - start).toBeGreaterThanOrEqual(3_000);
  expect(sends[0].at - start).toBeLessThan(3_500);
});

it('drops the draft for a new line and drafts again for the whole burst', async () => {
  replies = [{ content: 'Hello!' }, { content: 'Hello! Yes, parking is free.' }];
  await say('m1', 'Hi there, a question');
  await wait(1_000);
  await say('m2', 'Is parking free?');
  await wait(0);
  expect((await byKey('m2')).draft).toMatchObject({ state: 'ready', lines: 1 });
  await drain();
  expect(asked.map(call => call.lastLine)).toEqual(['Hi there, a question', 'Is parking free?']);
  expect(sends.map(send => send.text)).toEqual(['Hello! Yes, parking is free.']);
  const [first, second] = [await byKey('m1'), await byKey('m2')];
  expect(first.status).toBe('coalesced');
  expect(first.draft).toBeUndefined();
  expect(second).toMatchObject({ status: 'replied', coalescedCount: 1 });
});

it('never writes from a draft: anything but a look-up is left to the real turn', async () => {
  replies = [{ tool: 'request_service_details', args: {} }, { content: 'Which day suits you?' }];
  await say('m1', 'I would like a massage please');
  await wait(0);
  const event = await byKey('m1');
  expect(event.draft).toMatchObject({ state: 'dropped' });
  expect(event.toolResults ?? []).toEqual([]);
  await drain();
  expect(asked).toHaveLength(2);
  expect(sends.map(send => send.text)).toEqual(['Which day suits you?']);
});

it('answers the normal way when the draft failed', async () => {
  replies = [{ status: 400 }, { content: 'Check-in is flexible.' }];
  await say('m1', 'Tell me about arriving late at night');
  await wait(0);
  expect((await byKey('m1')).draft).toMatchObject({ state: 'dropped' });
  await drain();
  expect(sends.map(send => send.text)).toEqual(['Check-in is flexible.']);
});

it('records a question for staff once, from the turn and not from the draft', async () => {
  replies = [{ content: '[[UNKNOWN]]' }];
  await say('m1', 'Can I land a helicopter on the roof?');
  await wait(0);
  const questions = () => t.run(ctx => ctx.db.query('chatUnknownQuestions').collect());
  expect((await byKey('m1')).draft).toMatchObject({ state: 'ready' });
  expect(await questions()).toEqual([]);
  await drain();
  expect(asked).toHaveLength(1);
  expect(await questions()).toHaveLength(1);
  expect(sends).toHaveLength(1);
});

it('sends nothing when staff take the chat over after the draft', async () => {
  await say('m1', 'Do the villas have wifi?');
  await wait(0);
  await patchSession('m1', { aiPaused: true });
  await drain();
  expect(sends).toEqual([]);
  const event = await byKey('m1');
  expect(event.status).toBe('ignored');
  expect(event.draft).toBeUndefined();
});

it('ignores a draft older than 30 seconds, whose facts may have changed', async () => {
  replies = [{ content: 'Old answer' }, { content: 'Fresh answer' }];
  await say('m1', 'Do the villas have wifi?');
  await wait(0);
  const { _id, draft } = await byKey('m1');
  await t.run(ctx => ctx.db.patch(_id, { draft: { ...draft!, startedAt: draft!.startedAt - 30_000 } }));
  await drain();
  expect(sends.map(send => send.text)).toEqual(['Fresh answer']);
});

it('drafts nothing while the guest owes a yes', async () => {
  await say('m1', 'Hello');
  await drain();
  await patchSession('m1', { pendingBookingQuote: { propertySlug: 'villa-a', checkIn: '2026-12-20', checkOut: '2026-12-22', guests: 2,
    guestName: 'Guest', guestPhone: '66912345678', nights: 2, total: 100_00, currency: 'THB', createdAt: Date.now() } });
  asked = [];
  await say('m2', 'Is breakfast included?');
  await wait(100);
  expect((await byKey('m2')).draft).toBeUndefined();
  await drain();
  expect(asked).toHaveLength(1);
});

it.each(['0', 'off', 'false'])('drafts nothing with EARLY_DRAFT=%s', async value => {
  vi.stubEnv('EARLY_DRAFT', value);
  await say('m1', 'Do the villas have wifi?');
  await wait(1_900);
  expect(asked).toEqual([]);
  await drain();
  expect(asked).toHaveLength(1);
  expect(sends).toHaveLength(1);
});

it('stops drafting, but keeps answering, once the draft allowance is used up', async () => {
  await say('m1', 'Hello');
  await wait(0);
  const { sessionId } = await byKey('m1');
  await t.run(async ctx => { while (await takeDraftBudget(ctx, sessionId!)); });
  await drain();
  asked = [];
  sends = [];
  await say('m2', 'Do the villas have wifi?');
  await wait(100);
  expect(asked).toEqual([]);
  await drain();
  expect(asked).toHaveLength(1);
  expect(sends).toHaveLength(1);
});
