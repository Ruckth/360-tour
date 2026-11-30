import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget } from '../../lib/readBudget';
import { roundMoney } from '../../shared/money';
import { lineNet } from '../../shared/orderMath';
import { projectTender } from '../../shared/tenderProjection';
import { MAX_LINES } from './orderLines';
import { stayStarted } from '../../shared/customerValue';
import { resortTodayIso } from '../../shared/time';

/** Rows read per record type for one order's money; more marks the total partial. */
const NET_ROWS = 20;
/** Room lines: a villa sold from the catalog, and a stay charged to its booking. */
const ROOM_KINDS = ['room', 'booking'] as const;

/** The records one receipt's money is read from, each capped; `complete` is false when a cap was hit. Reads count against the read budget. */
async function receiptRows(ctx: QueryCtx, order: Doc<'orders'>, withRooms: boolean) {
	let complete = true;
	const budget = readBudget(ctx);
	const capped = async <T>(rows: Promise<T[]>, cap = NET_ROWS) => {
		const read = await rows;
		budget.range();
		for (const row of read) budget.document(row);
		if (read.length > cap) complete = false;
		return read.slice(0, cap);
	};
	const [tenders, stayRows, receiptRefunds, posRefunds, ...roomRanges] = await Promise.all([
		order.amendedTenders ? Promise.resolve([]) : capped(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		// Room lines only, each kind its own range: an order holds at most MAX_LINES rows, so nothing is cut off.
		...(withRooms ? ROOM_KINDS : []).map(kind => capped(ctx.db.query('orderLines').withIndex('by_orderId_and_kind', q => q.eq('orderId', order._id).eq('kind', kind)).take(MAX_LINES), MAX_LINES)),
	]);
	// An old order that kept its stay money (no stay payment row) also takes the refunds of that money.
	const stayRefunds = stayRows.length ? [] : (await capped(ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1))).filter(row => !row.paymentId);
	const payments = (order.amendedTenders ?? tenders).map(payment => ({ ...payment, date: 0 }));
	const stays = stayRows.filter(payment => payment.status === 'recorded' && payment.origin === 'pos');
	return { complete, payments, stays, receiptRefunds, posRefunds, stayRefunds, roomLines: roomRanges.flat() };
}

/**
 * One paid order's money in, minus money out, by the marketing report's rule for orders
 * (marketing/reportRead.ts `order`, shared projectTender): voucher tenders and the stay share the
 * booking ledger owns are not counted, and mirrored refund rows count once. The Money card's figure.
 */
export async function orderNetPaid(ctx: QueryCtx, order: Doc<'orders'>) {
	const rows = await receiptRows(ctx, order, false);
	const { collected, refunded } = projectTender({
		payments: rows.payments,
		stayPayments: rows.stays.map(payment => ({ ...payment, date: 0 })),
		refunds: [...rows.receiptRefunds, ...rows.stayRefunds, ...rows.posRefunds].map(refund => ({ ...refund, date: 0 })),
		recordedPayoutTotal: order.returnedTotal,
	});
	return { amount: roundMoney(collected - refunded), complete: rows.complete };
}

/**
 * `cancelled`: a stay share for a cancelled booking (its tier basis is its net). `startsOn`: a stay
 * share for a stay that hasn't started, with its check-in (it adds nothing to the tier basis until then).
 */
export type Bucket = { gross: number; net: number; cancelled?: boolean; startsOn?: string };

/**
 * A receipt's money, classified once at line level (the same rules as orderNetPaid, split up):
 * - `stays`: each booking's linked stay payments (recorded POS stay payment rows), net of their refunds;
 * - `unlinkedRoom`: room lines' money no stay payment covers (a villa sold from the catalog and not
 *   yet linked, or a stay paid before payments were itemised), net of refunds on room lines;
 * - `nonRoom`: everything else (services, extras, products), net of its refunds and return payouts.
 * A voucher tender comes off non-room money first. `complete` is false when a read cap hid records,
 * so a refund may be missing.
 */
export async function classifyReceipt(ctx: QueryCtx, order: Doc<'orders'>) {
	const rows = await receiptRows(ctx, order, true);
	const collected = rows.payments.reduce((sum, payment) => sum + (payment.method === 'voucher' ? 0 : payment.amount), 0);
	const stays = new Map<Id<'bookings'>, Bucket>();
	for (const payment of rows.stays) {
		const stay = stays.get(payment.bookingId) ?? { gross: 0, net: 0 };
		stays.set(payment.bookingId, { gross: stay.gross + payment.amount, net: stay.net + payment.amount - payment.refunded });
	}
	// Which stays were cancelled, or haven't started (one read each, charged to the budget).
	const budget = readBudget(ctx);
	const today = resortTodayIso();
	for (const [bookingId, stay] of stays) {
		const booking = await ctx.db.get(bookingId);
		budget.range();
		if (booking) budget.document(booking);
		if (booking?.status === 'cancelled') stays.set(bookingId, { ...stay, cancelled: true });
		else if (booking && !stayStarted(booking, today)) stays.set(bookingId, { ...stay, startsOn: booking.checkIn });
	}
	const stayGross = rows.stays.reduce((sum, payment) => sum + payment.amount, 0);
	const roomLines = new Set(rows.roomLines.map(line => line._id));
	// What each room line collected: its paid share, else its price less the deposit paid before (as the booking ledger's receipt charge).
	const roomMoney = rows.roomLines.reduce((sum, line) => sum + (line.saleSnapshot?.paidShare ?? roundMoney(lineNet(line) - (line.deposit ?? 0))), 0);
	const rest = Math.max(0, collected - stayGross);
	const unlinkedGross = Math.min(rest, Math.max(0, roomMoney - stayGross));
	// Money out, as projectTender counts it: not voucher refunds, nor a commerce return's owner mirrors (its payouts count).
	const external = <T extends { method: string; returnId?: unknown; amount: number }>(refunds: readonly T[], room: (refund: T) => boolean) =>
		refunds.reduce((sum, refund) => sum + (refund.method !== 'voucher' && refund.returnId === undefined && room(refund) ? refund.amount : 0), 0);
	const roomRefunds = external(rows.posRefunds, refund => roomLines.has(refund.lineId)) + external(rows.stayRefunds, () => true);
	const otherRefunds = external(rows.posRefunds, refund => !roomLines.has(refund.lineId)) + external(rows.receiptRefunds, () => true) + (order.returnedTotal ?? 0);
	return {
		complete: rows.complete, stays,
		unlinkedRoom: { gross: unlinkedGross, net: roundMoney(unlinkedGross - roomRefunds) },
		nonRoom: { gross: rest - unlinkedGross, net: roundMoney(rest - unlinkedGross - otherRefunds) },
	};
}
export type ClassifiedReceipt = Awaited<ReturnType<typeof classifyReceipt>>;
