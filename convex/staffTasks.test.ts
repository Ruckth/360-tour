// @vitest-environment edge-runtime
import { convexTest, type TestConvex } from 'convex-test';
import { v } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { appendRecordHistory } from './audit/model';
import { requireStaff, type StaffActor } from './auth/model';
import { cancelChange, confirmChange, outcomeNote, prepareChange, prepareUndo, type PrepareRequest } from './concierge/staffTasks/engine';
import { finishRunning, refuseChangedSince } from './concierge/staffTasks/lifecycle';
import { limitMessage } from './concierge/staffTasks/limits';
import { TASKS, tasksFor } from './concierge/staffTasks/registry';
import { defineStaffTask, type AnyStaffTask, type TaskReadCtx } from './concierge/staffTasks/task';
import { changeViewValidator, type StaffTaskUndo } from './concierge/staffTasks/validators';
import { createHarness, fixedClock } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import type schema from './schema';
import { CHANGE_TTL_MS, UNDO_CHAIN_MAX, UNDO_WINDOW_MS, effectiveStatus, ownerWroteEmail, ownerWroteValue, shownStatus, typedMatches, undoEligibility } from './shared/staffTasks';
import { refuse } from './shared/refuse';

type T = TestConvex<typeof schema>;
type Who = ReturnType<T['withIdentity']>;

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const OTHER_OWNER = { email: 'partner@example.com', emailVerified: true, tokenIdentifier: 'issuer|partner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };

// ---------- Fixture: a reversible task on the cashier rules' discount limit (test only, never shipped) ----------

const readRules = (ctx: { db: QueryCtx['db'] }) => ctx.db.query('cashierRules').withIndex('by_key', q => q.eq('key', 'default')).unique();
const limitRow = (before: number, after: number) => [{ label: 'discountLimit', before: { type: 'count' as const, count: before }, value: { type: 'count' as const, count: after } }];
const fieldsUndo = (id: string, revisionAfter: number, before: number): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'cashierRules', id, revisionAfter, before: { discountLimitPercent: before } }] });

async function writeLimit(ctx: MutationCtx, actor: StaffActor, percent: number, changeId: Id<'staffTaskChanges'>) {
  const row = await readRules(ctx);
  if (!row) refuse('not_found', 'No cashier rules');
  const revision = row.revision + 1;
  await ctx.db.patch(row._id, { discountLimitPercent: percent, revision, updatedAt: Date.now(), updatedByEmail: actor.email });
  await appendRecordHistory(ctx, {
    entityType: 'cashierRules', entityId: row._id, actor: actor.email, kind: 'updated',
    before: { discountLimitPercent: row.discountLimitPercent }, after: { discountLimitPercent: percent }, origin: { via: 'askAi', changeId },
  });
  return { result: { rows: limitRow(row.discountLimitPercent, percent) }, undo: fieldsUndo(row._id, revision, row.discountLimitPercent) };
}

/** The fixture task's own undo payload (record revisions and before-values); other kinds belong to real tasks. */
function fieldTargets(undo: StaffTaskUndo) {
  if (undo.type !== 'fields') throw new Error('Expected a fields undo payload');
  return undo.targets;
}

const limitReverse = {
  async preview(ctx: TaskReadCtx, _actor: StaffActor, undo: StaffTaskUndo) {
    const [target] = fieldTargets(undo);
    const row = await readRules(ctx);
    if (!row || row._id !== target.id || row.revision !== target.revisionAfter) refuseChangedSince();
    return { rows: limitRow(row.discountLimitPercent, Number(target.before.discountLimitPercent)), expect: { revision: row.revision } };
  },
  async run(ctx: MutationCtx, actor: StaffActor, undo: StaffTaskUndo, _expect: unknown, { changeId }: { changeId: Id<'staffTaskChanges'> }) {
    return await writeLimit(ctx, actor, Number(fieldTargets(undo)[0].before.discountLimitPercent), changeId);
  },
};

const limitBase = {
  op: 'update' as const, capability: 'settings' as const, ownerOnly: false, offeredToAi: false,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  description: 'Test fixture: set the cashier discount limit.',
  args: v.object({ percent: v.number() }),
  toolParameters: { type: 'object' as const, properties: { percent: { type: 'number' } }, required: ['percent'], additionalProperties: false },
  readTools: [],
  async preview(ctx: TaskReadCtx, _actor: StaffActor, { percent }: { percent: number }) {
    const row = await readRules(ctx);
    if (!row) refuse('not_found', 'No cashier rules');
    return { rows: limitRow(row.discountLimitPercent, percent), expect: { revision: row.revision } };
  },
  async run(ctx: MutationCtx, actor: StaffActor, { percent }: { percent: number }, _expect: unknown, { changeId }: { changeId: Id<'staffTaskChanges'> }) {
    return await writeLimit(ctx, actor, percent, changeId);
  },
};
const limitTask = defineStaffTask({ ...limitBase, kind: 'set_discount_limit', impact: 'normal', reverse: limitReverse });
// High impact: the person types the required `reference` again before Confirm.
const typedLimitTask = defineStaffTask({
  ...limitBase, kind: 'set_discount_limit_typed', impact: 'high', typedField: 'reference', reverse: limitReverse,
  args: v.object({ percent: v.number(), reference: v.string() }),
  toolParameters: { type: 'object', properties: { percent: { type: 'number' }, reference: { type: 'string' } }, required: ['percent', 'reference'], additionalProperties: false },
});
// Offered to the chat but reaching outside the resort: the chat may still not prepare it.
const openWorldTask = defineStaffTask({
  ...limitBase, kind: 'set_discount_limit_open', impact: 'normal', reverse: limitReverse, offeredToAi: true,
  annotations: { ...limitBase.annotations, openWorldHint: true },
});
// Bugs the engine must contain: a reversible task that returns no undo, and a preview that tries to write.
const noUndoTask = defineStaffTask({
  ...limitBase, kind: 'set_discount_limit_no_undo', impact: 'normal', reverse: limitReverse,
  async run(ctx: MutationCtx, actor: StaffActor, { percent }: { percent: number }, _expect: unknown, { changeId }: { changeId: Id<'staffTaskChanges'> }) {
    return { result: (await writeLimit(ctx, actor, percent, changeId)).result };
  },
});
const writingPreviewTask = defineStaffTask({
  ...limitBase, kind: 'set_discount_limit_sneaky', impact: 'normal', reverse: limitReverse,
  async preview(ctx: TaskReadCtx, _actor: StaffActor, { percent }: { percent: number }) {
    const row = (await readRules(ctx))!;
    // Not possible through the type; a bug (or a cast) reaching for a write is stopped at run time too.
    const writer = ctx.db as unknown as MutationCtx['db'];
    await writer.patch(row._id, { discountLimitPercent: percent });
    return { rows: [], expect: {} };
  },
});
const tasks: readonly AnyStaffTask[] = [limitTask, typedLimitTask, openWorldTask, noUndoTask, writingPreviewTask, ...TASKS];

// ---------- Harness ----------

let clock: ReturnType<typeof fixedClock>;
beforeEach(() => {
  clock = fixedClock(vi);
  vi.stubEnv('EMAIL_CHANNEL_INBOUND_ENABLED', '1');
  // The chat's card path (prepareForThread) only works with the chat switched on.
  vi.stubEnv('ASK_AI_ENABLED', '1');
});
afterEach(() => { clock.restore(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const partner = await asTestOwner(t, OTHER_OWNER);
  await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
  });
  const manager = t.withIdentity(MANAGER);
  await owner.mutation(api.settings.cashierRules.updateCashierRules, {
    expectedRevision: 0, discountLimitPercent: 1000, voidPaidSale: 'manager', customPrice: 'manager', paymentFix: 'manager',
  });
  return { t, owner, partner, manager };
}

