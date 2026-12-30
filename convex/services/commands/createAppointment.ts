import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { createDeskAppointment } from '../private/appointmentCommands';
import { deskAppointmentFields } from '../validators';

export const createAppointment = adminMutation({
	args: { ...deskAppointmentFields, start: v.number(), chatSessionId: v.optional(v.id('conversations')), historicalReason: v.optional(v.string()) },
	handler: async (ctx, args) => {
		requireListed(ctx.operationsAccess, 'book');
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = Boolean(args.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		return await createDeskAppointment(ctx, args, { actor: ctx.admin.email, canAttachStay, past: 'record' });
	}
});
