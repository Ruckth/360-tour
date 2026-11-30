import type { Doc, Id } from '../../_generated/dataModel';
import { ConvexError } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import type { CommerceSettings } from '../../commerce/model';
import { readBudget } from '../../lib/readBudget';
import { stillToCollect } from '../../shared/orderMath';
import { resortMidnight } from '../../shared/time';
import { directPanelsHold, orderDirectPanels } from './directPanels';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';
import { isSourceRow, orderReads, sourceIssue, type JoinTable, type OrderReads } from './orderModel';
import { needsPaymentCheck } from './paymentAttempt';
import { prepareCommercePayment } from './paymentCommerce';
import { couponCheck, isCommerceLine } from './paymentReview';
import { pendingApproval } from './staffApprovalState';

/**
 * Where an open bill stands for the Customers Unpaid amount. Only `due` and `paying` are added up:
 * - `checkPayment`: Checkout would ask staff to check or recover a payment first (a part whose outcome
 *   isn't known, a refused or recovering payment, or, from the payments cutover on, a registered
 *   direct pay panel: directPanelsHold), so what is left can't be known from here;
 * - `awaitingApproval`: a manager request is still pending (pendingApproval), so payment is refused;
 * - `couponReview`: the coupon no longer fits, or its saving changed (couponCheck, or the problem
 *   stored on the order), so payment is refused until staff check it;
 * - `reviewRows`: a stay, appointment or fee row changed since it was added (Checkout's sourceIssue), or
 *   a product, package or voucher row no longer matches the catalogue (the sale review that starts a
 *   payment: ROW_REFUSALS), so the bill's total is an old quote until staff update it;
 * - `unchecked`: the read budget ran out before the bill could be checked.
 */
export type BillState = 'due' | 'paying' | 'checkPayment' | 'awaitingApproval' | 'couponReview' | 'reviewRows' | 'unchecked';

/**
 * What a bill's checks depend on, read once per call: the commerce settings (and whether the payments
 * cutover started, or attempts take payments), the staff member asking, and their resort date.
 */
export type BillSettings = { commerce: CommerceSettings; cutover: boolean; attempts: boolean; actor: StaffActor; today: string };

/**
 * The sale review's refusals that mean a row must change before payment, so the bill's amount isn't
 * known yet. Its other refusals (a branch, a stock hold, a row limit) block taking payment now, but
 * the amount stays owed, so the bill still counts.
 */
const ROW_REFUSALS = new Set(['catalogue_changed', 'handover_changed', 'package_review_required', 'sale_disabled', 'voucher_face_value', 'coverage_changed']);

/**
 * The staff member the sale review plans as: the viewer at manager level, so who is looking never
 * changes Unpaid. A switch open to managers only, or a cashier limit, decides who may collect, which
 * only blocks collection; a switch turned off for everyone still means the row must go.
 */
export function planningActor(viewer: StaffActor): StaffActor {
	return { ...viewer, role: 'manager' };
}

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
/**
 * Whether the sale review that starts a payment (prepareCommercePayment, planning, read-only: its
 * writes are writeCommercePayment's) refuses a row of this bill, run as one payment of the whole due.
 */
async function saleRowsChanged(ctx: QueryCtx, order: Doc<'orders'>, lines: Doc<'orderLines'>[], settings: BillSettings, due: number) {
	try {
		await prepareCommercePayment(ctx, {
			order, lines, settings: settings.commerce, actor: planningActor(settings.actor), vouchers: [], planning: true, now: resortMidnight(settings.today),
			tenders: due > 0 ? [{ method: 'cash', amount: due }] : [], appointment: id => ctx.db.get(id),
		});
		return false;
	} catch (error) {
		if (!(error instanceof ConvexError)) throw error;
		const code = error.data && typeof error.data === 'object' && 'code' in error.data ? error.data.code : null;
		return typeof code === 'string' && ROW_REFUSALS.has(code);
	}
}

export async function openBillDue(ctx: QueryCtx, order: Doc<'orders'>, reads: OrderReads, settings: BillSettings): Promise<{ due: number; state: BillState }> {
	const budget = readBudget(ctx);
	budget.range();
	const lines = await orderLines(ctx, order._id);
	for (const line of lines) budget.document(line);
	const due = receiptTotals(order, lines).due;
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
			// Its amount was fixed when the payment started (rows, coupon and catalogue were reviewed then), so
			// only a manager request still waiting can hold it.
			return { due: still, state: await pendingApproval(ctx, order._id) ? 'awaitingApproval' : 'paying' };
		} else if (settings.cutover && directPanelsHold(true, await orderDirectPanels(ctx, order._id))) {
			return { due, state: 'checkPayment' };
		}
		if (await pendingApproval(ctx, order._id)) return { due: still, state: 'awaitingApproval' };
		if (order.promotion) {
			// The coupon and its versions: up to three reads, counted here.
			budget.range(); budget.range(); budget.range();
			if (order.promotion.problem || await couponCheck(ctx, order, lines, settings.attempts, reads.booking, settings.today)) return { due: still, state: 'couponReview' };
		}
		if (settings.attempts && lines.some(isCommerceLine) && await saleRowsChanged(ctx, order, lines, settings, due)) return { due: still, state: 'reviewRows' };
		for (const line of lines.filter(isSourceRow)) {
			if (budget.exhausted) return { due: still, state: 'unchecked' };
			if (await sourceIssue(ctx, line, reads, true)) return { due: still, state: 'reviewRows' };
		}
	} catch {
		// A spent budget (the payment reads refuse past it) or an unreadable fee history: leave the bill out rather than guess.
		return { due: still, state: 'unchecked' };
	}
	return { due: still, state: budget.exhausted ? 'unchecked' : 'due' };
}
