import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { staffMutation } from '../../auth/model';
import { couponVersion, promotionCode, resolveCouponCode } from '../../marketing/model';
import { couponLineTarget } from '../../shared/guestCouponScope';
import type { PromotionInvite } from '../../shared/inviteOffers';
import { lineCouponBase } from '../../shared/orderMath';
import { orderLines } from '../private/orderLines';
import { swapOwnerArgs, editableOrder, logOrder, orderCouponUnavailable, orderInviteProblem, quoteOrderCoupon, refreshOrder, writeCouponShares } from '../private/orderModel';

/**
 * Marketing release 2b. Applies one coupon to an unpaid order, replacing any coupon already on it.
 * `code` is typed or read from a pasted link (lib/posCoupons parseCouponInput); `slug` is a scanned
 * short link, resolved here to its active coupon. The order's current coupon version is frozen on
 * `orders.promotion`; the split lands on orderLines.couponDiscount and the revision changes, so any
 * payment reviewed before has to be reviewed again. Nothing is held: settleOrder consumes the use.
 * When it can't apply, throws ConvexError { code: 'coupon_unavailable', message, problem:
 * PosCouponProblem } and writes nothing. Applying the code already on the order re-checks it.
 */
export const applyOrderCoupon = staffMutation({
  capability: 'checkout',
	args: { ...swapOwnerArgs, orderId: v.id('orders'), code: v.optional(v.string()), slug: v.optional(v.string()) },
	handler: async (ctx, args): Promise<{ code: string; discount: number; revision: number }> => {
		const admin = ctx.staff;
		const order = await editableOrder(ctx, args.orderId, admin, args.swapOwner);
		if ((args.code !== undefined) === (args.slug !== undefined)) throw new ConvexError('Choose one coupon code or link');
		let coupon: Doc<'coupons'> | null;
		let viaLinkId: Id<'marketingLinks'> | undefined;
		let invite: PromotionInvite | undefined;
		const lines = await orderLines(ctx, order._id);
		if (args.slug !== undefined) {
			const link = await ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', args.slug!)).unique();
			viaLinkId = link?._id;
			coupon = link?.couponId ? await ctx.db.get(link.couponId) : null;
			if (link?.status !== 'active' || coupon?.status !== 'active') orderCouponUnavailable({ code: 'link_without_offer' }, coupon?.code);
		} else {
			// An ordinary coupon, or (GUEST_INVITES_ENABLED) a guest's invite code naming the spa or dining friend offer.
			const resolved = await resolveCouponCode(ctx, args.code!, 'items', { lines: lines.map(line => ({ kind: couponLineTarget(line), amount: lineCouponBase(line) })) });
			coupon = resolved?.coupon ?? null;
			invite = resolved?.invite;
		}
		if (!coupon) orderCouponUnavailable({ code: 'not_found' });
		const code = promotionCode(coupon, invite);
		const result = await quoteOrderCoupon(ctx, { ...order, promotion: undefined }, lines, coupon._id, coupon.currentVersion);
		if (!result.ok) orderCouponUnavailable(result.problem, code);
		if (invite) {
			const problem = await orderInviteProblem(ctx, order, invite, await couponVersion(ctx, coupon._id, coupon.currentVersion));
			if (problem) orderCouponUnavailable(problem, code);
		}
		await ctx.db.patch(order._id, { promotion: { couponId: coupon._id, couponVersion: coupon.currentVersion, code, discount: result.discount, appliedAt: Date.now(), appliedBy: admin.email, ...(viaLinkId ? { viaLinkId } : {}), ...(invite ? { invite } : {}) } });
		await writeCouponShares(ctx, lines, result);
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, admin.email, 'coupon_applied', {
			...(order.promotion ? { before: { code: order.promotion.code } } : {}),
			after: { code, couponVersion: coupon.currentVersion, discount: result.discount }
		});
		return { code, discount: result.discount, revision: order.revision + 1 };
	}
});
