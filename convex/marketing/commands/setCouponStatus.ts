import { ConvexError, v } from 'convex/values';
import { marketingMutation } from '../../auth/model';
import { auditFields, getOrThrow, publishStatus, recordChanges } from '../catalogModel';

export const setCouponStatus = marketingMutation({
  permission: 'publish',
	/** `expectedStatus` (Undo): refuse when someone changed the status since, instead of overwriting it. */
	args: { couponId: v.id('coupons'), status: publishStatus, expectedStatus: v.optional(publishStatus) },
	handler: async (ctx, args): Promise<null> => {
		const admin = ctx.marketing;
		const coupon = await getOrThrow(ctx, 'coupons', args.couponId);
		if (args.expectedStatus !== undefined && coupon.status !== args.expectedStatus) {
			throw new ConvexError({ code: 'coupon_changed', message: 'This coupon changed since you opened it. Refresh and try again.' });
		}
		if (coupon.status === 'archived' && args.status !== 'archived') {
			throw new ConvexError({ code: 'invalid_transition', message: 'Archived coupons cannot change status. Create a new coupon instead.' });
		}
		// Pausing and archiving always work; going live needs a version the switch admits (shop W12a).
		await recordChanges(ctx, 'coupon', args.couponId, admin.email, coupon, { status: args.status }, 'status_changed');
		await ctx.db.patch(args.couponId, { status: args.status, ...auditFields(admin) });
		return null;
	}
});
