import { v } from 'convex/values';
import { adminMutation, requireListed } from '../../auth/model';
import { timeWishValidator } from '../../shared/timeWish';
import { loadAppointment } from '../private/administration';
import { assertPeople, cancelPeople, keepSave, savedAppointments, savedBefore } from '../private/together';
import { waitInstead } from '../private/waiting';

/**
 * Cancels one booking, or people who came together, for one reason: all of them or none. Each as cancelAppointment
 * does without a refund: what was paid stays on the booking until somebody gives it back. The guest hears of it
 * only with `tellGuest`. `waits`: they go on the waiting list for the same massage and day instead, in the same save. `key` as in bookTogether; take it back with undoTogether.
 */
export const cancelTogether = adminMutation({
	args: {
		key: v.string(), reason: v.optional(v.string()), tellGuest: v.boolean(), waits: v.optional(v.object({ time: v.optional(timeWishValidator) })),
		people: v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number() })),
	},
	handler: async (ctx, { key, ...args }) => {
		const actor = ctx.admin.email;
		const { save, before } = await savedBefore(ctx, key, actor, args);
		if (before) return await savedAppointments(ctx, before);
		assertPeople(args.people.length);
		if (args.waits) requireListed(ctx.operationsAccess, 'book');
		const first = await loadAppointment(ctx, args.people[0].appointmentId);
		const { rows, more } = await cancelPeople(ctx, args.people, { actor, reason: args.reason, told: args.tellGuest });
		const waiting = args.waits && await waitInstead(ctx, first, args.people.length, args.waits.time, actor);
		return await savedAppointments(ctx, await keepSave(ctx, save, rows, { ...more, ...(waiting ? { waiting } : {}) }));
	},
});
