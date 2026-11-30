import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { visitRecognizedRevenue } from '../../services/model';
import { isVip, nextTier, scoreToday, stayState, tierBasis, UNTIL_CHECKED_OUT, valueToday } from '../../shared/customerValue';
import { addDays } from '../../shared/dates';
import { roundMoney } from '../../shared/money';
import { resortTodayIso } from '../../shared/time';
import { orderNetPaid } from './orderNet';
import { NEVER, removeValueRow, valueRow } from './customerValueQueue';

/**
 * Customer value (README "Decided", metrics.md): one `customerMetrics` row per canonical customer,
 * recomputed from the source records in one mutation, never adjusted by deltas. The row holds
 * facts; stay status, lifecycle and the score are worked out from them when read.
 *
 * Credit rules. Each payment is counted once:
 * - Revenue goes to the payer: a receipt (paid, or voided unless no money was received) counts on
 *   `orders.customerId`, with its stay share (recorded POS stay payments, net of refunds).
 * - Money without a payer goes to the staying guest (`bookings.customerId`): stay payments made
 *   online or by hand, and stay payments on a receipt with no payer. Such a receipt's remainder
 *   (what isn't room) goes to the guest only when it paid exactly one stay, found through its stay
 *   payment rows; with several stays nobody gets it. Direct service payments go to the visit's
 *   customer (`attendeeId ?? reportCustomerId`, following the whole merge chain into this customer).
 * - Retention (stays, in house, booked) goes to the staying guest. A stay share never counts as the
 *   payer's activity; only non-room receipt money and paid services do. Auto links count.
 * - The tier basis is spend, except a partly refunded payment or receipt counts at what was paid.
 *
 * Reads: every read counts against one read budget for the whole recompute (lib/readBudget, well
 * under Convex's 4,096 ranges, 32,000 documents and 16 MiB). When it runs out, the recompute stops
 * where it is and the row is marked partial; it doesn't continue in another transaction. Single
 * ranges are capped as on the Money card (the latest 100 receipts, stays and visits per profile).
 */

const RECEIPTS = 100;
const STAYS = 100;
const VISITS = 100;
const ALIASES = 100;
const ROWS = 20;
/** Held stay preference: in house, then arriving today, then the soonest later stay. */
const HOLD_ORDER = ['in_house', 'arriving', 'upcoming'];

type Row = Doc<'customerMetrics'>;
type Held = { in: string; out: string; checkedIn: boolean; state: string };
type Facts = {
	spend: number; basis: number; partial: boolean; otherCurrency: boolean;
	/** Days with paid activity other than a stay: non-room receipt money, paid or package-covered services. */
	days: Set<string>;
	stays: number; autoStays: number; lastStay?: string; held?: Held;
	serviceRevenue: number; coveredRevenue: number; serviceCost: number;
};

const day = (at: number) => resortTodayIso(at);

/** Reads that count against the recompute's read budget; `next()` stops the recompute once it is spent. */
function budgeted(ctx: QueryCtx, facts: Facts) {
	const budget = readBudget(ctx);
	return {
		async rows<T>(read: Promise<T[]>, cap: number) {
			const rows = await read;
			budget.range();
			for (const row of rows) budget.document(row);
			if (rows.length > cap) facts.partial = true;
			return rows.slice(0, cap);
		},
		async get<T>(read: Promise<T | null>) {
			const doc = await read;
			budget.range();
			if (doc) budget.document(doc);
			return doc;
		},
		next() {
			if (budget.exhausted) throw new ReadBudgetExceeded();
		},
	};
}

const credit = (facts: Facts, net: number, basis: number) => {
	facts.spend += net;
	facts.basis += basis;
};

