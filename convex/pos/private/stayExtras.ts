import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { lineBalance, lineNet, MAX_ORDER_REFUNDS, orderTitle } from '../../shared/orderMath';
import { refuse } from '../../shared/refuse';
import { stayTakesMoney } from '../../shared/stayMoney';
import { samePerson } from './customerIds';
import { openLineCharging } from './orderLinks';
import { orderLines } from './orderLines';

/** More bills than this of a stay, or naming it, are not all looked at. */
const BILLS = 50;
type Bill = { order: Doc<'orders'>; lines: Doc<'orderLines'>[] };

/** The rows of a bill that are neither a stay nor a visit: breakfast, a pick-up, flowers. */
export const goodsOf = ({ lines }: Bill) => lines.filter((line) => !line.bookingId && !line.appointmentId && !line.addOnAppointmentId);

type Ctx = QueryCtx | MutationCtx;

/**
 * The one stay a bill's extras are for, so each counts once and on the right guest: Balance due, the check-out warning,
 * the stay's Extras list and the Money tab (billOwners) all ask here. In this order:
 * 1. the stay the bill was opened for;
 * 2. of the stays it is linked to, names or charges the villa of, the first one its payer is the guest of, or simply the first while nobody pays it;
 * 3. paid by somebody else: the villa it charges, as Take payment on that stay opens it. With no villa on it the extras are the payer's
 *    own debt and no stay's; once paid, the stay it names still had them.
 * A cancelled stay is passed over while another one is on the bill.
 */
export async function goodsStay(ctx: Ctx, { order, lines }: Bill, read: (id: Id<'bookings'>) => Promise<Doc<'bookings'> | null> = (id) => ctx.db.get(id)): Promise<Id<'bookings'> | undefined> {
	const villas = lines.flatMap((line) => line.bookingId ?? []);
	const all = [...new Set([order.bookingId, order.tripBookingId, ...villas].filter((id) => id !== undefined))];
	const opened = order.implicitSourceLink ? undefined : order.bookingId;
	if (all.length < 2 && (!order.customerId || opened || villas.length)) return all[0];
	const found = (await Promise.all(all.map(read))).filter((stay) => stay !== null), live = found.filter(stayTakesMoney);
	const stays = live.length ? live : found;
	if (!order.customerId || stays[0] && stays[0]._id === opened) return stays[0]?._id;
	for (const stay of stays) if (stay.customerId && await samePerson(ctx, order.customerId, stay.customerId)) return stay._id;
	return stays.find((stay) => villas.includes(stay._id))?._id ?? (order.status === 'paid' ? stays[0]?._id : undefined);
}

/** The bills whose extras are this stay's (goodsStay), looked for among those linked to it, naming it or charging its villa; a guest's own unpaid basket isn't one. */
export async function stayBills(ctx: Ctx, booking: Doc<'bookings'>, { paid = false } = {}) {
	// One read each for every status: Today asks this of every guest it lists.
	const [own, named, charges] = await Promise.all([
		ctx.db.query('orders').withIndex('by_bookingId_and_status', (q) => q.eq('bookingId', booking._id)).order('desc').take(BILLS + 1),
		ctx.db.query('orders').withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', booking._id)).order('desc').take(BILLS + 1),
		ctx.db.query('orderLines').withIndex('by_bookingId', (q) => q.eq('bookingId', booking._id)).order('desc').take(BILLS + 1),
	]);
	const orders = new Map([...own, ...named].map((order) => [order._id, order]));
	const charging = new Set(charges.map((line) => line.orderId));
	for (const order of await Promise.all([...charging].filter((id) => !orders.has(id)).map((id) => ctx.db.get(id)))) if (order) orders.set(order._id, order);
	const wanted = [...orders.values()].filter((order) => order.hasItems && (order.status === 'draft' ? !order.guestSource || charging.has(order._id) : paid && order.status === 'paid'));
	const stay = (id: Id<'bookings'>) => id === booking._id ? Promise.resolve(booking) : ctx.db.get(id);
	const bills = (await Promise.all(wanted.map(async (order): Promise<Bill[]> => {
		const bill = { order, lines: await orderLines(ctx, order._id) };
		return await goodsStay(ctx, bill, stay) === booking._id ? [bill] : [];
	}))).flat();
	/** The newest row charging its villa on an open bill, as openLineCharging finds it, from the read above. */
	const line = charges.find(({ orderId }) => orders.get(orderId)?.status === 'draft');
	return {
		bills,
		room: line ? { order: orders.get(line.orderId)!, line } : charges.length > BILLS ? await openLineCharging(ctx, { bookingId: booking._id }) : null,
		/** Its newest open bill, whoever's extras are on it: Take payment opens it when no bill charges the villa. */
		linked: own.find((order) => order.status === 'draft' && order.hasItems) ?? null,
		complete: [own, named, charges].every((rows) => rows.length <= BILLS),
	};
}

export type StayBills = Awaited<ReturnType<typeof stayBills>>;

/**
 * The unpaid extras of a stay: `taken` is the bill Take payment opens (the one charging the villa, else the
 * stay's own newest one), `apart` the others. A leaf for stayDue.
 */
export async function openStayExtras(ctx: Ctx, booking: Doc<'bookings'>, { bills, room, linked, complete }: StayBills) {
	const open = bills.filter(({ order }) => order.status === 'draft' && order.currency === booking.currency);
	// A visit of the stay on somebody else's bill links that bill to the stay; Take payment then starts another (openSourceOrder).
	const others = linked?.implicitSourceLink && linked.customerId && !(booking.customerId && await samePerson(ctx, linked.customerId, booking.customerId));
	const opens = room?.order._id ?? (others ? undefined : linked?._id);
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

/** The bills openStayExtras found. */
export type StayGoods = Pick<Awaited<ReturnType<typeof openStayExtras>>, 'taken' | 'apart'>;

/**
 * The extras of a stay as staff read them, unpaid first: `goods`, everything Balance due counts (stayDue), so the list
 * explains it, and the stay add-ons already paid. `words`: the note and flight, for whoever may see the guest.
 */
export async function stayExtraRows(ctx: QueryCtx, { taken, apart }: StayGoods, read: StayBills, words: boolean) {
	const open = [...taken ? goodsOf(taken).map((line) => ({ order: taken.order, line })) : [], ...apart.flatMap((bill) => goodsOf(bill).filter((line) => !line.fee).map((line) => ({ order: bill.order, line })))];
	const sold = read.bills.filter(({ order }) => order.status === 'paid').flatMap(({ order, lines }) => lines.filter((line) => line.kind === 'stay_addon').map((line) => ({ order, line })));
	return (await Promise.all([...open, ...sold].map(async ({ order, line }) => {
		const paid = order.status === 'paid', qty = await unitsKept(ctx, order, line);
		return qty ? [{
			lineId: line._id, orderId: order._id, order: orderTitle(order.orderNumber), name: line.name, qty, detail: line.detail, date: line.schedule?.date, time: line.schedule?.time,
			...(words ? { note: line.staffNote, flight: line.flight } : {}), amount: paid ? lineNet(line) : lineBalance(line), paid,
		}] : [];
	}))).flat();
}
