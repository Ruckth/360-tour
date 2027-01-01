import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { requireMoveWithinReach } from '../../pos/model';
import { loadAppointment } from '../private/administration';
import { assertPeople, keepSave, movePeople, savedAppointments, savedBefore } from '../private/together';

/**
 * Moves one booking, or people who start together, to another start or other therapists: all of them or none.
 * The same rights and checks as rescheduleAppointment, for each. The guest hears of it only with `tellGuest`.
 * `key` as in bookTogether; take it back with undoTogether.
 */
export const moveTogether = adminMutation({
	args: {
		key: v.string(), start: v.number(), tellGuest: v.boolean(),
		people: v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number(), staffId: v.id('staff') })),
	},
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return await savedAppointments(ctx, before);
		assertPeople(args.people.length);
		for (const { appointmentId } of args.people) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, appointmentId), { start: args.start });
		const { rows, more } = await movePeople(ctx, args.start, args.people, { actor, told: args.tellGuest });
		return await savedAppointments(ctx, await keepSave(ctx, save, rows, more));
	},
});
