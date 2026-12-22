// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { afterEach, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import { createHarness } from './testing/harness';
import { seedScenario } from './maintenance/scenarios';
import { AI_EVAL_EMAIL } from './maintenance/seeds/aiEvalData';
import { RETIRED_POLICY_FACTS } from './shared/retiredPolicyFacts';
import { searchApprovedFacts } from './concierge/businessFacts';
import { generateConciergeReply } from './concierge/model';
import schema from './schema';

vi.mock('./concierge/model', async importOriginal => ({
  ...await importOriginal<typeof import('./concierge/model')>(),
  generateConciergeReply: vi.fn(async () => ({ response: 'Fixture reply', model: 'fixture' })),
}));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });

it('removes all eight former internal registrations rather than forwarding them', async () => {
  const t = createHarness(convexTest);
  for (const path of ['seed:seedAll', 'aiEval:seed', 'aiEval:cancelTestBookings', 'aiEval:cleanup', 'chatEval:createSession', 'chatEval:writeMessage']) {
    await expect(t.mutation(makeFunctionReference<'mutation'>(path), {})).rejects.toThrow('Could not find module for:');
  }
  for (const path of ['chatEval:comparisonTurn', 'chatEval:messagingTurn']) {
    await expect(t.action(makeFunctionReference<'action'>(path), {})).rejects.toThrow('Could not find module for:');
  }
  expect(generateConciergeReply).not.toHaveBeenCalled();
});

it('keeps scenario fixture writes in the caller transaction and refuses even a non-property record', async () => {
  const t = createHarness(convexTest);
  await expect(t.run(async ctx => { await seedScenario(ctx, 'demo-resort'); throw new Error('caller rollback'); })).rejects.toThrow('caller rollback');
  const empty = await t.mutation(internal.maintenance.seed.seedAll, { scenario: 'empty' });
  expect(Object.keys(empty.counts).sort()).toEqual(Object.keys(schema.tables).sort());
  expect(empty.counts).toMatchObject({serviceCostSchedules:0,serviceFinanceMonths:0,serviceProfitViews:0,serviceProfitViewChunks:0});
  expect(empty.counts.directPaymentPanels).toBe(0);
  expect(Object.values(empty.counts).every(count => count === 0)).toBe(true);
  const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'line' });
  await expect(t.mutation(internal.maintenance.seed.seedAll, { scenario: 'empty' })).rejects.toThrow('conversations is not empty');
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ channel: 'line' });
  expect(await t.run(ctx => ctx.db.query('properties').collect())).toEqual([]);
});

