import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { inGroups, readOnce, whileRoom } from '../../lib/readBudget';
import { stayDue } from '../../bookings/model';
import { appointmentMoney } from '../../services/model';
import { addDays } from '../../shared/dates';
import { bookingBalance, bookingChargeTotal, orderTitle, roundMoney } from '../../shared/orderMath';
import { visitCost } from '../../shared/serviceAddOns';
import { resortDayRange, resortTodayIso } from '../../shared/time';
import { stayLeftAt, visitOwed } from '../../shared/visitOwed';
import { partDue, theirRows } from './billOwners';
import { billTarget, ownerReader, pendingRows, quoteBill, readOpenBills, type Mine, type Owners } from './billPayer';
import { canAccessCheckoutOrderBranch } from './checkoutAccess';
import { customerIdSet } from './customerIds';
import { readUnpaidSummary } from './customerMoneyReads';
import { reachReader } from './customerScope';
import { quoteMemberShares } from './membershipModel';
import { billSettings, blockedBill, countedReads, notOwed, openBillDue, type BillState } from './openBills';
import { openLineCharging, openOrderCharging, openVisitCharging, type OrderSource } from './orderLinks';
import { orderLines } from './orderLines';
import { bookingCheckoutBlock, bookingClosedReason } from './orderModel';
import { villaDue, visitDue } from './sourceDue';

/**
 * "To pay" for one customer: their open bills (the profile's Unpaid), and every stay and visit of theirs
 * with money still to take, each debt once. A stay or visit on an open bill is that bill. Amounts follow
 * Checkout: what a stay still owes, a visit's price (less the member discount the payer gets), a bill's due.
 */

/** Stays of one profile, and unpaid visits of one profile, read for this; more than that is said, never dropped quietly. */
const STAYS = 200;
const VISITS = 100;
/** Debts whose bill is looked for, and bills of nobody's (or a merged profile's) quoted. */
const DEBTS = 60;
/** Of those, read side by side. */
const AT_ONCE = 20;

export const toPayItem = v.object({
	key: v.string(), kind: v.union(v.literal('stay'), v.literal('visit')),
	bookingId: v.union(v.id('bookings'), v.null()), appointmentId: v.union(v.id('appointments'), v.null()),
	title: v.string(), at: v.number(), currency: v.string(),
	/** A stay's dates; null for a visit. */
	checkIn: v.union(v.string(), v.null()), checkOut: v.union(v.string(), v.null()),
	/** Null while a ranged price isn't set yet. */
	owed: v.union(v.number(), v.null()), charge: v.number(), paid: v.number(),
	/** Why Checkout can't take it as it stands, in a sentence. */
	note: v.union(v.string(), v.null()),
	/** Somebody else's bill holds it, or one the viewer can't open: not in this customer's total. */
	elsewhere: v.boolean(),
	counted: v.boolean(),
	/** `owed` is this customer's member price. */
	member: v.boolean(),
	/** The open bill Take payment adds it to, when that bill has items already. */
	goesOn: v.union(v.string(), v.null()),
	/** That bill also has somebody else's stay or visit, so nobody is put on it. */
	shared: v.boolean(),
});
export type ToPayItem = Infer<typeof toPayItem>;
/**
 * An open bill holding their stays, visits or goods that Unpaid doesn't list: nobody's yet, or still on a
 * merged profile. `due` is their own part of a shared one and `whole` what is left on all of it (`due`
 * otherwise); opening one that is theirs alone puts them on it.
 */
export const toPayBill = v.object({ _id: v.id('orders'), title: v.string(), due: v.number(), whole: v.number(), currency: v.string(), state: v.string(), shared: v.boolean() });
export const toPayTotal = v.object({ currency: v.string(), amount: v.number() });

/** `from`: the day it is owed from (readUnbilled); null while it isn't yet. */
type Found = { source: OrderSource; item: ToPayItem; from: string | null; booking?: Doc<'bookings'>; visit?: Doc<'appointments'> };

