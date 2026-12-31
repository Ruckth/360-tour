import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { budgetedReads, mergedProfiles } from './customerReads';
import { visitRecognizedRevenue } from '../../marketing/model';
import { isVip, nextTier, scoreToday, stayStarted, stayState, tierBasis, UNTIL_CHECKED_OUT, valueToday } from '../../shared/customerValue';
import { addDays, isCalendarDate } from '../../shared/dates';
import { roundMoney } from '../../shared/money';
import { resortTodayIso } from '../../shared/time';
import { classifyReceipt, type Bucket, type ClassifiedReceipt } from './orderNet';
import { removeValueRow, valueRow } from './customerValueQueue';
import { markChaseStale } from './customerChaseQueue';

/**
 * Customer value: one `customerMetrics` row per canonical customer,
 * recomputed from the source records in one mutation, never adjusted by deltas. The row holds
 * facts; stay status, lifecycle and the score are worked out from them when read.
 *
 * Credit rules. Each payment is counted once. Every receipt is classified once at line level
 * (orderNet classifyReceipt): stay shares by booking, room money no stay payment covers, and the rest.
 * - Revenue goes to the payer: a receipt (paid, or voided unless no money was received) on
 *   `orders.customerId` credits all three buckets.
 * - Money without a payer goes to the staying guest (`bookings.customerId`): stay payments made online
 *   or by hand, and each stay's share of a receipt with no payer. Such a receipt's non-room money
 *   goes to the guest only when it paid exactly one stay; its uncovered room money goes to nobody.
 *   Direct service payments, whatever the visit's status, go to the visit's customer
 *   (`attendeeId ?? reportCustomerId`, following the whole merge chain into this customer).
 * - Retention (stays, in house, booked) goes to the staying guest. A receipt is a visit only for
 *   non-room money still paid; completed services count too. Auto links count.
 * - The tier basis is spend, except that while any of a receipt is still paid, every share credited
 *   from it counts at what was paid (a payment alone: the same rule).
 *
 * Reads: every read counts against one read budget for the whole recompute (lib/readBudget, well
 * under Convex's 4,096 ranges, 32,000 documents and 16 MiB). When it runs out, the recompute stops
 * where it is and the row is marked partial; it doesn't continue in another transaction. Single
 * ranges are capped as on the Money card (the latest 100 receipts, stays and visits per profile).
 */

const RECEIPTS = 100;
const STAYS = 100;
const VISITS = 100;
const ROWS = 20;
/** Held stay preference: in house, then arriving today, then the soonest later stay. */
const HOLD_ORDER = ['in_house', 'arriving', 'upcoming'];

type Row = Doc<'customerMetrics'>;

/** A day with paid activity other than a stay, and its record (the smallest id that day). */
function addDay(facts: Facts, date: string, ref: string) {
	facts.days.add(date);
	const held = facts.dayRefs.get(date);
	if (!held || ref < held) facts.dayRefs.set(date, ref);
}
type Held = { in: string; out: string; checkedIn: boolean; state: string };
type Facts = {
	spend: number; basis: number; partial: boolean; otherCurrency: boolean;
	/** Days with paid activity other than a stay: non-room receipt money, paid or package-covered services. */
	days: Set<string>;
	/** Each such day's record (the smallest id, so a recompute picks the same one), and the last stay's. */
	dayRefs: Map<string, string>;
	stays: number; autoStays: number; lastStay?: string; lastStayRef?: string; held?: Held; nextIn?: string;
	/** The earliest check-in of a paid stay that hasn't started: its money joins the tier basis that day. */
	startsOn?: string;
	/** The day of the last visit booked and not over by its status: whoever has one ahead is not away. */
	bookedOn?: string;
	serviceRevenue: number; coveredRevenue: number; serviceCost: number;
};

const day = (at: number) => resortTodayIso(at);

/** Reads that count against the recompute's read budget; `next()` stops the recompute once it is spent. */
const budgeted = (ctx: QueryCtx, facts: Facts) => budgetedReads(ctx, () => { facts.partial = true; });

