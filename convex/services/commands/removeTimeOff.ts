import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { deleteTimeOff } from '../private/administration';
import { refuse } from '../../shared/refuse';
import { assertTimeOffAsSeen, timeOffSeen } from '../private/timeOffSeen';

export const removeTimeOff = adminMutation({
	args: { timeOffId: v.id('staffTimeOff'), expected: timeOffSeen },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const row = await ctx.db.get(args.timeOffId);
		if (!row) refuse('not_found', 'Time off not found');
		assertTimeOffAsSeen(row, args.expected);
		await deleteTimeOff(ctx, admin.email, row);
	}
});
