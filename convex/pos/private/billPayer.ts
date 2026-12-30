import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { memberSharesMatch } from '../../shared/membership';
import { billOwners, partDue, theirRows, type Bill, type Mine, type Owners } from './billOwners';
import { linkedOpenOrder, type OrderSource } from './orderLinks';
import { appointmentLine, bookingLine, priceRows, visitAddOnLines } from './orderModel';
import { billsLinked, openBillOf } from './stayExtras';
import { readRoomRoute } from './stayPaymentRouting';

/**
 * Whose an open bill is, row by row, and what Checkout would ask for it once something is done to it.
 * The Money tab's "To pay" reads with this and its "Take payment" decides the payer with it, so the two
 * never differ. Nothing here writes.
 */

type Order = Doc<'orders'>;
type Line = Doc<'orderLines'>;
export { billOwners, ownerReader, readOpenBills, type Bill, type Mine, type Owners } from './billOwners';

/**
 * Whether Take payment on these customers' tab puts them on the bill: nobody pays it yet, no payment is
 * in progress, and every stay and visit on it, and its own link, is theirs. Goods don't matter.
 */
export function takesPayer(order: Order, owners: Awaited<ReturnType<typeof billOwners>>, mine: Mine) {
	if (order.status !== 'draft' || order.customerId || order.activeAttemptId || order.activeOnlineAttemptId) return false;
	const all = [...owners.links, ...owners.rows.values()];
	return all.length > 0 && all.every(owner => owner !== undefined && mine.has(owner));
}

/**
 * The bill as Take payment leaves it: a row attached first (`attached`, refreshed as attaching does),
 * then `payer` put on it when takesPayer allows, refreshed as linking them does.
 */
export async function quoteBill(ctx: QueryCtx, bill: Bill, mine: Mine, payer: Id<'customers'> | null, attached = false, reader?: Owners) {
	let quoted: Bill = attached ? await priceRows(ctx, bill.order, bill.lines) : bill;
	const owners = await billOwners(ctx, quoted.order, quoted.lines, reader);
	const takes = payer !== null && takesPayer(quoted.order, owners, mine);
	if (takes) {
		const order = { ...quoted.order, customerId: payer };
		const priced = await priceRows(ctx, order, quoted.lines);
		quoted = order.promotion?.invite || !memberSharesMatch(quoted.lines, priced.members) ? priced : { order, lines: quoted.lines };
	}
	const theirs = theirRows(quoted.lines, owners, mine);
	// Their own bill is all theirs to pay, whoever's rows it holds.
	const payee = quoted.order.customerId;
	return {
		...quoted, takes,
		/** Somebody else's rows are on a bill nobody pays yet. */
		shared: !takes && !quoted.order.customerId && theirs.length < quoted.lines.length,
		/** What is theirs to pay, after discounts and deposits: all of their own bill, else their rows, and the parts add up. */
		part: partDue(quoted.order, payee && mine.has(payee) ? quoted.lines : theirs),
		hasTheirs: theirs.length > 0,
	};
}

/** The rows Take payment would add for a stay or a visit with its add-ons, made by Checkout's own row makers. */
export async function pendingRows(ctx: QueryCtx, order: Order, source: OrderSource): Promise<Line[]> {
	const rows = 'bookingId' in source
		? await ctx.db.get(source.bookingId).then(async booking => booking ? [await bookingLine(ctx, booking)] : [])
		: await ctx.db.get(source.appointmentId).then(async visit => visit ? [await appointmentLine(ctx, visit), ...await visitAddOnLines(ctx, visit)] : []);
	const now = Date.now();
	return rows.map(row => ({ ...row, _id: 'pending' as Id<'orderLines'>, _creationTime: now, createdAt: now, orderId: order._id }));
}

/**
 * Where Take payment would put a stay or visit that no open bill charges yet (openSourceOrder, read
 * only): that bill, or a new one with the payer it starts with (a split stay's).
 */
export async function billTarget(ctx: QueryCtx, source: OrderSource, charging: (source: OrderSource) => Promise<Order | null>): Promise<{ order: Order | null; payer?: Id<'customers'> }> {
	const stayId = 'bookingId' in source ? source.bookingId : (await ctx.db.get(source.appointmentId))?.bookingId;
	const route = stayId ? await readRoomRoute(ctx, stayId) : null;
	if (route) {
		const [room, shop] = await Promise.all([ctx.db.get(route.roomOrderId), ctx.db.get(route.shopOrderId)]);
		const held = 'bookingId' in source ? room : shop;
		return held?.status === 'draft' ? { order: held } : { order: null, payer: room?.customerId };
	}
	if ('bookingId' in source) {
		const booking = await ctx.db.get(source.bookingId);
		return { order: booking && await openBillOf(ctx, booking, await billsLinked(ctx, booking._id, 'draft')) };
	}
	return { order: stayId ? await charging({ bookingId: stayId }) ?? await linkedOpenOrder(ctx, { bookingId: stayId }) : await linkedOpenOrder(ctx, source) };
}
