import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { loadSave, savedAppointments, undoSave } from '../private/together';

/**
 * Takes back what this person just booked, moved or cancelled with `key` (bookTogether, moveTogether, cancelTogether):
 * all of it or nothing, once, within ten minutes. A booking is cancelled, a move or a cancellation goes back; the guest hears of it only if they
 * were told of what it takes back. A cancelled massage goes back on its unpaid bill, or the answer says it could not (`offBill`). Refused, with the reason, when one was changed since or its old place is taken.
 * Nobody new comes within reach: it puts back only what they themselves had in front of them.
 */
export const undoTogether = adminMutation({
	args: { key: v.string() },
	handler: async (ctx, { key }) => {
		const save = await loadSave(ctx, key, ctx.admin.email);
		return await savedAppointments(ctx, await undoSave(ctx, save));
	},
});
