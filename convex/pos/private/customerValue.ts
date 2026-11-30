import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import {
	daysBetween, higherTier, isVip, lifecycleChanges, lifecycleFor, marginScore, nextTier, retentionScore, revenueScore,
	stayChanges, stayState, valueScore, type StayStatus,
} from '../../shared/customerValue';
import { roundMoney } from '../../shared/money';
import { includedServiceVat } from '../../shared/serviceVat';
import { resortTodayIso } from '../../shared/time';
import { orderNetPaid } from './orderNet';

/**
 * Customer value (README "Decided", metrics.md): one `customerMetrics` row per canonical customer,
 * recomputed from the source records in one bounded mutation, never adjusted by deltas.
 *
 * Credit rules. Each payment is counted once:
 * - Revenue goes to the payer: a receipt (paid, or voided unless no money was received) counts
 *   on `orders.customerId`, with its stay share (recorded POS stay payments, net of refunds).
 * - Money without a payer goes to the staying guest (`bookings.customerId`): stay payments made
 *   online or by hand, stay payments on a receipt with no payer, and the rest of such a receipt
 *   when it belongs to the stay. Direct service payments go to the visit's customer
 *   (`attendeeId ?? reportCustomerId`, following merges).
 * - Retention (stays, last stay, in house, booked) goes to the staying guest. Auto links count.
 *
 * Read bounds, well inside Convex's limits (4,096 ranges, 32,000 documents, 16 MiB): the latest 100
 * receipts (≤ 5 ranges of ≤ 21 rows each), 100 stays (≤ 4 small ranges each, plus single gets of
 * their receipts), 100 completed visits per merged-in profile (≤ 10) with ≤ 1 payment range each.
 * Reaching a cap marks the row `partial`.
 */

const RECEIPTS = 100;
const STAYS = 100;
const VISITS = 100;
const ALIASES = 10;
const ROWS = 20;
const STAY_RECEIPTS = 5;
/** `refreshOn` when nothing about the row changes by date alone. */
const NEVER = '9999-12-31';

type Row = Doc<'customerMetrics'>;
type Facts = {
	spend: number; partial: boolean; otherCurrency: boolean; paidDays: Set<string>;
	stays: number; autoStays: number; lastStay?: string; stayStatus: StayStatus; stayDate?: string; changes: string[];
	serviceRevenue: number; coveredRevenue: number; coveredGross: number; serviceCost: number;
};

const cap = <T>(rows: T[], limit: number, facts: Facts) => {
	if (rows.length > limit) facts.partial = true;
	return rows.slice(0, limit);
};
const day = (at: number) => resortTodayIso(at);

/** A receipt's credit: its net paid and its stay share; `withStay: false` leaves the stay share to the stays' guests. */
async function creditReceipt(ctx: QueryCtx, order: Doc<'orders'>, facts: Facts, withStay: boolean) {
	if (order.currency !== 'THB') { facts.otherCurrency = true; return; }
	const net = await orderNetPaid(ctx, order);
	if (!net.complete) facts.partial = true;
	const amount = net.amount + (withStay ? net.stay : 0);
	facts.spend += amount;
	if (order.status === 'paid' && amount > 0) facts.paidDays.add(day(order.paymentEffectiveAt ?? order.paidAt ?? order.createdAt));
}

/** Receipts this customer paid: the latest 100 paid or voided (not voids where no money was received), as the Money card. */
async function payerReceipts(ctx: QueryCtx, customerId: Id<'customers'>, facts: Facts) {
	const read = (status: 'paid' | 'void') => ctx.db.query('orders')
		.withIndex('by_customerId_and_status_and_hasItems', q => q.eq('customerId', customerId).eq('status', status).eq('hasItems', true)).order('desc').take(RECEIPTS + 1);
	const [paid, voided] = await Promise.all([read('paid'), read('void')]);
	if (paid.length > RECEIPTS || voided.length > RECEIPTS) facts.partial = true;
	const receipts = [...paid, ...voided.filter(order => !order.voidUnreceived)].sort((a, b) => b._creationTime - a._creationTime);
	for (const order of cap(receipts, RECEIPTS, facts)) await creditReceipt(ctx, order, facts, true);
}

