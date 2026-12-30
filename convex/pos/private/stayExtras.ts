import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readOnce } from '../../lib/readBudget';
import { lineBalance, lineNet, MAX_ORDER_REFUNDS, orderTitle, roundMoney } from '../../shared/orderMath';
import { refuse } from '../../shared/refuse';
import { stayTakesMoney } from '../../shared/stayMoney';
import { samePersonReader } from './customerIds';
import { reachedProfile, type ReachReader } from './customerScope';
import { openLineCharging } from './orderLinks';
import { orderLines } from './orderLines';

/** More bills than this of a stay, or naming it, are not all looked at: open and paid ones each. */
const BILLS = 50;
type Bill = { order: Doc<'orders'>; lines: Doc<'orderLines'>[] };
/** `owes`: the stay its extras are to be paid with (goodsStay). `here`: its stay add-ons are for this stay's guests (servedStay). */
type StayBill = Bill & { owes: Id<'bookings'> | undefined; here: boolean };

/** The rows of a bill that are neither a stay nor a visit: breakfast, a pick-up, flowers. */
export const goodsOf = ({ lines }: Bill) => lines.filter((line) => !line.bookingId && !line.appointmentId && !line.addOnAppointmentId);

type Ctx = QueryCtx | MutationCtx;
type ReadStay = (id: Id<'bookings'>) => Promise<Doc<'bookings'> | null>;

/**
 * WHO OWES the extras of a bill: the one stay they count on, so each is asked for once and of the right guest. Balance due,
 * the check-out warning and the Money tab (billOwners) all ask here. Where they are served is servedStay. In this order:
 * 1. the stay the bill was opened for;
 * 2. of the stays it is linked to, names or charges the villa of, the first one its payer is the guest of, or simply the first while nobody pays it;
 * 3. paid by somebody else: the villa it charges, as Take payment on that stay opens it. With no villa on it, the stay it names when that
 *    has no profile to tell its guest by; otherwise the extras are the payer's own debt and no stay's. Once paid, the stay it names had them.
 * A cancelled stay is passed over while another one is on the bill.
 */
export async function goodsStay(ctx: Ctx, { order, lines }: Bill, read: ReadStay = (id) => ctx.db.get(id), same = samePersonReader(ctx)): Promise<Id<'bookings'> | undefined> {
	const villas = lines.flatMap((line) => line.bookingId ?? []);
	const all = [...new Set([order.bookingId, order.tripBookingId, ...villas].filter((id) => id !== undefined))];
	const opened = order.implicitSourceLink ? undefined : order.bookingId;
	if (all.length < 2 && (!order.customerId || opened || villas.length)) return all[0];
	const found = (await Promise.all(all.map(read))).filter((stay) => stay !== null), live = found.filter(stayTakesMoney);
	const stays = live.length ? live : found;
	if (!order.customerId || stays[0] && stays[0]._id === opened) return stays[0]?._id;
	for (const stay of stays) if (stay.customerId && await same(order.customerId, stay.customerId)) return stay._id;
	return (stays.find((stay) => villas.includes(stay._id)) ?? stays.find((stay) => order.status === 'paid' || stay._id === order.tripBookingId && !stay.customerId))?._id;
}

/** WHOSE STAY the stay add-ons of a bill are for: the one it was linked to at the till, whoever owes them (`owes`, from goodsStay). Only a cancelled one is passed over. */
async function servedStay({ order }: Bill, owes: Id<'bookings'> | undefined, read: ReadStay) {
	if (!order.tripBookingId || order.tripBookingId === owes) return owes;
	const named = await read(order.tripBookingId);
	return named && named.status !== 'cancelled' ? named._id : owes;
}

/** The bills linked to a stay, newest first. */
export const billsLinked = (ctx: Ctx, bookingId: Id<'bookings'>, status: 'draft' | 'paid') =>
	ctx.db.query('orders').withIndex('by_bookingId_and_status', (q) => q.eq('bookingId', bookingId).eq('status', status)).order('desc').take(BILLS + 1);

/**
 * The bills with extras this stay owes or gets, looked for among those linked to it, naming it or charging its villa; a guest's own
 * unpaid basket isn't one. Open bills are read by themselves, so no number of paid ones hides what is owed. `list`: for the list of
 * extras too, so also the paid bills and those somebody else owes.
 */
