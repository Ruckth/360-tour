// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { searchApprovedFacts } from './concierge/model';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import type schema from './schema';

/* Ask AI task: teach guest chat an answer (a business fact), with Undo and redo. */

type T = TestConvex<typeof schema>;
const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const args = { title: 'Pool heating', answer: 'The pool is heated from November to February.', search_terms: 'pool heated warm water' };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.UTC(2026, 11, 21, 5)); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const ids = await t.run(async ctx => {
    const villa = (slug: string, name: string, status: 'active' | 'draft' = 'active') => ctx.db.insert('properties', {
      name, slug, tagline: '', description: '', area: 120, pricePerNight: 1000, currency: 'THB', maxGuests: 4, bedrooms: 2, bathrooms: 2, images: [], directDiscountPercent: 0,
      amenities: [], tourRoomIds: [], status,
    });
    const sala = await villa('sala', 'Villa Sala');
    const lotus = await villa('lotus', 'Villa Lotus');
    const report = await ctx.db.insert('chatUnknownQuestions', {
      propertyId: sala, propertySlug: 'sala', userQuestion: 'Is the pool warm? Call me on +66 81 234 5678 or ann@example.org',
      normalizedQuestion: 'is the pool warm', status: 'new', adminNotified: false, createdAt: Date.now(), updatedAt: Date.now(),
    });
    return { sala, lotus, report };
  });
  return { t, owner, ...ids };
}

const fact = (t: T) => t.run(async ctx => (await ctx.db.query('businessFacts').collect()));
const report = (t: T, id: Id<'chatUnknownQuestions'>) => t.run(async ctx => (await ctx.db.get(id))!);
const answers = (t: T) => t.run(async ctx => (await searchApprovedFacts(ctx, { query: 'pool warm', propertySlug: 'sala' })).facts.map(row => row.title));

const prepare = (owner: Awaited<ReturnType<typeof setup>>['owner'], over: Record<string, unknown> = {}) =>
  owner.mutation(changes.prepare, { request: { kind: 'teach_answer', args: { ...args, ...over } } });

