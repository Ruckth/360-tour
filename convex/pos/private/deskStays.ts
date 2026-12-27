// invariant-only: the plain Error here is a broken link between an order and its payment, not something staff can fix.
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import { openOrderCharging } from './orderLinks';
import { paymentEvidence, paymentGet } from './tillPayments';

/*
 * A stay is collected in one place at a time: at the desk, on the bill whose payment covers it, or by the
 * guest online. A desk payment claims its stays before staff are told to collect.
 */

const deskCollecting = 'The front desk is collecting this payment. Please check with the desk.';

async function assertDeskOrderReleased(ctx: QueryCtx, order: Doc<'orders'>, bookingId: Id<'bookings'>, source: 'charging' | 'reserved') {
  if (!order.activeAttemptId) return;
  const attempt = await paymentGet(ctx, order.activeAttemptId);
  if (!attempt || attempt.orderId !== order._id) throw new Error('The desk payment needs review.');
  // A swap can put an already collected tender toward a newly attached stay before recovery starts.
  if (source === 'charging' || !attempt.stayBookingIds || attempt.stayBookingIds.includes(bookingId)) {
    const evidence = await paymentEvidence(ctx, attempt);
    if (evidence.check.length || evidence.kept.length) throw new ConvexError(deskCollecting);
  }
}

/** Read both new reservations and pre-existing open orders in the same transaction that opens Stripe. */
export async function assertDeskStayReleased(ctx: QueryCtx, booking: Doc<'bookings'>) {
  const charging = await openOrderCharging(ctx, { bookingId: booking._id });
  if (charging) await assertDeskOrderReleased(ctx, charging, booking._id, 'charging');
  if (booking.deskCollectionOrderId && booking.deskCollectionOrderId !== charging?._id) {
    const reserved = await paymentGet(ctx, booking.deskCollectionOrderId);
    if (reserved) await assertDeskOrderReleased(ctx, reserved, booking._id, 'reserved');
  }
}

export async function reserveAttemptStays(ctx: MutationCtx, attempt: Doc<'paymentAttempts'>, stays: Doc<'bookings'>[]) {
  const changed = stays.filter(stay => stay.deskCollectionOrderId !== attempt.orderId);
  // Attempt commands return refusals to the till. Check every previous claim before writing any of them.
  for (const stay of changed) {
    if (!stay.deskCollectionOrderId) continue;
    const previous = await paymentGet(ctx, stay.deskCollectionOrderId);
    if (previous) await assertDeskOrderReleased(ctx, previous, stay._id, 'reserved');
  }
  reserveWrites(ctx, changed.length);
  for (const stay of changed) await ctx.db.patch(stay._id, { deskCollectionOrderId: attempt.orderId });
  // Keep unscoped historical attempts conservative across recovery.
  return attempt.stayBookingIds && [...new Set([...attempt.stayBookingIds, ...stays.map(stay => stay._id)])];
}
