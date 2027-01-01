import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { adminMutation, canAccessResortDesk, requireListed } from '../../auth/model';
import { agreedChat } from '../private/agreedChat';
import { createDeskAppointment } from '../private/appointmentCommands';
import { bookedFor, requirePeople, withContacts } from '../private/deskGuests';
import { loadAppointment } from '../private/administration';
import { keepSave, savedBefore } from '../private/together';
import { endWaiting } from '../private/waiting';
import { deskAppointmentFields } from '../validators';

type Created = Awaited<ReturnType<typeof createDeskAppointment>>;
/** The first answer once more, after it was lost on the way. */
async function answeredAgain(ctx: MutationCtx, id: Id<'appointments'>): Promise<Created> {
	const { _id, staffId, confirmationCode, accessToken, rangeOffer, holdExpiresAt } = await loadAppointment(ctx, id);
	return { appointmentId: _id, staffId, confirmationCode, accessToken: accessToken as Created['accessToken'], ...(rangeOffer ? { rangeOffer } : {}), ...(holdExpiresAt !== undefined ? { holdExpiresAt } : {}) };
}

/**
 * One appointment, also in the past or for work already done. `customerId` and `pressure` as in bookTogether, and so is
 * the doctor's `rule` it answers. `found`: the guest was found, not typed, so what is empty comes from their stay or profile.
 * `undoKey`: made once per save, as in bookTogether: asked again with it nothing is booked twice, and undoTogether takes it back. `waitingId`: they come off the waiting list with it.
 */
export const createAppointment = adminMutation({
	args: { ...deskAppointmentFields, start: v.number(), chatSessionId: v.optional(v.id('conversations')), historicalReason: v.optional(v.string()), customerId: v.optional(v.id('customers')), pressure: v.optional(v.string()), found: v.optional(v.boolean()), undoKey: v.optional(v.string()), waitingId: v.optional(v.id('spaWaiting')) },
	handler: async (ctx, { customerId, pressure, found, undoKey, waitingId, chatSessionId, ...args }) => {
		requireListed(ctx.operationsAccess, 'book');
		const fromChat = { chatSessionId: await agreedChat(ctx, chatSessionId) };
		const press = undoKey === undefined ? null : await savedBefore(ctx, undoKey, ctx.admin.email, { ...args, customerId, pressure, found, waitingId, chatSessionId });
		if (press?.before) return { ...await answeredAgain(ctx, press.before.rows[0].appointmentId), rule: null };
		// Stays belong to the resort branch: an actor without resort desk access cannot attach one by ID.
		const canAttachStay = Boolean(args.bookingId) && await canAccessResortDesk(ctx, 'bookings');
		await requirePeople(ctx, [{ customerId, pressure }]);
		const [person] = found ? await withContacts(ctx, [{ ...args, customerId }], { canAttachStay }) : [args];
		const created = await createDeskAppointment(ctx, { ...person, ...fromChat }, { actor: ctx.admin.email, canAttachStay, past: 'record' });
		const rule = await bookedFor(ctx, created.appointmentId, { customerId, pressure });
		const waiting = waitingId && await endWaiting(ctx, waitingId, true);
		if (press) await keepSave(ctx, press.save, [{ appointmentId: created.appointmentId }], waiting ? { waiting } : {});
		return { ...created, rule };
	}
});
