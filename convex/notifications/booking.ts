import { v } from 'convex/values';
import { adminQuery, canAccessResortDesk, publicQuery } from '../auth/model';
import { stoppedSince, whatsappReady } from './model';

/** Whether the booking forms and staff sheets offer booking updates on WhatsApp. */
export const whatsappUpdatesReady = publicQuery({
	reason: 'Anonymous booking forms show the WhatsApp tick box only when it can be honoured; answers yes or no.',
	args: {},
	returns: v.boolean(),
	handler: async (ctx) => await whatsappReady(ctx),
});

/** When this guest stopped WhatsApp updates, if that was after the yes on this stay or appointment. */
export const whatsappStoppedAt = adminQuery({
	args: { record: v.union(v.object({ bookingId: v.id('bookings') }), v.object({ appointmentId: v.id('appointments') })) },
	returns: v.union(v.null(), v.number()),
	handler: async (ctx, { record }) => {
		if (!await canAccessResortDesk(ctx, 'bookings')) return null;
		const found = 'bookingId' in record ? await ctx.db.get(record.bookingId) : await ctx.db.get(record.appointmentId);
		return found && await stoppedSince(ctx, found.guestPhone, found.whatsappUpdates);
	},
});
