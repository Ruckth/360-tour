import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import { isLowAt, readStockLevel } from './private/stockLedger';

const BATCH = 100;

/**
 * Operator command, once after the deploy that added `stockReorderPoints.low`: marks the points that
 * have no mark yet, scheduling its own next batch. Safe while people work and safe to run again: it
 * works each mark out anew and writes only one that is missing or wrong.
 * Until a branch has no unmarked point, its Low stock list checks every point as before.
 */
export const backfill = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.object({ marked: v.number(), isDone: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const result = await ctx.db.query('stockReorderPoints').paginate({ numItems: BATCH, cursor: cursor ?? null });
    let marked = 0;
    for (const point of result.page) {
      const level = await readStockLevel(ctx, point.branchId, point.variantId);
      const low = isLowAt(level?.onHand, point.quantity);
      if (point.low === low) continue;
      await ctx.db.patch(point._id, { low });
      marked++;
    }
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.commerce.stockLowMarks.backfill, { cursor: result.continueCursor });
    return { marked, isDone: result.isDone };
  },
});