const startsOn = (facts: Facts, date: string) => { if (!facts.startsOn || date < facts.startsOn) facts.startsOn = date; };

const credit = (facts: Facts, net: number, basis: number) => {
	facts.spend += net;
	facts.basis += basis;
};

/**
 * Credits these buckets of one classified receipt (orderNet classifyReceipt). Spend is their net.
 * Tier basis, per receipt: nothing for a void or a receipt with nothing left paid; while any of it is
 * still paid, every credited bucket at what was paid; with records missing (a capped read), nothing,
 * so a refund that wasn't read can't raise the tier (spend still takes the known net). The day is a visit only when the
 * customer is credited non-room money still paid.
 */
function creditReceipt(facts: Facts, order: Doc<'orders'>, receipt: ClassifiedReceipt, buckets: readonly Bucket[]) {
	const sum = (rows: readonly Bucket[], value: (bucket: Bucket) => number) => rows.reduce((total, bucket) => total + value(bucket), 0);
	const live = order.status !== 'void' && sum([...receipt.stays.values(), receipt.unlinkedRoom, receipt.nonRoom], bucket => bucket.net) > 0;
	if (!receipt.complete) facts.partial = true;
	// A cancelled stay's share counts at net (money kept under a cancellation policy isn't a stay paid for);
	// a stay that hasn't started adds nothing until it does.
	credit(facts, sum(buckets, bucket => bucket.net), live && receipt.complete ? sum(buckets, bucket => bucket.cancelled ? Math.max(0, bucket.net) : bucket.startsOn ? 0 : bucket.gross) : 0);
	for (const bucket of buckets) if (bucket.startsOn) startsOn(facts, bucket.startsOn);
	if (live && buckets.includes(receipt.nonRoom) && receipt.nonRoom.net > 0) addDay(facts, day(order.paymentEffectiveAt ?? order.paidAt ?? order.createdAt), order._id);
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
		if (order.currency !== 'THB') { facts.otherCurrency = true; continue; }
		const receipt = await classifyReceipt(ctx, order);
		creditReceipt(facts, order, receipt, [...receipt.stays.values(), receipt.unlinkedRoom, receipt.nonRoom]);
	}
}

