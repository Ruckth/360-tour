import { internal } from '../../_generated/api';
import { ConvexError, v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { couponVersion, holdCouponRedemption, inviteProblem, promotionCode, quoteCouponBooking, repriceCouponBooking, resolveCouponCode } from '../../marketing/model';
import { assertNotOnOpenOrder } from '../../pos/model';
import { assertBookingRevision, assertNoLiveCheckout, cleanReason } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { evaluateOffer } from '../../shared/offers';
import { calculateDirectQuote } from '../../shared/pricing';
import { stayDepositDue } from '../../shared/stayRange';
import { stayMoney } from '../../shared/stayMoney';
import { resortTodayIso } from '../../shared/time';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { writeBooking } from '../private/money';
import { loadBooking, queueBookingEmails } from '../private/stays';
import { refuse } from '../../shared/refuse';
import { notifyStay } from '../../notifications/model';

export const finalizeStayRange = adminMutation({
  args: { bookingId: v.id('bookings'), expectedRevision: v.number(), offerVersion: v.string(), rate: v.number(), condition: v.string() },
  handler: async (ctx, args) => {
    const booking = await loadBooking(ctx, args.bookingId);
    const offer = booking.rangeOffer;
    const condition = cleanReason(args.condition, 'Applicable pricing condition')!;
    if (booking.rangeFinal && offer?.version === args.offerVersion && booking.rangeFinal.rate === args.rate && booking.rangeFinal.condition === condition) return;
    assertBookingRevision(booking, args.expectedRevision);
    if (booking.rangeFinal && booking.paymentStatus === 'paid') throw new ConvexError('The final stay is already settled.');
    if (!offer || offer.version !== args.offerVersion || !booking.rangeReview || booking.status !== 'confirmed' || stayMoney(booking).net <= 0 ||
      stayDepositDue(offer, stayMoney(booking).net, booking.providerRefundWaived) > 0) {
      throw new ConvexError('A reviewed stay deposit is required before setting the final rate.');
    }
    if (!Number.isSafeInteger(args.rate) || args.rate < offer.minimum || args.rate > offer.maximum) {
      throw new ConvexError('The nightly rate must be within the range the guest reviewed.');
    }
    assertNoLiveCheckout(booking);
    await assertNotOnOpenOrder(ctx, { bookingId: booking._id }, 'This stay');

    const quote = calculateDirectQuote({ ...offer, pricePerNight: args.rate }, offer.nights);
    const code = offer.couponCode;
    const property = booking.promotion ? await ctx.db.get(booking.propertyId) : null;
    const priorCoupon = property ? await quoteCouponBooking(ctx, booking, { ...property, slug: offer.propertySlug, pricePerNight: args.rate, directDiscountPercent: offer.directDiscountPercent }, offer) : null;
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
    let promotion = priorCoupon?.pricing.promotion;
    if (priorCoupon) await repriceCouponBooking(ctx, priorCoupon);
    if (coupon && discount && couponApplies) {
      const redemptionId = await holdCouponRedemption(ctx, { coupon, couponVersion: coupon.currentVersion, discount: discount.discount, bookingId: booking._id });
      promotion = { couponId: coupon._id, couponVersion: coupon.currentVersion, code: promotionCode(coupon, invite), discount: discount.discount, redemptionId, ...(invite ? { invite } : {}) };
    }
    const total = priorCoupon?.pricing.total ?? (discount && couponApplies ? discount.total : quote.directTotal);
    const netPaid = stayMoney(booking).net;
    const settled = netPaid >= total;
    const now = Date.now();
    const updated = await writeBooking(ctx, booking, {
      rangeFinal: { rate: args.rate, condition, by: ctx.admin.email, at: now, couponApplied: code ? Boolean(promotion) : undefined },
      subtotal: quote.subtotal, discountAmount: quote.subtotal - total, total, promotion,
      ...(settled ? { paymentStatus: 'paid' as const, paidAt: now, receiptNumber: demoCode('REC', booking._id) } : {}),
    }, { actor: ctx.admin.email, kind: 'range_finalized', reason: condition });
    if (netPaid > total) {
      let credit = netPaid - total;
      const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).order('desc').take(201);
      if (payments.length > 200) refuse('refused', 'Review the payment history before finalizing the price.');
      for (const payment of payments) {
        if (credit === 0) break;
        const refundable = Math.min(credit, payment.amount - payment.refunded);
        if (payment.status !== 'recorded' || payment.rangeRefund?.status === 'pending' || refundable <= 0) continue;
        if (payment.origin === 'online') await requestStayStripeRefund(ctx, payment, refundable, 'Paid credit exceeds the final stay total');
        credit -= refundable;
      }
    }
    if (!booking.guestEmailsOff) {
      if (settled) await queueBookingEmails(ctx, updated);
      else if (!await notifyStay(ctx, booking._id, 'changed') && booking.guestEmail) await ctx.scheduler.runAfter(0, internal.bookings.emails.sendBookingUpdated, { bookingId: booking._id });
    }
  },
});
