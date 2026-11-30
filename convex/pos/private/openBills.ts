import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { stillToCollect } from '../../shared/orderMath';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';

/**
 * What an open bill still owes, as Checkout shows it: the due from the bill's rows (receiptTotals,
 * the same totals getOrder returns: discounts, the coupon's row shares and deposits paid elsewhere),
 * less what a payment in progress has already taken (stillToCollect, Checkout's still to charge).
 * A payment that stopped collecting (refused, or being recovered) can't be priced from here, so
 * `check` says the bill needs checking in Checkout. Reads: one range of at most 100 rows and one get.
 */
export async function openBillDue(ctx: QueryCtx, order: Doc<'orders'>) {
	const budget = readBudget(ctx);
	budget.range();
	const lines = await orderLines(ctx, order._id);
	for (const line of lines) budget.document(line);
	const due = receiptTotals(order, lines).due;
	if (!order.activeAttemptId) return { due, paying: false, check: false };
	budget.range();
	const attempt = await ctx.db.get(order.activeAttemptId);
	if (attempt) budget.document(attempt);
	// As getOrder: an attempt that isn't this order's is no payment in progress.
	if (!attempt || attempt.orderId !== order._id) return { due, paying: false, check: false };
	if (attempt.status !== 'collecting') return { due, paying: true, check: true };
	return { due: stillToCollect(attempt.reviewedRequest.due, attempt.reviewedRequest.vouchers, attempt.legs), paying: true, check: false };
}