/** Runs engine plain functions as `who`, with the live actor and the fixture task list. */
const asActor = <R>(who: Who, fn: (ctx: MutationCtx, actor: StaffActor) => Promise<R>) =>
  who.run(async ctx => await fn(ctx, await requireStaff(ctx, 'checkout')));
const engine = (who: Who) => ({
  prepare: (args: Record<string, unknown>, extra: Partial<PrepareRequest> = {}) =>
    asActor(who, (ctx, actor) => prepareChange(ctx, actor, { kind: 'set_discount_limit', args, source: 'menu', ...extra }, { tasks })),
  confirm: (changeId: Id<'staffTaskChanges'>, typed?: string) =>
    asActor(who, (ctx, actor) => confirmChange(ctx, actor, { changeId, ...(typed === undefined ? {} : { typed }) }, { tasks })),
  cancel: (changeId: Id<'staffTaskChanges'>, reason?: string) =>
    asActor(who, (ctx, actor) => cancelChange(ctx, actor, { changeId, ...(reason === undefined ? {} : { reason }) })),
  undo: (changeId: Id<'staffTaskChanges'>, extra: { threadId?: Id<'staffAssistantThreads'>; source?: PrepareRequest['source'] } = {}) =>
    asActor(who, (ctx, actor) => prepareUndo(ctx, actor, { changeId, ...extra }, { tasks })),
});

const change = (t: T, id: Id<'staffTaskChanges'>) => t.run(async ctx => (await ctx.db.get(id))!);
const limit = (t: T) => t.run(async ctx => (await readRules(ctx))!.discountLimitPercent);
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const newThread = (t: T, who: typeof OWNER) => t.run(ctx => ctx.db.insert('staffAssistantThreads', {
  tokenIdentifier: who.tokenIdentifier, email: who.email, title: 'Test', createdAt: Date.now(), updatedAt: Date.now(),
}));
/** A thread whose AI turn is running for `messageId` (the chat's card path refuses an older turn). */
const newTurn = (t: T, who: typeof OWNER) => t.run(async ctx => {
  const threadId = await ctx.db.insert('staffAssistantThreads', {
    tokenIdentifier: who.tokenIdentifier, email: who.email, title: 'Test', createdAt: Date.now(), updatedAt: Date.now(),
  });
  const messageId = await ctx.db.insert('staffAssistantMessages', { threadId, role: 'staff', text: 'Test', createdAt: Date.now() });
  await ctx.db.patch(threadId, { pendingTurn: { messageId, startedAt: Date.now() } });
  return { threadId, messageId };
});
/** Turns an owner's grant into a manager's: they keep signing in, but lose owner-only and `settings` tasks. */
const demoteToManager = (t: T, who: typeof OWNER) => t.run(async ctx => {
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', who.tokenIdentifier)).unique();
  await ctx.db.patch(grant!._id, { role: 'manager', branchIds: [await seedTestBranch(ctx)] });
});
const nameGrant = (t: T, who: typeof OWNER, displayName: string) => t.run(async ctx => {
  const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', who.tokenIdentifier)).unique();
  await ctx.db.patch(grant!._id, { displayName });
});

// ---------- Prepare and access ----------

describe('Ask AI cards: prepare and access', () => {
  it('prepares a pending card with server rows and a digest, and runs nothing', async () => {
    const { t, owner } = await setup();
    const { changeId, card } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    expect(card).toEqual({
      rows: [
        { label: 'waitingEmails', value: { type: 'count', count: 0 } },
        { label: 'inboundEmail', value: { type: 'state', on: true } },
        { label: 'maintenance', value: { type: 'state', on: false } },
      ],
      undo: { type: 'irreversible' },
    });
    const row = await change(t, changeId);
    expect(row).toMatchObject({ status: 'pending', source: 'menu', op: 'run', requesterEmail: OWNER.email, outcome: { kind: 'shown' }, expiresAt: Date.now() + CHANGE_TTL_MS });
    expect(row.argsDigest).toMatch(/^[0-9a-f]{64}$/);
    await nameGrant(t, OWNER, '  Kai  ');
    const view = await owner.query(api.concierge.staffTasks.changes.get, { changeId });
    expect(view).toMatchObject({ status: 'pending', mine: true, requesterName: 'Kai', undo: null, args: {}, typed: null });
    expect(view).not.toHaveProperty('requesterTokenIdentifier');
    expect(view).not.toHaveProperty('requesterEmail');
  });

  it('returns views without identity, digest, undo payload or continuation state', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(changeId);
    const confirmed = await change(t, changeId);
    expect(confirmed.undo).toMatchObject({ targets: [expect.objectContaining({ revisionAfter: 2 })] });
    const running = await engine(owner).prepare({ percent: 2600 });
    await t.run(ctx => ctx.db.patch(running.changeId, {
      status: 'running', claimedAt: Date.now(), progress: { step: 1, updatedAt: Date.now(), rows: [], state: { cursor: 'continuation-cursor' } },
    }));
    const views = [
      await owner.query(api.concierge.staffTasks.changes.get, { changeId }),
      await owner.query(api.concierge.staffTasks.changes.get, { changeId: running.changeId }),
      ...(await owner.query(api.concierge.staffTasks.changes.recent, { paginationOpts: { numItems: 10, cursor: null } })).page,
    ];
    expect(views).toHaveLength(4);
    const hidden = ['requesterEmail', 'requesterTokenIdentifier', 'argsDigest', 'input', 'expect'];
    for (const view of views) {
      for (const key of hidden) expect(view).not.toHaveProperty(key);
      const text = JSON.stringify(view);
      for (const secret of [OWNER.email, OWNER.tokenIdentifier, confirmed.argsDigest, 'continuation-cursor', 'targets', 'revisionAfter']) expect(text).not.toContain(secret);
    }
    // The returns validator is the allowlist: a new field must be added there before it can leave the server.
    for (const key of hidden) expect(changeViewValidator.fields).not.toHaveProperty(key);
    expect(Object.keys(changeViewValidator.fields.progress.fields).sort()).toEqual(['rows', 'step', 'updatedAt']);
    expect(changeViewValidator.fields.undo.members.map(member => member.kind)).toEqual(['object', 'null']);
    expect(Object.keys(changeViewValidator.fields.undo.members[0].fields)).toEqual(['until']);
  });

  it('refuses managers at every endpoint and a task whose capability the actor lacks', async () => {
    const { t, owner, manager } = await setup();
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    await expect(manager.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.concierge.staffTasks.changes.cancel, { changeId })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId })).rejects.toThrow('Not authorized');
    await expect(manager.query(api.concierge.staffTasks.changes.get, { changeId })).rejects.toThrow('Not authorized');
    await expect(manager.query(api.concierge.staffTasks.changes.recent, { paginationOpts: { numItems: 10, cursor: null } })).rejects.toThrow('Not authorized');
    // The fixture needs `settings`, the pilot is owner-only: a manager's own actor gets neither.
    await expect(engine(manager).prepare({ percent: 2000 })).rejects.toEqual(refusal('not_authorized'));
    await expect(asActor(manager, (ctx, actor) => prepareChange(ctx, actor, { kind: 'resume_waiting_email', args: {}, source: 'menu' }, { tasks }))).rejects.toEqual(refusal('not_authorized'));
    expect(await asActor(manager, async (_ctx, actor) => tasksFor(actor, tasks).map(task => task.kind))).toEqual([]);
    expect(await asActor(owner, async (_ctx, actor) => tasksFor(actor, tasks).map(task => task.kind))).toEqual(tasks.map(task => task.kind));
    expect(await limit(t)).toBe(1000);
  });

  it('refuses unknown tasks and args that fail the task validator', async () => {
    const { owner } = await setup();
    await expect(asActor(owner, (ctx, actor) => prepareChange(ctx, actor, { kind: 'drop_everything', args: {}, source: 'menu' }, { tasks }))).rejects.toEqual(refusal('unknown_task'));
    await expect(engine(owner).prepare({ percent: 'lots' })).rejects.toEqual(refusal('invalid_args'));
    await expect(engine(owner).prepare({ percent: 1, extra: true })).rejects.toEqual(refusal('invalid_args'));
  });
});

