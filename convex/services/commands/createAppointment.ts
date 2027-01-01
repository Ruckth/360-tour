import { v } from 'convex/values';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { createDeskAppointment } from '../private/appointmentCommands';
import { bookedFor, requirePeople, withContacts } from '../private/deskGuests';
import { deskAppointmentFields } from '../validators';

/**
 * One appointment, also in the past or for work already done. `customerId` and `pressure` as in bookTogether, and so is
 * the doctor's `rule` it answers. `found`: the guest was found, not typed, so what is empty comes from their stay or profile.
 */
export const createAppointment = adminMutation({
	args: { ...deskAppointmentFields, start: v.number(), chatSessionId: v.optional(v.id('conversations')), historicalReason: v.optional(v.string()), customerId: v.optional(v.id('customers')), pressure: v.optional(v.string()), found: v.optional(v.boolean()) },
	handler: async (ctx, { customerId, pressure, found, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = Boolean(args.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		await requirePeople(ctx, [{ customerId, pressure }]);
		const [person] = found ? await withContacts(ctx, [{ ...args, customerId }], { canAttachStay }) : [args];
		const created = await createDeskAppointment(ctx, person, { actor: ctx.admin.email, canAttachStay, past: 'record' });
		return { ...created, rule: await bookedFor(ctx, created.appointmentId, { customerId, pressure }) };
	}
});
