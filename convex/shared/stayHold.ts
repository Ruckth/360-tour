import type { Doc } from '../_generated/dataModel';
import { bookingHoldExpiresAt } from './siteSettings';

type Booking = Doc<'bookings'>;

/** Money received for a stay and not given back. Its nights are then kept until a person decides, never let go by a timer. */
export const holdsMoney = (booking: Pick<Booking, 'amountPaid' | 'amountRefunded'>) => (booking.amountPaid ?? 0) > (booking.amountRefunded ?? 0);

/** Staff wrote it down and gave it no time to pay by: it only stands in the calendar, and nothing lets it go by itself. */
export const onlyNoted = (booking: Pick<Booking, 'source' | 'rangeOffer' | 'unpaidHoldExpiresAt'>) =>
	booking.source === 'admin' && booking.rangeOffer === undefined && booking.unpaidHoldExpiresAt === undefined;

/** Whether a timer may let this stay go: it still waits for its first payment, booked online or held by staff until paid. */
export const holdLapses = (booking: Booking) => booking.status === 'pending' && booking.paymentStatus !== 'paid' && !holdsMoney(booking)
	&& !onlyNoted(booking) && !booking.activeTransferCheckId;

/** That timer has run out, whether or not anything swept the stay yet. */
export const holdLapsed = (booking: Booking, now: number) => holdLapses(booking) && bookingHoldExpiresAt(booking) <= now;

/** Until when an unpaid booking keeps its nights for the guest. Null when nothing frees them by itself. */
export const unpaidHoldUntil = (booking: Booking): number | null => holdLapses(booking) ? bookingHoldExpiresAt(booking) : null;

/** Whether a stay closes its own nights here. One staff entered and nobody confirmed or paid for only stands in the calendar. */
export const keepsNights = (booking: Booking) => booking.status === 'confirmed' || booking.status === 'completed'
	|| (booking.status === 'pending' && (!onlyNoted(booking) || holdsMoney(booking)));

/** The end of an unpaid stay's own hold, also while a guest's bank transfer keeps the stay for longer. */
export const ownHoldUntil = (booking: Booking) => unpaidHoldUntil({ ...booking, activeTransferCheckId: undefined });
