import { resortTodayIso } from '../../shared/time';
import { appendBookingHistory } from '../private/money';
import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertBookingRevision, bookingRevision } from '../../shared/bookingMoney';
import { assertNotOnOpenOrder, markBookingPayersStale, markCustomerValueStale, schedulePointsSource } from '../../pos/model';
import { cancelStayRecord } from '../private/stayCorrections';
import { confirmStay, loadBooking, markBookingPaid, stayAttendanceEnabled } from '../private/stays';
import { refuse } from '../../shared/refuse';

export const updateBooking = adminMutation({
	args: {
		bookingId: v.id('bookings'),
		action: v.union(v.literal('confirm'), v.literal('cancel'), v.literal('markPaid')),
		expectedRevision: v.optional(v.number()),
		notifyGuest: v.optional(v.boolean()),
		reason: v.optional(v.string())
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision, false);

		if (args.action === 'cancel') {
			if (booking.rangeOffer && booking.amountPaid > booking.amountRefunded) refuse('refused', 'Review the saved cancellation policy and payment in the cancellation dialog.');
			await cancelStayRecord(ctx, booking, {
				actor: admin.email, reason: args.reason, notifyGuest: args.notifyGuest
			});
			return;
		}

		if (booking.status === 'cancelled') refuse('refused', 'This booking was cancelled.');

		if (args.action === 'markPaid') {
			// Paying it here while checkout is charging it on an open order would collect it twice.
			await assertNotOnOpenOrder(ctx, { bookingId: booking._id }, 'This stay');
			await markBookingPaid(ctx, booking._id, 'admin', { actor: admin.email, notifyGuest: args.notifyGuest });
			return;
		}

		await confirmStay(ctx, booking, admin.email, args.notifyGuest);
	}
});

/** Desk observations are recorded separately from availability, billing and guest access. */
export const recordStayStatus = adminMutation({
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		status: v.union(v.literal('checked_in'), v.literal('checked_out')),
		reason: v.optional(v.string())
	},
	handler: async (ctx, { bookingId, expectedRevision, status, reason }) => {
		if (!stayAttendanceEnabled()) refuse('refused', 'Stay attendance recording is disabled.');
		const booking = await loadBooking(ctx, bookingId);
		if (booking.status !== 'confirmed') refuse('refused', 'Only confirmed bookings can record a stay status.');
		const revision = bookingRevision(booking);
		const note = reason?.trim() || undefined;
		const actor = (await ctx.auth.getUserIdentity())!.tokenIdentifier;
		const replay = booking.stayStatusTransition;
		if (booking.stayStatus === status && revision === expectedRevision + 1
			&& replay?.revision === revision && replay.actor === actor && replay.reason === note) return;
		assertBookingRevision(booking, expectedRevision);
		if (booking.stayStatus === status) refuse('refused', 'This stay status is already recorded.');

		const now = Date.now();
		const today = resortTodayIso(now);
		const requiresReason = status === 'checked_in'
			? booking.stayStatus === 'checked_out' || today !== booking.checkIn
			: booking.stayStatus !== 'checked_in' || today !== booking.checkOut;
		if (requiresReason && !note) refuse('refused', 'Enter a reason for an early, late or out-of-order transition.');
		if (note && note.length > 500) refuse('refused', 'Use at most 500 characters for the reason.');
		await ctx.db.patch(bookingId, {
			stayStatus: status, revision: revision + 1,
			stayStatusTransition: { revision: revision + 1, actor, reason: note, at: now }
		});
		await appendBookingHistory(ctx, bookingId, {
			kind: 'stay_status_changed', actor: ctx.admin.email, reason: note, effectiveAt: now,
			before: { stayStatus: booking.stayStatus ?? null }, after: { stayStatus: status }
		});
		// Check-in and check-out change the guest's stay status, last stay and lifecycle.
		await markCustomerValueStale(ctx, [booking.customerId]);
		if (booking.customerId) await schedulePointsSource(ctx, `stay:${booking._id}`);
		// A started stay's money now counts toward the tier for the payers of its receipts too.
		await markBookingPayersStale(ctx, bookingId);
	}
});
