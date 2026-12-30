import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk } from '../../auth/model';
import { retryConfirmation } from '../private/confirmationDelivery';
import { confirmationRecipient } from '../validators';
import { refuse } from '../../shared/refuse';

export const resendBookingEmails = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), recipient: v.optional(confirmationRecipient), expectedGeneration: v.optional(v.string()), expectedAttempt: v.optional(v.number()), providerChecked: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) refuse('refused', 'Booking is unavailable.');
		const booking = await ctx.db.get(args.bookingId);
		if (!booking || booking.status !== 'confirmed') refuse('refused', 'Only confirmed bookings can be emailed');
		await retryConfirmation(ctx, booking, ctx.admin.email, args);
	}
});