// ---------- Confirm ----------

describe('Ask AI cards: confirm', () => {
  it('lets only the asker confirm, and stops at Confirm once access is revoked', async () => {
    const { t, owner, partner } = await setup();
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    await expect(partner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).rejects.toEqual(refusal('not_asker'));
    await expect(partner.mutation(api.concierge.staffTasks.changes.cancel, { changeId })).rejects.toEqual(refusal('not_asker'));
    await t.run(async ctx => {
      const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique();
      await ctx.db.delete(grant!._id);
    });
    await expect(owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).rejects.toThrow('Not authorized');
    expect((await change(t, changeId)).status).toBe('pending');
  });

  it('runs once: a second Confirm replays the result without running again', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    expect(await engine(owner).confirm(changeId)).toMatchObject({ status: 'confirmed', result: { rows: limitRow(1000, 2500) } });
    expect(await engine(owner).confirm(changeId)).toEqual({ status: 'confirmed', replayed: true });
    const rules = await t.run(async ctx => (await readRules(ctx))!);
    expect(rules).toMatchObject({ discountLimitPercent: 2500, revision: 2 });
    const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'cashierRules').eq('entityId', rules._id)).collect());
    expect(history.filter(row => row.origin)).toEqual([expect.objectContaining({ origin: { via: 'askAi', changeId }, actor: OWNER.email })]);
    expect(await change(t, changeId)).toMatchObject({ status: 'confirmed', outcome: { kind: 'confirmed' }, undo: fieldsUndo(rules._id, 2, 1000) });
  });

  it('refuses a stale card when the record moved after the preview, and writes nothing', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await owner.mutation(api.settings.cashierRules.updateCashierRules, { expectedRevision: 1, discountLimitPercent: 1500, voidPaidSale: 'manager', customPrice: 'manager', paymentFix: 'manager' });
    expect(await engine(owner).confirm(changeId)).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await limit(t)).toBe(1500);
    expect(await change(t, changeId)).toMatchObject({ status: 'stale', refusal: 'changed_since', outcome: { kind: 'stale', reason: 'changed_since' } });
    expect(await t.run(async ctx => (await ctx.db.query('recordChanges').collect()).filter(row => row.origin))).toEqual([]);
  });

  it('expires a card after ten minutes, at read time and at Confirm', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    clock.advance(CHANGE_TTL_MS);
    expect(effectiveStatus(await change(t, changeId), Date.now())).toBe('expired');
    expect(await engine(owner).confirm(changeId)).toEqual({ status: 'expired', refusal: 'expired' });
    expect(await limit(t)).toBe(1000);
  });

  it('keeps a high-impact card pending on a wrong typed value and runs it on the exact value', async () => {
    const { t, owner } = await setup();
    const { changeId, card } = await engine(owner).prepare({ percent: 2500, reference: 'RD-2026-1182' }, { kind: 'set_discount_limit_typed' });
    expect(card.typedLabel).toBe('reference');
    // The page gets the typed spec and the args (for Edit) without matching row labels.
    expect(await owner.query(api.concierge.staffTasks.changes.get, { changeId })).toMatchObject({
      typed: { labelKey: 'reference', expected: 'RD-2026-1182' }, args: { percent: 2500, reference: 'RD-2026-1182' },
    });
    await expect(engine(owner).confirm(changeId)).rejects.toEqual(refusal('typed_mismatch'));
    await expect(engine(owner).confirm(changeId, 'rd-2026-1182')).rejects.toEqual(refusal('typed_mismatch'));
    expect((await change(t, changeId)).status).toBe('pending');
    expect(await engine(owner).confirm(changeId, '  RD-2026-1182 ')).toMatchObject({ status: 'confirmed' });
    expect(await limit(t)).toBe(2500);
  });

  it('asks for the same typed value on the redo of a high-impact change, but not on its undo', async () => {
    const { t, owner } = await setup();
    const typedTask = { kind: 'set_discount_limit_typed' };
    const forward = await engine(owner).prepare({ percent: 2500, reference: 'RD-2026-1182' }, typedTask);
    await engine(owner).confirm(forward.changeId, 'RD-2026-1182');
    const undo = await engine(owner).undo(forward.changeId);
    expect(undo.card.typedLabel).toBeUndefined();
    expect(await engine(owner).confirm(undo.changeId)).toMatchObject({ status: 'confirmed' });
    // The redo puts the high-impact change back: the forward card's typed value again, shown as a hint for this task.
    const redo = await engine(owner).undo(undo.changeId);
    expect(redo.card).toMatchObject({ typedLabel: 'reference', typedValue: 'RD-2026-1182' });
    expect((await owner.query(api.concierge.staffTasks.changes.get, { changeId: redo.changeId }))!.typed).toEqual({ labelKey: 'reference', expected: 'RD-2026-1182' });
    await expect(engine(owner).confirm(redo.changeId)).rejects.toEqual(refusal('typed_mismatch'));
    // Confirm works the value out from the chain again, so editing the card's copy changes nothing.
    await t.run(ctx => ctx.db.patch(redo.changeId, { card: { ...redo.card, typedValue: 'X' } }));
    await expect(engine(owner).confirm(redo.changeId, 'X')).rejects.toEqual(refusal('typed_mismatch'));
    expect(await engine(owner).confirm(redo.changeId, 'RD-2026-1182')).toMatchObject({ status: 'confirmed' });
    expect(await limit(t)).toBe(2500);
    // Undoing the redo takes it off again: no typed value.
    expect((await engine(owner).undo(redo.changeId)).card.typedLabel).toBeUndefined();
  });

  it('refuses the undo of a high-impact change past UNDO_CHAIN_MAX links with its own code, not "cannot be undone"', async () => {
    const { t, owner } = await setup();
    const a = (await engine(owner).prepare({ percent: 2500, reference: 'RD-2026-1182' }, { kind: 'set_discount_limit_typed' })).changeId;
    await engine(owner).confirm(a, 'RD-2026-1182');
    // Links below A, each the confirmed undo of the one above (written directly: 22 real undo cards would hit the limit).
    const links: Id<'staffTaskChanges'>[] = [];
    const extend = (count: number) => t.run(async ctx => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(a))!;
      void _id; void _creationTime;
      for (let index = 0; index < count; index++) {
        const above = links[links.length - 1] ?? a;
        const link = await ctx.db.insert('staffTaskChanges', { ...base, undoOf: above, undoneBy: undefined });
        await ctx.db.patch(above, { undoneBy: link });
        links.push(link);
      }
    });
    // The last permitted redo must still leave room to cancel it. Never put a change back
    // if the next Undo would be unable to reach the forward card.
    await extend(UNDO_CHAIN_MAX - 1);
    expect((await engine(owner).undo(links[UNDO_CHAIN_MAX - 2])).card).toMatchObject({ typedLabel: 'reference', typedValue: 'RD-2026-1182' });
    await extend(1);
    expect((await engine(owner).undo(links[UNDO_CHAIN_MAX - 1])).card.typedLabel).toBeUndefined();
    await extend(1);
    await expect(engine(owner).undo(links[UNDO_CHAIN_MAX])).rejects.toEqual(refusal('undo_chain_too_long'));
  });

  it('fails a card whose stored args were tampered with (digest mismatch) and runs nothing', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await t.run(ctx => ctx.db.patch(changeId, { input: { direction: 'forward', args: { percent: 9999 } } }));
    expect(await engine(owner).confirm(changeId)).toEqual({ status: 'failed', refusal: 'digest_mismatch' });
    expect(await limit(t)).toBe(1000);
  });

  it('replaces the pending card in the same thread, marks an edit as edited, and leaves other scopes alone', async () => {
    const { t, owner } = await setup();
    const threadId = await newThread(t, OWNER);
    const otherThread = await newThread(t, OWNER);
    const first = await engine(owner).prepare({ percent: 1100 }, { threadId });
    const elsewhere = await engine(owner).prepare({ percent: 1200 }, { threadId: otherThread });
    const outside = await engine(owner).prepare({ percent: 1300 });
    const second = await engine(owner).prepare({ percent: 1400 }, { threadId });
    expect(await change(t, first.changeId)).toMatchObject({ status: 'replaced', replacedBy: second.changeId, outcome: { kind: 'replaced' } });
    const edit = await engine(owner).prepare({ percent: 1500 }, { editOf: second.changeId });
    expect(await change(t, second.changeId)).toMatchObject({ status: 'replaced', replacedBy: edit.changeId, outcome: { kind: 'edited' } });
    expect(await change(t, edit.changeId)).toMatchObject({ status: 'pending', threadId, editedFrom: second.changeId });
    expect((await change(t, elsewhere.changeId)).status).toBe('pending');
    expect((await change(t, outside.changeId)).status).toBe('pending');
    // Cards from outside any thread share one scope per person.
    const outsideNext = await engine(owner).prepare({ percent: 1350 });
    expect(await change(t, outside.changeId)).toMatchObject({ status: 'replaced', replacedBy: outsideNext.changeId });
    expect(await engine(owner).confirm(first.changeId)).toEqual({ status: 'replaced', replayed: true });
    // Someone else's thread is refused.
    const partnerThread = await newThread(t, OTHER_OWNER);
    await expect(engine(owner).prepare({ percent: 1600 }, { threadId: partnerThread })).rejects.toEqual(refusal('not_found'));
  });

  it('cancels with the optional reason kept, by the asker only', async () => {
    const { t, owner } = await setup();
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    expect(await owner.mutation(api.concierge.staffTasks.changes.cancel, { changeId, reason: '  Wrong day  ' })).toEqual({ status: 'cancelled' });
    const row = await change(t, changeId);
    expect(row).toMatchObject({ status: 'cancelled', cancelReason: 'Wrong day', outcome: { kind: 'cancelled' } });
    expect(outcomeNote(row, Date.now())).toBe('The owner cancelled this change. Do not prepare it again unless they ask. Reason: Wrong day');
    expect(await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).toEqual({ status: 'cancelled', replayed: true });
  });
});

