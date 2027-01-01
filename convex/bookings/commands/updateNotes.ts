import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { cleanNotes, loadBooking } from '../private/stays';
import { reachReader } from '../../pos/model';
import { refuse } from '../../shared/refuse';

export const updateNotes = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), notes: v.string(), expectedRevision: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision, false);
		// Notes someone can't see are not theirs to replace.
		if (!await reachReader(ctx, ctx.operationsAccess).guestContact(booking)) refuse('not_authorized', 'You can\'t see the notes of this stay, so you can\'t change them.');
		const adminNotes = cleanNotes(args.notes);
		if (adminNotes === booking.adminNotes) return;
		await writeBooking(ctx, booking, { adminNotes }, { actor: admin.email, kind: 'notes' });
	}
});
