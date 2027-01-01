import type { Doc } from '../_generated/dataModel';
import { bookingBalance, roundMoney } from './orderMath';
import { stayDepositDue } from './stayRange';

export type Booking = Doc<'bookings'>;

/** Money on the stay, net of refunds (see orderMath.bookingBalance). */
export function stayMoney(booking: Booking) {
	const { paid, owed, gross, refunded } = bookingBalance(booking);
	const cancelled = booking.status === 'cancelled';
	// A live stay only refunds what exceeds its price, so a refund never reopens a balance; to give
	// back more, correct the price or cancel first. A cancelled stay can refund everything kept.
	const refundable = booking.paymentStatus === 'refunded' ? 0 : cancelled ? paid : Math.max(0, roundMoney(-owed));
	return {
		total: booking.total,
		currency: booking.currency,
		gross,
		refunded,
		net: paid,
		owed: Math.max(0, owed),
		credit: Math.max(0, roundMoney(-owed)),
		refundable,
		refundContext: cancelled ? ('cancellation' as const) : ('credit' as const)
	};
}

/** Whether a stay can owe anything: not once it is cancelled, nor while its payment failed. */
export const stayTakesMoney = (booking: Booking) => booking.status !== 'cancelled' && booking.paymentStatus !== 'failed';

/** What a live stay with a fixed price holds and still owes, when it has some of both; null otherwise. */
export function partPaid(booking: Booking): { received: number; left: number } | null {
	const { net: received, owed: left } = stayMoney(booking);
	const live = booking.status !== 'cancelled' && booking.paymentStatus !== 'refunded' && booking.paymentStatus !== 'failed';
	return live && !booking.rangeOffer && received > 0 && left > 0 ? { received, left } : null;
}

/** What online checkout may collect now. Returned provider money is waived, never silently presented for collection again. */
export function checkoutBalance(booking: Booking) {
	if (booking.rangeOffer && !booking.rangeFinal) {
		return stayDepositDue(booking.rangeOffer, bookingBalance(booking).paid, booking.providerRefundWaived);
	}
	return Math.max(0, bookingBalance(booking).owed);
}
