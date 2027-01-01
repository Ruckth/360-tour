import type { Doc, Id } from '../../_generated/dataModel';
import { catalogueCollectionIssue } from './catalogueCollection';
import { ConvexError } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import { staffCapabilities, type StaffActor } from '../../auth/model';
import { readCommerceSettings, type CommerceSettings } from '../../commerce/model';
import { inGroups, readBudget, whileRoom } from '../../lib/readBudget';
import { lineBalance, orderTitle, stillToCollect } from '../../shared/orderMath';
import { resortDayRange, resortMidnight } from '../../shared/time';
import { stayLeftAt, visitOwed } from '../../shared/visitOwed';
import { receiptTotals } from './orderLifecycle';
import { orderLines } from './orderLines';
import { isSourceRow, orderReads, sourceIssue, type JoinTable, type OrderReads } from './orderModel';
import { needsPaymentCheck } from './paymentAttempt';
import { prepareCommercePayment } from './paymentCommerce';
import { couponCheck, isCommerceLine } from './paymentReview';
import { checkMembershipPayment } from './membershipModel';
import { fundedAmounts } from './creditSpend';
import { pendingApproval } from './staffApprovalState';

/**
 * Where an open bill stands for the Customers Unpaid amount. Only `due` and `paying` are added up. A visit on it that
 * is over (a no-show, cancelled, paid elsewhere) is owed by nobody and never hides the rest (openBillDue):
 * - `checkPayment`: Checkout would ask staff to check or recover a payment first (a part whose outcome
 *   isn't known, or a refused or recovering payment), so what is left can't be known from here;
 * - `awaitingApproval`: a manager request is still pending (pendingApproval), so payment is refused;
 * - `couponReview`: the coupon no longer fits, or its saving changed (couponCheck, or the problem
 *   stored on the order), so payment is refused until staff check it;
 * - `reviewRows`: a stay, appointment or fee row changed since it was added (Checkout's sourceIssue), or
 *   a product, package or voucher row no longer matches the catalogue (the sale review that starts a
 *   payment: ROW_REFUSALS), so the bill's total is an old quote until staff update it;
 * - `unchecked`: the read budget ran out before the bill could be checked.
 */
export type BillState = 'due' | 'paying' | 'checkPayment' | 'awaitingApproval' | 'couponReview' | 'reviewRows' | 'unchecked';

/** What a bill's checks depend on, read once per call: the commerce settings, the staff member asking, and their resort date. */
export type BillSettings = { commerce: CommerceSettings; actor: StaffActor; today: string };

/**
 * The sale review's refusals that mean a row must change before payment, so the bill's amount isn't
 * known yet. Its other refusals (a branch, a stock hold, a row limit) block taking payment now, but
 * the amount stays owed, so the bill still counts.
 */
const ROW_REFUSALS = new Set(['catalogue_changed', 'handover_changed', 'package_review_required', 'sale_disabled', 'voucher_face_value', 'coverage_changed', 'stay_package']);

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
	return { booking: count(reads.booking), property: count(reads.property), appointment: count(reads.appointment), service: count(reads.service), stayAddOn: count(reads.stayAddOn) };
}

/**
 * What an open bill still owes, as Checkout shows it: the due from the bill's rows (receiptTotals,
 * the totals getOrder returns: discounts, the coupon's row shares and deposits paid elsewhere), less
 * what a payment in progress has taken (stillToCollect, Checkout's still to collect), and whether
 * Checkout would take payment on it as it stands (the same checks it runs, read-only).
 * A visit that is over (visitOver) stays on the bill until staff take it out, and Checkout waits for that; what the
 * other rows ask is owed all the same, so the bill is priced and checked without it.
 * Reads: the bill's rows (one range of at most 100), its attempt (one get), its pending requests (at
 * most 201), its coupon, and each source row's joins through `reads`, all within the read budget.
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

/** `quoted`: the rows as they would be once something is done to the bill (the Money tab's quote), in place of the stored ones. */
export async function openBillDue(ctx: QueryCtx, order: Doc<'orders'>, reads: OrderReads, settings: BillSettings, quoted?: Doc<'orderLines'>[]): Promise<{ due: number; state: BillState; stays: Id<'bookings'>[]; total: number; owed: number; lines: Doc<'orderLines'>[]; over: number }> {
	const budget = readBudget(ctx);
	budget.range();
	const rows = quoted ?? await orderLines(ctx, order._id);
	for (const line of rows) budget.document(line);
	// A payment in progress keeps the rows it was started with.
	const over = order.activeAttemptId || budget.exhausted ? [] : await Promise.all(rows.map(line => visitOver(line, reads)));
	const lines = rows.filter((_, index) => !over[index]);
	// The stays this bill charges: its header's, and every stay row's (an attached stay leaves the header unset).
	const stays = [...new Set([order.bookingId, ...lines.map(line => line.bookingId)].filter((id): id is Id<'bookings'> => Boolean(id)))];
	// `total`: the bill's total as Checkout shows it (receiptTotals), before deposits and payments in progress.
	// `over`: what Checkout still shows for visits that are over, in none of the others.
	// `owed`: what is left after deposits paid elsewhere, before a payment in progress (receiptTotals due).
	const totals = receiptTotals(order, lines);
	return { ...await billState(ctx, order, lines, rows, reads, settings, budget), stays, total: totals.total, owed: totals.due, lines, over: over.includes(true) ? receiptTotals(order, rows).due - totals.due : 0 };
}

