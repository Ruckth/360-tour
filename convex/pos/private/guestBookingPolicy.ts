import type { Doc } from '../../_generated/dataModel';
import { stayTerms } from '../../shared/guestPolicy';
import { checkoutExpiresAt } from '../../shared/siteSettings';
import { stayMoney } from '../../shared/stayMoney';

/**
 * What a signed-in guest may do with one of their own bookings from the guest account. The rules are
 * the ones the resort already applies to guest-initiated cancellation (the chat cancel tools in
 * bookings/bookings.ts and services/serviceBookings.ts), never wider: a guest cancels only what no
 * money, benefit or resort bill is attached to. Recorded cancellation policies are free text with no
 * machine-readable refund window, and there is no guest-safe move/re-price operation, so every refund,
 * paid cancellation and date or time change is a request the resort handles.
 */

export type Mode = 'self' | 'request' | 'unavailable' | 'wait';

/** Why self-service cancel is not offered (null when it is). */
export type Blocker =
	| 'cancelled'        // already cancelled
	| 'finished'         // completed, no-show, checked out
	| 'started'          // in house / arrived / start time passed
	| 'money'            // money was collected (deposit, payment) → refund handled by the resort
	| 'confirmed'        // a confirmed stay (the resort holds the villa for the guest)
	| 'benefit'          // a package session or other benefit covers it
	| 'resort_bill'      // it is on an open resort bill (desk collection)
	| 'linked_services'  // a stay with booked services attached
	| 'payment_open';    // an online payment is in progress: wait for it to finish or expire

export type Eligibility = { cancel: Mode; change: Mode; blocker: Blocker | null };

const UNAVAILABLE = (blocker: Blocker): Eligibility => ({ cancel: 'unavailable', change: 'unavailable', blocker });

/** Facts read in the transaction that the pure rule needs besides the row itself. */
export type StayFacts = { today: string; now: number; activeServices: number; onResortBill: boolean };

export function stayEligibility(stay: Doc<'bookings'>, facts: StayFacts): Eligibility {
	if (stay.status === 'cancelled') return UNAVAILABLE('cancelled');
	if (stay.stayStatus === 'checked_out' || stay.checkOut < facts.today) return UNAVAILABLE('finished');
	if (stay.stayStatus === 'checked_in' || stay.checkIn <= facts.today) {
		// In house: the guest can still ask (leave early, extend); never cancel themselves.
		return { cancel: 'unavailable', change: 'request', blocker: 'started' };
	}
	const request = (blocker: Blocker): Eligibility => ({ cancel: 'request', change: 'request', blocker });
	if (checkoutExpiresAt(stay) > facts.now || stay.activeTransferCheckId) return { cancel: 'wait', change: 'request', blocker: 'payment_open' };
	const money = stayMoney(stay);
	if (money.gross > 0 || money.net > 0 || stay.paymentStatus !== 'pending') return request('money');
	if (stay.status !== 'pending') return request('confirmed');
	if (facts.onResortBill || stay.deskCollectionOrderId) return request('resort_bill');
	if (facts.activeServices > 0) return request('linked_services');
	return { cancel: 'self', change: 'request', blocker: null };
}

export type ServiceFacts = { now: number; onResortBill: boolean };

export function serviceEligibility(appointment: Doc<'appointments'>, facts: ServiceFacts): Eligibility {
	if (appointment.status === 'cancelled') return UNAVAILABLE('cancelled');
	if (appointment.status === 'completed' || appointment.status === 'no_show') return UNAVAILABLE('finished');
	if (appointment.status !== 'booked' || appointment.start <= facts.now) return UNAVAILABLE('started');
	const request = (blocker: Blocker): Eligibility => ({ cancel: 'request', change: 'request', blocker });
	const checkout = Math.max(appointment.stripeCheckoutExpiresAt ?? 0, appointment.checkoutRequest?.expiresAt ?? 0);
	if (checkout > facts.now) return { cancel: 'wait', change: 'request', blocker: 'payment_open' };
	if (appointment.paymentStatus !== 'unpaid' || appointment.amountPaid > 0 || appointment.amountRefunded > 0 || appointment.depositPaidAt !== undefined) return request('money');
	if (appointment.coverage || appointment.pendingReturn) return request('benefit');
	if (facts.onResortBill) return request('resort_bill');
	return { cancel: 'self', change: 'request', blocker: null };
}

/**
 * The cancellation policy saved on this stay, in the order the pay page, chat and staff use (`stayTerms`):
 * '' when the saved policy was blank (none was set), null when none was saved (stays from before snapshots).
 */
export function stayPolicy(stay: Doc<'bookings'>) {
	const terms = stayTerms(stay);
	return terms.saved ? terms.cancellationText ?? '' : null;
}
export function servicePolicy(appointment: Doc<'appointments'>) {
	return appointment.rangeOffer?.cancellationPolicy ?? null;
}
