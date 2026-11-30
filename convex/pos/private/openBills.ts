import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { stillToCollect } from '../../shared/orderMath';
import { orderDirectPanels } from './directPanels';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';
import { isSourceRow, orderReads, sourceIssue, type JoinTable, type OrderReads } from './orderModel';
import { needsPaymentCheck } from './paymentAttempt';

/**
 * Where an open bill stands for the Customers Unpaid amount. Only `due` and `paying` are added up:
 * - `checkPayment`: Checkout would ask staff to check or recover a payment first (a part whose outcome
 *   isn't known, a refused or recovering payment, or, from the payments cutover on, a direct pay panel
 *   whose instruction may already have been paid), so what is left can't be known from here;
 * - `reviewRows`: a stay, appointment or fee row changed since it was added (Checkout's sourceIssue),
 *   so the bill's total is an old quote until staff update it;
 * - `unchecked`: the read budget ran out before the bill could be checked.
 */
export type BillState = 'due' | 'paying' | 'checkPayment' | 'reviewRows' | 'unchecked';

/** Source joins counted against the read budget, sharing one cache across the bills of a call. */
export function countedReads(ctx: QueryCtx): OrderReads {
	const budget = readBudget(ctx);
	const reads = orderReads(ctx);
	const count = <T extends JoinTable>(read: (id: Id<T>) => Promise<Doc<T> | null>) => async (id: Id<T>) => {
		budget.range();
		const doc = await read(id);
		if (doc) budget.document(doc);
		return doc;
	};
	return { booking: count(reads.booking), property: count(reads.property), appointment: count(reads.appointment), service: count(reads.service) };
}

/**
 * What an open bill still owes, as Checkout shows it: the due from the bill's rows (receiptTotals,
 * the totals getOrder returns: discounts, the coupon's row shares and deposits paid elsewhere), less
 * what a payment in progress has taken (stillToCollect, Checkout's still to collect). `cutover`: the
 * payments cutover has started, so a registered direct pay panel must be checked first.
 * Reads: the bill's rows (one range of at most 100), its attempt or direct panels (one get or one
 * range of at most 16), and each source row's joins through `reads`.
 */
export async function openBillDue(ctx: QueryCtx, order: Doc<'orders'>, reads: OrderReads, cutover: boolean): Promise<{ due: number; state: BillState }> {
	const budget = readBudget(ctx);
	budget.range();
	const lines = await orderLines(ctx, order._id);
	for (const line of lines) budget.document(line);
	const due = receiptTotals(order, lines).due;
	let state: BillState = 'due';
	let still = due;
	try {
		const attempt = order.activeAttemptId ? await ctx.db.get(order.activeAttemptId) : null;
		if (order.activeAttemptId) budget.range();
		if (attempt) budget.document(attempt);
		// As getOrder: an attempt that isn't this order's is no payment in progress.
		if (attempt && attempt.orderId === order._id) {
			// Checkout's desk asks to check any part whose outcome isn't known, and recovers anything but collecting.
			if (attempt.status !== 'collecting' || attempt.legs.some(needsPaymentCheck)) return { due, state: 'checkPayment' };
			still = stillToCollect(attempt.reviewedRequest.due, attempt.reviewedRequest.vouchers, attempt.legs);
			state = 'paying';
		} else if (cutover && (await orderDirectPanels(ctx, order._id)).some(panel => 'instruction' in panel && panel.instruction !== undefined)) {
			return { due, state: 'checkPayment' };
		}
		for (const line of lines.filter(isSourceRow)) {
			if (budget.exhausted) return { due: still, state: 'unchecked' };
			if (await sourceIssue(ctx, line, reads, true)) return { due: still, state: 'reviewRows' };
		}
	} catch {
		// A spent budget (the payment reads refuse past it) or an unreadable fee history: leave the bill out rather than guess.
		return { due: still, state: 'unchecked' };
	}
	return { due: still, state: budget.exhausted ? 'unchecked' : state };
}