// ---------- Undo ----------

describe('Ask AI cards: undo', () => {
  it('undoes exactly, refuses a second undo, and undoing the undo redoes the change', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(changeId);
    expect(await owner.query(api.concierge.staffTasks.changes.get, { changeId })).toMatchObject({ args: { percent: 2500 }, typed: null });
    const undo = await engine(owner).undo(changeId);
    expect(undo.card).toEqual({ rows: limitRow(2500, 1000), undo: { type: 'undoable' } });
    // An undo card links its original; the reverse payload stays on the server.
    expect(await owner.query(api.concierge.staffTasks.changes.get, { changeId: undo.changeId })).toMatchObject({ undoOf: changeId, args: null, typed: null });
    expect(await change(t, undo.changeId)).toMatchObject({ undoOf: changeId, input: { direction: 'reverse' } });
    expect(await engine(owner).confirm(undo.changeId)).toMatchObject({ status: 'confirmed' });
    expect(await limit(t)).toBe(1000);
    const original = await change(t, changeId);
    expect(original).toMatchObject({ undoneBy: undo.changeId, outcome: { kind: 'undone' } });
    expect(effectiveStatus(original, Date.now())).toBe('undone');
    await expect(engine(owner).undo(changeId)).rejects.toEqual(refusal('already_undone'));
    const redo = await engine(owner).undo(undo.changeId);
    await engine(owner).confirm(redo.changeId);
    expect(await limit(t)).toBe(2500);
    expect(await change(t, undo.changeId)).toMatchObject({ undoneBy: redo.changeId });
  });

  it('words each change by its effect through undo, redo and an undo of the redo: views, list_recent_changes and notes', async () => {
    const { t, owner } = await setup();
    const e = engine(owner);
    const { threadId, messageId } = await newTurn(t, OWNER);
    const view = async (id: Id<'staffTaskChanges'>) => (await owner.query(api.concierge.staffTasks.changes.get, { changeId: id }))!;
    /** What the browser shows for a change: its status by effect, its chain, and whether Undo is open. */
    const seen = async (id: Id<'staffTaskChanges'>) => {
      const row = await view(id);
      const undo = undoEligibility(row, { mine: row.mine, isOwner: true }, Date.now());
      return { status: shownStatus(row, row.undoChain, Date.now()), chain: row.undoChain, undo: undo.ok ? 'available' : undo.reason };
    };
    /** What list_recent_changes tells the model about a change. */
    const listed = async (id: Id<'staffTaskChanges'>) => {
      const { changes } = JSON.parse(await t.query(internal.concierge.staffAssistantTurn.recentChanges, { threadId })) as { changes: Record<string, unknown>[] };
      const found = changes.find(row => row.change_id === id)!;
      return { status: found.status, newest: found.newest_undo_or_redo ?? null, undo: found.undo };
    };
    /** The note the next AI turn reads about a card in this thread. */
    const note = async (id: Id<'staffTaskChanges'>) => {
      const loaded = await t.query(internal.concierge.staffAssistantTurn.load, { threadId, messageId });
      if (loaded.state !== 'ready') throw new Error(loaded.state);
      return String(loaded.history.find(message => typeof message.content === 'string' && message.content.includes(id))?.content);
    };
    const link = (changeId: Id<'staffTaskChanges'>, role: 'undo' | 'redo') => ({ changeId, role });

    // A runs.
    const a = (await e.prepare({ percent: 2500 }, { threadId })).changeId;
    await e.confirm(a);
    expect(await seen(a)).toEqual({ status: 'confirmed', chain: { role: null, latest: null, inPlace: true }, undo: 'available' });

    // B, the undo of A: a pending card is no link yet.
    const b = (await e.undo(a, { threadId })).changeId;
    expect((await seen(a)).chain).toEqual({ role: null, latest: null, inPlace: true });
    await e.confirm(b);
    expect(await limit(t)).toBe(1000);
    expect(await seen(a)).toEqual({ status: 'undone', chain: { role: null, latest: link(b, 'undo'), inPlace: false }, undo: 'already_undone' });
    expect(await seen(b)).toEqual({ status: 'confirmed', chain: { role: 'undo', latest: null, inPlace: true }, undo: 'available' });
    expect(await listed(a)).toEqual({ status: 'undone', newest: { kind: 'undo', change_id: b }, undo: 'already_undone' });

    // C, the redo (undo of B): A's effect is back, so A reads put back, never undone.
    const c = (await e.undo(b, { threadId })).changeId;
    await e.confirm(c);
    expect(await limit(t)).toBe(2500);
    expect(await seen(a)).toEqual({ status: 'put_back', chain: { role: null, latest: link(c, 'redo'), inPlace: true }, undo: 'already_undone' });
    expect(await seen(b)).toEqual({ status: 'undone', chain: { role: 'undo', latest: link(c, 'redo'), inPlace: false }, undo: 'already_undone' });
    expect(await seen(c)).toEqual({ status: 'confirmed', chain: { role: 'redo', latest: null, inPlace: true }, undo: 'available' });
    expect(await listed(a)).toEqual({ status: 'put_back', newest: { kind: 'redo', change_id: c }, undo: 'already_undone' });
    expect(await listed(b)).toEqual({ status: 'undone', newest: { kind: 'redo', change_id: c }, undo: 'already_undone' });
    expect(await listed(c)).toEqual({ status: 'confirmed', newest: null, undo: 'available' });
    expect(await note(a)).toContain(`was undone, then put back by a redo: its effect is in place again. To take it off, undo the newest change (change_id ${c}).`);
    // The rule is unchanged (A itself was undone), but the sentence the AI reads says A is in effect and names the redo.
    await expect(e.undo(a)).rejects.toEqual(expect.objectContaining({ data: expect.objectContaining({
      code: 'already_undone', message: expect.stringContaining(`put back by a later redo, so its effect is in place again. To take it off, undo the newest change (change_id ${c})`),
    }) }));

    // D, the undo of the redo: A's effect is off again, and its newest link is D, an undo.
    const d = (await e.undo(c, { threadId })).changeId;
    expect((await seen(a)).status).toBe('put_back');
    await e.confirm(d);
    expect(await limit(t)).toBe(1000);
    expect(await seen(a)).toEqual({ status: 'undone', chain: { role: null, latest: link(d, 'undo'), inPlace: false }, undo: 'already_undone' });
    expect(await seen(b)).toEqual({ status: 'put_back', chain: { role: 'undo', latest: link(d, 'undo'), inPlace: true }, undo: 'already_undone' });
    expect(await seen(c)).toEqual({ status: 'undone', chain: { role: 'redo', latest: link(d, 'undo'), inPlace: false }, undo: 'already_undone' });
    expect(await seen(d)).toEqual({ status: 'confirmed', chain: { role: 'undo', latest: null, inPlace: true }, undo: 'available' });
    expect(await listed(a)).toEqual({ status: 'undone', newest: { kind: 'undo', change_id: d }, undo: 'already_undone' });
    expect(await note(a)).toContain('then the owner undid it');
    expect(await note(b)).toContain(`was undone, then put back by an undo: its effect is in place again. To take it off, undo the newest change (change_id ${d}).`);
    // A is off again: the plain sentence.
    await expect(e.undo(a)).rejects.toEqual(expect.objectContaining({ data: { code: 'already_undone', message: 'This change was already undone. Undo the newest change instead.' } }));
    // Recent changes carries the same chain on each row.
    const { page } = await owner.query(api.concierge.staffTasks.changes.recent, { paginationOpts: { numItems: 10, cursor: null } });
    expect(page.map(row => [row._id, row.undoChain.latest?.changeId ?? null, row.undoChain.inPlace])).toEqual([[d, null, true], [c, d, false], [b, d, true], [a, d, false]]);
  });

  it('reads a chain longer than UNDO_CHAIN_MAX with the plain labels: never put back, never a redo', async () => {
    const { t, owner } = await setup();
    const e = engine(owner);
    const { threadId, messageId } = await newTurn(t, OWNER);
    const a = (await e.prepare({ percent: 2500 }, { threadId })).changeId;
    await e.confirm(a);
    // Links L1…Ln below A, each the confirmed undo of the one above. Older than A, so A stays first in list_recent_changes.
    const links: Id<'staffTaskChanges'>[] = [];
    const extend = (count: number) => t.run(async ctx => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(a))!;
      void _id; void _creationTime;
      for (let index = 0; index < count; index++) {
        const above = links[links.length - 1] ?? a;
        const link = await ctx.db.insert('staffTaskChanges', { ...base, undoOf: above, undoneBy: undefined, createdAt: base.createdAt - links.length - 1 });
        await ctx.db.patch(above, { undoneBy: link });
        links.push(link);
      }
    });
    const view = async (id: Id<'staffTaskChanges'>) => {
      const row = (await owner.query(api.concierge.staffTasks.changes.get, { changeId: id }))!;
      return { status: shownStatus(row, row.undoChain, Date.now()), chain: row.undoChain };
    };
    const listed = async (id: Id<'staffTaskChanges'>) => {
      const { changes } = JSON.parse(await t.query(internal.concierge.staffAssistantTurn.recentChanges, { threadId })) as { changes: Record<string, unknown>[] };
      const found = changes.find(row => row.change_id === id)!;
      return { status: found.status, newest: found.newest_undo_or_redo ?? null };
    };

    // Exactly UNDO_CHAIN_MAX (an even number) links: read whole, so A is put back by the redo at the end.
    await extend(UNDO_CHAIN_MAX);
    expect(await view(a)).toEqual({ status: 'put_back', chain: { role: null, latest: { changeId: links[UNDO_CHAIN_MAX - 1], role: 'redo' }, inPlace: true } });

    // Two more (still even): past the cap the parity is not known, so A reads Undone with no named newest link (the
    // browser then links the direct undo), and list_recent_changes names none either.
    await extend(2);
    expect(await view(a)).toEqual({ status: 'undone', chain: { role: null, latest: null, inPlace: false } });
    expect(await listed(a)).toEqual({ status: 'undone', newest: null });
    const loaded = await t.query(internal.concierge.staffAssistantTurn.load, { threadId, messageId });
    if (loaded.state !== 'ready') throw new Error(loaded.state);
    const note = String(loaded.history.find(message => typeof message.content === 'string' && message.content.includes(a))?.content);
    expect(note).not.toContain('put back');
    // A link whose way up is cut off is an undo, whatever its depth; one read whole up and down keeps its real role.
    expect(await view(links[UNDO_CHAIN_MAX])).toEqual({ status: 'undone', chain: { role: 'undo', latest: null, inPlace: false } });
    expect(await view(links[UNDO_CHAIN_MAX + 1])).toEqual({ status: 'confirmed', chain: { role: 'undo', latest: null, inPlace: true } });
    expect(await view(links[UNDO_CHAIN_MAX - 1])).toEqual({ status: 'put_back', chain: { role: 'redo', latest: { changeId: links[UNDO_CHAIN_MAX + 1], role: 'redo' }, inPlace: true } });
  });

  it('refuses an undo once the record changed since, at prepare and at Confirm', async () => {
    const { t, owner } = await setup();
    const update = (expectedRevision: number, discountLimitPercent: number) => owner.mutation(api.settings.cashierRules.updateCashierRules,
      { expectedRevision, discountLimitPercent, voidPaidSale: 'manager', customPrice: 'manager', paymentFix: 'manager' });
    const first = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(first.changeId);
    await update(2, 3000);
    await expect(engine(owner).undo(first.changeId)).rejects.toEqual(refusal('changed_since'));
    const second = await engine(owner).prepare({ percent: 4000 });
    await engine(owner).confirm(second.changeId);
    const undo = await engine(owner).undo(second.changeId);
    await update(4, 4500);
    expect(await engine(owner).confirm(undo.changeId)).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await limit(t)).toBe(4500);
  });

  it('allows the maker or any owner within 30 days, and refuses after', async () => {
    const { owner, partner } = await setup();
    const first = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(first.changeId);
    // Another owner may undo; only they can confirm their own undo card.
    const undo = await engine(partner).undo(first.changeId);
    await expect(engine(owner).confirm(undo.changeId)).rejects.toEqual(refusal('not_asker'));
    await engine(partner).cancel(undo.changeId);
    clock.advance(UNDO_WINDOW_MS + 1);
    await expect(engine(owner).undo(first.changeId)).rejects.toEqual(refusal('window_passed'));
    // The browser runs the same rule on the change view: raw fields, `mine`, and its own role.
    const view = (await owner.query(api.concierge.staffTasks.changes.get, { changeId: first.changeId }))!;
    expect(view).toMatchObject({ mine: true, undo: {} });
    expect(undoEligibility(view, { mine: false, isOwner: false }, view.resolvedAt! + 1)).toEqual({ ok: false, reason: 'not_allowed' });
    expect(undoEligibility(view, { mine: false, isOwner: true }, view.resolvedAt! + 1)).toEqual({ ok: true });
    expect(undoEligibility(view, { mine: true, isOwner: false }, view.resolvedAt! + 1)).toEqual({ ok: true });
    expect(undoEligibility(view, { mine: true, isOwner: true }, view.resolvedAt! + UNDO_WINDOW_MS + 1)).toEqual({ ok: false, reason: 'window_passed' });
    expect(undoEligibility({ ...view, undo: null }, { mine: true, isOwner: true }, view.resolvedAt! + 1)).toEqual({ ok: false, reason: 'irreversible' });
    // A payload's own shorter time limit closes with its own reason; one closed from the moment it ran means no undo.
    expect(undoEligibility({ ...view, undo: { until: view.resolvedAt! + 10 } }, { mine: true, isOwner: true }, view.resolvedAt! + 10)).toEqual({ ok: false, reason: 'window_closed' });
    expect(undoEligibility({ ...view, undo: { until: view.resolvedAt! } }, { mine: true, isOwner: true }, view.resolvedAt! + 1)).toEqual({ ok: false, reason: 'irreversible' });
    // A cost method change's own longer limit replaces the 30 days: open up to it, closed from it with window_passed.
    const far = { ...view, undo: { type: 'costMethodChange' as const, until: view.resolvedAt! + 2 * UNDO_WINDOW_MS } };
    expect(undoEligibility(far, { mine: true, isOwner: true }, view.resolvedAt! + UNDO_WINDOW_MS + 1)).toEqual({ ok: true });
    expect(undoEligibility(far, { mine: true, isOwner: true }, view.resolvedAt! + 2 * UNDO_WINDOW_MS - 1)).toEqual({ ok: true });
    expect(undoEligibility(far, { mine: true, isOwner: true }, view.resolvedAt! + 2 * UNDO_WINDOW_MS)).toEqual({ ok: false, reason: 'window_passed' });
  });

  it('refuses to undo an irreversible task or a change that did not run', async () => {
    const { owner } = await setup();
    const { changeId } = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    await expect(owner.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId })).rejects.toEqual(refusal('not_done'));
    expect(await owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
    await expect(owner.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId })).rejects.toEqual(refusal('irreversible'));
  });

  it('ends equal to the start after 200 seeded random change and undo sequences', async () => {
    const { t, owner } = await setup();
    let seed = 20261219;
    const random = () => { seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x ^= x + Math.imul(x ^ (x >>> 7), 61 | x); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
    const start = await limit(t);
    for (let sequence = 0; sequence < 200; sequence++) {
      clock.advance(61 * 60_000); // a new rate-limit window: each sequence prepares at most 6 cards
      const values: number[] = await asActor(owner, async (ctx, actor) => {
        const seen = [(await readRules(ctx))!.discountLimitPercent];
        const apply = async (id: Id<'staffTaskChanges'>) => {
          expect(await confirmChange(ctx, actor, { changeId: id }, { tasks })).toMatchObject({ status: 'confirmed' });
          seen.push((await readRules(ctx))!.discountLimitPercent);
        };
        const card = await prepareChange(ctx, actor, { kind: 'set_discount_limit', args: { percent: Math.floor(random() * 10_001) }, source: 'menu' }, { tasks });
        await apply(card.changeId);
        // Undo, then redo (undo of the undo), and so on: an odd number of undos ends where it started.
        const chain = [card.changeId];
        for (let undos = 1 + 2 * Math.floor(random() * 3); undos > 0; undos--) {
          if (chain.length > 1 && random() < 0.5) {
            // An older link was already undone; that refusal writes nothing, so the run carries on.
            const older = chain[Math.floor(random() * (chain.length - 1))];
            await expect(prepareUndo(ctx, actor, { changeId: older }, { tasks })).rejects.toEqual(refusal('already_undone'));
          }
          const undo = await prepareUndo(ctx, actor, { changeId: chain[chain.length - 1] }, { tasks });
          await apply(undo.changeId);
          chain.push(undo.changeId);
        }
        return seen;
      });
      expect(values[values.length - 1], `sequence ${sequence}: ${values.join(' → ')}`).toBe(start);
    }
    expect(await limit(t)).toBe(start);
  }, 60_000);
});

