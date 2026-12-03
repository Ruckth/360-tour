import { v } from 'convex/values';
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

export const stayRangeFinalValidator = v.object({
  rate: v.number(), condition: v.string(), by: v.string(), at: v.number(),
  couponApplied: v.optional(v.boolean()),
});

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
