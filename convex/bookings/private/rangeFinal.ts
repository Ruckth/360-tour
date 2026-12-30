import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { couponVersion, inviteProblem, quoteCouponBooking, resolveCouponCode } from '../../marketing/model';
import { assertStayPrice, type BookingPatch } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { evaluateOffer } from '../../shared/offers';
import { calculateDirectQuote } from '../../shared/pricing';
import { couponNotUsed } from '../../shared/stayRange';
import { refuse } from '../../shared/refuse';
import { stayMoney } from '../../shared/stayMoney';
import { resortTodayIso } from '../../shared/time';
import { reviseStayRangeOffer } from './stayRange';

/**
 * What a ranged stay costs at this nightly rate, with its direct discount or its coupon. Read-only: staff see it
 * while they type the rate and finalizeStayRange saves the same figures. `coupon` and `discount` only when the
 * code on the offer applies; `notUsed` says why it doesn't, for staff and the guest. The code was checked when the stay
 * was booked, so its booking dates count from that day: one that ended since is still taken off.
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
    directDiscountPercent: offer.directDiscountPercent, today: resortTodayIso(booking.createdAt), currency: offer.currency,
    coupon: { ...rules, code: coupon.code, version: coupon.currentVersion, status: coupon.status,
      used: coupon.used, discountGranted: coupon.discountGranted, held: coupon.held, heldDiscount: coupon.heldDiscount },
  }) : undefined;
  const inviteRefused = invite && rules && discount?.couponStatus === 'applied' ? await inviteProblem(ctx, {
    invite, version: rules, exclude: { bookingId: booking._id },
    guest: { customerId: booking.customerId, emailNormalized: booking.guestEmailNormalized, phoneDigits: booking.guestPhoneDigits },
  }) : null;
  const couponApplies = discount?.couponStatus === 'applied' && !inviteRefused;
  const applied = couponApplies ? discount : undefined;
  const notUsed = !code ? undefined : priorCoupon ? priorCoupon.notUsed : inviteRefused ?? (discount ? couponNotUsed(discount) : { code: 'not_found' as const });
  return {
    code, notUsed, quote, priorCoupon, invite, coupon: applied ? coupon : null, discount: applied,
    total: priorCoupon?.pricing.total ?? applied?.total ?? quote.directTotal,
  };
}

/**
 * A price-range stay whose guest leaves early, ended by staff: it costs `total`, which is what is kept of the payment, or
 * the nights slept when its final rate is known and not paid yet. Nobody asks the guest to agree again. `slept`: those
 * nights at the final rate, null while there is none. Without `total` nothing is planned, only `slept` is said.
 */
export async function planRangeEnd(ctx: QueryCtx | MutationCtx, booking: Doc<'bookings'>, previous: NonNullable<Doc<'bookings'>['rangeOffer']>, stay: { checkIn: string; checkOut: string; nights: number }, total: number | undefined, actor: string) {
  const rangeOffer = reviseStayRangeOffer(previous, stay), final = booking.rangeFinal, { net } = stayMoney(booking);
  // A code that never became this stay's coupon gives nothing now.
  const plan = final ? await planStayFinal(ctx, booking, { ...rangeOffer, couponCode: booking.promotion ? rangeOffer.couponCode : undefined }, final.rate) : null;
  const slept = plan?.total ?? null;
  if (total === undefined) return { slept, pricing: {} satisfies BookingPatch as BookingPatch, coupon: null };
  assertStayPrice(total);
  if (slept !== null && net <= slept ? total !== slept : total > net) {
    refuse('refused', slept === null ? 'Set the final rate first to charge more than was paid.' : 'At its final rate the nights slept cost something else. Check the price and save again.');
  }
  const coupon = plan && total === slept ? plan.priorCoupon : null;
  const subtotal = Math.max(plan?.quote.subtotal ?? 0, total), now = Date.now();
  const pricing: BookingPatch = {
    rangeOffer, rangeFinal: final ?? { rate: Math.round(total / stay.nights), condition: 'Left early', by: actor, at: now },
    subtotal, discountAmount: subtotal - total, total, ...(coupon ? { promotion: coupon.pricing.promotion } : {}),
    ...(net >= total && booking.paymentStatus !== 'paid' ? { paymentStatus: 'paid', paidAt: now, receiptNumber: booking.receiptNumber ?? demoCode('REC', booking._id) } : {}),
  };
  return { slept, pricing, coupon };
}