/** A receipt's credit: its net paid and, unless `withStay` is false, its stay share. A void counts toward spend but not the tier basis. */
async function creditReceipt(ctx: QueryCtx, order: Doc<'orders'>, facts: Facts, withStay: boolean) {
	if (order.currency !== 'THB') { facts.otherCurrency = true; return null; }
	const net = await orderNetPaid(ctx, order);
	if (!net.complete) facts.partial = true;
	const voided = order.status === 'void';
	credit(facts, net.amount + (withStay ? net.stay : 0), voided ? 0 : tierBasis(net.gross, net.amount) + (withStay ? net.stayBasis : 0));
	if (!voided && net.amount > 0) facts.days.add(day(order.paymentEffectiveAt ?? order.paidAt ?? order.createdAt));
	return net;
}

/** Receipts this customer paid: the latest 100 paid or voided (not voids where no money was received), as the Money card. */
async function payerReceipts(ctx: QueryCtx, customerId: Id<'customers'>, facts: Facts) {
	const read = budgeted(ctx, facts);
	const receipts = (status: 'paid' | 'void') => read.rows(ctx.db.query('orders')
		.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', status).eq('hasItems', true)).order('desc').take(RECEIPTS + 1), RECEIPTS);
	const all = [...await receipts('paid'), ...(await receipts('void')).filter(order => !order.voidUnreceived)].sort((a, b) => b._creationTime - a._creationTime);
	if (all.length > RECEIPTS) facts.partial = true;
	for (const order of all.slice(0, RECEIPTS)) {
		read.next();
		await creditReceipt(ctx, order, facts, true);
	}
}

/** Linked stays: retention, the held stay, and the stay money with no payer. Then those receipts' remainders. */
async function guestStays(ctx: QueryCtx, customerId: Id<'customers'>, today: string, facts: Facts) {
	const read = budgeted(ctx, facts);
	const stays = await read.rows(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(STAYS + 1), STAYS);
	const receipts = new Map<Id<'orders'>, Doc<'orders'> | null>();
	const payerless = new Map<Id<'orders'>, Doc<'orders'>>();
	for (const booking of stays) {
		read.next();
		const state = stayState(booking, today);
		if (state === 'completed') {
			facts.stays++;
			if (booking.customerLink?.source === 'auto') facts.autoStays++;
			if (!facts.lastStay || booking.checkOut > facts.lastStay) facts.lastStay = booking.checkOut;
		} else if (state !== 'ignored') {
			const held = facts.held;
			const rank = HOLD_ORDER.indexOf(state);
			if (!held || rank < HOLD_ORDER.indexOf(held.state) || (rank === HOLD_ORDER.indexOf(held.state) && booking.checkIn < held.in)) {
				facts.held = { in: booking.checkIn, out: booking.checkOut, checkedIn: booking.stayStatus === 'checked_in', state };
			}
		}
		if (booking.currency !== 'THB') {
			if (booking.amountPaid > 0) facts.otherCurrency = true;
			continue;
		}
		const payments = booking.amountPaid > 0 ? await read.rows(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1), ROWS) : [];
		const refunds = booking.amountRefunded > 0 ? await read.rows(ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1), ROWS) : [];
		let net = 0, basis = 0;
		for (const payment of payments) {
			if (payment.status !== 'recorded') continue;
			if (payment.orderId) {
				if (!receipts.has(payment.orderId)) receipts.set(payment.orderId, await read.get(ctx.db.get(payment.orderId)));
				const receipt = receipts.get(payment.orderId);
				// A stay payment on a receipt with a payer is that payer's.
				if (receipt?.customerId) continue;
				if (receipt && !receipt.voidUnreceived) payerless.set(receipt._id, receipt);
			}
			net += payment.amount - payment.refunded;
			basis += tierBasis(payment.amount, payment.amount - payment.refunded);
		}
		// Refunds of a payment are in its `refunded`; older refunds of the stay itself come off here.
		for (const refund of refunds) if (!refund.paymentId && !refund.orderId) net -= refund.amount;
		credit(facts, net, net > 0 ? basis : 0);
	}
	for (const receipt of payerless.values()) {
		read.next();
		if (receipt.currency !== 'THB') { facts.otherCurrency = true; continue; }
		const net = await orderNetPaid(ctx, receipt);
		if (!net.complete) facts.partial = true;
		// The remainder is this guest's only when the receipt paid this one stay.
		if (net.stays.length !== 1) continue;
		const voided = receipt.status === 'void';
		credit(facts, net.amount, voided ? 0 : tierBasis(net.gross, net.amount));
		if (!voided && net.amount > 0) facts.days.add(day(receipt.paymentEffectiveAt ?? receipt.paidAt ?? receipt.createdAt));
	}
}

