import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { requireMoveWithinReach } from '../../pos/model';
import { loadAppointment } from '../private/administration';
import { givePeople, keepSave, savedAppointments, savedBefore } from '../private/together';

/**
 * Gives bookings whose therapist is away to these other therapists, each at its own time: all of them or none. The same
 * rights and checks as a move, for each, and never one whose guest asked for the therapist they have. Guests hear of it
 * only as of any other change of therapist. `key` as in bookTogether; take it back with undoTogether.
 */
export const giveToOthers = adminMutation({
	args: { key: v.string(), people: v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number(), staffId: v.id('staff') })) },
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email, { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return await savedAppointments(ctx, before);
		for (const { appointmentId } of args.people) await requireMoveWithinReach(ctx, ctx.operationsAccess, await loadAppointment(ctx, appointmentId), {});
		const { rows, more } = await givePeople(ctx, args.people, actor);
		return await savedAppointments(ctx, await keepSave(ctx, save, rows, more));
	},
});
