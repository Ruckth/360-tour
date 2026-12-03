import { ConvexError, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { assertStayPrice } from '../../shared/bookingMoney';
import { locales } from '../../shared/conciergeCopy';
import { assertRangedPrice } from '../../shared/rangedPrice';
import { calculateStayRange, type stayRangeOfferValidator, type stayRangeReviewValidator } from '../../shared/stayRange';
import { currentBookingTerms, textFingerprint } from './bookingTerms';

export type StayRangeOffer = Infer<typeof stayRangeOfferValidator>;
type StayRangeReview = Infer<typeof stayRangeReviewValidator>;

export async function currentStayRangeOffer(
  ctx: QueryCtx,
  property: Doc<'properties'>,
  dates: { checkIn: string; checkOut: string; nights: number },
  couponCode?: string,
): Promise<StayRangeOffer | undefined> {
  const price = property.rangedPrice;
  if (!price) return undefined;
  assertRangedPrice(price);
  assertStayPrice(price.maximum * dates.nights);
  const terms = await currentBookingTerms(ctx);
  const { checkIn, checkOut, nights } = dates;
  const disclosure = {
    propertyName: property.name, propertySlug: property.slug, checkIn, checkOut, nights, currency: property.currency,
    minimum: price.minimum, maximum: price.maximum, deposit: price.deposit,
    conditions: price.conditions, termsVersion: terms.version, cancellationPolicy: terms.cancellationPolicy,
    directDiscountPercent: property.directDiscountPercent, couponCode,
    ...calculateStayRange(price, property, nights),
  };
  return { ...disclosure, version: `stay-range.1.${textFingerprint(JSON.stringify(disclosure))}` };
}

export function reviseStayRangeOffer(
  previous: StayRangeOffer,
  dates: { checkIn: string; checkOut: string; nights: number },
): StayRangeOffer {
  assertStayPrice(previous.maximum * dates.nights);
  const { version, ...reviewed } = previous;
  const disclosure = {
    ...reviewed, ...dates, previousVersion: version,
    ...calculateStayRange(previous, previous, dates.nights),
  };
  return { ...disclosure, version: `stay-range.1.${textFingerprint(JSON.stringify(disclosure))}` };
}

export function assertStayRangeReviewed(offer: StayRangeOffer | undefined, review: StayRangeReview | undefined) {
  if (!offer || review?.version !== offer.version || !locales.some(locale => locale === review.locale)) {
    throw new ConvexError({ code: 'stay_range_changed', message: 'Review the current price range and deposit before payment.' });
  }
  return { ...review, acceptedAt: Date.now() };
}

export async function payableStayRangeOffer(ctx: QueryCtx, booking: Doc<'bookings'>, property: Doc<'properties'> | null) {
  if (!booking.rangeOffer || booking.rangeReview || booking.rangeOffer.previousVersion) return booking.rangeOffer;
  if (property?.status !== 'active' || property.currency !== booking.currency) return undefined;
  return currentStayRangeOffer(ctx, property, booking, booking.rangeOffer.couponCode);
}