async function confirmed(owner: Awaited<ReturnType<typeof setup>>['owner'], changeId: Id<'staffTaskChanges'>) {
  expect(await owner.mutation(changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
}

async function undo(owner: Awaited<ReturnType<typeof setup>>['owner'], changeId: Id<'staffTaskChanges'>) {
  const card = await owner.mutation(changes.prepareUndo, { changeId });
  await confirmed(owner, card.changeId);
  return card;
}

describe('Ask AI: teach an answer', () => {
  it('saves an approved fact guest chat can use, resolves the question, and Undo and redo reverse both', async () => {
    const fx = await setup();
    const card = await prepare(fx.owner, { villa_id: fx.sala, question_id: fx.report });
    expect(card.card.rows).toEqual([
      { label: 'factTitle', value: { type: 'text', text: args.title } },
      { label: 'factAnswer', value: { type: 'text', text: args.answer } },
      { label: 'factSearchTerms', value: { type: 'text', text: args.search_terms } },
      { label: 'villaScope', value: { type: 'text', text: 'Villa Sala' } },
      { label: 'resolvesQuestion', value: { type: 'text', text: 'Is the pool warm? Call me on [redacted-number] or [redacted-email]' } },
    ]);
    // Preparing writes nothing.
    expect(await fact(fx.t)).toEqual([]);
    await confirmed(fx.owner, card.changeId);
    const [saved] = await fact(fx.t);
    expect(saved).toMatchObject({ status: 'approved', revision: 1, propertyId: fx.sala, source: 'Taught by the owner in Ask AI', createdByAdminEmail: OWNER.email });
    expect(await report(fx.t, fx.report)).toMatchObject({ status: 'resolved', resolvedFactId: saved._id });
    expect(await answers(fx.t)).toEqual([args.title]);

    const undone = await undo(fx.owner, card.changeId);
    expect((await fact(fx.t))[0]).toMatchObject({ status: 'archived', revision: 2 });
    expect((await report(fx.t, fx.report)).status).toBe('new');
    expect(await answers(fx.t)).toEqual([]);

    await undo(fx.owner, undone.changeId);
    expect((await fact(fx.t))[0]).toMatchObject({ status: 'approved', revision: 3 });
    expect(await report(fx.t, fx.report)).toMatchObject({ status: 'resolved', resolvedFactId: saved._id });
    expect(await answers(fx.t)).toEqual([args.title]);
  });

  it('refuses a duplicate title in the same scope, whatever its spacing and case, and says so', async () => {
    const fx = await setup();
    const first = await prepare(fx.owner);
    // A second card for the same title, prepared before the first ran, is stale once it has.
    await confirmed(fx.owner, first.changeId);
    await expect(prepare(fx.owner, { title: '  pool   HEATING ' })).rejects.toEqual(expect.objectContaining({
      data: expect.objectContaining({ code: 'duplicate_fact', message: expect.stringContaining('already exists for all villas') }),
    }));
    // Another villa is another scope.
    const villaCard = await prepare(fx.owner, { villa_id: fx.lotus });
    await fx.t.run(async ctx => ctx.db.insert('businessFacts', {
      title: 'Pool heating', body: 'x', searchText: 'x', source: 'x', propertyId: fx.lotus, status: 'draft', revision: 1,
      createdAt: Date.now(), updatedAt: Date.now(), createdByAdminEmail: OWNER.email, updatedByAdminEmail: OWNER.email,
    }));
    expect(await fx.owner.mutation(changes.confirm, { changeId: villaCard.changeId })).toEqual({ status: 'stale', refusal: 'duplicate_fact' });
  });

  it('refuses a question already closed or about another villa', async () => {
    const fx = await setup();
    await expect(prepare(fx.owner, { villa_id: fx.lotus, question_id: fx.report })).rejects.toEqual(refusal('question_other_villa'));
    const card = await prepare(fx.owner, { question_id: fx.report });
    await fx.t.run(ctx => ctx.db.patch(fx.report, { status: 'ignored' }));
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'question_closed' });
    expect(await fact(fx.t)).toEqual([]);
  });

  it('refuses Undo once the fact or the question moved', async () => {
    const fx = await setup();
    const card = await prepare(fx.owner, { question_id: fx.report });
    await confirmed(fx.owner, card.changeId);
    const [saved] = await fact(fx.t);
    await fx.t.run(ctx => ctx.db.patch(fx.report, { status: 'new', resolvedFactId: undefined }));
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));
    await fx.t.run(ctx => ctx.db.patch(fx.report, { status: 'resolved', resolvedFactId: saved._id }));
    const pending = await fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await fx.owner.mutation(api.concierge.businessFacts.adminSetStatus, { factId: saved._id, status: 'draft', expectedRevision: 1 });
    expect(await fx.owner.mutation(changes.confirm, { changeId: pending.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect((await report(fx.t, fx.report)).status).toBe('resolved');
  });

  it('is for owners only', async () => {
    const fx = await setup();
    await fx.t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
    });
    await expect(prepare(fx.t.withIdentity(MANAGER) as typeof fx.owner)).rejects.toThrow('Not authorized');
  });

  it('lists unanswered questions without contact details, and finds facts and villas', async () => {
    const fx = await setup();
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await fx.t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Facts', createdAt: Date.now(), updatedAt: Date.now() }));
    const read = (name: string, input: Record<string, string> = {}) => fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name, args: input });

    const questions = await read('list_unanswered_questions');
    expect(JSON.parse(questions)).toEqual({
      more: false,
      questions: [{ question_id: fx.report, question: 'Is the pool warm? Call me on [redacted-number] or [redacted-email]', times_asked: 1, last_asked: '2026-12-21', villa_id: fx.sala, villa: 'Villa Sala' }],
    });
    expect(questions).not.toContain('81 234');
    expect(questions).not.toContain('ann@');

    const card = await prepare(fx.owner, { villa_id: fx.sala });
    await confirmed(fx.owner, card.changeId);
    expect(JSON.parse(await read('find_facts', { query: 'POOL' }))).toEqual({
      more: false,
      facts: [{ title: args.title, answer: args.answer, status: 'approved', villa: 'Villa Sala' }],
      villas: [{ villa_id: fx.sala, name: 'Villa Sala' }, { villa_id: fx.lotus, name: 'Villa Lotus' }],
    });
    expect(JSON.parse(await read('find_facts', { query: 'sauna' })).facts).toEqual([]);
  });
});