/**
 * Completed visits of this customer and every profile merged into it, however long the merge chain
 * (A→B→C: C reads A's visits too), as the profit report's history does: direct payments, paid visit
 * days and service margin from recognized revenue.
 */
async function serviceVisits(ctx: QueryCtx, customerId: Id<'customers'>, facts: Facts) {
	const read = budgeted(ctx, facts);
	const people = new Set<Id<'customers'>>([customerId]);
	for (const id of people) {
		read.next();
		for (const alias of await read.rows(ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', id)).take(ALIASES + 1), ALIASES)) people.add(alias._id);
	}
	const visits = new Map<Id<'appointments'>, Doc<'appointments'>>();
	for (const id of people) {
		read.next();
		for (const range of [
			await read.rows(ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', id).eq('status', 'completed')).order('desc').take(VISITS + 1), VISITS),
			await read.rows(ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q => q.eq('reportCustomerId', id).eq('status', 'completed')).order('desc').take(VISITS + 1), VISITS),
		]) {
			for (const visit of range) {
				const person = visit.attendeeId ?? visit.reportCustomerId;
				if (person && people.has(person)) visits.set(visit._id, visit);
			}
		}
	}
	const schedules = new Map<Id<'services'>, Doc<'serviceCostSchedules'>[]>();
	for (const visit of visits.values()) {
		read.next();
		if (visit.currency !== 'THB') { facts.otherCurrency = true; continue; }
		const visitDay = day(visit.end);
		if (visit.amountPaid > 0) {
			// Direct payments only: a visit paid at Checkout has no payment rows (its receipt counts for the payer).
			for (const payment of await read.rows(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)).take(ROWS + 1), ROWS)) {
				if (payment.status === 'recorded') credit(facts, payment.amount - payment.refunded, tierBasis(payment.amount, payment.amount - payment.refunded));
			}
		}
		// Margin: recognized revenue before VAT (nothing for an unpaid visit), against its recorded or scheduled direct cost.
		const earned = await visitRecognizedRevenue(ctx, visit);
		if (earned <= 0) continue;
		facts.days.add(visitDay);
		facts.serviceRevenue += earned;
		let cost = visit.actualCosts ?? (visit.costScheduleId ? await read.get(ctx.db.get(visit.costScheduleId)) : null);
		if (!cost) {
			if (!schedules.has(visit.serviceId)) schedules.set(visit.serviceId, await read.rows(ctx.db.query('serviceCostSchedules').withIndex('by_serviceId_and_from', q => q.eq('serviceId', visit.serviceId)).order('desc').take(ROWS), ROWS));
			cost = schedules.get(visit.serviceId)!.find(rule => rule.from <= visitDay) ?? null;
		}
		if (!cost) continue;
		facts.coveredRevenue += earned;
		facts.serviceCost += cost.staff + cost.materials + cost.tools;
	}
}

/** Reads everything one customer's row is computed from, within one read budget (see the file comment). */
async function readFacts(ctx: QueryCtx, customerId: Id<'customers'>, today: string): Promise<Facts> {
	const facts: Facts = { spend: 0, basis: 0, partial: false, otherCurrency: false, days: new Set(), stays: 0, autoStays: 0, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0 };
	try {
		await payerReceipts(ctx, customerId, facts);
		await guestStays(ctx, customerId, today, facts);
		await serviceVisits(ctx, customerId, facts);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		facts.partial = true;
	}
	return facts;
}

type Fields = Omit<Row, '_id' | '_creationTime' | 'customerId'>;

