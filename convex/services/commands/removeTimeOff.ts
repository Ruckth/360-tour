import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { deleteTimeOff } from '../private/administration';
import { bookedInside, timesOf } from '../private/timeOffSaves';
import { keepSave, savedBefore } from '../private/together';
import { refuse } from '../../shared/refuse';
import { assertTimeOffAsSeen, timeOffSeen } from '../private/timeOffSeen';

/** Takes time off away. `key` as in addTimeOff. */
export const removeTimeOff = adminMutation({
	args: { key: v.optional(v.string()), timeOffId: v.id('staffTimeOff'), expected: timeOffSeen },
	handler: async (ctx, { key, ...args }) => {
		const admin = ctx.admin, known = key === undefined ? null : await savedBefore(ctx, key, admin.email, args);
		if (known?.before) return;
		const row = await ctx.db.get(args.timeOffId);
		if (!row) refuse('not_found', 'Time off not found');
		assertTimeOffAsSeen(row, args.expected);
		const was = timesOf(row);
		if (known) await keepSave(ctx, known.save, [], { timeOff: [{ timeOffId: row._id, staffId: row.staffId, was, inside: await bookedInside(ctx, row.staffId, was) }] });
		await deleteTimeOff(ctx, admin.email, row);
	}
});
