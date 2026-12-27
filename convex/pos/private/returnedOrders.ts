import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readOrderProjection } from './orderLifecycle';
import { orderRefundTotal } from './orderRefunds';

/**
 * Orders › Returned reads `orders.returned` from its own index. Every write that makes `cameBack`
 * true sets it (authorizeReturn and recordReturnPayout in returnModel, executeOrderRefund), and
 * nothing undoes it: money given back and completed returns stay.
 */

/** The `listBackfills` row that says every earlier order has been checked. */
export const RETURNED_BACKFILL = 'returnedOrders';

export async function returnedBackfilled(ctx: QueryCtx) {
  return Boolean(await ctx.db.query('listBackfills').withIndex('by_name', q => q.eq('name', RETURNED_BACKFILL)).first());
}

/** The same rule from the source records, for the backfill and for orders listed before it has run. */
export async function cameBack(ctx: QueryCtx, order: Doc<'orders'>, refunded?: number) {
  if ((refunded ?? order.returnedTotal ?? await orderRefundTotal(ctx, order._id)) > 0 || (order.rowReturnedTotal ?? 0) > 0) return true;
  // A completed return can restore an entitlement without changing the financial totals.
  if (order.returnedTotal === undefined) return false;
  return Boolean(await readOrderProjection(ctx, () => ctx.db.query('orderReturns')
    .withIndex('by_orderId_and_status', q => q.eq('orderId', order._id).eq('status', 'completed')).first()));
}
