import { v } from 'convex/values';
import { adminMutation, alsoNeeds } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { deleteBlocker, deleteBookingRecord, loadBooking, recordsBlocker } from '../private/stays';
import { refuse } from '../../shared/refuse';

/** Removes a test or mistaken booking. Anything that involved money must be cancelled instead. */
export const deleteBooking = adminMutation({
	args: { bookingId: v.id('bookings'), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		alsoNeeds(ctx.operationsAccess, 'bookings');
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision, false);
		const blocker = deleteBlocker(booking, Date.now());
		if (blocker) refuse('refused', blocker);
		const recordsBlock = await recordsBlocker(ctx, booking);
		if (recordsBlock) refuse('refused', recordsBlock);
		await deleteBookingRecord(ctx, booking, admin.email);
	}
});
