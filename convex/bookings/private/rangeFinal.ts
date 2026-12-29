import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { couponVersion, inviteProblem, quoteCouponBooking, resolveCouponCode } from '../../marketing/model';
import { evaluateOffer } from '../../shared/offers';
import { calculateDirectQuote } from '../../shared/pricing';
import { resortTodayIso } from '../../shared/time';

/**
 * What a ranged stay costs at this nightly rate, with its direct discount or its coupon. Read-only: staff see it
 * while they type the rate and finalizeStayRange saves the same figures. `coupon` and `discount` only when the
 * code on the offer applies.
 */
export async function planStayFinal(ctx: QueryCtx | MutationCtx, booking: Doc<'bookings'>, offer: NonNullable<Doc<'bookings'>['rangeOffer']>, rate: number) {
  const quote = calculateDirectQuote({ ...offer, pricePerNight: rate }, offer.nights);
  const code = offer.couponCode;
  const property = booking.promotion ? await ctx.db.get(booking.propertyId) : null;
  const priorCoupon = property ? await quoteCouponBooking(ctx, booking, { ...property, slug: offer.propertySlug, pricePerNight: rate, directDiscountPercent: offer.directDiscountPercent }, offer) : null;
  const resolved = code && !priorCoupon ? await resolveCouponCode(ctx, code, 'stay') : null;
  const coupon = resolved?.coupon ?? null;
  const invite = resolved?.invite;
  const rules = coupon ? await couponVersion(ctx, coupon._id, coupon.currentVersion) : null;
  const discount = coupon && rules ? evaluateOffer({
    lines: [{ id: 'accommodation', kind: 'accommodation', propertySlug: offer.propertySlug,
      checkIn: offer.checkIn, checkOut: offer.checkOut, nights: offer.nights, amount: quote.subtotal }],
    directDiscountPercent: offer.directDiscountPercent, today: resortTodayIso(),
    coupon: { ...rules, code: coupon.code, version: coupon.currentVersion, status: coupon.status,
      used: coupon.used, discountGranted: coupon.discountGranted, held: coupon.held, heldDiscount: coupon.heldDiscount },
  }) : undefined;
  // A friend offer this guest can't use (their own code, not a first visit, already used) is left off, like any invalid code.
  const inviteRefused = invite && rules && discount?.couponStatus === 'applied' ? await inviteProblem(ctx, {
    invite, version: rules, exclude: { bookingId: booking._id },
    guest: { customerId: booking.customerId, emailNormalized: booking.guestEmailNormalized, phoneDigits: booking.guestPhoneDigits },
  }) : null;
  const couponApplies = discount?.couponStatus === 'applied' && !inviteRefused;
  const applied = couponApplies ? discount : undefined;
  return {
    code, quote, priorCoupon, invite, coupon: applied ? coupon : null, discount: applied,
    total: priorCoupon?.pricing.total ?? applied?.total ?? quote.directTotal,
  };
}
