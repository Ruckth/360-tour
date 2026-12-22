import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { deleteTimeOff } from '../private/administration';
import { refuse } from '../../shared/refuse';

export const removeTimeOff = adminMutation({
	args: { timeOffId: v.id('staffTimeOff') },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const row = await ctx.db.get(args.timeOffId);
		if (!row) refuse('not_found', 'Time off not found');
		await deleteTimeOff(ctx, admin.email, row);
	}
});
