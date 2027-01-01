import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { undoStaySave } from '../private/staySaves';

/**
 * Takes back what this person just saved from the hotel calendar with `key`: a new stay is gone with everything made
 * with it, a changed or cancelled one is again what it was. Once, within five minutes, and refused with the reason when
 * the stay was changed since, something newer has its old nights, or the guest was told. Nobody new comes within
 * reach: it puts back only what they themselves had in front of them.
 */
export const undoStay = adminMutation({
	right: 'bookings',
	args: { key: v.string() },
	returns: v.object({ offBill: v.array(v.string()) }),
	handler: async (ctx, { key }) => await undoStaySave(ctx, key, ctx.admin.email, ctx.operationsAccess),
});
