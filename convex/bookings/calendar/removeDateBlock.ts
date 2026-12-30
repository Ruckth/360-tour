import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { deleteDateBlock } from '../private/dateBlockWrites';
import { assertDateBlockUnchanged, dateBlockArgs } from '../private/stays';

export const removeDateBlock = adminMutation({
	right: 'bookings',
	args: { blockId: v.id('dateBlocks'), expected: v.optional(v.object(dateBlockArgs)) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const before = await ctx.db.get(args.blockId);
		if (!before) return;
		assertDateBlockUnchanged(before, args.expected);
		await deleteDateBlock(ctx, admin.email, before);
	}
});
