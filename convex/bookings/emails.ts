import { v } from 'convex/values';
import { internalMutation } from '../auth/model';
import { queueLifecycleGuestEmail } from './private/deliveryJobs';

// Lifecycle emails go through the guest email outbox (private/deliveryJobs.ts), in the stay's language.
const args = { bookingId: v.id('bookings') };

export const sendCancellation = internalMutation({
	args,
	returns: v.boolean(),
	handler: async (ctx, { bookingId }) => await queueLifecycleGuestEmail(ctx, bookingId, 'cancellation'),
});

export const sendPreArrival = internalMutation({
	args,
	returns: v.boolean(),
	handler: async (ctx, { bookingId }) => await queueLifecycleGuestEmail(ctx, bookingId, 'preArrival'),
});

export const sendBookingUpdated = internalMutation({
	args,
	returns: v.boolean(),
	handler: async (ctx, { bookingId }) => await queueLifecycleGuestEmail(ctx, bookingId, 'updated'),
});

export const sendReviewRequest = internalMutation({
	args,
	returns: v.boolean(),
	handler: async (ctx, { bookingId }) => await queueLifecycleGuestEmail(ctx, bookingId, 'review'),
});
