import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { stillToCollect } from '../../shared/orderMath';
import { directPanelsHold, orderDirectPanels } from './directPanels';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';
import { isSourceRow, orderReads, sourceIssue, type JoinTable, type OrderReads } from './orderModel';
import { needsPaymentCheck } from './paymentAttempt';
import { couponCheck } from './paymentReview';
import { pendingApproval } from './staffApprovalState';

/**
 * Where an open bill stands for the Customers Unpaid amount. Only `due` and `paying` are added up:
 * - `checkPayment`: Checkout would ask staff to check or recover a payment first (a part whose outcome
 *   isn't known, a refused or recovering payment, or, from the payments cutover on, a registered
 *   direct pay panel: directPanelsHold), so what is left can't be known from here;
 * - `awaitingApproval`: a manager request is still pending (pendingApproval), so payment is refused;
 * - `couponReview`: the coupon no longer fits, or its saving changed (couponCheck, or the problem
 *   stored on the order), so payment is refused until staff check it;
 * - `reviewRows`: a stay, appointment or fee row changed since it was added (Checkout's sourceIssue),
 *   so the bill's total is an old quote until staff update it;
 * - `unchecked`: the read budget ran out before the bill could be checked.
 */
export type BillState = 'due' | 'paying' | 'checkPayment' | 'awaitingApproval' | 'couponReview' | 'reviewRows' | 'unchecked';

/** The payment settings a bill's checks depend on, read once per call. */
export type BillSettings = { cutover: boolean; attempts: boolean };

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
 * what a payment in progress has taken (stillToCollect, Checkout's still to collect), and whether
 * Checkout would take payment on it as it stands (the same checks it runs, read-only).
 * Reads: the bill's rows (one range of at most 100), its attempt or direct panels (one get or one
 * range of at most 16), its pending requests (at most 201), its coupon, and each source row's joins
 * through `reads`, all within the read budget.
 */
export async function openBillDue(ctx: QueryCtx, order: Doc<'orders'>, reads: OrderReads, settings: BillSettings): Promise<{ due: number; state: BillState }> {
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
		} else if (settings.cutover && directPanelsHold(true, await orderDirectPanels(ctx, order._id))) {
			return { due, state: 'checkPayment' };
		}
		if (await pendingApproval(ctx, order._id)) return { due: still, state: 'awaitingApproval' };
		if (order.promotion) {
			// The coupon and its versions: up to three reads, counted here.
			budget.range(); budget.range(); budget.range();
			if (order.promotion.problem || await couponCheck(ctx, order, lines, settings.attempts, reads.booking)) return { due: still, state: 'couponReview' };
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