/** A linked stay: its state on `today`, and the money on it that has no payer. */
async function guestStay(ctx: QueryCtx, booking: Doc<'bookings'>, today: string, facts: Facts, receipts: Map<Id<'orders'>, Promise<Doc<'orders'> | null>>) {
	const state = stayState(booking, today);
	if (state !== 'ignored') facts.changes.push(...stayChanges(booking));
	if (state === 'completed') {
		facts.stays++;
		if (booking.customerLink?.source === 'auto') facts.autoStays++;
		if (!facts.lastStay || booking.checkOut > facts.lastStay) facts.lastStay = booking.checkOut;
	}
	// Departing today, in house, then arriving, then the soonest later stay.
	const order: StayStatus[] = ['in_house', 'arriving', 'upcoming', 'none'];
	if (state !== 'ignored' && state !== 'completed') {
		const date = state === 'in_house' ? booking.checkOut : booking.checkIn;
		const better = order.indexOf(state) < order.indexOf(facts.stayStatus) || (state === facts.stayStatus && (facts.stayDate === undefined || date < facts.stayDate));
		if (better) { facts.stayStatus = state; facts.stayDate = date; }
	}
	if (booking.currency !== 'THB') {
		if (booking.amountPaid > 0) facts.otherCurrency = true;
		return;
	}
	const receipt = (id: Id<'orders'>) => {
		if (!receipts.has(id)) receipts.set(id, ctx.db.get(id));
		return receipts.get(id)!;
	};
	const stayReceipts = (status: 'paid' | 'void') => ctx.db.query('orders').withIndex('by_bookingId_and_status', q => q.eq('bookingId', booking._id).eq('status', status)).take(STAY_RECEIPTS + 1);
	const [payments, refunds, paid, voided] = await Promise.all([
		booking.amountPaid > 0 ? ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1) : [],
		booking.amountRefunded > 0 ? ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(ROWS + 1) : [],
		stayReceipts('paid'), stayReceipts('void'),
	]);
	for (const payment of cap(payments, ROWS, facts)) {
		if (payment.status !== 'recorded') continue;
		// A stay payment on a receipt with a payer is that payer's.
		if (payment.orderId && (await receipt(payment.orderId))?.customerId) continue;
		facts.spend += payment.amount - payment.refunded;
	}
	// Refunds of a payment are already in its `refunded`; older refunds of the stay itself come off here.
	for (const refund of cap(refunds, ROWS, facts)) if (!refund.paymentId && !refund.orderId) facts.spend -= refund.amount;
	// The rest of a receipt for this stay with no payer (its stay share was counted above).
	if (paid.length > STAY_RECEIPTS || voided.length > STAY_RECEIPTS) facts.partial = true;
	for (const order of [...paid.slice(0, STAY_RECEIPTS), ...voided.slice(0, STAY_RECEIPTS)]) {
		if (order.customerId || order.voidUnreceived || !order.hasItems) continue;
		await creditReceipt(ctx, order, facts, false);
	}
}

/** Completed service visits of this customer and the profiles merged into it: direct payments, visit days and service margin. */
async function serviceVisits(ctx: QueryCtx, customerId: Id<'customers'>, facts: Facts) {
	const aliases = await ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', customerId)).take(ALIASES + 1);
	const ids = [customerId, ...cap(aliases, ALIASES, facts).map(alias => alias._id)];
	const ranges = await Promise.all(ids.flatMap(id => [
		ctx.db.query('appointments').withIndex('by_attendeeId_and_status_and_end', q => q.eq('attendeeId', id).eq('status', 'completed')).order('desc').take(VISITS + 1),
		ctx.db.query('appointments').withIndex('by_reportCustomerId_and_status_and_end', q => q.eq('reportCustomerId', id).eq('status', 'completed')).order('desc').take(VISITS + 1),
	]));
	const mine = new Set<Id<'customers'>>(ids);
	const visits = new Map<Id<'appointments'>, Doc<'appointments'>>();
	for (const range of ranges) {
		for (const visit of cap(range, VISITS, facts)) {
			const person = visit.attendeeId ?? visit.reportCustomerId;
			if (person && mine.has(person)) visits.set(visit._id, visit);
		}
	}
	const schedules = new Map<Id<'services'>, Promise<Doc<'serviceCostSchedules'>[]>>();
	for (const visit of visits.values()) {
		if (visit.currency !== 'THB') { facts.otherCurrency = true; continue; }
		const visitDay = day(visit.end);
		if (visit.amountPaid > 0) {
			facts.paidDays.add(visitDay);
			// Direct payments only: a visit paid at Checkout has no payment rows (its receipt counts for the payer).
			const payments = await ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)).take(ROWS + 1);
			for (const payment of cap(payments, ROWS, facts)) if (payment.status === 'recorded') facts.spend += payment.amount - payment.refunded;
		}
		// Margin: what the visit earned before VAT, against its recorded or scheduled direct cost.
		const gross = Math.max(0, visit.price - visit.amountRefunded);
		const earned = gross - includedServiceVat(gross);
		if (earned <= 0) continue;
		facts.serviceRevenue += earned;
		let cost = visit.actualCosts ?? (visit.costScheduleId ? await ctx.db.get(visit.costScheduleId) : null);
		if (!cost) {
			if (!schedules.has(visit.serviceId)) schedules.set(visit.serviceId, ctx.db.query('serviceCostSchedules').withIndex('by_serviceId_and_from', q => q.eq('serviceId', visit.serviceId)).order('desc').take(ROWS));
			cost = (await schedules.get(visit.serviceId)!).find(rule => rule.from <= visitDay) ?? null;
		}
		if (!cost) continue;
		facts.coveredRevenue += earned;
		facts.coveredGross += gross;
		facts.serviceCost += cost.staff + cost.materials + cost.tools;
	}
}

