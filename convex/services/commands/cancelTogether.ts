import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertPeople, cancelPeople, keepSave, savedAppointments, savedBefore } from '../private/together';

/**
 * Cancels one booking, or people who came together, for one reason: all of them or none. Each as cancelAppointment
 * does without a refund: what was paid stays on the booking until somebody gives it back. The guest hears of it
 * only with `tellGuest`. `key` as in bookTogether; take it back with undoTogether.
 */
export const cancelTogether = adminMutation({
	args: {
		key: v.string(), reason: v.optional(v.string()), tellGuest: v.boolean(),
		people: v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number() })),
	},
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return await savedAppointments(ctx, before);
		assertPeople(args.people.length);
		const { rows, more } = await cancelPeople(ctx, args.people, { actor, reason: args.reason, told: args.tellGuest });
		return await savedAppointments(ctx, await keepSave(ctx, save, rows, more));
	},
});
