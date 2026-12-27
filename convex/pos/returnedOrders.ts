import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalMutation } from '../auth/model';
import { cameBack, RETURNED_BACKFILL, returnedBackfilled } from './private/returnedOrders';

const BATCH = 100;

/**
 * Operator command, once after the deploy that added `orders.returned`: marks earlier returned orders,
 * oldest first, scheduling its own next batch. Safe while people work and safe to run again: it only
 * ever adds the mark. Until the last batch, Returned lists from the orders themselves.
 */
export const backfill = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.object({ marked: v.number(), isDone: v.boolean() }),
  handler: async (ctx, { cursor }) => {
    const result = await ctx.db.query('orders').paginate({ numItems: BATCH, cursor: cursor ?? null });
    let marked = 0;
    for (const order of result.page) {
      if (order.returned || order.status !== 'paid' || !order.hasItems || !await cameBack(ctx, order)) continue;
      await ctx.db.patch(order._id, { returned: true });
      marked++;
    }
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.pos.returnedOrders.backfill, { cursor: result.continueCursor });
    else if (!await returnedBackfilled(ctx)) await ctx.db.insert('listBackfills', { name: RETURNED_BACKFILL });
    return { marked, isDone: result.isDone };
  },
});