/** A visit's row Checkout takes no money for any more: a no-show, cancelled, paid elsewhere or gone. */
async function visitOver(line: Doc<'orderLines'>, reads: OrderReads) {
	const id = line.appointmentId ?? line.addOnAppointmentId;
	if (!id) return false;
	const visit = await reads.appointment(id);
	return !visit || visit.status === 'no_show' || visit.status === 'cancelled' || visit.paymentStatus !== 'unpaid';
}

/** `rows`: all of them, which the coupon and the member prices were worked out on. */
async function billState(ctx: QueryCtx, order: Doc<'orders'>, lines: Doc<'orderLines'>[], rows: Doc<'orderLines'>[], reads: OrderReads, settings: BillSettings, budget: ReturnType<typeof readBudget>): Promise<{ due: number; state: BillState }> {
	const due = receiptTotals(order, lines).due;
	let still = due;
	// A payment started but nothing instructed yet: staff can still cancel it, so the bill's own checks apply.
	let paying = false;
	// A guest is paying online: the outcome isn't known yet, so nobody chases it (orderPaymentClaim.ts).
	if (order.activeOnlineAttemptId) return { due, state: 'checkPayment' };
	try {
		const attempt = order.activeAttemptId ? await ctx.db.get(order.activeAttemptId) : null;
		if (order.activeAttemptId) budget.range();
		if (attempt) budget.document(attempt);
		// As getOrder: an attempt that isn't this order's is no payment in progress.
		if (attempt && attempt.orderId === order._id) {
			// Checkout's desk asks to check any part whose outcome isn't known, and recovers anything but collecting.
			if (attempt.status !== 'collecting' || attempt.legs.some(needsPaymentCheck)) return { due, state: 'checkPayment' };
			still = stillToCollect(attempt.reviewedRequest.due, fundedAmounts(attempt.reviewedRequest), attempt.legs);
			if (await pendingApproval(ctx, order._id)) return { due: still, state: 'awaitingApproval' };
			// Once a part was instructed, its amount was fixed when the payment started (rows, coupon and
			// catalogue were reviewed then), so only a manager request still waiting can hold it.
			if (attempt.legs.some(leg => leg.state !== 'planned')) return { due: still, state: 'paying' };
			paying = true;
		} else if (await pendingApproval(ctx, order._id)) return { due: still, state: 'awaitingApproval' };
		try {
			await checkMembershipPayment(ctx, order, rows, settings.commerce, settings.today);
		} catch (error) {
			if (error instanceof ConvexError) return { due: still, state: 'reviewRows' };
			throw error;
		}
		if (order.promotion) {
			// The coupon and its versions: up to three reads, counted here.
			budget.range(); budget.range(); budget.range();
			if (order.promotion.problem || await couponCheck(ctx, order, rows, reads.booking, settings.today)) return { due: still, state: 'couponReview' };
		}
		if (await catalogueCollectionIssue(lines, reads)) return { due: still, state: 'reviewRows' };
		if (lines.some(isCommerceLine) && await saleRowsChanged(ctx, order, lines, settings, due)) return { due: still, state: 'reviewRows' };
		const sources = lines.filter(isSourceRow);
		for (let from = 0; from < sources.length; from += ROWS_AT_ONCE) {
			if (budget.exhausted) return { due: still, state: 'unchecked' };
			// The first row that says something decides, as when they were read one by one.
			for (const row of await Promise.allSettled(sources.slice(from, from + ROWS_AT_ONCE).map(line => sourceIssue(ctx, line, reads, true)))) {
				if (row.status === 'rejected') throw row.reason;
				if (row.value) return { due: still, state: 'reviewRows' };
			}
		}
	} catch {
		// A spent budget (the payment reads refuse past it) or an unreadable fee history: leave the bill out rather than guess.
		return { due: still, state: 'unchecked' };
	}
	return { due: still, state: budget.exhausted ? 'unchecked' : paying ? 'paying' : 'due' };
}

