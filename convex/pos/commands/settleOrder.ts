import { releaseCheckoutHolds } from '../../commerce/model';
import { markOrderChaseStale } from '../private/customerChaseQueue';
import { ConvexError, v } from 'convex/values';
import { staffMutation, worksAtResort } from '../../auth/model';
import { settleStayTransferCheck } from '../../bookings/model';
import { syncAffiliateCredit } from '../../marketing/model';
import { assertVisitReturnAvailable } from '../../services/model';
import { effectiveTime } from '../../shared/bookingMoney';
import { orderSellingBranch } from '../../shared/branchTypes';
import { paymentEvidence } from '../private/paymentRecovery';
import { assertBenefitsFree } from '../private/benefitClaims';
import { preflightAttempt } from '../private/attemptPreflight';
import { settleOrderTransferCheck } from '../private/onlinePaymentRecovery';
import { reviewedStock, stockCheck, writeCommercePayment } from '../private/paymentCommerce';
import {
  assertActiveAttempt, attemptForOwner, attemptOwnerArgs, checkoutPaymentSettings, externalTenders,
  needsPaymentCheck, paymentError, paymentRefusal,
} from '../private/paymentAttempt';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { fundedAmounts } from '../private/creditSpend';
import { writeOrderPayment } from '../private/finalizeOrderPayment';
import { vatComesLater } from '../private/orderLifecycle';

/**
 * The verified legs, customer review and date all come from the durable attempt. `notifyGuest` is the
 * cashier's booking confirmation choice at this payment; without it, the choice stored on the attempt
 * (setPaymentEmailChoice) survives a reload or a handover.
 */
export const settlePaymentAttempt = staffMutation({
  capability: 'checkout',
  // stockInHand is accepted and ignored: an older till may still send it; Warn needs stockReview.
  args: { ...attemptOwnerArgs, stockInHand: v.optional(v.boolean()), stockReview: v.optional(reviewedStock), notifyGuest: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    let prepared;
    try {
      const { attempt, order } = await attemptForOwner(ctx, ctx.staff, args);
      const { receiptNumber } = order;
      if (attempt.status === 'settled' && receiptNumber !== undefined && order.settleKey === attempt.key) {
        return { status: 'settled' as const, receiptNumber, replayed: true };
      }
      assertActiveAttempt(order, attempt);
      if (attempt.status === 'refused' && attempt.refusal) return { status: 'refused' as const, ...attempt.refusal };
      if (attempt.legs.some(needsPaymentCheck) || attempt.resolution?.giveBackLegs.some(needsPaymentCheck)) paymentError('check_previous', 'Check the previous payment first.');
      if (attempt.legs.some(leg => leg.state === 'planned')) paymentError('payment_incomplete', 'Finish recording the payment first.');
      if (attempt.status !== 'collecting' && attempt.status !== 'recovering') paymentError('attempt_not_collecting', 'Review this payment again.');

      const settings = await checkoutPaymentSettings(ctx);
      const now = Date.now();
      const businessDate = attempt.reviewedRequest.businessDate;
      const effectiveAt = effectiveTime(businessDate === resortTodayIso(now) ? now : resortMidnight(businessDate), now);
      try {
        const tenders = attempt.parentAttemptId ? (await paymentEvidence(ctx, attempt)).kept :
          externalTenders(attempt.legs.filter(leg => leg.state === 'taken'));
        if (tenders.reduce((sum, tender) => sum + tender.amount, 0) + fundedAmounts(attempt.reviewedRequest).reduce((sum, voucher) => sum + voucher.paid + voucher.goodwill, 0) !== attempt.reviewedRequest.due) {
          paymentError('payment_incomplete', 'Finish recording the payment first.');
        }
        const checks = await preflightAttempt(ctx, order, attempt, settings, ctx.staff, tenders, now, false, undefined, tenders.length > 0);
        // Nothing to collect: a bill whose guest is being charged now keeps the voucher or session it counts on.
        if (!tenders.length) await assertBenefitsFree(ctx, order._id, checks.sale, now);
        for (const line of checks.cart.lines) if (line.appointmentId) assertVisitReturnAvailable(await checks.cart.appointment(line.appointmentId)); // W2B visit return guard (attempt settlement).
        const { confirmed, reviewed } = stockCheck(checks.sale, args.stockReview, ctx.staff.email, now);
        if (!tenders.length && !confirmed) {
          return { status: 'confirm_stock' as const, shortages: checks.sale.stockShortages };
        }
        if (readBudget(ctx).documents > 4000) paymentError('pay_room_first', 'Split this order into smaller payments.');
        prepared = { ...checks, attempt, order, effectiveAt, now, reviewed };
      } catch (error) {
        if (!(error instanceof ConvexError)) throw error;
        const refusal = paymentRefusal(error);
        const { status, ...stored } = refusal;
        reserveWrites(ctx, 1);
        await ctx.db.patch(attempt._id, { status, refusal: stored, updatedAt: now });
        await markOrderChaseStale(ctx, order);
        return refusal;
      }
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return paymentRefusal(error);
    }

    const { attempt, order, cart, sale, effectiveAt, now, reviewed } = prepared;
    // The tick taken now (a sale with nothing to collect), else the one stored when a part was armed.
    const stockReview = reviewed ?? attempt.stockReview;
    const result = await writeOrderPayment(ctx, order, cart, sale.payments, ctx.staff, {
      key: attempt.key, now, effectiveAt, notifyGuest: args.notifyGuest ?? attempt.notifyGuest, paidShares: sale.snapshots.map(snapshot => snapshot.paidShare), vatBases: sale.snapshots.map(snapshot=>snapshot.vatBase), vatLater: sale.snapshots.map(vatComesLater),
      defaultSeller: { tokenIdentifier: ctx.staff.tokenIdentifier },
      ...(orderSellingBranch(order) || await worksAtResort(ctx, ctx.staff) ? {} : { paidAtBranchId: ctx.staff.branchIds[0] }),
    });
    await writeCommercePayment(ctx, sale, ctx.staff.email, now, { attemptId: attempt._id, review: stockReview });
    await releaseCheckoutHolds(ctx, order._id, ctx.staff.email);
    await syncAffiliateCredit(ctx, { orderId: order._id }, ctx.staff.email);
    reserveWrites(ctx, 1);
    await ctx.db.patch(attempt._id, { status: 'settled', updatedAt: now, ...(reviewed ? { stockReview: reviewed } : {}) });
    return { status: 'settled' as const, ...result };
  },
});

/**
 * Staff "Money found" for a guest bank transfer check (bookings/transferChecks.ts). A stay's check
 * posts straight to the stay's own payments (bookings settleStayTransferCheck); a bill's check posts
 * through the online attempt's finishing step, which issues the till receipt (W1b-2). Each rechecks
 * the check, bank credit, deadline and competing payments in this one transaction, so one credit
 * never pays twice. Retrying with the same credit replays the first result.
 */
export const settleTransferCheck = staffMutation({
  capability: 'checkout',
  args: {
    checkId: v.id('guestTransferChecks'), expectedBookingRevision: v.number(), amountMinor: v.number(),
    creditReference: v.string(), receivedAt: v.number(), note: v.optional(v.string()),
    /** The credit is not what was asked, and staff said to record it as it is. A bill still takes only the exact amount. */
    otherAmount: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const target = await ctx.db.get(args.checkId);
    if (target?.orderId && !target.bookingId) return await settleOrderTransferCheck(ctx, ctx.staff, args);
    const { replayed } = await settleStayTransferCheck(ctx, ctx.staff, args);
    return { status: 'confirmed' as const, orderId: null, receiptNumber: null, replayed };
  },
});
