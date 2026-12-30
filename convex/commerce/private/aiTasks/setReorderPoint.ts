import { v } from 'convex/values';
import type { Id } from '../../../_generated/dataModel';
import type { CardRow } from '../../../shared/staffTasks';
import { refuse } from '../../../shared/refuse';
import { defineStaffTask, refuseChangedSince, type StaffTaskUndo } from '../../../concierge/aiTaskContract';
import { writeReorderPoint } from '../reorderPoint';
import { checkReorderPointTask } from '../stockTasks';
import { BRANCH_PARAMETER, ITEM_PARAMETER, row, STOCK_TASK_FLAGS, undoTargetOf, UNITS_PARAMETER } from './stockParts';

/**
 * Ask AI task: set the reorder point of one item at a branch (Balances' row menu), by the screen's own write and the
 * stock lead role. Undo puts the point back while nobody has changed it since. No stock moves.
 */
const args = v.object({ branch_id: v.id('branches'), variant_id: v.id('productVariants'), quantity: v.number() });

const pointRow = (before: number | null, after: number | null): CardRow => {
  const value = (point: number | null) => point === null
    ? { type: 'choice' as const, choice: 'none' } : { type: 'count' as const, count: point };
  return { label: 'reorderPoint', before: value(before), value: value(after) };
};

const undoPayload = (branchId: Id<'branches'>, variantId: Id<'productVariants'>, revisionAfter: number, before: number | null): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'stockReorderPoints', id: variantId, revisionAfter, before: { branchId, quantity: before } }] });

/** The point an undo payload puts back: which one, at which revision. */
function pointOf(stored: StaffTaskUndo) {
  const target = undoTargetOf(stored, 'stockReorderPoints');
  const { branchId, quantity } = target.before;
  if (typeof branchId !== 'string' || (quantity !== null && typeof quantity !== 'number')) refuse('invalid_args', 'This can’t be undone here. Change it back by hand.');
  return { change: { branchId: branchId as Id<'branches'>, variantId: target.id, quantity }, revision: target.revisionAfter };
}

export const setReorderPointTask = defineStaffTask({
  kind: 'set_reorder_point',
  op: 'update',
  capability: 'checkout',
  // Ask AI is for owners, and on top of that needs the stock lead role at the branch.
  ownerOnly: true,
  impact: 'normal',
  annotations: STOCK_TASK_FLAGS,
  offeredToAi: false,
  description: 'Set the reorder point of one stock item at a branch: Balances flags the item as low at or below it.',
  args,
  toolParameters: {
    type: 'object',
    properties: { branch_id: BRANCH_PARAMETER, variant_id: ITEM_PARAMETER, quantity: UNITS_PARAMETER },
    required: ['branch_id', 'variant_id', 'quantity'],
    additionalProperties: false,
  },
  readTools: [],
  async preview(ctx, actor, request) {
    const { branch_id: branchId, variant_id: variantId, quantity } = request;
    const point = await checkReorderPointTask(ctx, actor, { branchId, variantId, quantity });
    if (point.before === quantity) refuse('reorder_point_unchanged', 'The reorder point is already this number.');
    return {
      rows: [row('stockBranch', point.branchName), row('stockItem', point.item), pointRow(point.before, quantity)],
      expect: { revision: point.revision, before: point.before },
    };
  },
  async run(ctx, actor, request, expect) {
    const { branch_id: branchId, variant_id: variantId, quantity } = request;
    const revision = await writeReorderPoint(ctx, actor, { branchId, variantId, quantity, expectedRevision: Number(expect.revision) });
    if (revision === null) refuse('reorder_point_unchanged', 'The reorder point is already this number.');
    const before = expect.before as number | null;
    return { result: { rows: [pointRow(before, quantity)] }, undo: undoPayload(branchId, variantId, revision, before) };
  },
  reverse: {
    async preview(ctx, actor, stored) {
      const { change, revision } = pointOf(stored);
      const point = await checkReorderPointTask(ctx, actor, change);
      if (point.revision !== revision) refuseChangedSince();
      return {
        rows: [row('stockBranch', point.branchName), row('stockItem', point.item), pointRow(point.before, change.quantity)],
        expect: { revision, before: point.before },
      };
    },
    async run(ctx, actor, stored, expect) {
      const { change, revision } = pointOf(stored);
      const written = await writeReorderPoint(ctx, actor, { ...change, expectedRevision: revision });
      if (written === null) refuseChangedSince();
      const before = expect.before as number | null;
      return { result: { rows: [pointRow(before, change.quantity)] }, undo: undoPayload(change.branchId, change.variantId, written, before) };
    },
  },
});