/** The row's fields from the facts and the tier it held. Nothing here depends on today except which stay is held. */
function valueFields(facts: Facts, held: Pick<Row, 'tier' | 'tierAt' | 'tierBefore'> | null, customer: Doc<'customers'>, now: number): Fields {
	const basis = roundMoney(Math.max(0, facts.basis));
	const tier = nextTier(held ?? { tier: 'none' }, basis, now);
	const latest = (dates: (string | undefined)[]) => dates.filter((date): date is string => date !== undefined).sort().pop();
	const lastActivity = latest([...facts.days]);
	const stay = facts.held;
	const houseUntil = stay ? (stay.checkedIn ? UNTIL_CHECKED_OUT : stay.out) : undefined;
	return {
		active: !customer.archivedAt && !customer.mergedInto, stale: false, computedAt: now,
		// The day after the held stay ends, the next one (if any) is held instead. A checked-in stay waits for its check-out.
		refreshOn: stay && !stay.checkedIn ? addDays(stay.out) : NEVER,
		spend: roundMoney(Math.max(0, facts.spend)), basis, partial: facts.partial, otherCurrency: facts.otherCurrency,
		tier: tier.tier, tierAt: tier.tierAt, tierBefore: tier.tierBefore, vip: isVip(tier.tier),
		stays: facts.stays, autoStays: facts.autoStays, lastStay: facts.lastStay, lastActivity, visitDays: facts.days.size,
		heldIn: stay?.in, heldOut: stay?.out, checkedIn: stay?.checkedIn ?? false, houseUntil,
		quietFrom: latest([facts.lastStay, lastActivity, houseUntil]),
		serviceRevenue: facts.serviceRevenue, coveredRevenue: facts.coveredRevenue, serviceCost: facts.serviceCost,
	};
}

/**
 * Recomputes one customer's row from the source records. A merged or missing customer has no row:
 * a merged one's earned tier passes to the kept customer, whose row is queued.
 */
export async function refreshCustomerValue(ctx: MutationCtx, customerId: Id<'customers'>) {
	const [customer, row] = await Promise.all([ctx.db.get(customerId), valueRow(ctx, customerId)]);
	if (!customer || customer.mergedInto) {
		if (row) await removeValueRow(ctx, row, customer?.mergedInto);
		return;
	}
	const now = Date.now();
	const fields = valueFields(await readFacts(ctx, customerId, resortTodayIso(now)), row, customer, now);
	if (row) await ctx.db.replace(row._id, { customerId, ...fields });
	else await ctx.db.insert('customerMetrics', { customerId, ...fields });
}

/**
 * What everyone with Customers access sees, worked out for `today`: tier (without the VIP flag),
 * lifecycle, stays, stay status, spend and the spend the tier is earned on (`tierSpend`). `counted`
 * is false until the first recompute lands.
 */
export function valueSummary(row: Row, today: string) {
	const now = valueToday(row, today);
	return {
		counted: row.computedAt > 0, tier: row.tier, tierAt: row.tierAt ?? null, lifecycle: now.lifecycle, stays: now.stays, autoStays: row.autoStays,
		lastStay: now.lastStay ?? null, lastVisit: now.lastVisit ?? null, stayStatus: now.stayStatus, stayDate: now.stayDate ?? null,
		spend: row.spend, tierSpend: row.basis, partial: row.partial, otherCurrency: row.otherCurrency, updating: row.stale,
	};
}

/** Finance only (company scope plus service finance): VIP, the score on `today`, its components and service margin. */
export function valueFinance(row: Row, today: string) {
	const score = scoreToday(row, today);
	return {
		vip: row.vip, score: score.score ?? null, revenueScore: score.revenue, retentionScore: score.retention, marginScore: score.margin ?? null,
		marginBps: score.marginBps ?? null, marginCoverageBps: score.marginCoverageBps, serviceRevenue: row.serviceRevenue, coveredRevenue: row.coveredRevenue, serviceCost: row.serviceCost,
	};
}
