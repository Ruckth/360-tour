import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups } from '../../lib/readBudget';
import { receiptTotals } from './orderLifecycle';
import { linkedOpenOrder, openFeeOrders, openOrderCharging, type OrderSource } from './orderLinks';
import { orderLines } from './orderLines';
import { goodsStay } from './stayExtras';

/**
 * Whose an open bill is, row by row, and what of it is theirs to pay. The Money tab reads with this (billPayer)
 * and so does erasing (billsOwedBy), so the two never differ. Apart from billPayer, which prices rows and so
 * reaches bookings: `pos/model` can carry this to another domain. Nothing here writes.
 */

type Order = Doc<'orders'>;
type Line = Doc<'orderLines'>;
export type Mine = ReadonlySet<Id<'customers'>>;
export type Bill = { order: Order; lines: Line[] };

/** Whose a stay or visit is, each read once a call. `known` takes the ones the caller has read already. */
export function ownerReader(ctx: QueryCtx) {
	const known = new Map<Id<'bookings'> | Id<'appointments'>, Promise<Id<'customers'> | undefined>>();
	let reads = 0;
	const once = (id: Id<'bookings'> | Id<'appointments'>, read: () => Promise<Id<'customers'> | undefined>) => {
		let owner = known.get(id);
		if (!owner) { reads++; known.set(id, owner = read()); }
		return owner;
	};
	const bookings = new Map<Id<'bookings'>, Promise<Doc<'bookings'> | null>>();
	const booking = (id: Id<'bookings'>) => {
		let found = bookings.get(id);
		if (!found) { reads++; bookings.set(id, found = ctx.db.get(id)); }
		return found;
	};
	return {
		booking,
		stay: (id: Id<'bookings'>) => known.get(id) ?? known.set(id, booking(id).then(stay => stay?.customerId)).get(id)!,
		visit: (id: Id<'appointments'>) => once(id, async () => { const visit = await ctx.db.get(id); return visit?.attendeeId ?? visit?.reportCustomerId; }),
		known: (id: Id<'bookings'> | Id<'appointments'>, owner: Id<'customers'> | undefined) => { known.set(id, Promise.resolve(owner)); },
		get reads() { return reads; },
	};
}
export type Owners = ReturnType<typeof ownerReader>;

/** Open bills read in one call, and what reading them may cost; above either the tab says there may be more. */
const OPEN_BILLS = 300;
const OPEN_ROWS = 8_000;
const OPEN_READS = 900;
/** Bills whose rows, and then their owners, are read side by side. The two caps above are looked at before each group. */
const BILLS_AT_ONCE = 20;

/**
 * Every open bill of the shop with its rows, latest first; closed bills are never read. Their number
 * doesn't grow with a customer's history, and no row, whatever put it there, can be missed by a link.
 */
export async function readOpenBills(ctx: QueryCtx, owners: Owners) {
	const orders = await ctx.db.query('orders').withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', 'draft')).order('desc').take(OPEN_BILLS + 1);
	const bills: Array<Bill & { owners: Awaited<ReturnType<typeof billOwners>> }> = [];
	let cut = orders.length > OPEN_BILLS, rows = 0;
	const read = orders.slice(0, OPEN_BILLS);
	for (let from = 0; from < read.length; from += BILLS_AT_ONCE) {
		if (rows >= OPEN_ROWS || bills.length + owners.reads >= OPEN_READS) { cut = true; break; }
		bills.push(...await inGroups(read.slice(from, from + BILLS_AT_ONCE).map(order => async () => {
			const lines = await orderLines(ctx, order._id);
			rows += lines.length;
			return { order, lines, owners: await billOwners(ctx, order, lines, owners) };
		}), BILLS_AT_ONCE));
	}
	return { bills, cut };
}

/**
 * `links`: whose the bill's own stay or visit is. `rows`: whose each stay and visit row is. A goods row
 * belongs with the bill's stay (goodsStay, as Balance due has it), else with its own visit, else with the first visit on it.
 */
export async function billOwners(ctx: QueryCtx, order: Order, lines: readonly Line[], owners: Owners = ownerReader(ctx)) {
	const [links, whose] = await Promise.all([
		Promise.all([
			...[order.bookingId, order.tripBookingId].flatMap(id => id ? [owners.stay(id)] : []),
			...order.appointmentId ? [owners.visit(order.appointmentId)] : [],
		]),
		Promise.all(lines.flatMap(line => {
			const visit = line.appointmentId ?? line.addOnAppointmentId ?? line.feeAppointmentId;
			const owner = visit ? owners.visit(visit) : line.bookingId ? owners.stay(line.bookingId) : null;
			return owner ? [owner.then(id => [line._id, id] as const)] : [];
		})),
	]);
	const rows = new Map<Id<'orderLines'>, Id<'customers'> | undefined>(whose);
	const stay = await goodsStay(ctx, { order, lines: [...lines] }, owners.booking);
	const goods = stay ? await owners.stay(stay) : links.length ? links[0] : rows.values().next().value;
	return { links, rows, of: (line: Line) => rows.has(line._id) ? rows.get(line._id) : goods };
}

/** The rows of a bill that are theirs. */
export const theirRows = (lines: readonly Line[], owners: { of: (line: Line) => Id<'customers'> | undefined }, mine: Mine) =>
	lines.filter(line => { const owner = owners.of(line); return owner !== undefined && mine.has(owner); });
/** What those rows leave to pay, after discounts and deposits. */
export const partDue = (order: Order, rows: Line[]) => receiptTotals(order, rows).due;

/**
 * The open bills nobody pays yet on which these profiles still owe something, by the Money tab's own rule for whose
 * row is whose. `sources`: their stays and visits, looked up one by one when there are more open bills than are
 * read: the bill charging each, the bill linked to it, and every bill with a late or no-show fee for it. `room`
 * stops the look-up when the transaction has no more to give; the answer is then not `complete`.
 */
export async function billsOwedBy(ctx: QueryCtx, mine: Mine, sources: readonly OrderSource[], room: () => Promise<boolean>) {
	const owners = ownerReader(ctx);
	const { bills, cut } = await readOpenBills(ctx, owners);
	const found = new Map<Id<'orders'>, Bill>(bills.map(bill => [bill.order._id, bill]));
	const add = async (order: Order | null) => {
		if (order && !found.has(order._id)) found.set(order._id, { order, lines: await orderLines(ctx, order._id) });
	};
	let complete = true;
	if (cut) for (const source of sources) {
		if (!await room()) { complete = false; break; }
		await add(await openOrderCharging(ctx, source));
		await add(await linkedOpenOrder(ctx, source));
		if ('appointmentId' in source) {
			const fees = await openFeeOrders(ctx, source.appointmentId);
			if (!fees.complete) complete = false;
			for (const order of fees.orders) await add(order);
		}
	}
	const owed: Order[] = [];
	for (const bill of found.values()) {
		// A bill somebody pays is that payer's debt, whoever's rows it holds.
		if (!bill.order.customerId && partDue(bill.order, theirRows(bill.lines, await billOwners(ctx, bill.order, bill.lines, owners), mine)) > 0) owed.push(bill.order);
	}
	return { bills: owed, complete };
}