/** Reads everything one customer's row is computed from (bounded; see the file comment). */
async function readFacts(ctx: QueryCtx, customerId: Id<'customers'>, today: string): Promise<Facts> {
	const facts: Facts = {
		spend: 0, partial: false, otherCurrency: false, paidDays: new Set(), stays: 0, autoStays: 0, stayStatus: 'none', changes: [],
		serviceRevenue: 0, coveredRevenue: 0, coveredGross: 0, serviceCost: 0,
	};
	await payerReceipts(ctx, customerId, facts);
	const stays = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(STAYS + 1);
	const receipts = new Map<Id<'orders'>, Promise<Doc<'orders'> | null>>();
	for (const booking of cap(stays, STAYS, facts)) await guestStay(ctx, booking, today, facts, receipts);
	await serviceVisits(ctx, customerId, facts);
	return facts;
}

type Fields = Omit<Row, '_id' | '_creationTime' | 'customerId'>;

/** The row's fields from the facts, the tier it held, and today. */
export function valueFields(facts: Facts, held: Pick<Row, 'tier' | 'tierAt' | 'tierBefore'> | null, customer: Doc<'customers'>, today: string, now: number): Fields {
	const spend = roundMoney(Math.max(0, facts.spend));
	const tier = nextTier(held ?? { tier: 'none' }, spend, now);
	const latest = (dates: (string | undefined)[]) => dates.filter((date): date is string => date !== undefined).sort().pop();
	const lastVisit = latest([facts.lastStay, ...facts.paidDays]);
	const booked = facts.stayStatus !== 'none';
	const lifecycle = lifecycleFor(lastVisit, booked, today);
	const marginBps = facts.coveredRevenue > 0 ? Math.round((facts.coveredRevenue - facts.serviceCost) * 10_000 / facts.coveredRevenue) : undefined;
	const marginCoverageBps = spend > 0 ? Math.min(10_000, Math.round(facts.coveredGross * 10_000 / spend)) : 0;
	const revenue = revenueScore(spend);
	const retention = retentionScore({ daysSinceVisit: lastVisit ? daysBetween(lastVisit, today) : null, booked, stays: facts.stays, visitDays: facts.paidDays.size });
	const margin = marginBps === undefined ? undefined : marginScore(marginBps);
	const changes = [...facts.changes, ...(lastVisit ? lifecycleChanges(lastVisit) : [])].filter(date => date > today).sort();
	return {
		active: !customer.archivedAt && !customer.mergedInto, stale: false, computedAt: now, refreshOn: changes[0] ?? NEVER,
		spend, partial: facts.partial, otherCurrency: facts.otherCurrency,
		tier: tier.tier, tierAt: tier.tierAt, tierBefore: tier.tierBefore, vip: isVip(tier.tier),
		stays: facts.stays, autoStays: facts.autoStays, lastStay: facts.lastStay, lastVisit, visitDays: facts.paidDays.size,
		stayStatus: facts.stayStatus, stayDate: facts.stayDate, lifecycle, lapsed: lifecycle === 'lapsed' || lifecycle === 'lost',
		score: valueScore({ spend, stays: facts.stays, booked, revenue, retention, margin, marginCoverageBps }),
		revenueScore: revenue, retentionScore: retention, marginScore: margin,
		serviceRevenue: facts.serviceRevenue, coveredRevenue: facts.coveredRevenue, serviceCost: facts.serviceCost, marginBps, marginCoverageBps,
	};
}

/** A row for a customer nothing has been computed for yet, queued for its first recompute. */
function placeholder(customer: Doc<'customers'> | null): Fields {
	return {
		active: Boolean(customer && !customer.archivedAt && !customer.mergedInto), stale: true, computedAt: 0, refreshOn: NEVER,
		spend: 0, partial: false, otherCurrency: false, tier: 'none', vip: false, stays: 0, autoStays: 0, visitDays: 0,
		stayStatus: 'none', lifecycle: 'new', lapsed: false, revenueScore: 0, retentionScore: 0,
		serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0, marginCoverageBps: 0,
	};
}

