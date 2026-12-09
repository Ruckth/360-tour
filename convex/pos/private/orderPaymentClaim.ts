// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { markOrderChaseStale } from './customerChaseQueue';

/**
 * W1b-1: one payment claim per bill. A till attempt (`activeAttemptId`) and a guest's online payment
 * (`activeOnlineAttemptId`) each lock the order, and never both at once: while either is open the
 * prices, rows and payer stay as reviewed and no other payment starts. A leaf module so every
 * guard (draft edits, till starts, direct and attempt settlement, recovery) can import it.
 */

type ClaimFields = Pick<Doc<'orders'>, 'activeAttemptId' | 'activeOnlineAttemptId'>;

export const ONLINE_PAYMENT_IN_PROGRESS = 'A guest is paying this bill online. Wait until that payment finishes or is closed before changing or taking payment for it.';

/** Either payment holds the order. */
export function paymentLocked(order: ClaimFields) {
  return Boolean(order.activeAttemptId || order.activeOnlineAttemptId);
}

/** Refuses staff edits and payments while a guest's online payment holds the order. */
export function assertNoOnlinePayment(order: ClaimFields) {
  if (order.activeOnlineAttemptId) throw new ConvexError({ code: 'online_payment_in_progress', message: ONLINE_PAYMENT_IN_PROGRESS });
}

/**
 * Takes the order for one online attempt. The caller has checked that nothing else holds it. The bill
 * leaves the Customers To chase amount while the guest pays (openBills: checkPayment), and returns on release.
 */
export async function claimOrderOnline(ctx: MutationCtx, order: Doc<'orders'>, attemptId: Id<'onlinePaymentAttempts'>) {
  if (paymentLocked(order)) throw new Error('The order already has a payment claim.');
  await ctx.db.patch(order._id, { activeOnlineAttemptId: attemptId });
  await markOrderChaseStale(ctx, order);
}

/** Compare-and-release: only the attempt that holds the claim can clear it. */
export async function releaseOrderClaim(ctx: MutationCtx, orderId: Id<'orders'>, attemptId: Id<'onlinePaymentAttempts'>) {
  const order = await ctx.db.get(orderId);
  if (order?.activeOnlineAttemptId !== attemptId) return false;
  await ctx.db.patch(orderId, { activeOnlineAttemptId: undefined });
  await markOrderChaseStale(ctx, order);
  return true;
}
