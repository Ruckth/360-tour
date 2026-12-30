import { internal } from '../../_generated/api';
import { ConvexError, v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { holdCouponRedemption, promotionCode, repriceCouponBooking } from '../../marketing/model';
import { assertNotOnOpenOrder } from '../../pos/model';
import { assertBookingRevision, assertNoLiveCheckout, cleanReason } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { stayDepositDue } from '../../shared/stayRange';
import { stayMoney } from '../../shared/stayMoney';
import { planStayFinal } from '../private/rangeFinal';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { writeBooking } from '../private/money';
import { loadBooking, queueBookingEmails } from '../private/stays';
import { refuse } from '../../shared/refuse';
import { notifyStay } from '../../notifications/model';

export const finalizeStayRange = adminMutation({
  right: 'bookings',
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

    const { code, notUsed, quote, priorCoupon, coupon, invite, discount, total } = await planStayFinal(ctx, booking, offer, args.rate);
    let promotion = priorCoupon?.pricing.promotion;
    if (priorCoupon) await repriceCouponBooking(ctx, priorCoupon);
    if (coupon && discount) {
      const redemptionId = await holdCouponRedemption(ctx, { coupon, couponVersion: coupon.currentVersion, discount: discount.discount, bookingId: booking._id });
      promotion = { couponId: coupon._id, couponVersion: coupon.currentVersion, code: promotionCode(coupon, invite), discount: discount.discount, redemptionId, ...(invite ? { invite } : {}) };
    }
    const netPaid = stayMoney(booking).net;
    const settled = netPaid >= total;
    const now = Date.now();
    const updated = await writeBooking(ctx, booking, {
      rangeFinal: { rate: args.rate, condition, by: ctx.admin.email, at: now, couponApplied: code ? Boolean(promotion) : undefined, couponNotUsed: notUsed },
      subtotal: quote.subtotal, discountAmount: quote.subtotal - total, total, promotion,
      ...(settled ? { paymentStatus: 'paid' as const, paidAt: now, receiptNumber: booking.receiptNumber ?? demoCode('REC', booking._id) } : {}),
    }, { actor: ctx.admin.email, kind: 'range_finalized', reason: condition });
    if (netPaid > total) {
      requireApproval(ctx.operationsAccess);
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
      else if (!await notifyStay(ctx, booking._id, 'changed', { before: booking }) && booking.guestEmail) await ctx.scheduler.runAfter(0, internal.bookings.emails.sendBookingUpdated, { bookingId: booking._id });
    }
  },
});