export function valueRow(ctx: QueryCtx, customerId: Id<'customers'>) {
	return ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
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
	const today = resortTodayIso(now);
	const fields = valueFields(await readFacts(ctx, customerId, today), row, customer, today, now);
	if (row) await ctx.db.replace(row._id, { customerId, ...fields });
	else await ctx.db.insert('customerMetrics', { customerId, ...fields });
}

/** Deletes a merged customer's row, carrying its earned tier to the kept customer and queueing that row. */
async function removeValueRow(ctx: MutationCtx, row: Row, keptId: Id<'customers'> | undefined) {
	await ctx.db.delete(row._id);
	if (!keptId) return;
	await markCustomerValueStale(ctx, [keptId]);
	const kept = await valueRow(ctx, keptId);
	const best = higherTier({ tier: kept!.tier, tierAt: kept!.tierAt, tierBefore: kept!.tierBefore }, { tier: row.tier, tierAt: row.tierAt, tierBefore: row.tierBefore });
	await ctx.db.patch(kept!._id, { tier: best.tier, tierAt: best.tierAt, tierBefore: best.tierBefore, vip: isVip(best.tier) });
}

/** At merge start: the merged customer's row goes (its tier passes to the kept customer, which is queued). */
export async function mergeCustomerValue(ctx: MutationCtx, sourceId: Id<'customers'>, destinationId: Id<'customers'>) {
	const row = await valueRow(ctx, sourceId);
	if (row) await removeValueRow(ctx, row, destinationId);
	else await markCustomerValueStale(ctx, [destinationId]);
}

/**
 * Queues these customers' rows for a recompute: marks them stale (adding a row if there is none)
 * and schedules one recompute each. A row already stale has one queued, so nothing is added; the
 * queued recompute runs after this transaction and reads its writes. `schedule: false` leaves the
 * rows to the refresh chain (the operator job).
 */
export async function markCustomerValueStale(ctx: MutationCtx, ids: readonly (Id<'customers'> | null | undefined)[], schedule = true) {
	for (const customerId of new Set(ids.filter((id): id is Id<'customers'> => Boolean(id)))) {
		const row = await valueRow(ctx, customerId);
		if (row?.stale) continue;
		if (row) await ctx.db.patch(row._id, { stale: true });
		else await ctx.db.insert('customerMetrics', { customerId, ...placeholder(await ctx.db.get(customerId)) });
		if (schedule) await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshOne, { customerId });
	}
}

/** Queues the customers a receipt's money is credited to: its payer, and its stay's guest. */
export async function markOrderValueStale(ctx: MutationCtx, order: Pick<Doc<'orders'>, 'customerId' | 'bookingId'> | null) {
	if (!order) return;
	const booking = order.bookingId ? await ctx.db.get(order.bookingId) : null;
	await markCustomerValueStale(ctx, [order.customerId, booking?.customerId]);
}

/** Each customer's earned tier (shown to everyone with Customers access; no money, no VIP flag). */
export async function customerTiers(ctx: QueryCtx, ids: readonly Id<'customers'>[]) {
	const unique = [...new Set(ids)];
	const rows = await Promise.all(unique.map(id => valueRow(ctx, id)));
	return new Map(unique.map((id, i) => [id, rows[i]?.tier ?? 'none']));
}

/** What everyone with Customers access sees: tier (without the VIP flag), lifecycle, stays and spend. */
export function valueSummary(row: Row) {
	return {
		tier: row.tier, tierAt: row.tierAt ?? null, lifecycle: row.lifecycle, stays: row.stays, autoStays: row.autoStays,
		lastStay: row.lastStay ?? null, lastVisit: row.lastVisit ?? null, stayStatus: row.stayStatus, stayDate: row.stayDate ?? null,
		spend: row.spend, partial: row.partial, otherCurrency: row.otherCurrency, updating: row.stale,
	};
}

/** Finance only (company scope plus service finance): VIP, the score, its components and service margin. */
export function valueFinance(row: Row) {
	return {
		vip: row.vip, score: row.score ?? null, revenueScore: row.revenueScore, retentionScore: row.retentionScore, marginScore: row.marginScore ?? null,
		marginBps: row.marginBps ?? null, marginCoverageBps: row.marginCoverageBps, serviceRevenue: row.serviceRevenue, coveredRevenue: row.coveredRevenue, serviceCost: row.serviceCost,
	};
}
