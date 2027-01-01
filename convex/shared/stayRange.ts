import { v } from 'convex/values';
import type { CouponProblem, OfferResult } from './offers';
import { calculateDirectQuote } from './pricing';
import type { RangedPrice } from './rangedPrice';

export const stayRangeOfferValidator = v.object({
  version: v.string(),
  propertyName: v.string(),
  propertySlug: v.string(),
  checkIn: v.string(),
  checkOut: v.string(),
  nights: v.number(),
  currency: v.string(),
  minimum: v.number(),
  maximum: v.number(),
  deposit: v.number(),
  minimumTotal: v.number(),
  maximumTotal: v.number(),
  dueNow: v.number(),
  conditions: v.string(),
  termsVersion: v.string(),
  cancellationPolicy: v.string(),
  directDiscountPercent: v.number(),
  couponCode: v.optional(v.string()),
  previousVersion: v.optional(v.string()),
});

export const stayRangeReviewValidator = v.object({ version: v.string(), locale: v.string() });

export const couponProblemValidator = v.union(
  v.object({ code: v.literal('not_found') }),
  v.object({ code: v.literal('not_active') }),
  v.object({ code: v.literal('not_started'), startsOn: v.string() }),
  v.object({ code: v.literal('expired'), endedOn: v.string() }),
  v.object({ code: v.literal('sold_out') }),
  v.object({ code: v.literal('budget_used') }),
  v.object({ code: v.literal('wrong_property') }),
  v.object({ code: v.literal('stay_outside_dates'), stayFrom: v.optional(v.string()), stayTo: v.optional(v.string()) }),
  v.object({ code: v.literal('min_nights'), minNights: v.number(), missingNights: v.number() }),
  v.object({ code: v.literal('min_subtotal'), minEligibleSubtotal: v.number(), eligibleSubtotal: v.number() }),
  v.object({ code: v.literal('nothing_eligible') }),
  v.object({ code: v.literal('own_invite') }),
  v.object({ code: v.literal('not_new_guest') }),
  v.object({ code: v.literal('invite_used') }),
);

/** Why the code on a price-range stay took nothing off its final price. */
export type CouponNotUsed = CouponProblem | { code: 'direct_better' };
export const couponNotUsedValidator = v.union(...couponProblemValidator.members, v.object({ code: v.literal('direct_better') }));

export function couponNotUsed(offer: Pick<OfferResult, 'couponStatus' | 'problem'>): CouponNotUsed | undefined {
  if (offer.couponStatus === 'applied') return undefined;
  return offer.couponStatus === 'coupon_worse' ? { code: 'direct_better' } : offer.problem ?? { code: 'not_found' };
}

export const stayRangeFinalValidator = v.object({
  rate: v.number(), condition: v.string(), by: v.string(), at: v.number(),
  couponApplied: v.optional(v.boolean()),
  couponNotUsed: v.optional(couponNotUsedValidator),
});

/**
 * A code on a stay whose nightly rate isn't set yet: refused only when no rate in the range could use it, so
 * nothing is taken that is sure to be dropped later. `evaluate` prices the stay with the code at one nightly rate.
 */
export function evaluateRangeCoupon(range: Pick<RangedPrice, 'minimum' | 'maximum'>, evaluate: (rate: number) => OfferResult): OfferResult {
  const high = evaluate(range.maximum);
  if (high.couponStatus !== 'coupon_worse') return high;
  // A fixed amount or a capped percentage beats the direct price at the low end first.
  const low = evaluate(range.minimum);
  return low.couponStatus === 'applied' ? low : high;
}

export function stayDepositDue(offer: { dueNow: number }, netPaid: number, waived = 0) {
  return Math.max(0, offer.dueNow - netPaid - waived);
}

export function calculateStayRange(
  range: RangedPrice,
  property: { directDiscountPercent: number; currency: string },
  nights: number,
) {
  return {
    minimumTotal: calculateDirectQuote({ ...property, pricePerNight: range.minimum }, nights).directTotal,
    maximumTotal: calculateDirectQuote({ ...property, pricePerNight: range.maximum }, nights).directTotal,
    dueNow: range.deposit * nights,
  };
}
