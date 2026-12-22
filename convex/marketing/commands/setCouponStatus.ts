import { ConvexError, v, type Infer } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { marketingMutation, type MutationCtx } from '../../auth/model';
import type { RecordOrigin } from '../../shared/staffTasks';
import type { MarketingActor } from '../accessPolicy';
import { auditFields, getOrThrow, publishStatus, recordChanges } from '../catalogModel';

type Status = Infer<typeof publishStatus>;

/**
 * The status change behind setCouponStatus, for a caller that already holds the publish right (the endpoint, or an
 * Ask AI card through marketing/model). `origin` marks history written for an Ask AI card.
 */
export async function setCouponStatusFor(ctx: MutationCtx, admin: Pick<MarketingActor, 'email'>,
	args: { couponId: Id<'coupons'>; status: Status; expectedStatus?: Status }, origin?: RecordOrigin): Promise<null> {
	const coupon = await getOrThrow(ctx, 'coupons', args.couponId);
	if (args.expectedStatus !== undefined && coupon.status !== args.expectedStatus) {
		throw new ConvexError({ code: 'coupon_changed', message: 'This coupon changed since you opened it. Refresh and try again.' });
	}
	if (coupon.status === 'archived' && args.status !== 'archived') {
		throw new ConvexError({ code: 'invalid_transition', message: 'Archived coupons cannot change status. Create a new coupon instead.' });
	}
	// Pausing and archiving always work; going live needs a version the switch admits (shop W12a).
	await recordChanges(ctx, 'coupon', args.couponId, admin.email, coupon, { status: args.status }, 'status_changed', origin);
	await ctx.db.patch(args.couponId, { status: args.status, ...auditFields(admin) });
	return null;
}

export const setCouponStatus = marketingMutation({
  permission: 'publish',
	/** `expectedStatus` (Undo): refuse when someone changed the status since, instead of overwriting it. */
	args: { couponId: v.id('coupons'), status: publishStatus, expectedStatus: v.optional(publishStatus) },
	handler: async (ctx, args): Promise<null> => await setCouponStatusFor(ctx, ctx.marketing, args)
});