it('requires cleanup confirmation and preserves unrelated fixture data through actual seed and cleanup helpers', async () => {
  const t = createHarness(convexTest);
  const demo = await t.mutation(internal.maintenance.seed.seedAll, {});
  expect(demo.scenario).toBe('demo-resort');
  const [paidId, unpaidId] = demo.bookings.map(stay => stay.bookingId);
  await t.run(async ctx => {
    await ctx.db.patch(paidId, { guestName: 'AI-EVAL paid guest' });
    await ctx.db.patch(unpaidId, { guestName: 'AI-EVAL unpaid guest' });
  });
  const paidBefore = await t.run(ctx => ctx.db.get(paidId));
  // Copies of the retired policy fixtures from earlier seeds go (W11: those facts come only from Settings);
  // a fact staff edited since is not the fixture and stays.
  const fixture = (title: string, body: string) => ({ title, body, searchText: `${title} ${body}`, source: 'AI-EVAL fixture', status: 'approved' as const, revision: 1, createdAt: 1, updatedAt: 1, createdByAdminEmail: AI_EVAL_EMAIL, updatedByAdminEmail: AI_EVAL_EMAIL });
  const [retired, edited] = await t.run(async ctx => [
    await ctx.db.insert('businessFacts', fixture(RETIRED_POLICY_FACTS[1].title, RETIRED_POLICY_FACTS[1].body)),
    await ctx.db.insert('businessFacts', fixture(RETIRED_POLICY_FACTS[0].title, 'Edited by staff.')),
  ]);
  const seeded = await t.mutation(internal.maintenance.aiEval.seed, {});
  expect(seeded).toMatchObject({ staff: 5, services: 5, occupiedAppointments: 2, facts: 3, retiredFacts: 1, timeOff: 1 });
  expect(await t.run(ctx => ctx.db.get(retired))).toBeNull();
  expect(await t.run(ctx => ctx.db.get(edited))).toMatchObject({ body: 'Edited by staff.' });
  await t.run(ctx => ctx.db.delete(edited));
  const titles = (await t.run(ctx => ctx.db.query('businessFacts').collect())).map(fact => fact.title);
  expect(titles.some(title => /check-in|cancellation/i.test(title))).toBe(false);
  expect(await t.mutation(internal.maintenance.aiEval.seed, {})).toMatchObject({ staff: 0, services: 0, occupiedAppointments: 0, facts: 0, retiredFacts: 0, timeOff: 0 });
  const unrelated = await t.run(ctx => ctx.db.insert('staff', { name: 'Unrelated staff', role: 'Host', color: '#000000', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }));
  const snapshot = await t.run(ctx => ctx.db.query('staff').collect());
  await expect(t.mutation(makeFunctionReference<'mutation'>('maintenance/aiEval:cleanup'), { confirm: 'wrong' })).rejects.toThrow();
  expect(await t.run(ctx => ctx.db.query('staff').collect())).toEqual(snapshot);
  expect(await t.mutation(internal.maintenance.aiEval.cancelTestBookings, {})).toEqual({ bookingsCancelled: 1, appointmentsCancelled: 0 });
  expect(await t.run(ctx => ctx.db.get(paidId))).toEqual(paidBefore);
  expect(await t.run(ctx => ctx.db.get(unpaidId))).toMatchObject({ status: 'cancelled' });
  const cleanup = await t.mutation(internal.maintenance.aiEval.cleanup, { confirm: 'AI-EVAL' });
  expect(cleanup.removed).toMatchObject({ staff: 5, services: 5, appointments: 2, facts: 3, timeOff: 1 });
  expect(await t.run(ctx => ctx.db.get(unrelated))).toMatchObject({ name: 'Unrelated staff' });
  expect(await t.run(ctx => ctx.db.query('staff').collect())).toHaveLength(6);
  expect(await t.run(ctx => ctx.db.get(paidId))).toEqual(paidBefore);
  expect(await t.run(ctx => ctx.db.query('businessFacts').collect())).toEqual([expect.objectContaining({ title: 'Demo resort' })]);
  expect(await t.run(ctx => ctx.db.query('staffTimeOff').collect())).toEqual([]);
});

it('keeps eval writers guarded, bounded, paused and separate from production admission', async () => {
  const t = createHarness(convexTest);
  const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'web', propertySlug: 'pool-villa', visitorPhone: '+66812345678', visitorName: 'Eval guest' });
  const before = await t.run(ctx => ctx.db.get(sessionId));
  expect(before).toMatchObject({ visitorId: expect.stringMatching(/^eval:web:/), propertySlug: 'pool-villa', visitorName: 'Eval guest', visitorPhone: '+66812345678' });
  await expect(t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'user', content: 'x'.repeat(2001) })).rejects.toThrow('Message is too long');
  expect(await t.run(ctx => ctx.db.get(sessionId))).toEqual(before);
  await t.run(ctx => ctx.db.patch(sessionId, { aiPaused: true }));
  expect(await t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'assistant', content: 'stale' })).toBeNull();
  await t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'user', content: 'Please get a human' });
  expect(await t.run(ctx => ctx.db.get(sessionId))).toMatchObject({ messageCount: 1, latestMessageAt: expect.any(Number) });
  expect(await t.run(ctx => ctx.db.query('channelEvents').collect())).toEqual([]);
  const session = await t.run(ctx => ctx.db.get(sessionId));
  expect(session).not.toHaveProperty('lastStaffAlertAt');
  expect(await t.run(ctx => ctx.db.query('rateLimits').collect())).toEqual([]);
  // Read projection state follows the transcript without creating production inbox tasks.
  expect(session).toMatchObject({ inboxState: 'needs_staff' });
  expect(session).not.toHaveProperty('staffTask');
  expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').take(1))).toEqual([]);
});

