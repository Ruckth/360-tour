import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { assertNotOnOpenOrder, onlyToday, requireMoveWithinReach } from '../../pos/model';
import { cancelStayRecord } from '../private/stayCorrections';
import { confirmStay, loadBooking, markBookingPaid } from '../private/stays';
import { recordStayStatusChange, undoStayStatus as takeBackStayStatus } from '../private/stayStatus';
import { refuse } from '../../shared/refuse';
import { writeBooking } from '../private/money';
import { didNotArrive } from '../../shared/stayCancel';
import { holdsMoney } from '../../shared/stayHold';
import { lateArrivalDay, resortTodayIso } from '../../shared/time';

export const updateBooking = adminMutation({
	right: 'bookings',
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
			if (booking.rangeOffer && holdsMoney(booking)) refuse('refused', 'Review the saved cancellation policy and payment in the cancellation dialog.');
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

		// Without a payment, confirming is what makes an online stay count as its customer being here.
		await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, { status: 'confirmed' });
		await confirmStay(ctx, booking, admin.email, args.notifyGuest);
	}
});

/** Desk observations are recorded separately from availability, billing and guest access. */
export const recordStayStatus = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		/** `not_checked_in`: a check-in or check-out tapped by mistake is taken back. */
		status: v.union(v.literal('checked_in'), v.literal('checked_out'), v.literal('not_checked_in')),
		reason: v.optional(v.string())
	},
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		if (onlyToday(ctx.operationsAccess)) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadBooking(ctx, args.bookingId), { stayStatus: args.status === 'not_checked_in' ? undefined : args.status });
		const { tokenIdentifier } = (await ctx.auth.getUserIdentity())!;
		await recordStayStatusChange(ctx, args, { tokenIdentifier, email: ctx.admin.email });
	}
});

/** The short Undo of a check-in or check-out, by whoever tapped it. */
export const undoStayStatus = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), expectedRevision: v.number() },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const booking = await loadBooking(ctx, args.bookingId), from = booking.stayStatusTransition?.from;
		if (onlyToday(ctx.operationsAccess)) await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, { stayStatus: from === 'none' ? undefined : from });
		const { tokenIdentifier } = (await ctx.auth.getUserIdentity())!;
		await takeBackStayStatus(ctx, args, { tokenIdentifier, email: ctx.admin.email });
		return null;
	}
});

/** A guest who should have arrived already is on the way: Today asks about them again the next morning. */
export const stillComing = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), expectedRevision: v.number() },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		await requireMoveWithinReach(ctx, ctx.operationsAccess, booking, {});
		const day = lateArrivalDay();
		if (!didNotArrive(booking, day)) refuse('refused', 'Only for a guest who should have arrived on an earlier day and is not checked in.');
		if (booking.checkOut < resortTodayIso()) refuse('refused', 'This stay is already over, so the guest can’t still be coming.');
		await writeBooking(ctx, booking, { stillComingOn: day }, { actor: ctx.admin.email, kind: 'still_coming' });
	}
});
