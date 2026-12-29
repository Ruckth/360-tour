import type { Doc } from '../_generated/dataModel';

type Visit = Pick<Doc<'appointments'>, 'status' | 'paymentStatus' | 'start' | 'coverage'>;
type Day = { start: number; end: number };

const unpaid = (visit: Visit) => visit.paymentStatus === 'unpaid' && !visit.coverage && visit.status !== 'cancelled' && visit.status !== 'no_show';

/**
 * Whether an unpaid visit is a debt on this resort day: the one rule for every "due" and for what a stay's bill
 * takes. One the guest came for is. One still "booked" is only on its own day: before it nobody came yet, after
 * it nobody knows whether they did. `leftAt`: when the guest of its stay checked out; a visit later than that isn't.
 */
export function visitOwed(visit: Visit, day: Day, leftAt = Number.POSITIVE_INFINITY) {
	return unpaid(visit) && (visit.status !== 'booked' || visit.start >= day.start && visit.start < day.end && visit.start <= leftAt);
}

/** An unpaid visit nobody marked, up to `until`: check-out asks whether it was done or a no-show. */
export const visitUnmarked = (visit: Visit, until: number) => unpaid(visit) && visit.status === 'booked' && visit.start < until;

/** When a stay's guest checked out, for visitOwed. */
export const stayLeftAt = (stay: Pick<Doc<'bookings'>, 'stayStatus' | 'stayStatusTransition'> | null) =>
	stay?.stayStatus === 'checked_out' ? stay.stayStatusTransition?.at : undefined;