export async function stayBills(ctx: Ctx, booking: Doc<'bookings'>, { list = false } = {}) {
	const naming = (status: 'draft' | 'paid') => ctx.db.query('orders').withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', booking._id).eq('status', status)).order('desc').take(BILLS + 1);
	const [drafts, named, charges, ...paid] = await Promise.all([
		billsLinked(ctx, booking._id, 'draft'), naming('draft'),
		ctx.db.query('orderLines').withIndex('by_bookingId', (q) => q.eq('bookingId', booking._id)).order('desc').take(BILLS + 1),
		...list ? [billsLinked(ctx, booking._id, 'paid'), naming('paid')] : [],
	]);
	const orders = new Map([...drafts, ...named, ...paid.flat()].map((order) => [order._id, order]));
	const charging = new Set(charges.map((line) => line.orderId));
	for (const order of await Promise.all([...charging].filter((id) => !orders.has(id)).map((id) => ctx.db.get(id)))) if (order) orders.set(order._id, order);
	const wanted = [...orders.values()].filter((order) => order.hasItems && (order.status === 'draft' ? !order.guestSource || charging.has(order._id) : list && order.status === 'paid'));
	const others = readOnce((id: Id<'bookings'>) => ctx.db.get(id)), same = samePersonReader(ctx);
	const stay: ReadStay = (id) => id === booking._id ? Promise.resolve(booking) : others(id);
	const bills = (await Promise.all(wanted.map(async (order): Promise<StayBill[]> => {
		const bill = { order, lines: await orderLines(ctx, order._id) };
		const owes = await goodsStay(ctx, bill, stay, same);
		const here = (list ? await servedStay(bill, owes, stay) : owes) === booking._id;
		return here || owes === booking._id ? [{ ...bill, owes, here }] : [];
	}))).flat();
	/** The newest row charging its villa on an open bill, as openLineCharging finds it, from the read above. */
	const line = charges.find(({ orderId }) => orders.get(orderId)?.status === 'draft');
	const complete = [drafts, named, charges].every((rows) => rows.length <= BILLS);
	return {
		bills, same,
		room: line ? { order: orders.get(line.orderId)!, line } : charges.length > BILLS ? await openLineCharging(ctx, { bookingId: booking._id }) : null,
		/** Its open bill, whoever's extras are on it: Take payment opens it when no bill charges the villa. */
		linked: await openBillOf(ctx, booking, drafts, same),
		/** Whether every open bill was read, so nothing owed is missing. */
		complete,
		/** Whether every bill of the list was. */
		listed: complete && paid.every((rows) => rows.length <= BILLS),
	};
}

export type StayBills = Awaited<ReturnType<typeof stayBills>>;

/**
 * The bill Take payment on a stay goes on with when none charges its villa: its newest one with something on it, else its newest empty
 * one. A visit of the stay on somebody else's bill links that bill to the stay: that one is never taken, so the villa stays off it.
 */
export async function openBillOf(ctx: Ctx, booking: Doc<'bookings'>, drafts: readonly Doc<'orders'>[], same = samePersonReader(ctx)) {
	for (const order of [...drafts.filter((row) => row.hasItems), ...drafts.filter((row) => !row.hasItems)]) {
		if (!order.implicitSourceLink || !order.customerId || booking.customerId && await same(order.customerId, booking.customerId)) return order;
	}
	return null;
}

/**
 * The unpaid extras a stay owes: `taken` is the bill Take payment opens (the one charging the villa, else the
 * stay's own newest one), `apart` the others. A leaf for stayDue.
 */
export function openStayExtras(booking: Doc<'bookings'>, { bills, room, linked, complete }: StayBills) {
	const open = bills.filter(({ order, owes }) => owes === booking._id && order.status === 'draft' && order.currency === booking.currency);
	const opens = room?.order._id ?? linked?._id;
	return { taken: open.find(({ order }) => order._id === opens) ?? null, apart: open.filter(({ order }) => order._id !== opens), complete };
}

/** How many of a paid row the guest kept: less what came back, and what refunds of the row itself are worth. */
export async function unitsKept(ctx: Ctx, order: Doc<'orders'>, line: Doc<'orderLines'>, read: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()) {
	const returned = line.saleSnapshot?.returnedUnits ?? 0;
	if (order.status !== 'paid' || returned >= line.qty) return Math.max(0, line.qty - returned);
	const refunds = await read(() => ctx.db.query('orderRefunds').withIndex('by_lineId', (q) => q.eq('lineId', line._id)).take(MAX_ORDER_REFUNDS + 1));
	if (refunds.length > MAX_ORDER_REFUNDS) refuse('REFUND_HISTORY_LIMIT', 'Too many refunds on this order. Contact support.');
	const refunded = refunds.filter((refund) => refund.returnId === undefined).reduce((sum, refund) => sum + refund.amount, 0), net = lineNet(line);
	const worth = refunded > 0 && net > 0 ? Number((BigInt(refunded) * BigInt(line.qty)) / BigInt(net)) : 0;
	return Math.max(0, line.qty - returned - worth);
}

