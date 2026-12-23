import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import { stayMoney } from '../../shared/stayMoney';
import { stayDepositDue } from '../../shared/stayRange';
import { checkoutBalance, isPayable } from './stays';
import { payableStayRangeOffer } from './stayRange';

/** The hold lapsed: still pending past its deadline, or already released by expiry maintenance. */
export function holdExpired(booking: Doc<'bookings'>, now: number) {
	if (booking.status === 'cancelled') return booking.cancelledBy === 'system:expiry';
	return booking.status === 'pending' && (booking.source !== 'admin' || booking.rangeOffer) && !booking.activeTransferCheckId && now >= bookingHoldExpiresAt(booking);
}

/** What online payment can do for this stay, mirroring `beginCheckout`'s own checks. */
export function guestPayState(booking: Doc<'bookings'>, now: number): 'payable' | 'settled' | 'expired' | 'closed' {
	if (holdExpired(booking, now)) return 'expired';
	if (isPayable(booking) || (booking.status === 'confirmed' && booking.rangeOffer?.previousVersion && !booking.rangeReview)) return 'payable';
	if (booking.status === 'confirmed' && booking.rangeOffer && !booking.rangeFinal && stayMoney(booking).net > 0) return 'settled';
	if (booking.status !== 'cancelled' && booking.paymentStatus === 'paid' && checkoutBalance(booking) <= 0) return 'settled';
	return 'closed';
}

/**
 * What the guest owes online now, the one amount the pay page shows and checkout charges. A ranged offer
 * the guest has not reviewed is priced from the villa's current ranged price, so a deposit changed
 * after booking is what they pay. The pay page and My trip both read it here.
 */
export async function guestPayment(ctx: QueryCtx, booking: Doc<'bookings'>, property: Doc<'properties'> | null, now: number) {
	const rangeOffer = await payableStayRangeOffer(ctx, booking, property);
	const payState = booking.rangeOffer && !rangeOffer ? 'closed' : guestPayState(booking, now);
	const amountDue = rangeOffer && !booking.rangeFinal && payState === 'payable'
		? stayDepositDue(rangeOffer, stayMoney(booking).net, booking.providerRefundWaived)
		: checkoutBalance(booking);
	return { rangeOffer, payState, amountDue };
}

/** What the guest still owes on a stay, as My trip and the concierge state it: a cancelled or lapsed stay owes nothing. */
export async function guestAmountOwed(ctx: QueryCtx, booking: Doc<'bookings'>, property: Doc<'properties'> | null, now: number) {
  if (booking.status === 'cancelled' || holdExpired(booking, now)) return 0;
  return booking.rangeFinal ? checkoutBalance(booking) : (await guestPayment(ctx, booking, property, now)).amountDue;
}
