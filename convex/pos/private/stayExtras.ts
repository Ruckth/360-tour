import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { lineBalance, lineNet, MAX_ORDER_REFUNDS, orderTitle } from '../../shared/orderMath';
import { refuse } from '../../shared/refuse';
import { samePerson } from './customerIds';
import { orderLines } from './orderLines';

/** More bills than this of a stay, or naming it, are not all looked at. */
const BILLS = 50;
type Bill = { order: Doc<'orders'>; lines: Doc<'orderLines'>[] };

/** The rows of a bill that are neither a stay nor a visit: breakfast, a pick-up, flowers. */
export const goodsOf = ({ lines }: Bill) => lines.filter((line) => !line.bookingId && !line.appointmentId && !line.addOnAppointmentId);

/** The one stay a bill's extras are for: its own, else the one it names, else the first villa it charges. Another stay it also charges owes none of them. */
const stayOfGoods = ({ order, lines }: Bill) => order.bookingId ?? order.tripBookingId ?? lines.find((line) => line.bookingId)?.bookingId;

/** The bills with something on them that are the stay's own or name it ("Link to a stay"); a guest's own unpaid basket isn't one. */
export async function stayBills(ctx: QueryCtx | MutationCtx, bookingId: Id<'bookings'>, { paid = false } = {}) {
	// One read each for every status: Today asks this of every guest it lists.
	const found = await Promise.all([
		ctx.db.query('orders').withIndex('by_bookingId_and_status', (q) => q.eq('bookingId', bookingId)).order('desc').take(BILLS + 1),
		ctx.db.query('orders').withIndex('by_tripBookingId_and_status', (q) => q.eq('tripBookingId', bookingId)).order('desc').take(BILLS + 1),
	]);
	const orders = new Map(found.flat().filter((order) => (order.bookingId ?? order.tripBookingId) === bookingId && order.hasItems && (order.status === 'draft' ? !order.guestSource : paid && order.status === 'paid')).map((order) => [order._id, order]));
	const bills = await Promise.all([...orders.values()].map(async (order): Promise<Bill> => ({ order, lines: await orderLines(ctx, order._id) })));
	return { bills, complete: found.every((rows) => rows.length <= BILLS) };
}

export type StayBills = Awaited<ReturnType<typeof stayBills>>;

/**
 * The unpaid extras of a stay, each on one stay only (stayOfGoods): `taken` is the bill Take payment opens (`room`, which charges the villa, else the
 * stay's own newest one), `apart` the others. A separate bill somebody else pays is theirs. A leaf for stayDue.
 */
export async function openStayExtras(ctx: QueryCtx | MutationCtx, booking: Doc<'bookings'>, room: Doc<'orders'> | null, { bills: all, complete }: StayBills) {
	const bills = all.filter(({ order }) => order.status === 'draft');
	const others = async ({ customerId }: Doc<'orders'>) => Boolean(customerId && !(booking.customerId && await samePerson(ctx, customerId, booking.customerId)));
	const own = bills.filter(({ order }) => order.bookingId === booking._id).sort((a, b) => b.order._creationTime - a.order._creationTime)[0];
	const opens = room?._id ?? (own && !(own.order.implicitSourceLink && await others(own.order)) ? own.order._id : null);
	if (room && !bills.some(({ order }) => order._id === room._id)) {
		const bill = { order: room, lines: await orderLines(ctx, room._id) };
		if (stayOfGoods(bill) === booking._id) bills.push(bill);
	}
	let taken: Bill | null = null;
	const apart: Bill[] = [];
	for (const bill of bills) {
		if (bill.order.currency !== booking.currency) continue;
		if (bill.order._id === opens) taken = bill;
		else if (bill.order.bookingId === booking._id && !bill.order.implicitSourceLink || !await others(bill.order)) apart.push(bill);
	}
	return { taken, apart, complete };
}

/** How many of a paid row the guest kept: less what came back, and what refunds of the row itself are worth. */
export async function unitsKept(ctx: QueryCtx | MutationCtx, order: Doc<'orders'>, line: Doc<'orderLines'>, read: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()) {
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