const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** The bills openStayExtras found. */
export type StayGoods = Pick<ReturnType<typeof openStayExtras>, 'taken' | 'apart'>;

/**
 * The extras of a stay as staff read them. `extras`: what its guests get, unpaid first: what Balance due counts (stayDue) but for
 * another stay's, then stay add-ons to be paid `elsewhere` (with another stay, or by the payer of the bill alone), which have no
 * `amount` since this balance hasn't got them, then the paid ones. `forOthers`: what this stay owes for another one, a sum a bill, so
 * list and balance agree. `words`: the note, the flight and who pays, for whoever may see the guest; a payer only when `reach` opens them too.
 */
export async function stayExtraRows(ctx: QueryCtx, booking: Doc<'bookings'>, { taken, apart }: StayGoods, read: StayBills, words: boolean, reach: Pick<ReachReader, 'customer'>) {
	const owed = [...taken ? goodsOf(taken).map((line) => ({ bill: taken, line })) : [], ...apart.flatMap((bill) => goodsOf(bill).filter((line) => !line.fee).map((line) => ({ bill, line })))];
	const mine = owed.filter(({ bill, line }) => bill.here || line.kind !== 'stay_addon');
	const forOthers = new Map<Id<'orders'>, { orderId: Id<'orders'>; order: string; amount: number }>();
	for (const { bill: { order }, line } of owed.filter((row) => !mine.includes(row))) {
		forOthers.set(order._id, { orderId: order._id, order: orderTitle(order.orderNumber), amount: roundMoney((forOthers.get(order._id)?.amount ?? 0) + lineBalance(line)) });
	}
	const addOns = (which: (bill: StayBill) => boolean) => read.bills.filter((bill) => bill.here && which(bill)).flatMap((bill) => bill.lines.filter((line) => line.kind === 'stay_addon').map((line) => ({ bill, line })));
	// Nothing more comes to a cancelled stay; what was paid for it stays on the list.
	const uncounted = booking.status === 'cancelled' ? [] : addOns((bill) => bill.order.status === 'draft' && bill !== taken && !apart.includes(bill));
	const payerOf = readOnce(async (id: Id<'customers'>) => booking.customerId && await read.same(id, booking.customerId) ? undefined : (await reachedProfile(ctx, reach, id))?.name);
	const extras = (await Promise.all([...mine, ...uncounted, ...addOns(({ order }) => order.status === 'paid')].map(async ({ bill, line }) => {
		const { order, owes } = bill, paid = order.status === 'paid', qty = await unitsKept(ctx, order, line);
		if (!qty) return [];
		const elsewhere = paid || owes === booking._id ? undefined : owes ? 'stay' as const : 'payer' as const;
		// Not while this stay owes it, whoever is on the bill; and without a profile the payer of a paid one may be its own guest.
		const payer = words && order.customerId && (elsewhere || paid && booking.customerId) ? await payerOf(order.customerId) : undefined;
		// Owed here, but the stay has no profile to tell whether the name on the bill is its guest or, say, their company: staff read whose bill it is.
		const named = words && order.customerId && !paid && !elsewhere && !booking.customerId ? await payerOf(order.customerId) : undefined;
		const onBill = named && sameName(named, booking.guestName) ? undefined : named;
		return [{
			lineId: line._id, orderId: order._id, order: orderTitle(order.orderNumber), name: line.name, qty, detail: line.detail, date: line.schedule?.date, time: line.schedule?.time,
			...(words ? { note: line.staffNote, flight: line.flight } : {}), paid,
			amount: paid ? lineNet(line) : uncounted.some((row) => row.line === line) ? undefined : lineBalance(line),
			...(elsewhere ? { elsewhere } : {}), ...(payer ? { payer } : {}), ...(onBill ? { onBill } : {}),
		}];
	}))).flat();
	return { extras, forOthers: [...forOthers.values()].filter(({ amount }) => amount > 0) };
}