/** The day a stay's money is owed from: check-out, or the day the guest really left. Null before it starts, or while it isn't confirmed. */
function stayOwedFrom(booking: Doc<'bookings'>, today: string) {
	if (booking.status !== 'confirmed' || booking.checkIn > today && !booking.stayStatus) return null;
	const left = booking.stayStatus === 'checked_out' && booking.stayStatusTransition ? resortTodayIso(booking.stayStatusTransition.at) : booking.checkOut;
	return left < booking.checkOut ? left : booking.checkOut;
}

async function staysOwed(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], now: number, owners: Owners) {
	const found: Found[] = [];
	let cut = false;
	const propertyOf = readOnce((id: Id<'properties'>) => ctx.db.get(id));
	/** Each found stay's villa, asked for all at once. */
	const villas: Promise<Doc<'properties'> | null>[] = [];
	const today = resortDayRange(now).date;
	const read = await Promise.all(customerIds.map(async id => ({ id, rows: await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', id)).order('desc').take(STAYS + 1) })));
	for (const { id, rows } of read) {
		if (rows.length > STAYS) cut = true;
		for (const booking of rows.slice(0, STAYS)) {
			owners.known(booking._id, id);
			if (booking.status === 'cancelled') continue;
			const { owed, paid } = bookingBalance(booking);
			const unpriced = Boolean(booking.rangeOffer && !booking.rangeFinal) && booking.checkOut <= today;
			if (owed <= 0 && !unpriced) continue;
			const closed = bookingClosedReason(booking);
			const note = unpriced ? 'Set the final price on the booking first.'
				: closed ? `${closed}.` : bookingCheckoutBlock(booking) ?? (booking.currency !== 'THB' ? 'Checkout takes THB only. Record it on the booking.' : null);
			villas.push(propertyOf(booking.propertyId));
			found.push({
				from: stayOwedFrom(booking, today), booking,
				source: { bookingId: booking._id },
				item: {
					key: booking._id, kind: 'stay', bookingId: booking._id, appointmentId: null, title: '', checkIn: booking.checkIn, checkOut: booking.checkOut,
					at: Date.parse(`${booking.checkIn}T00:00:00+07:00`) || booking._creationTime, currency: booking.currency,
					owed: unpriced ? null : owed, charge: bookingChargeTotal(booking), paid, note, elsewhere: false, counted: !unpriced && !closed, member: false, goesOn: null, shared: false,
				},
			});
		}
	}
	for (const [index, villa] of (await Promise.all(villas)).entries()) found[index].item.title = `Stay at ${villa?.name ?? 'Villa'}`;
	return { found, cut };
}

async function visitsOwed(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], now: number, owners: Owners) {
	const found: Found[] = [];
	const day = resortDayRange(now);
	const stayOf = readOnce((id: Id<'bookings'>) => ctx.db.get(id));
	let cut = false;
	const serviceOf = readOnce((id: Id<'services'>) => ctx.db.get(id));
	/** Names of visits that kept none of their own, asked for all at once. */
	const unnamed: { item: ToPayItem; service: Promise<Doc<'services'> | null> }[] = [];
	// A visit is `attendeeId ?? reportCustomerId`'s: the report range keeps only those without an attendee.
	const read = await Promise.all(customerIds.map(async id => ({ id, pages: await Promise.all([
		ctx.db.query('appointments').withIndex('by_attendeeId_and_paymentStatus_and_start', q => q.eq('attendeeId', id).eq('paymentStatus', 'unpaid').lt('start', day.end)).order('desc').take(VISITS + 1),
		ctx.db.query('appointments').withIndex('by_reportCustomerId_and_paymentStatus_and_start', q => q.eq('reportCustomerId', id).eq('paymentStatus', 'unpaid').lt('start', day.end)).order('desc').take(VISITS + 1),
	]) })));
	for (const { id, pages: [attended, reported] } of read) {
		if (attended.length > VISITS || reported.length > VISITS) cut = true;
		for (const visit of [...attended.slice(0, VISITS), ...reported.slice(0, VISITS).filter(row => !row.attendeeId)]) {
			owners.known(visit._id, id);
			if (!visitOwed(visit, day) || visit.status === 'booked' && visit.bookingId && !visitOwed(visit, day, stayLeftAt(await stayOf(visit.bookingId)))) continue;
			// Nobody is chased for one still booked: from tomorrow it was done, or it is no debt.
			const from = visit.status === 'booked' ? addDays(day.date) : resortTodayIso(visit.start);
			const money = appointmentMoney(visit);
			const unpriced = money.pendingFinalPrice && visit.status === 'completed';
			// A ranged visit owes its balance once the price is set; Checkout doesn't take those.
			const owed = unpriced ? null : money.owed;
			if (owed !== null && owed <= 0) continue;
			const note = unpriced ? 'Set the final price on the appointment first.'
				: visit.rangeOffer ? 'Take it on the appointment.'
					: (visit.stripeCheckoutExpiresAt ?? 0) > now ? 'Online checkout is in progress.'
						: visit.currency !== 'THB' ? 'Checkout takes THB only. Record it on the appointment.' : null;
			const item: ToPayItem = {
				key: visit._id, kind: 'visit', bookingId: null, appointmentId: visit._id, checkIn: null, checkOut: null, title: visit.serviceNameSnapshot ?? 'Appointment',
				at: visit.start, currency: visit.currency, owed, charge: visitCost(visit), paid: money.net, note, elsewhere: false, member: false, goesOn: null, shared: false,
				// Owed now even where Checkout can't take it as it stands.
				counted: owed !== null,
			};
			if (visit.serviceNameSnapshot === undefined) unnamed.push({ item, service: serviceOf(visit.serviceId) });
			found.push({ source: { appointmentId: visit._id }, item, from, visit });
		}
	}
	const named = await Promise.all(unnamed.map(({ service }) => service));
	for (const [index, { item }] of unnamed.entries()) item.title = named[index]?.name ?? item.title;
	return { found, cut };
}

/** A visit that starts a new bill of theirs is charged at their member price. */
async function memberPrices(ctx: QueryCtx, customerId: Id<'customers'>, visits: readonly { item: ToPayItem; visit: Doc<'appointments'> }[]) {
	if (!visits.length) return;
	const shares = await quoteMemberShares(ctx, { customerId }, visits.map(({ item }) => ({ _id: item.key, kind: 'appointment' as const })));
	for (const { item, visit } of visits) {
		const share = shares.get(item.key);
		if (!share) continue;
		item.owed = visitDue(visit, null, share);
		item.member = true;
	}
}

export async function readToPay(ctx: QueryCtx, customer: Doc<'customers'>, customerIds: readonly Id<'customers'>[], actor: StaffActor, today: string) {
	const now = Date.now();
	const owners = ownerReader(ctx);
	const [summary, { stays, visits, open }, settings] = await Promise.all([
		readUnpaidSummary(ctx, customer._id, actor, today),
		Promise.all([staysOwed(ctx, customerIds, now, owners), visitsOwed(ctx, customerIds, now, owners)])
			// After them: whose their own stays and visits are is known by then, so those are not read again.
			.then(async ([stays, visits]) => ({ stays, visits, open: await readOpenBills(ctx, owners) })),
		billSettings(ctx, actor, today),
	]);
	const debts = [...stays.found, ...visits.found].sort((a, b) => a.item.at - b.item.at);
	const listed = new Set<Id<'orders'>>(summary.bills.map(bill => bill._id));
	const own: Mine = new Set(customerIds);
	// Who opening a bill from here would put on it: nobody for an archived customer, as from the calendar.
	const payer = customer.archivedAt === undefined ? customer._id : null;
	const reach = reachReader(ctx, actor);
	const onBill = new Map<Id<'bookings'> | Id<'appointments'>, Doc<'orders'>>();
	const rows = new Map<Id<'orders'>, Doc<'orderLines'>[]>();
	for (const { order, lines } of open.bills) {
		rows.set(order._id, lines);
		for (const line of lines) {
			const source = line.appointmentId ?? line.bookingId;
			if (source) onBill.set(source, order);
		}
	}
	// Past the open bills read, a debt's own rows are still looked up.
	const charging = async (source: OrderSource) =>
		onBill.get('bookingId' in source ? source.bookingId : source.appointmentId) ?? (open.cut ? await openOrderCharging(ctx, source) : null);
	const linesOf = async (id: Id<'orders'>) => rows.get(id) ?? rows.set(id, await orderLines(ctx, id)).get(id)!;
	const reads = countedReads(ctx);
	let mayBeMore = summary.moreBills || stays.cut || visits.cut || open.cut || debts.length > DEBTS;
	const items: ToPayItem[] = [];
	/** Rows of this customer's debts that each open bill would get, in the order listed. */
	const added = new Map<Id<'orders'>, Doc<'orderLines'>[]>();
	const elsewhere = (item: ToPayItem, note: string) => items.push({ ...item, elsewhere: true, counted: false, note });
	// Where each debt is or would go doesn't depend on the ones before it, so it is looked up side by side.
	const placed = await inGroups(debts.slice(0, DEBTS).map(({ source, item, visit }) => async () => {
		const order = await charging(source);
		return { source, item, visit, order, target: order || item.note !== null || item.owed === null ? null : await billTarget(ctx, source, charging) };
	}), AT_ONCE);
	/** Visits that would start a new bill of theirs, when the visit's stay isn't somebody else's. */
	const starting: { item: ToPayItem; visit: Doc<'appointments'> }[] = [];
	for (const { source, item, visit, order, target } of placed) {
		if (order) {
			const branch = canAccessCheckoutOrderBranch(actor, order);
			// Their bill, or nobody's: it is listed as that bill.
			if (order.customerId && !own.has(order.customerId) || !branch && !order.customerId) {
				const name = branch && await reach.customer(order.customerId!) ? (await ctx.db.get(order.customerId!))?.name : undefined;
				elsewhere(item, !branch ? 'On a bill of another branch.' : name ? `On ${name}'s bill.` : 'On another customer\'s bill.');
			} else if (!branch) mayBeMore = true;
			continue;
		}
		if (!target) { items.push(item); continue; }
		const held = target.order;
		const holder = held ? held.customerId : target.payer;
		if (held && !canAccessCheckoutOrderBranch(actor, held)) elsewhere(item, 'On a bill of another branch.');
		else if (holder && !own.has(holder)) items.push({ ...item, note: 'It goes on another customer\'s bill. Take it in Checkout.' });
		else if (held) {
			const lines = await linesOf(held._id);
			const rows = await pendingRows(ctx, held, source);
			if (!rows.length) continue;
			// Two debts that go on one bill change each other's price (a coupon), so each is quoted on top of those before it.
			const earlier = added.get(held._id) ?? [];
			const before = await quoteBill(ctx, { order: held, lines: [...lines, ...earlier] }, own, payer, earlier.length > 0, owners);
			const pending = rows.map((row, index) => ({ ...row, _id: `pending${earlier.length + index}` as Id<'orderLines'> }));
			const after = await quoteBill(ctx, { order: held, lines: [...lines, ...earlier, ...pending] }, own, payer, true, owners);
			const busy = held.activeAttemptId || held.activeOnlineAttemptId;
			if (after.shared && (busy || blockedBill({ state: (await openBillDue(ctx, held, reads, settings, lines)).state }))) mayBeMore = true;
			if (busy) { items.push({ ...item, note: `A payment is in progress on ${orderTitle(held.orderNumber)}.` }); continue; }
			added.set(held._id, [...earlier, ...pending]);
			items.push({
				...item, owed: roundMoney(after.part - before.part), shared: after.shared,
				goesOn: lines.length ? orderTitle(held.orderNumber) : null,
				member: after.lines.some(line => line._id === pending[0]._id && Boolean(line.memberDiscount)),
			});
		} else {
			const listedItem = { ...item };
			items.push(listedItem);
			// The new bill's own link is the visit's stay, when it has one.
			if (visit && payer && !holder) starting.push({ item: listedItem, visit });
		}
	}
	const newVisits = (await inGroups(starting.map(({ item, visit }) => async () => {
		const stayId = visit.bookingId;
		const stayOwner = stayId ? await owners.stay(stayId) : undefined;
		return !stayId || stayOwner && own.has(stayOwner) ? [{ item, visit }] : [];
	}), AT_ONCE)).flat();
	await memberPrices(ctx, customer._id, newVisits);
	const bills: Array<Infer<typeof toPayBill>> = [];
	/** What those bills ask that is no debt today: said on the bill, as Checkout does, and left out of the total. */
	const unowed = new Map<Id<'orders'>, number>();
	// Every open bill that is theirs or holds a row of theirs, however the row got there.
	const theirs = open.bills.filter(({ order, lines, owners: whose }) => !listed.has(order._id) && canAccessCheckoutOrderBranch(actor, order)
		&& (order.customerId ? own.has(order.customerId) : lines.some(line => { const owner = whose.of(line); return owner !== undefined && own.has(owner); })));
	if (theirs.length > DEBTS) mayBeMore = true;
	const quotes = await inGroups(theirs.slice(0, DEBTS).map(({ order, lines, owners: whose }) => async () => {
		// One of their own that Unpaid's latest bills don't reach.
		if (order.customerId === customer._id) return { order, quoted: null };
		const quoted = await quoteBill(ctx, { order, lines }, own, payer, false, owners);
		const bill = await openBillDue(ctx, quoted.order, reads, settings, quoted.lines);
		// Without a visit on it that is over: openBillDue leaves those out of its rows.
		const part = quoted.shared ? theirRows(bill.lines, whose, own) : bill.lines;
		unowed.set(order._id, await notOwed(part, reads, today) + (quoted.shared && bill.over ? quoted.part - partDue(quoted.order, part) : bill.over));
		return { order, quoted, ...bill, due: bill.due + bill.over };
	}), whileRoom(ctx, AT_ONCE));
	for (const quote of quotes) {
		if (!quote.quoted) { mayBeMore = true; continue; }
		const { order, quoted, due, state } = quote;
		const busy = Boolean(order.activeAttemptId || order.activeOnlineAttemptId);
		if (quoted.shared && !quoted.part && due) continue;
		// A shared bill's part is only known while nothing is in the way of paying it.
		if (quoted.shared && (busy || state !== 'due')) mayBeMore = true;
		bills.push({ _id: order._id, title: orderTitle(order.orderNumber), due: quoted.shared ? quoted.part : due, whole: due, currency: order.currency, state: quoted.shared && busy ? 'paying' : state, shared: quoted.shared });
	}
	const sums = new Map<string, number>();
	const add = (currency: string, amount: number) => sums.set(currency, roundMoney((sums.get(currency) ?? 0) + amount));
	for (const bill of summary.bills) if (!blockedBill({ state: bill.state as BillState })) add(bill.currency, bill.due);
	// What a payment in progress leaves of a shared bill's parts isn't known.
	for (const bill of bills) if (!blockedBill({ state: bill.state as BillState }) && !(bill.shared && bill.state === 'paying')) add(bill.currency, Math.max(0, bill.due - (unowed.get(bill._id) ?? 0)));
	for (const item of items) if (item.counted) add(item.currency, item.owed!);
	return { ...summary, items, otherBills: bills, totals: [...sums].filter(([, amount]) => amount > 0).map(([currency, amount]) => ({ currency, amount })), mayBeMore };
}

export type Unbilled = Pick<ToPayItem, 'key' | 'kind' | 'bookingId' | 'appointmentId' | 'title' | 'checkIn' | 'checkOut' | 'at' | 'currency'> & { owed: number; from: string };

/**
 * What the customer owes that no customer's open bill holds yet: stays that have started and visits owed today
 * (visitOwed), by name, soonest owed first, each at what its bill asks (villaDue, visitDue). Unpaid and To chase
 * add these to the open bills, so a guest who left without paying is on their lists. A visit of a stay costs what
 * that stay says (stayDue). A stay or visit on nobody's bill is still theirs and counts here; one on a customer's
 * bill is that bill. Unlike readToPay it never reads the shop's other open bills, so To chase can recompute with it.
 */
export async function readUnbilled(ctx: QueryCtx, customerId: Id<'customers'>, now = Date.now()): Promise<{ items: Unbilled[]; more: boolean; nextOn: string | null }> {
	const customerIds = await customerIdSet(ctx, customerId);
	const owners = ownerReader(ctx), day = resortDayRange(now);
	const [stays, visits, nextVisits] = await Promise.all([staysOwed(ctx, customerIds, now, owners), visitsOwed(ctx, customerIds, now, owners), Promise.all(customerIds.flatMap(id => [
		ctx.db.query('appointments').withIndex('by_attendeeId_and_paymentStatus_and_start', q => q.eq('attendeeId', id).eq('paymentStatus', 'unpaid').gte('start', day.end)).first(),
		ctx.db.query('appointments').withIndex('by_reportCustomerId_and_paymentStatus_and_start', q => q.eq('reportCustomerId', id).eq('paymentStatus', 'unpaid').gte('start', day.end)).first(),
	]))]);
	const debts = [...stays.found, ...visits.found].filter(({ item, from }) => item.counted && from !== null).sort((a, b) => a.from!.localeCompare(b.from!) || a.item.at - b.item.at);
	const placed = await inGroups(debts.slice(0, DEBTS).map(debt => async () => ({ ...debt, onBill: debt.visit ? await openVisitCharging(ctx, debt.visit) : await openLineCharging(ctx, debt.source) })), AT_ONCE);
	// Unpaid reads the bills of the kept profile only, so one still on a merged profile counts here.
	const open = placed.filter(({ onBill }) => { const payer = onBill?.order.customerId; return !payer || payer !== customerId && customerIds.includes(payer); });
	const spaOf = readOnce(async (id: Id<'bookings'>) => { const stay = await ctx.db.get(id); return stay && (await stayDue(ctx, stay, { now })).byVisit; });
	await inGroups(open.map(({ item, booking, visit, onBill }) => async () => {
		item.owed = booking ? villaDue(booking, onBill) : visit!.bookingId ? (await spaOf(visit!.bookingId))?.get(visit!._id) ?? visitDue(visit!, onBill) : visitDue(visit!, onBill);
	}), AT_ONCE);
	// One of no stay starts a bill of its own, theirs.
	await memberPrices(ctx, customerId, open.flatMap(({ item, visit, onBill }) => visit && !visit.bookingId && !visit.rangeOffer && !onBill ? [{ item, visit }] : []));
	const today = day.date;
	/** The days this answer changes by itself: a stay or a visit's day starts, or one still booked is over. */
	const changes = [
		...stays.found.flatMap(({ item, from }) => from === null && item.checkIn! > today ? [item.checkIn!] : []),
		...nextVisits.flatMap(visit => visit ? [resortTodayIso(visit.start)] : []),
		...visits.found.flatMap(({ visit, from }) => visit!.status === 'booked' ? [from!] : []),
	];
	return {
		items: open.filter(({ item }) => item.owed! > 0).map(({ item, from }) => ({
			key: item.key, kind: item.kind, bookingId: item.bookingId, appointmentId: item.appointmentId, title: item.title,
			checkIn: item.checkIn, checkOut: item.checkOut, at: item.at, currency: item.currency, owed: item.owed!, from: from!,
		})),
		more: stays.cut || visits.cut || debts.length > DEBTS,
		nextOn: changes.sort()[0] ?? null,
	};
}
