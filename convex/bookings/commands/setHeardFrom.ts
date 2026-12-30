import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { hasTrackedLink, heardFromValidator } from '../../shared/heardFrom';
import { refuse } from '../../shared/refuse';
import { appendBookingHistory } from '../private/money';
import { loadBooking } from '../private/stays';

/**
 * Sets, changes or clears (null) what the guest told staff about how they heard of us, with one
 * booking history row. Same rights as the booking's notes. A stay credited to a tracked link keeps
 * that link as its source, so it takes no answer.
 *
 * Marketing metadata only: it leaves the booking's revision alone, so a note or edit already open
 * on another form still saves.
 */
export const setHeardFrom = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), heardFrom: v.union(heardFromValidator, v.null()) },
	returns: v.null(),
	handler: async (ctx, { bookingId, heardFrom }) => {
		const booking = await loadBooking(ctx, bookingId);
		if (hasTrackedLink(booking)) refuse('refused', 'This booking came from a tracked link, so that link stays its source.');
		const before = booking.heardFrom ?? null;
		if (before === heardFrom) return null;
		await ctx.db.patch(bookingId, { heardFrom: heardFrom ?? undefined });
		await appendBookingHistory(ctx, bookingId, { actor: ctx.admin.email, kind: 'heard_from', before: { heardFrom: before }, after: { heardFrom } });
		return null;
	}
});
