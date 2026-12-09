import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk } from '../../auth/model';
import { assertCustomerCanLink } from '../../pos/model';
import { assertFresh, cleanReason, recordAppointmentChange } from '../private/appointmentChanges';
import { loadAppointment } from '../private/administration';
import { refuse } from '../../shared/refuse';

const ORDER_LINE_LIMIT = 50;

/** Staff confirm the actual attendee of one visit, including old and desk bookings. */
export const setAppointmentAttendee = adminMutation({
	args: {
		appointmentId: v.id('appointments'),
		expectedRevision: v.number(),
		customerId: v.union(v.id('customers'), v.null()),
		reason: v.string(),
	},
	returns: v.null(),
	handler: async (ctx, args) => {
		if (!ctx.operationsAccess.capabilities.checkout || !await canAccessResortDesk(ctx, 'bookings')) refuse('not_authorized', 'Not authorized');
		const appointment = await loadAppointment(ctx, args.appointmentId);
		assertFresh(appointment, args.expectedRevision);
		const attendeeId = args.customerId ?? undefined;
		if (appointment.attendeeId === attendeeId) return null;
		const reason = cleanReason(args.reason);
		if (!reason) refuse('refused', 'Record how you verified the attendee or why the link should be removed.');
		const lines = await ctx.db.query('orderLines')
			.withIndex('by_appointmentId', q => q.eq('appointmentId', appointment._id))
			.take(ORDER_LINE_LIMIT + 1);
		if (lines.length > ORDER_LINE_LIMIT) refuse('refused', 'This appointment has too much order history to safely change the attendee.');
		if (appointment.coverage || appointment.restoredCoverageAt !== undefined || lines.some(line => line.coverage) ||
			await ctx.db.query('sessionUses').withIndex('by_activeAppointmentId', q => q.eq('activeAppointmentId', appointment._id)).first()) {
			refuse('refused', 'Review this appointment’s package session in Checkout before changing the attendee.');
		}
		if (attendeeId) assertCustomerCanLink(await ctx.db.get(attendeeId));
		await recordAppointmentChange(ctx, appointment, { attendeeId }, { actor: ctx.admin.email, kind: 'details', reason });
		return null;
	},
});
