import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk } from '../../auth/model';
import { retryConfirmation } from '../private/confirmationDelivery';
import { confirmationRecipient } from '../validators';

export const resendBookingEmails = adminMutation({
	args: { bookingId: v.id('bookings'), recipient: v.optional(confirmationRecipient), expectedGeneration: v.optional(v.string()), expectedAttempt: v.optional(v.number()), providerChecked: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) throw new Error('Booking is unavailable.');
		const booking = await ctx.db.get(args.bookingId);
		if (!booking || booking.status !== 'confirmed') throw new Error('Only confirmed bookings can be emailed');
		await retryConfirmation(ctx, booking, ctx.admin.email, args);
	}
});
