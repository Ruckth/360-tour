import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { deleteDateBlock } from '../private/dateBlockWrites';
import { assertDateBlockUnchanged, dateBlockArgs } from '../private/stays';

const block = { blockId: v.id('dateBlocks'), expected: v.optional(v.object(dateBlockArgs)) };

/** `also`: the other villas closed in the same save, taken back with it. All of them or none: one that changed since is told. */
export const removeDateBlock = adminMutation({
	right: 'bookings',
	args: { ...block, also: v.optional(v.array(v.object(block))) },
	handler: async (ctx, { also = [], ...first }) => {
		const admin = ctx.admin;
		if (also.length > 100) refuse('refused', 'Pick at most 100 villas.');
		for (const { blockId, expected } of [first, ...also]) {
			const before = await ctx.db.get(blockId);
			if (!before) continue;
			assertDateBlockUnchanged(before, expected);
			await deleteDateBlock(ctx, admin.email, before);
		}
	}
});