/** Linked stays: retention, the held stay, and the stay money with no payer. Then those receipts' remainders. */
async function guestStays(ctx: QueryCtx, customerId: Id<'customers'>, today: string, facts: Facts) {
	const read = budgeted(ctx, facts);
	const stays = await read.rows(ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(STAYS + 1), STAYS);
	const receipts = new Map<Id<'orders'>, Doc<'orders'> | null>();
	/** Receipts with no payer that paid this guest's stays, and which of their stays are this guest's. */
	const payerless = new Map<Id<'orders'>, { receipt: Doc<'orders'>; bookings: Set<Id<'bookings'>> }>();
	for (const booking of stays) {
		read.next();
		const state = stayState(booking, today);
		if (state === 'completed') {
			facts.stays++;
			if (booking.customerLink?.source === 'auto') facts.autoStays++;
			if (!facts.lastStay || booking.checkOut > facts.lastStay || (booking.checkOut === facts.lastStay && booking._id < (facts.lastStayRef ?? ''))) Object.assign(facts, { lastStay: booking.checkOut, lastStayRef: booking._id });
		} else if (state !== 'ignored') {
			// The next check-in not yet arrived, kept apart from the held stay so a same-day transfer still arrives.
			if (state !== 'in_house' && (!facts.nextIn || booking.checkIn < facts.nextIn)) facts.nextIn = booking.checkIn;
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
		// A cancelled stay's money counts at net in the tier basis (what was kept), never at what was paid.
		const cancelled = booking.status === 'cancelled';
		// A prepaid stay that hasn't started counts toward spend now, and toward the tier once it starts.
		const ahead = !cancelled && !stayStarted(booking, today);
		for (const payment of payments) {
			if (payment.status !== 'recorded') continue;
			if (payment.orderId) {
				if (!receipts.has(payment.orderId)) receipts.set(payment.orderId, await read.get(ctx.db.get(payment.orderId)));
				const receipt = receipts.get(payment.orderId);
				// A stay payment on a receipt with a payer is that payer's; one with no payer is credited from the receipt below.
				if (receipt?.customerId) continue;
				if (receipt) {
					if (!receipt.voidUnreceived) payerless.set(receipt._id, { receipt, bookings: (payerless.get(receipt._id)?.bookings ?? new Set()).add(booking._id) });
					continue;
				}
			}
			net += payment.amount - payment.refunded;
			basis += tierBasis(payment.amount, payment.amount - payment.refunded);
		}
		// Refunds of a payment are in its `refunded`; older refunds of the stay itself come off here.
		for (const refund of refunds) if (!refund.paymentId && !refund.orderId) net -= refund.amount;
		credit(facts, net, net <= 0 || ahead ? 0 : cancelled ? net : basis);
		if (ahead && net > 0) startsOn(facts, booking.checkIn);
	}
	for (const { receipt, bookings } of payerless.values()) {
		read.next();
		if (receipt.currency !== 'THB') { facts.otherCurrency = true; continue; }
		const classified = await classifyReceipt(ctx, receipt);
		// This guest's stay shares, and the non-room remainder only when the receipt paid exactly one stay.
		// Room money no stay payment covers has nobody to go to without a payer.
		const mine = [...bookings].flatMap(id => classified.stays.get(id) ?? []);
		creditReceipt(facts, receipt, classified, classified.stays.size === 1 ? [...mine, classified.nonRoom] : mine);
	}
}

/**
 * Completed visits of this customer and every profile merged into it, however long the merge chain
 * (A→B→C: C reads A's visits too), as the profit report's history does: direct payments, paid visit
 * days and service margin from recognized revenue.
 */
async function serviceVisits(ctx: QueryCtx, customerId: Id<'customers'>, facts: Facts) {
	const read = budgeted(ctx, facts);
	const people = new Set<Id<'customers'>>([customerId, ...(await mergedProfiles(ctx, customerId, read)).map(alias => alias._id)]);
	const visits = new Map<Id<'appointments'>, Doc<'appointments'>>();
	for (const id of people) {
		read.next();
		for (const range of [
			// Every status: money paid for a visit later marked no-show or cancelled still counts.
			await read.rows(ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', id)).order('desc').take(VISITS + 1), VISITS),
			await read.rows(ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q => q.eq('reportCustomerId', id)).order('desc').take(VISITS + 1), VISITS),
		]) {
			for (const visit of range) {
				const person = visit.attendeeId ?? visit.reportCustomerId;
				if (person && people.has(person)) visits.set(visit._id, visit);
			}
		}
	}
	const schedules = new Map<string, Doc<'serviceCostSchedules'> | null>();
	for (const visit of visits.values()) {
		read.next();
		const visitDay = day(visit.end);
		if ((visit.status === 'booked' || visit.status === 'arrived' || visit.status === 'in_service') && (!facts.bookedOn || visitDay > facts.bookedOn)) facts.bookedOn = visitDay;
		if (visit.currency !== 'THB') { facts.otherCurrency = true; continue; }
		if (visit.amountPaid > 0) {
			// Direct payments only: a visit paid at Checkout has no payment rows (its receipt counts for the payer).
			for (const payment of await read.rows(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)).take(ROWS + 1), ROWS)) {
				if (payment.status === 'recorded') credit(facts, payment.amount - payment.refunded, tierBasis(payment.amount, payment.amount - payment.refunded));
			}
		}
		// Delivery gates the rest: only a completed visit is a visit day and counts toward margin.
		if (visit.status !== 'completed') continue;
		// Margin: recognized revenue before VAT against the recorded or scheduled direct cost. A visit never
		// paid adds neither; a fully refunded one was still delivered, so its cost stays.
		const earned = await visitRecognizedRevenue(ctx, visit);
		if (earned === null) continue;
		if (earned > 0) addDay(facts, visitDay, visit._id);
		facts.serviceRevenue += earned;
		let cost = visit.actualCosts ?? (visit.costScheduleId ? await read.get(ctx.db.get(visit.costScheduleId)) : null);
		if (!cost) {
			// The schedule in force that day: the latest one starting on or before it.
			const key = `${visit.serviceId}:${visitDay}`;
			if (!schedules.has(key)) schedules.set(key, await read.get(ctx.db.query('serviceCostSchedules').withIndex('by_serviceId_and_from', q => q.eq('serviceId', visit.serviceId).lte('from', visitDay)).order('desc').first()));
			cost = schedules.get(key)!;
		}
		if (!cost) continue;
		facts.coveredRevenue += earned;
		facts.serviceCost += cost.staff + cost.materials + cost.tools;
	}
}

