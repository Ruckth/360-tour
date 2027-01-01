import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { requireMoveWithinReach } from '../../pos/model';
import { loadAppointment } from '../private/administration';
import { roomValidator } from '../validators';
import { assertPeople, keepSave, movePeople, savedAppointments, savedBefore } from '../private/together';

/**
 * Moves one booking, or people who start together, to another start or other therapists: all of them or none.
 * The same rights and checks as rescheduleAppointment, for each. The guest hears of it only with `tellGuest`.
 * `shorter`: with another length of the same massage, at the price that was on screen. `makeRoom`: as in bookTogether.
 * `key` as there; take it back with undoTogether.
 */
export const moveTogether = adminMutation({
	args: {
		key: v.string(), start: v.number(), tellGuest: v.boolean(),
		people: v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number(), staffId: v.id('staff'), shorter: v.optional(v.object({ durationMin: v.number(), price: v.number() })) })),
		makeRoom: v.optional(roomValidator),
	},
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return await savedAppointments(ctx, before);
		assertPeople(args.people.length);
		for (const { appointmentId } of args.people) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, appointmentId), { start: args.start });
		if (args.makeRoom) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, args.makeRoom.appointmentId), {});
		const { rows, more } = await movePeople(ctx, args.start, args.people, { actor, told: args.tellGuest, room: args.makeRoom });
		return await savedAppointments(ctx, await keepSave(ctx, save, rows, more));
	},
});
