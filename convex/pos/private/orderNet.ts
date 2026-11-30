import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { roundMoney } from '../../shared/money';
import { projectTender } from '../../shared/tenderProjection';

/** Rows read per record type for one order's money; more marks the total partial. */
const NET_ROWS = 20;

/**
 * One paid order's money in, minus money out, by the marketing report's rule for orders
 * (marketing/reportRead.ts `order`, shared projectTender): voucher tenders and the stay share the
 * booking ledger owns are not counted in `amount`, and mirrored refund rows count once. `stay` is
 * that stay share net of its refunds (recorded POS stay payments), for crediting it to the payer.
 */
export async function orderNetPaid(ctx: QueryCtx, order: Doc<'orders'>) {
	let complete = true;
	// Any capped read that hits its cap (payments, stay payments or a refund record type) marks the net partial.
	const capped = async <T>(rows: Promise<T[]>) => {
		const read = await rows;
		if (read.length > NET_ROWS) complete = false;
		return read.slice(0, NET_ROWS);
	};
	const [tenders, stayRows, receiptRefunds, posRefunds] = await Promise.all([
		order.amendedTenders ? Promise.resolve([]) : capped(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
		capped(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1)),
	]);
	// An old order that kept its stay money (no stay payment row) also takes the refunds of that money.
	const stayRefunds = stayRows.length ? [] : (await capped(ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(NET_ROWS + 1))).filter(row => !row.paymentId);
	const { collected, refunded } = projectTender({
		payments: (order.amendedTenders ?? tenders).map(payment => ({ ...payment, date: 0 })),
		stayPayments: stayRows.filter(payment => payment.status === 'recorded' && payment.origin === 'pos').map(payment => ({ ...payment, date: 0 })),
		refunds: [...receiptRefunds, ...stayRefunds, ...posRefunds].map(refund => ({ ...refund, date: 0 })),
		recordedPayoutTotal: order.returnedTotal,
	});
	const stay = stayRows.filter(payment => payment.status === 'recorded' && payment.origin === 'pos').reduce((sum, payment) => sum + payment.amount - payment.refunded, 0);
	return { amount: roundMoney(collected - refunded), stay: roundMoney(stay), complete };
}