/** Reads everything one customer's row is computed from, within one read budget (see the file comment). */
async function readFacts(ctx: QueryCtx, customerId: Id<'customers'>, today: string): Promise<Facts> {
	const facts: Facts = { spend: 0, basis: 0, partial: false, otherCurrency: false, days: new Set(), dayRefs: new Map(), stays: 0, autoStays: 0, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0 };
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
function valueFields(facts: Facts, held: Pick<Row, 'tier' | 'tierAt' | 'tierBefore' | 'floorAt' | 'floorBefore'> | null, customer: Doc<'customers'>, now: number): Fields {
	const basis = roundMoney(Math.max(0, facts.basis));
	// A partial recompute may have cut the basis short, so it never lowers the tier.
	const tier = nextTier(held ? { tier: held.tier, tierAt: held.tierAt, tierBefore: held.tierBefore, floorAt: held.floorAt, floorBefore: held.floorBefore } : { tier: 'none' }, basis, now, !facts.partial);
	const latest = (dates: (string | undefined)[]) => dates.filter((date): date is string => date !== undefined).sort().pop();
	const lastActivity = latest([...facts.days]);
	// The record behind the last visit (a stay first on the same day), as valueToday picks the last visit.
	const lastVisitRef = facts.lastStay && (!lastActivity || facts.lastStay >= lastActivity) ? facts.lastStayRef : lastActivity ? facts.dayRefs.get(lastActivity) : undefined;
	const stay = facts.held;
	const houseUntil = stay ? (stay.checkedIn ? UNTIL_CHECKED_OUT : stay.out) : undefined;
	return {
		active: !customer.archivedAt && !customer.mergedInto, stale: false, computedAt: now,
		// The next day a date moves the stays on: the day after the held stay ends (a checked-in stay waits for
		// its check-out), or the day after the next check-in, when `nextIn` moves to the stay after it. Dates
		// with no representable next day (9999-12-31) are never due.
		// Also the day a prepaid stay starts, when its money joins the tier basis.
		refreshOn: [stay && !stay.checkedIn ? addDays(stay.out) : undefined, facts.nextIn ? addDays(facts.nextIn) : undefined, facts.startsOn]
			.filter((date): date is string => date !== undefined && isCalendarDate(date)).sort()[0],
		spend: roundMoney(Math.max(0, facts.spend)), basis, partial: facts.partial, otherCurrency: facts.otherCurrency,
		tier: tier.tier, tierAt: tier.tierAt, tierBefore: tier.tierBefore, floorAt: tier.floorAt, floorBefore: tier.floorBefore, vip: isVip(tier.tier),
		stays: facts.stays, autoStays: facts.autoStays, lastStay: facts.lastStay, lastActivity, lastVisitRef, visitDays: facts.days.size,
		heldIn: stay?.in, heldOut: stay?.out, checkedIn: stay?.checkedIn ?? false, houseUntil, nextIn: facts.nextIn,
		quietFrom: latest([facts.lastStay, lastActivity, houseUntil, facts.bookedOn]),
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
	// A return offer follows the lifecycle: when the last visit or the held stay changed, To chase works it out again.
	if (!row || row.lastVisitRef !== fields.lastVisitRef || row.quietFrom !== fields.quietFrom) await markChaseStale(ctx, [customerId]);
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
