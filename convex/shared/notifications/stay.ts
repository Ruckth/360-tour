import type { Doc } from '../../_generated/dataModel';
import { FREE_ARRIVAL_PICKUP_MIN_NIGHTS } from '../guestPolicy';
import { isStaffCancel } from '../staffPay/metrics';
import { checkoutBalance, stayMoney } from '../stayMoney';
import type { StayMessage } from './types';

type Stay = Doc<'bookings'>;

/** The date a timed message is about: a stay that moves gets a new one, one that is only made longer doesn't. */
export const stayDateOf = (message: StayMessage, stay: Pick<Stay, 'checkIn' | 'checkOut'>) => message === 'leave' || message === 'after' ? stay.checkOut : stay.checkIn;

/** What the guest can pay before they arrive; nothing while a ranged price isn't final. */
export const stayOwes = (stay: Stay) => stay.rangeOffer && !stay.rangeFinal ? 0 : checkoutBalance(stay);

/**
 * What a message says about the stay's money. While it is live: what we hold and what is left. Once cancelled:
 * what went back, and what we keep when the team cancelled it (a guest's or the system's cancel leaves that
 * open, and a ranged price is refunded later). Null when there is nothing to say or it isn't settled.
 */
export function guestMoney(stay: Stay): { paid: number; left: number } | { refunded: number; kept: number } | null {
	const { net, owed, refunded } = stayMoney(stay);
	if (stay.status === 'cancelled') {
		const kept = isStaffCancel(stay.cancelledBy) && !stay.rangeOffer ? net : 0;
		return refunded || kept ? { refunded, kept } : null;
	}
	if (stay.rangeOffer || stay.paymentStatus === 'refunded' || stay.paymentStatus === 'failed') return null;
	// An old record marked paid with no amount says nothing about what is left.
	if (stay.paymentStatus === 'paid' && !stay.amountPaid) return null;
	return net || owed ? { paid: net, left: owed } : null;
}

/** Free airport pick-up on arrival. Every stay in the app is a direct booking; other channels only block dates. */
export const hasFreePickup = (stay: Pick<Stay, 'nights'>) => stay.nights >= FREE_ARRIVAL_PICKUP_MIN_NIGHTS;

/**
 * Why a message about this stay must not go (any more), read from the stay as it is now: a fixed code, null
 * when it may go. `version`: the date or revision it was made for.
 */
export function stayRefusal(message: StayMessage, version: string, stay: Stay): string | null {
	if (stay.guestEmailsOff) return 'messages_off';
	if (message === 'receipt') return stay.status === 'pending' ? 'not_confirmed' : guestMoney(stay) ? null : 'nothing_to_say';
	if (message === 'cancelled') return stay.status === 'cancelled' ? null : 'reopened';
	if (stay.status === 'cancelled') return 'cancelled';
	if (message === 'changed') return null;
	if (stay.status === 'pending') return 'not_confirmed';
	if (message === 'confirmed') return null;
	if (stay.status !== 'confirmed') return 'over';
	if (version !== stayDateOf(message, stay)) return 'moved';
	if (message === 'pay' && stayOwes(stay) <= 0) return 'nothing_to_say';
	// The thank-you is only for a guest somebody checked in.
	if (message === 'after' && !stay.stayStatus) return 'never_came';
	if (stay.stayStatus === 'checked_out' && message !== 'after') return 'already_left';
	return stay.stayStatus === 'checked_in' && message !== 'leave' && message !== 'after' ? 'already_here' : null;
}
