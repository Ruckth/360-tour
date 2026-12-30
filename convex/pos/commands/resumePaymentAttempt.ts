// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { ConvexError, v } from 'convex/values';
import { staffQuery } from '../../auth/model';
import {
  assertTillId, attemptOwnerView, attemptView, needsPaymentCheck, ownsPaymentAttempt, paymentGet, paymentOrder, paymentRefusal, paymentTabArgs,
} from '../private/paymentAttempt';
import { recoveryView } from '../private/paymentRecovery';
import { canReadCheckoutOrder } from '../private/checkoutAccess';
import { isOpenOrder } from '../private/orderLinks';

export const resumePaymentAttempt = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders'), tillId: v.string(), ...paymentTabArgs },
  handler: async (ctx, args) => {
    try {
      assertTillId(args.tillId);
      const order = await paymentOrder(ctx, args.orderId, ctx.staff);
      if (!order.activeAttemptId) return { status: 'none' as const };
      const attempt = await paymentGet(ctx, order.activeAttemptId);
      if (!attempt) throw new Error('The order has a missing payment attempt.');
      if (!await ownsPaymentAttempt(attempt, ctx.staff, args)) {
        return { status: 'in_progress_elsewhere' as const, ...attemptOwnerView(attempt) };
      }
      const collection = attempt.legs.find(needsPaymentCheck);
      const giveBack = attempt.resolution?.giveBackLegs.find(needsPaymentCheck);
      return {
        status: 'resume' as const, attempt: attemptView(attempt), ...recoveryView(attempt, order),
        checkPrevious: collection ? { kind: 'collection' as const, leg: collection } :
          giveBack ? { kind: 'give_back' as const, leg: giveBack } : null,
      };
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return paymentRefusal(error);
    }
  },
});

/**
 * Whether Checkout may come back to the bill this tab was on: still open, this person's to read, and not being paid by a
 * guest online or on another till or tab. The id comes from the browser, so a bad one is only a no.
 */
export const mayReopen = staffQuery({
  capability: 'checkout',
  args: { orderId: v.string(), tillId: v.string(), ...paymentTabArgs },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const orderId = ctx.db.normalizeId('orders', args.orderId);
    const order = orderId && await ctx.db.get(orderId);
    if (!order || !canReadCheckoutOrder(ctx.staff, order) || !isOpenOrder(order) || order.activeOnlineAttemptId) return false;
    if (!order.activeAttemptId) return true;
    const attempt = await ctx.db.get(order.activeAttemptId);
    return attempt !== null && await ownsPaymentAttempt(attempt, ctx.staff, args);
  },
});
