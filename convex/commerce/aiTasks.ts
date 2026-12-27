import { v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { changeCostMethodTask } from './private/aiTasks/changeCostMethod';
import { clearDuplicateSku, conflictsForForm, conflictValidator } from './private/aiTasks/clearDuplicateSku';
import { draftTransfer } from './private/aiTasks/draftTransfer';
import { requestStock } from './private/aiTasks/requestStock';
import { setReorderPointTask } from './private/aiTasks/setReorderPoint';

/** The Ask AI jobs of this module, listed in convex/aiTasks.ts. */
export const commerceAiTasks = [clearDuplicateSku, changeCostMethodTask, requestStock, setReorderPointTask, draftTransfer];

/**
 * The Tasks menu form's lookup (ClearDuplicateSkuForm): the duplicates of a typed SKU, or of the SKUs of variants
 * whose name matches, for a person who may prepare the task.
 * `ready: false` while imported variants wait for the search backfill: the form says so instead of a list.
 */
export const findConflicts = staffQuery({
  capability: 'operations',
  args: { search: v.string() },
  returns: v.object({ ready: v.boolean(), conflicts: v.array(conflictValidator) }),
  handler: async (ctx, { search }) => await conflictsForForm(ctx, ctx.staff, search),
});
