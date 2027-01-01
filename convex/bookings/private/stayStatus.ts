import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { markBookingPayersStale, markCustomerValueStale, schedulePointsSource } from '../../pos/model';
import { bookingRevision, assertBookingRevision } from '../../shared/bookingMoney';
import { refuse } from '../../shared/refuse';
import { lateArrivalDay, resortTodayIso } from '../../shared/time';
import { stayStatusReason } from '../../shared/stayStatus';
import { appendBookingHistory } from './money';
import { stayDue } from './stayDue';
import { loadBooking } from './stays';

/**
 * Records check-in (key handed over) or check-out, or takes one back that was tapped by mistake
 * (`not_checked_in`, always with a reason). The caller must have checked that the actor may record
 * it (today: an operations admin account). `actor.tokenIdentifier` recognises a repeated tap;
 * `actor.email` is written to the history. Observations only: availability, billing and access are unchanged.
 */
export async function recordStayStatusChange(ctx: MutationCtx, { bookingId, expectedRevision, status, reason }: {
	bookingId: Id<'bookings'>; expectedRevision: number; status: 'checked_in' | 'checked_out' | 'not_checked_in'; reason?: string;
}, actor: { tokenIdentifier: string; email: string }): Promise<void> {
	const booking = await loadBooking(ctx, bookingId);
	if (booking.status !== 'confirmed') refuse('refused', 'Only confirmed bookings can record a stay status.');
	const revision = bookingRevision(booking);
	const note = reason?.trim() || undefined;
	const replay = booking.stayStatusTransition;
	const stayStatus = status === 'not_checked_in' ? undefined : status;
	if (booking.stayStatus === stayStatus && revision === expectedRevision + 1
		&& replay?.revision === revision && replay.actor === actor.tokenIdentifier && replay.reason === note) return;
	assertBookingRevision(booking, expectedRevision);
	if (booking.stayStatus === stayStatus) refuse('refused', stayStatus ? 'This stay status is already recorded.' : 'This guest is not checked in.');

	const now = Date.now();
	const today = resortTodayIso(now);
	if (!note) {
		if (status === 'not_checked_in') refuse('refused', 'Enter a reason for taking the check-in back.');
		const leaving = status === 'checked_out' ? await stayDue(ctx, booking, { now }) : null;
		// A visit still booked is asked about, never charged: one that has started by now, and none later.
		const why = stayStatusReason(booking, status, { today, lateDay: lateArrivalDay(now) }, leaving ? leaving.due - leaving.booked : 0, leaving?.unmarked.some(visit => visit.start <= now), leaving?.complete === false);
		if (why === 'visit') refuse('visit_unmarked', 'A spa visit of this stay is still booked. Mark it done or no-show, or give a reason to check out anyway.');
		if (why === 'balance') refuse('balance_due', 'This guest still owes money. Take the payment, or give a reason to check out anyway.');
		if (why === 'uncounted') refuse('balance_due', 'This stay has more visits or open bills than can be counted, so it may still owe money. Look at its orders, or give a reason to check out anyway.');
		if (why) refuse('refused', 'This isn’t the booked date. Add a short reason.');
	}
	if (note && note.length > 500) refuse('refused', 'Use at most 500 characters for the reason.');
	await ctx.db.patch(bookingId, {
		stayStatus, revision: revision + 1,
		stayStatusTransition: { revision: revision + 1, actor: actor.tokenIdentifier, reason: note, at: now }
	});
	await appendBookingHistory(ctx, bookingId, {
		kind: 'stay_status_changed', actor: actor.email, reason: note, effectiveAt: now,
		before: { stayStatus: booking.stayStatus ?? null }, after: { stayStatus: stayStatus ?? null }
	});
	// Check-in and check-out change the guest's stay status, last stay and lifecycle.
	await markCustomerValueStale(ctx, [booking.customerId]);
	if (booking.customerId) await schedulePointsSource(ctx, `stay:${booking._id}`);
	// A started stay's money now counts toward the tier for the payers of its receipts too.
	await markBookingPayersStale(ctx, bookingId);
}