// ---------- Limits, outcomes and the AI path ----------

describe('Ask AI cards: limits, outcomes and the AI path', () => {
  it('refuses the 11th card in an hour with a retry time, and the 31st message', async () => {
    const { owner } = await setup();
    for (let i = 0; i < 10; i++) await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    const error = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } }).catch((caught: unknown) => caught);
    expect(error).toEqual(refusal('rate_limited'));
    const { retryAt } = (error as { data: { retryAt: number } }).data;
    expect(retryAt).toBeGreaterThan(Date.now());
    expect(retryAt).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
    clock.advance(60 * 60_000);
    await expect(owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } })).resolves.toMatchObject({ changeId: expect.any(String) });
    for (let i = 0; i < 30; i++) await asActor(owner, (ctx, actor) => limitMessage(ctx, actor));
    await expect(asActor(owner, (ctx, actor) => limitMessage(ctx, actor))).rejects.toEqual(refusal('rate_limited'));
  });

  it('stores an outcome on every resolution and gives the model a note for each', async () => {
    const { t, owner } = await setup();
    const e = engine(owner);
    const shown = await e.prepare({ percent: 1100 }, { threadId: await newThread(t, OWNER) });
    const confirmed = await e.prepare({ percent: 1200 });
    await e.confirm(confirmed.changeId);
    const cancelled = await e.prepare({ percent: 1300 });
    await e.cancel(cancelled.changeId);
    const replaced = await e.prepare({ percent: 1400 });
    const edited = await e.prepare({ percent: 1500 }, { editOf: replaced.changeId });
    const stale = edited;
    await owner.mutation(api.settings.cashierRules.updateCashierRules, { expectedRevision: 2, discountLimitPercent: 1600, voidPaidSale: 'manager', customPrice: 'manager', paymentFix: 'manager' });
    await e.confirm(stale.changeId);
    const tampered = await e.prepare({ percent: 1700 });
    await t.run(ctx => ctx.db.patch(tampered.changeId, { argsDigest: '0'.repeat(64) }));
    await e.confirm(tampered.changeId);
    const undone = await e.prepare({ percent: 1800 });
    await e.confirm(undone.changeId);
    await e.confirm((await e.undo(undone.changeId)).changeId);
    const expired = await e.prepare({ percent: 1900 });
    clock.advance(CHANGE_TTL_MS);
    await e.confirm(expired.changeId);

    const note = async (id: Id<'staffTaskChanges'>) => outcomeNote(await change(t, id), Date.now());
    expect(await t.run(async ctx => (await ctx.db.query('staffTaskChanges').collect()).every((row: Doc<'staffTaskChanges'>) => typeof row.outcome.kind === 'string' && row.outcome.at > 0))).toBe(true);
    expect(await note(shown.changeId)).toBe('The card expired before the owner confirmed it; nothing ran. Prepare it again only if they still want it.');
    clock.advance(-CHANGE_TTL_MS);
    expect(await note(shown.changeId)).toBe("Card shown to the owner; nothing has run yet. Don't say it is done.");
    expect(await note(confirmed.changeId)).toBe('Done: discountLimit 1000 → 1200.');
    expect(await note(cancelled.changeId)).toBe('The owner cancelled this change. Do not prepare it again unless they ask.');
    expect(await note(replaced.changeId)).toBe("The owner edited this change before it ran. The new card is the one to follow; don't re-issue your original call.");
    expect(await note(stale.changeId)).toMatch(/^Nothing ran: what the card showed changed .*\(changed_since\)/);
    expect(await note(tampered.changeId)).toMatch(/^Nothing ran: the card could not be confirmed \(digest_mismatch\)/);
    expect(await note(undone.changeId)).toMatch(/^This change ran \(discountLimit 1600 → 1800\), then the owner undid it/);
    expect(await change(t, expired.changeId)).toMatchObject({ status: 'expired', outcome: { kind: 'expired' } });
  });

  it('prepares AI cards with the thread owner\'s live grant only', async () => {
    const { t, owner } = await setup();
    const { threadId, messageId } = await newTurn(t, OWNER);
    const { changeId } = await t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { kind: 'resume_waiting_email', args: {} } });
    expect(await change(t, changeId)).toMatchObject({ status: 'pending', source: 'assistant', threadId, requesterEmail: OWNER.email });
    expect(await owner.query(api.concierge.staffTasks.changes.recent, { paginationOpts: { numItems: 10, cursor: null } })).toMatchObject({ page: [{ _id: changeId, mine: true }] });
    await t.run(async ctx => {
      const grant = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', OWNER.tokenIdentifier)).unique();
      await ctx.db.patch(grant!._id, { role: 'manager', branchIds: [await seedTestBranch(ctx)] });
    });
    await expect(t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { kind: 'resume_waiting_email', args: {} } })).rejects.toEqual(refusal('not_authorized'));
  });

  it('lists every owner\'s changes from the last 30 days, with who asked by name and `mine`', async () => {
    const { t, owner, partner } = await setup();
    await nameGrant(t, OWNER, 'Kai');
    const old = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    clock.advance(UNDO_WINDOW_MS + 1);
    const fresh = await owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    const theirs = await partner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    const { page } = await owner.query(api.concierge.staffTasks.changes.recent, { paginationOpts: { numItems: 10, cursor: null } });
    expect(page).toEqual([
      expect.objectContaining({ _id: theirs.changeId, mine: false, requesterName: null }),
      expect.objectContaining({ _id: fresh.changeId, mine: true, requesterName: 'Kai' }),
    ]);
    expect(page.map(row => row._id)).not.toContain(old.changeId);
    for (const row of page) expect(row).not.toHaveProperty('requesterEmail');
  });

  it('pages with plain cursors, drops rows older than 30 days, and ends where the window ends', async () => {
    const { owner } = await setup();
    const prepare = () => owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind: 'resume_waiting_email', args: {} } });
    const old = await prepare();
    clock.advance(UNDO_WINDOW_MS + 1);
    const [a, b, c] = [await prepare(), await prepare(), await prepare()];
    const recent = (paginationOpts: { numItems: number; cursor: string | null; endCursor?: string }) =>
      owner.query(api.concierge.staffTasks.changes.recent, { paginationOpts });
    const first = await recent({ numItems: 2, cursor: null });
    expect(first.page.map(row => row._id)).toEqual([c.changeId, b.changeId]);
    expect(first.isDone).toBe(false);
    // A subscribed first page re-runs with the end cursor of its first run, at a later time, after writes.
    clock.advance(60_000);
    await owner.mutation(api.concierge.staffTasks.changes.cancel, { changeId: c.changeId });
    const rerun = await recent({ numItems: 2, cursor: null, endCursor: first.continueCursor });
    expect(rerun.page.map(row => [row._id, row.status])).toEqual([[c.changeId, 'cancelled'], [b.changeId, 'replaced']]);
    // The second page reaches the row older than 30 days: it is left out and the list ends there.
    const second = await recent({ numItems: 2, cursor: first.continueCursor });
    expect(second.page.map(row => row._id)).toEqual([a.changeId]);
    expect(second.page.map(row => row._id)).not.toContain(old.changeId);
    expect(second.isDone).toBe(true);
  });

  it('matches typed values exactly, ignoring outer and repeated spaces', () => {
    expect(typedMatches('RD-65 2026', ' RD-65  2026 ')).toBe(true);
    expect(typedMatches('RD-65', 'rd-65')).toBe(false);
    expect(typedMatches('', '')).toBe(false);
    expect(typedMatches('RD-65', undefined)).toBe(false);
  });

  it('finds a value the owner wrote only as a whole value with a digit, never part of a longer one', () => {
    const said = 'The Revenue Department approved it: ref RD 0702/2569-118. It starts 1 January.';
    expect(ownerWroteValue(said, 'RD 0702/2569-118')).toBe(true);
    expect(ownerWroteValue(said, ' RD  0702/2569-118 ')).toBe(true);
    expect(ownerWroteValue('(RD-65/2026)', 'RD-65/2026')).toBe(true);
    // No digit, too short, or joined to more letters, digits or a reference's own separators.
    for (const value of ['approved', '1', 'RD 0702/2569-11', 'RD 0702/2569', '0702', '2569-118', 'D 0702/2569-118']) {
      expect(ownerWroteValue(said, value), value).toBe(false);
    }
    expect(ownerWroteValue('ref RD-65/2026', 'rd-65/2026')).toBe(false);
  });

  it('finds an email the owner wrote only as the whole address, in any capitals and beside letters written without spaces', () => {
    const email = 'kanya@example.com';
    for (const said of ['Invite Kanya@Example.com.', "add 'kanya@example.com', please", '<kanya@example.com>', 'เชิญkanya@example.comเป็นแคชเชียร์', '请邀请kanya@example.com。', 'kanya＠example.com']) {
      expect(ownerWroteEmail(said, email), said).toBe(true);
    }
    for (const said of ['Invite Kanya', 'xkanya@example.com', 'a.kanya@example.com', 'kanya@example.com.au', 'kanya@example.community', 'k\u0430nya@example.com', 'kanya at example.com', '']) {
      expect(ownerWroteEmail(said, email), said).toBe(false);
    }
    expect(ownerWroteEmail('kanya', 'kanya')).toBe(false);
  });
});