it('refuses every eval and AI-EVAL fixture command off a local backend, before any write or model call', async () => {
  const t = createHarness(convexTest);
  // Made on the local test backend: a session the turn could write to and fixtures cleanup could remove.
  const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'whatsapp' });
  // A removed session would fail the session check instead, so refusing it proves the guard comes first.
  const goneId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'web' });
  await t.run(ctx => ctx.db.delete(goneId));
  await t.mutation(internal.maintenance.aiEval.seed, {});
  const tables = ['conversations', 'messages', 'staff', 'services', 'businessFacts', 'availability', 'bookings', 'appointments', 'staffTimeOff'] as const;
  const snapshot = () => t.run(async ctx => Object.fromEntries(await Promise.all(tables.map(async table => [table, await ctx.db.query(table).collect()]))));
  const before = await snapshot();
  expect(before.staff.length).toBeGreaterThan(0);
  const commands = [
    () => t.mutation(internal.maintenance.chatEval.createSession, { channel: 'web' }),
    () => t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'user', content: 'Hello' }),
    () => t.action(internal.maintenance.chatEval.messagingTurn, { sessionId, userMessage: 'book' }),
    () => t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId: goneId, role: 'user', content: 'Hello' }),
    () => t.action(internal.maintenance.chatEval.messagingTurn, { sessionId: goneId, userMessage: 'book' }),
    () => t.mutation(internal.maintenance.chatEval.releaseSession, { sessionId }),
    () => t.mutation(internal.maintenance.aiEval.seed, {}),
    () => t.mutation(internal.maintenance.aiEval.cancelTestBookings, {}),
    () => t.mutation(internal.maintenance.aiEval.cleanup, { confirm: 'AI-EVAL' }),
  ];
  // A cloud deployment, look-alike hosts, a malformed URL, an empty one and none at all.
  for (const url of ['https://happy-otter-123.convex.cloud', 'https://127.0.0.1.example.com', 'http://localhost.example.com', 'not a url', '', undefined]) {
    vi.stubEnv('CONVEX_CLOUD_URL', url);
    for (const [index, command] of commands.entries()) {
      // A ConvexError with a stable code: production keeps its message, where a plain Error would read "Server Error".
      await expect(command(), `${String(url)} #${index}`).rejects.toMatchObject({
        data: { code: 'local_backend_only', message: expect.stringMatching(/runs only on a local backend; this deployment is not one/) },
      });
    }
  }
  expect(generateConciergeReply).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(before);
  expect(await t.run(ctx => ctx.db.system.query('_scheduled_functions').take(1))).toEqual([]);
  // Each local host form still runs.
  for (const url of ['http://127.0.0.1:3210', 'http://localhost:3210', 'http://[::1]:3210']) {
    vi.stubEnv('CONVEX_CLOUD_URL', url);
    await expect(t.mutation(internal.maintenance.chatEval.writeMessage, { sessionId, role: 'user', content: url }), url).resolves.toEqual(expect.any(String));
  }
});

it('retains tool traces and messaging channel behavior without calling a model', async () => {
  const t = createHarness(convexTest);
  const sessionId = await t.mutation(internal.maintenance.chatEval.createSession, { channel: 'web' });
  const result = await t.action(internal.maintenance.chatEval.messagingTurn, { sessionId, userMessage: 'book', siteUrl: 'https://example.test' });
  expect(generateConciergeReply).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ channel: 'whatsapp', bookingFlow: true, toolTrace: [] }), expect.objectContaining({ _id: sessionId }));
  expect(result).toMatchObject({ response: 'Fixture reply', toolTrace: [] });
  expect(await t.run(ctx => ctx.db.query('messages').collect())).toMatchObject([
    { role: 'user', content: 'book' }, { role: 'assistant', content: 'Fixture reply' },
  ]);
});

it('never answers from a retired policy fixture already stored on a deployment, before any reseed', async () => {
  const t = createHarness(convexTest);
  const fact = (title: string, body: string, author: string, source: string) => ({ title, body, searchText: `${title} ${body}`, source, status: 'approved' as const, revision: 1, createdAt: 1, updatedAt: 1, createdByAdminEmail: author, updatedByAdminEmail: author });
  const [retired, edited, ordinary] = await t.run(async ctx => [
    await ctx.db.insert('businessFacts', fact(RETIRED_POLICY_FACTS[1].title, RETIRED_POLICY_FACTS[1].body, AI_EVAL_EMAIL, 'AI-EVAL fixture')),
    await ctx.db.insert('businessFacts', fact(RETIRED_POLICY_FACTS[0].title, 'Check-in help: edited by staff.', AI_EVAL_EMAIL, 'AI-EVAL fixture')),
    await ctx.db.insert('businessFacts', fact('Cancellation help', 'Reception explains cancellation for groups.', 'owner@example.com', 'Front desk')),
  ]);
  const found = (await t.run(ctx => searchApprovedFacts(ctx, { query: 'cancellation check-in' }))).facts.map(row => row.factId);
  // The exact fixture is skipped; a fact staff edited and an ordinary fact still answer.
  expect(found).not.toContain(retired);
  expect(found).toEqual(expect.arrayContaining([edited, ordinary]));
});
