import { v, type PropertyValidators } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { appendRecordHistory } from '../audit/model';
import type { StaffActor } from '../auth/model';
import { refuseChangedSince } from '../concierge/staffTasks/lifecycle';
import type * as Registry from '../concierge/staffTasks/registry';
import { defineStaffTask, type AnyStaffTask, type TaskReadCtx } from '../concierge/staffTasks/task';
import type { StaffTaskUndo } from '../concierge/staffTasks/validators';
import { refuse } from '../shared/refuse';

/** The fixture task's own undo payload (record revisions and before-values); other kinds belong to real tasks. */
function fieldTargets(undo: StaffTaskUndo) {
  if (undo.type !== 'fields') throw new Error('Expected a fields undo payload');
  return undo.targets;
}

/**
 * Ask AI chat test fixtures (never deployed: *.test-support files are not Convex modules). A reversible task the
 * AI may prepare, with a read tool over product names, plus two tasks the AI must never be offered.
 * Tests swap them into the registry with vi.mock and fixtureRegistry().
 */

const readRules = (ctx: TaskReadCtx | MutationCtx) => ctx.db.query('cashierRules').withIndex('by_key', q => q.eq('key', 'default')).unique();
const limitRow = (before: number, after: number) => [{ label: 'discountLimit', before: { type: 'count' as const, count: before }, value: { type: 'count' as const, count: after } }];

async function writeLimit(ctx: MutationCtx, actor: StaffActor, percent: number, changeId: Id<'staffTaskChanges'>) {
  const row = await readRules(ctx);
  if (!row) refuse('not_found', 'No cashier rules');
  const revision = row.revision + 1;
  await ctx.db.patch(row._id, { discountLimitPercent: percent, revision, updatedAt: Date.now(), updatedByEmail: actor.email });
  await appendRecordHistory(ctx, {
    entityType: 'cashierRules', entityId: row._id, actor: actor.email, kind: 'updated',
    before: { discountLimitPercent: row.discountLimitPercent }, after: { discountLimitPercent: percent }, origin: { via: 'askAi', changeId },
  });
  const undo: StaffTaskUndo = { type: 'fields', targets: [{ table: 'cashierRules', id: row._id, revisionAfter: revision, before: { discountLimitPercent: row.discountLimitPercent } }] };
  return { result: { rows: limitRow(row.discountLimitPercent, percent) }, undo };
}

const flags = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const discountTask = defineStaffTask({
  kind: 'set_discount_limit',
  op: 'update', capability: 'settings', ownerOnly: false, impact: 'normal', offeredToAi: true,
  annotations: flags,
  description: 'Test fixture: set the cashier discount limit, in basis points.',
  args: v.object({ percent: v.number() }),
  toolParameters: { type: 'object', properties: { percent: { type: 'number' } }, required: ['percent'], additionalProperties: false },
  readTools: [{
    name: 'find_products',
    description: 'Test fixture: finds products by name.',
    annotations: { ...flags, readOnlyHint: true },
    args: v.object({ query: v.string() }),
    toolParameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    async read(ctx, _actor, { query }) {
      const rows = await ctx.db.query('products').take(50);
      const needle = String(query).toLowerCase();
      return { products: rows.filter(row => row.name.toLowerCase().includes(needle)).map(row => ({ id: row._id, name: row.name })) };
    },
  }],
  async preview(ctx, _actor, { percent }) {
    const row = await readRules(ctx);
    if (!row) refuse('not_found', 'No cashier rules');
    return { rows: limitRow(row.discountLimitPercent, percent), expect: { revision: row.revision } };
  },
  async run(ctx, actor, { percent }, _expect, { changeId }) {
    return await writeLimit(ctx, actor, percent, changeId);
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const [target] = fieldTargets(undo);
      const row = await readRules(ctx);
      if (!row || row._id !== target.id || row.revision !== target.revisionAfter) refuseChangedSince();
      return { rows: limitRow(row.discountLimitPercent, Number(target.before.discountLimitPercent)), expect: { revision: row.revision } };
    },
    async run(ctx, actor, undo, _expect, { changeId }) {
      return await writeLimit(ctx, actor, Number(fieldTargets(undo)[0].before.discountLimitPercent), changeId);
    },
  },
});

const neverRuns = { async preview() { return refuse('fixture', 'Fixture task'); }, async run() { return refuse('fixture', 'Fixture task'); } };

/** Sends email to guests: outside-world, so never offered to the AI (and refused for it by the engine). */
export const emailGuestsTask = defineStaffTask({
  kind: 'email_all_guests', op: 'run', capability: 'chats', ownerOnly: true, impact: 'normal', offeredToAi: false,
  annotations: { ...flags, openWorldHint: true },
  description: 'Test fixture: emails every guest. Outside world, so never offered to the AI.',
  args: v.object({}), toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  readTools: [], irreversible: 'Emails cannot be unsent', ...neverRuns,
});

/** A Tasks-menu-only job. */
export const menuOnlyTask = defineStaffTask({
  kind: 'menu_only_job', op: 'run', capability: 'settings', ownerOnly: true, impact: 'normal', offeredToAi: false,
  annotations: flags,
  description: 'Test fixture: a job only the Tasks menu offers.',
  args: v.object({}), toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  readTools: [], irreversible: 'Fixture', ...neverRuns,
});

export const FIXTURE_TASKS: readonly AnyStaffTask[] = [discountTask, emailGuestsTask, menuOnlyTask];

/** The registry module with the fixtures added, for vi.mock('./concierge/staffTasks/registry'). */
export function fixtureRegistry(real: typeof Registry): typeof Registry {
  const tasks = [...real.TASKS, ...FIXTURE_TASKS];
  const member = (task: AnyStaffTask) => v.object({ kind: v.literal(task.kind), args: task.args as ReturnType<typeof v.object<PropertyValidators>> });
  return {
    ...real,
    TASKS: tasks,
    taskByKind: (kind, list = tasks) => real.taskByKind(kind, list),
    tasksFor: (actor, list = tasks) => real.tasksFor(actor, list),
    staffTaskRequest: v.union(...real.staffTaskRequest.members, ...FIXTURE_TASKS.map(member)) as unknown as typeof real.staffTaskRequest,
  };
}