// ---------- Review round 1: the engine's own guards ----------

describe('Ask AI cards: engine guards', () => {
  it('lets the chat prepare only tasks offered to it that stay inside the resort', async () => {
    const { t, owner } = await setup();
    const { threadId, messageId } = await newTurn(t, OWNER);
    await expect(engine(owner).prepare({ percent: 2000 }, { source: 'assistant', threadId })).rejects.toEqual(refusal('not_offered_to_ai'));
    await expect(engine(owner).prepare({ percent: 2000 }, { kind: 'set_discount_limit_open', source: 'assistant', threadId })).rejects.toEqual(refusal('not_offered_to_ai'));
    const { changeId } = await engine(owner).prepare({ percent: 2000 });
    await engine(owner).confirm(changeId);
    await expect(engine(owner).undo(changeId, { source: 'assistant', threadId })).rejects.toEqual(refusal('not_offered_to_ai'));
    // The menu may still prepare both, and the chat the pilot.
    await expect(engine(owner).prepare({ percent: 2100 }, { kind: 'set_discount_limit_open' })).resolves.toMatchObject({ changeId: expect.any(String) });
    await expect(t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { kind: 'resume_waiting_email', args: {} } })).resolves.toMatchObject({ changeId: expect.any(String) });
  });

  it('refuses AI cards during maintenance with the access builders\' code', async () => {
    const { t } = await setup();
    const { threadId, messageId } = await newTurn(t, OWNER);
    vi.stubEnv('ARCH_RESET_PAUSED', '1');
    await expect(t.mutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request: { kind: 'resume_waiting_email', args: {} } })).rejects.toEqual(refusal('MAINTENANCE'));
  });

  it('rolls back a reversible task that finishes without its undo payload, at Confirm and in a continuation', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 }, { kind: 'set_discount_limit_no_undo' });
    await expect(engine(owner).confirm(changeId)).rejects.toThrow('without its undo payload');
    expect((await change(t, changeId)).status).toBe('pending');
    expect(await limit(t)).toBe(1000);
    const running = await engine(owner).prepare({ percent: 2600 });
    await t.run(ctx => ctx.db.patch(running.changeId, { status: 'running', claimedAt: Date.now(), progress: { step: 1, updatedAt: Date.now(), rows: [], state: {} } }));
    await expect(t.run(async ctx => await finishRunning(ctx, (await ctx.db.get(running.changeId))!, { result: { rows: [] } }))).rejects.toThrow('without its undo payload');
    expect((await change(t, running.changeId)).status).toBe('running');
  });

  it('refuses a high-impact card whose typed value is missing or blank', async () => {
    const { owner } = await setup();
    const typed = (args: Record<string, unknown>) => engine(owner).prepare(args, { kind: 'set_discount_limit_typed' });
    await expect(typed({ percent: 2500 })).rejects.toEqual(refusal('invalid_args'));
    await expect(typed({ percent: 2500, reference: '' })).rejects.toEqual(refusal('invalid_args'));
    await expect(typed({ percent: 2500, reference: ' \u3000 \t' })).rejects.toEqual(refusal('invalid_args'));
    // Confirm accepts at most 200 typed characters, so a longer value could never be confirmed.
    await expect(typed({ percent: 2500, reference: 'R'.repeat(201) })).rejects.toEqual(refusal('invalid_args'));
    await expect(typed({ percent: 2500, reference: `  ${'R'.repeat(200)}  ` })).resolves.toMatchObject({ changeId: expect.any(String) });
    await expect(typed({ percent: 2500, reference: 'RD-1' })).resolves.toMatchObject({ card: { typedLabel: 'reference' } });
  });

  it('edits only a card that is still pending', async () => {
    const { owner } = await setup();
    const confirmed = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(confirmed.changeId);
    await expect(engine(owner).prepare({ percent: 2600 }, { editOf: confirmed.changeId })).rejects.toEqual(refusal('not_pending'));
    const cancelled = await engine(owner).prepare({ percent: 2700 });
    await engine(owner).cancel(cancelled.changeId);
    await expect(engine(owner).prepare({ percent: 2800 }, { editOf: cancelled.changeId })).rejects.toEqual(refusal('not_pending'));
  });

  it('runs previews on a read-only context: a preview that writes fails and writes nothing', async () => {
    const { t, owner } = await setup();
    await expect(engine(owner).prepare({ percent: 2500 }, { kind: 'set_discount_limit_sneaky' })).rejects.toThrow('Task previews only read');
    expect(await limit(t)).toBe(1000);
    expect(await t.run(ctx => ctx.db.query('staffTaskChanges').collect())).toEqual([]);
  });

  it('binds an undo card to the change it reverses (undoOf is in the digest)', async () => {
    const { t, owner } = await setup();
    const first = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(first.changeId);
    const other = await engine(owner).prepare({ percent: 2600 });
    await engine(owner).confirm(other.changeId);
    const undo = await engine(owner).undo(other.changeId);
    await t.run(ctx => ctx.db.patch(undo.changeId, { undoOf: first.changeId }));
    expect(await engine(owner).confirm(undo.changeId)).toEqual({ status: 'failed', refusal: 'digest_mismatch' });
    expect(await limit(t)).toBe(2600);
    expect((await change(t, first.changeId)).undoneBy).toBeUndefined();
  });

  // Each of the next four fails if its engine check is removed (checked by hand when written):
  // requireTaskAccess in confirmChange, requireTaskAccess in prepareUndo, the undo rule re-run at Confirm.
  it('stops a Confirm when the asker lost the task\'s capability after preparing it', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await demoteToManager(t, OWNER);
    await expect(engine(owner).confirm(changeId)).rejects.toEqual(refusal('not_authorized'));
    expect((await change(t, changeId)).status).toBe('pending');
    expect(await limit(t)).toBe(1000);
  });

  it('stops an undo by the maker once they lost the task\'s capability', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(changeId);
    await demoteToManager(t, OWNER);
    await expect(engine(owner).undo(changeId)).rejects.toEqual(refusal('not_authorized'));
    expect(await t.run(async ctx => (await ctx.db.query('staffTaskChanges').collect()).length)).toBe(1);
  });

  it('re-runs the undo rule at Confirm: a second undo card for the same change goes stale', async () => {
    const { t, owner } = await setup();
    const { changeId } = await engine(owner).prepare({ percent: 2500 });
    await engine(owner).confirm(changeId);
    // Two pending undo cards for one change, in two threads (so neither replaces the other).
    const one = await engine(owner).undo(changeId, { threadId: await newThread(t, OWNER) });
    const two = await engine(owner).undo(changeId, { threadId: await newThread(t, OWNER) });
    expect(await engine(owner).confirm(one.changeId)).toMatchObject({ status: 'confirmed' });
    expect(await engine(owner).confirm(two.changeId)).toEqual({ status: 'stale', refusal: 'already_undone' });
    expect(await limit(t)).toBe(1000);
  });

  it('re-runs the undo rule at Confirm: an undo card confirmed after the 30 days goes stale', async () => {
    const { t, owner } = await setup();
    // Prepared a minute inside the 30 days, confirmed a minute after: too late, nothing runs.
    const late = await engine(owner).prepare({ percent: 3000 });
    await engine(owner).confirm(late.changeId);
    clock.advance(UNDO_WINDOW_MS - 60_000);
    const undo = await engine(owner).undo(late.changeId);
    clock.advance(2 * 60_000);
    expect(await engine(owner).confirm(undo.changeId)).toEqual({ status: 'stale', refusal: 'window_passed' });
    expect(await limit(t)).toBe(3000);
  });
});
