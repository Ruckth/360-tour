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

/**
 * The stay's spa still to be charged: booked or done, not yet paid, in the stay's currency. The booking
 * page's "Balance due" is stayMoney().owed plus `total` (the same appointments checkout attaches).
 */
export function unpaidStaySpa<T extends Pick<Doc<'appointments'>, 'status' | 'paymentStatus' | 'currency' | 'price'>>(appointments: readonly T[], currency: string) {
	const unpaid = appointments.filter(a => a.paymentStatus === 'unpaid' && a.status !== 'cancelled' && a.status !== 'no_show' && a.currency === currency);
	return { unpaid, total: roundMoney(unpaid.reduce((sum, a) => sum + a.price, 0)) };
}

/** What online checkout may collect now. Returned provider money is waived, never silently presented for collection again. */
export function checkoutBalance(booking: Booking) {
	if (booking.rangeOffer && !booking.rangeFinal) {
		return stayDepositDue(booking.rangeOffer, bookingBalance(booking).paid, booking.providerRefundWaived);
	}
	return Math.max(0, bookingBalance(booking).owed);
}
