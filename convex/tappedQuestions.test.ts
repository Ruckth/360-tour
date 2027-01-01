// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { guestSession, createHarness, aiAnswersChatApps } from './testing/harness';

let t: ReturnType<typeof createHarness>;
let aiCalls: number;
let sends: Array<Record<string, unknown>>;
let log: ReturnType<typeof vi.spyOn>;

// The first test also loads every Convex module.
vi.setConfig({ testTimeout: 20_000 });
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T06:00:00Z'));
  vi.stubEnv('AI_API_KEY', 'fixture-key');
  vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
  vi.stubEnv('SITE_URL', 'https://resort.example');
  vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'fixture-token');
  aiCalls = 0;
  sends = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).startsWith('https://ai.example.test')) {
      aiCalls++;
      return new Response(JSON.stringify({ choices: [{ message: { content: 'From the concierge. [[ANSWERED]]' } }] }));
    }
    if (String(url).includes('/message/')) sends.push(JSON.parse(String(init?.body)));
    return new Response('{}');
  }));
  log = vi.spyOn(console, 'info').mockImplementation(() => {});
  t = createHarness(convexTest);
  await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'demo-resort' });
  await aiAnswersChatApps(t);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const settle = async () => { for (let step = 0; step < 20; step++) { vi.advanceTimersByTime(100); await t.finishInProgressScheduledFunctions(); } };
async function web(content: string, extra: Record<string, unknown> = {}) {
  const session = await guestSession(t);
  await t.mutation(api.messaging.chat.sendMessage, { ...session, clientMessageId: 'client-message-000001', content, locale: 'en', ...extra });
  await settle();
  const messages = await t.query(api.messaging.chat.getMessages, session);
  const event = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(row => row.sessionId === session.sessionId)!;
  return { reply: messages.find(row => row.role === 'assistant')?.content, event };
}
const timing = () => log.mock.calls.map(([line]: unknown[]) => String(line)).filter((line: string) => line.includes('"event":"reply_timing"')).map((line: string) => JSON.parse(line) as Record<string, unknown>);

it('answers a tapped question from the villa records, with no AI call', async () => {
  const { reply, event } = await web('How many guests can each villa sleep?', { suggestion: 'guests' });
  expect(aiCalls).toBe(0);
  const villas = await t.query(api.catalog.properties.list, {});
  for (const villa of villas) expect(reply).toContain(`${villa.name}: up to ${villa.maxGuests} guests`);
  expect(event).toMatchObject({ status: 'replied', suggestion: 'guests', responseModel: 'quick_answer', responseOutcome: 'answered' });
});

it('gives the same words to the concierge when they were typed', async () => {
  const { reply, event } = await web('How many guests can each villa sleep?');
  expect(aiCalls).toBe(1);
  expect(reply).toBe('From the concierge.');
  expect(event.suggestion).toBeUndefined();
});

it('answers the massage, times and directions chips from records, with no AI call', async () => {
  const { reply } = await web('Massage menu and prices', { suggestion: 'spa' });
  expect(aiCalls).toBe(0);
  const { page } = await t.query(api.services.publicServices.list, { query: 'massage', paginationOpts: { numItems: 5, cursor: null } });
  expect(page.length).toBeGreaterThan(0);
  for (const service of page) expect(reply).toContain(`- ${service.name}: `);
  expect(reply).toContain('https://resort.example/services');
});

it('leaves a tapped question it cannot answer from records to the concierge', async () => {
  const { reply } = await web('How close is it to the beach and restaurants?', { suggestion: 'location' });
  expect(aiCalls).toBe(1);
  expect(reply).toBe('From the concierge.');
});

it('uses the same prices list_properties gives the concierge', async () => {
  const { reply } = await web('What will my stay cost?', { suggestion: 'totalPrice' });
  const { listProperties } = await import('./concierge/tools/property');
  const listed = JSON.parse(await listProperties(await t.query(api.catalog.properties.list, {}))) as { properties: Array<{ name: string; directPrice?: number }> };
  expect(listed.properties.length).toBeGreaterThan(0);
  for (const row of listed.properties) if (row.directPrice !== undefined) expect(reply).toContain(`${row.name}: ฿${row.directPrice.toLocaleString('en-US')}`);
});

it('answers the LINE menu at once in the guest language, with the villa cards', async () => {
  await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: 'tap-1', recipient: 'U-guest', eventType: 'postback', messageText: 'ดูราคา', postbackData: 'intent=pricing&locale=th', eventTimestamp: Date.now(), replyToken: 'token' }] });
  await settle();
  expect(aiCalls).toBe(0);
  expect(JSON.stringify(sends)).toContain('ราคาจองตรงต่อคืน');
  expect(JSON.stringify(sends)).toContain('/rooms/');
});

it('still hands "Contact host" in the LINE menu to staff', async () => {
  await t.mutation(internal.messaging.ingress.accept, { channel: 'line', events: [{ eventKey: 'tap-2', recipient: 'U-guest', eventType: 'postback', messageText: 'Contact host', postbackData: 'intent=contact&locale=en', eventTimestamp: Date.now(), replyToken: 'token' }] });
  await settle();
  const event = (await t.run(ctx => ctx.db.query('channelEvents').collect())).find(row => row.eventKey === 'tap-2');
  expect(event?.responseModel).toBe('resort_callback');
});

it('logs how long the guest waited, without their words', async () => {
  await web('My number is 0812345678, how many guests fit?', { suggestion: 'guests' });
  const [line, ...rest] = timing();
  expect(rest).toEqual([]);
  expect(line).toMatchObject({ channel: 'web', model: 'quick_answer', outcome: 'answered', attempts: 1, coalesced: 0 });
  for (const key of ['waitMs', 'generateMs', 'deliverMs', 'totalMs']) expect(line[key]).toBeGreaterThanOrEqual(0);
  expect(line.totalMs).toBe(Number(line.waitMs) + Number(line.generateMs) + Number(line.deliverMs));
  expect(JSON.stringify(line)).not.toMatch(/0812345678|guests fit/);
});
