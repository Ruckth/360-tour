import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { hasWhatsappYes, saidYes, tookYesAway, whatsappReady, whatsappYes } from '../../notifications/model';
import { refuse } from '../../shared/refuse';
import { writeBooking } from '../private/money';
import { loadBooking } from '../private/stays';

/** Staff record that the guest said yes to booking updates on WhatsApp, or take that yes away. */
export const setWhatsappUpdates = adminMutation({
	right: 'bookings',
	args: { bookingId: v.id('bookings'), on: v.boolean() },
	returns: v.null(),
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		const booking = await loadBooking(ctx, args.bookingId);
		if (args.on ? await hasWhatsappYes(ctx, booking) : !booking.whatsappUpdates) return null;
		if (args.on && !await whatsappReady(ctx)) refuse('refused', 'WhatsApp updates are not set up yet.');
		await writeBooking(ctx, booking, args.on ? saidYes(whatsappYes(ctx.admin.email)) : tookYesAway(ctx.admin.email), { actor: ctx.admin.email, kind: 'edited' });
		return null;
	}
});
