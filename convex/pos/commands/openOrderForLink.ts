import { ConvexError, v } from 'convex/values';
import { requireCustomerFeature, staffMutation } from '../../auth/model';
import { oneSource } from '../private/orderModel';
import { putPayer } from '../private/putPayer';
import { openSourceOrder } from '../private/sourceModel';

/** URL source IDs are untrusted; normalize them before opening the source order. */
export const openOrderForLink = staffMutation({
  capability: 'checkout',
	/** `customerId`: opened from that customer's Money tab, which also opens a bill by its `orderId`. */
	args: { bookingId: v.optional(v.string()), appointmentId: v.optional(v.string()), orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')) },
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		// The Money tab's two arguments belong to the visit page: refused before anything is opened while it is off.
		if (args.orderId || args.customerId) requireCustomerFeature('visit');
		if (args.orderId) {
			if (args.bookingId || args.appointmentId || !args.customerId) throw new ConvexError('Choose one booking or appointment');
			await putPayer(ctx, args.orderId, args.customerId, admin);
			return { orderId: args.orderId };
		}
		if (Boolean(args.bookingId) === Boolean(args.appointmentId)) throw new ConvexError('Choose one booking or appointment');
		const bookingId = args.bookingId ? ctx.db.normalizeId('bookings', args.bookingId) : null;
		const appointmentId = args.appointmentId ? ctx.db.normalizeId('appointments', args.appointmentId) : null;
		if (args.bookingId && !bookingId) throw new ConvexError('Booking not found. Start a new order or choose one from Orders.');
		if (args.appointmentId && !appointmentId) throw new ConvexError('Appointment not found. Start a new order or choose one from Orders.');
		const source = oneSource({ bookingId: bookingId ?? undefined, appointmentId: appointmentId ?? undefined });
		const opened = await openSourceOrder(ctx, source, admin);
		if (args.customerId) await putPayer(ctx, opened.orderId, args.customerId, admin);
		return opened;
	}
});
