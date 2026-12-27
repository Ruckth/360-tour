import { ConvexError } from 'convex/values';
import { markOrderChaseStale } from '../private/customerChaseQueue';
import { releaseCheckoutHolds } from '../../commerce/model';
import { holdsCreditBranch } from '../../shared/branchTypes';
import { staffMutation } from '../../auth/model';
import { reserveWrites } from '../../lib/readBudget';
import { assertActiveAttempt, attemptForOwner, attemptOwnerArgs, paymentError, paymentRefusal } from '../private/paymentAttempt';
import { paymentEvidence } from '../private/paymentRecovery';
import { orderLines } from '../private/orderLines';

export const cancelPaymentAttempt = staffMutation({
  capability: 'checkout',
  args: attemptOwnerArgs,
  handler: async (ctx, args) => {
    try {
      const { attempt, order } = await attemptForOwner(ctx, ctx.staff, args);
      if (attempt.status === 'cancelled') return { status: 'cancelled' as const, replayed: true };
      assertActiveAttempt(order, attempt);
      const { kept, check } = await paymentEvidence(ctx, attempt);
      if (check.length) paymentError('check_previous', 'Check the previous payment first.');
      if (kept.length) paymentError('payment_kept', 'Finish the sale or give back the money already taken.');
      await releaseCheckoutHolds(ctx, order._id, ctx.staff.email);
      reserveWrites(ctx, 2);
      await ctx.db.patch(attempt._id, { status: 'cancelled', updatedAt: Date.now() });
      // A credit branch only this payment pinned (it spent credit; nothing on the order holds it) is released with it.
      const releaseCredit = order.creditBranchId && !holdsCreditBranch(order, await orderLines(ctx, order._id));
      await ctx.db.patch(order._id, { activeAttemptId: undefined, hasItems: order.itemCount > 0, ...(releaseCredit ? { creditBranchId: undefined } : {}) });
      await markOrderChaseStale(ctx, order);
      return { status: 'cancelled' as const, replayed: false };
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      return paymentRefusal(error);
    }
  },
});