/** What every bill's checks read once per call, for `actor` (planned at manager level) on the resort date `today`. */
export async function billSettings(ctx: QueryCtx, actor: StaffActor, today: string): Promise<BillSettings> {
	return { commerce: await readCommerceSettings(ctx), actor, today };
}

/** Open bills priced for Unpaid; more makes it partial ("20+ open bills"). */
export const UNPAID_BILLS = 20;
/** Of those, checked side by side; and stay and visit rows of one bill. */
const BILLS_AT_ONCE = 10;
const ROWS_AT_ONCE = 10;

/** What a bill asks for visits still booked that are no debt today (visitOwed): Checkout can take it, but nobody owes it. */
export async function notOwed(lines: readonly Doc<'orderLines'>[], reads: OrderReads, today: string) {
	const day = resortDayRange(resortMidnight(today));
	let sum = 0;
	for (const line of lines) {
		const visitId = line.appointmentId ?? line.addOnAppointmentId, visit = visitId ? await reads.appointment(visitId) : null;
		if (visit?.status === 'booked' && visit.paymentStatus === 'unpaid' && !visitOwed(visit, day, visit.bookingId ? stayLeftAt(await reads.booking(visit.bookingId)) : undefined)) sum += lineBalance(line);
	}
	return sum;
}

export type UnpaidBill = { _id: Id<'orders'>; title: string; due: number; currency: string; state: BillState; updatedAt: number; createdAt: number; stays: Id<'bookings'>[] };

/** Whether Unpaid adds a bill up: Checkout would take payment on it as it stands, in THB. */
export const countsTowardUnpaid = (bill: Pick<UnpaidBill, 'currency' | 'state'>) => bill.currency === 'THB' && (bill.state === 'due' || bill.state === 'paying');
/** A bill whose amount isn't known right now (a payment to check, an approval, a coupon or rows to review, not checked). */
export const blockedBill = (bill: Pick<UnpaidBill, 'state'>) => bill.state !== 'due' && bill.state !== 'paying';

/**
 * The customer's latest 20 open bills, each priced and checked as Checkout would (openBillDue), for
 * `actor` (planned at manager level) on the resort date `today`. One reader for the Money card's Unpaid
 * and the To chase balance. Reads: one range of at most 21 bills, the commerce settings, then each
 * bill's reads within the read budget (a bill past it is `unchecked`). `include`: which of those bills
 * to price (Checkout's quick view keeps the ones the viewer's till may open); the rest are left out unread.
 */
export async function readUnpaid(ctx: QueryCtx, customerId: Id<'customers'>, actor: StaffActor, today: string, include: (order: Doc<'orders'>) => boolean = () => true) {
	const [open, settings] = await Promise.all([ctx.db.query('orders')
		.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', 'draft').eq('hasItems', true)).order('desc').take(UNPAID_BILLS + 1), billSettings(ctx, actor, today)]);
	const reads = countedReads(ctx);
	const bills = await inGroups(open.slice(0, UNPAID_BILLS).filter(include).map(order => async (): Promise<UnpaidBill> => {
		const { due: asked, state, stays, lines } = await openBillDue(ctx, order, reads, settings);
		const due = state === 'due' ? Math.max(0, asked - await notOwed(lines, reads, today)) : asked;
		return { _id: order._id, title: orderTitle(order.orderNumber), due, currency: order.currency, state, updatedAt: order.updatedAt, createdAt: order.createdAt, stays };
	}), whileRoom(ctx, BILLS_AT_ONCE));
	return { bills, more: open.length > UNPAID_BILLS, reads };
}

/**
 * The signed-in guest's open bills: the same reader and checks as the staff Money card. Planning is
 * at manager level for every viewer (planningActor), so this fixed company-wide planner gives the
 * amount staff see; it grants nothing (the reader never writes or takes payment).
 */
export function readGuestUnpaid(ctx: QueryCtx, customerId: Id<'customers'>, today: string) {
	const planner: StaffActor = { email: 'guest-account', tokenIdentifier: 'guest-account', role: 'manager', capabilities: staffCapabilities('manager'), branchIds: [], companyScope: true, pendingInvitation: null };
	return readUnpaid(ctx, customerId, planner, today);
}
