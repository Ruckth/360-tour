import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { lineNet, MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { resortTodayIso } from '../../shared/time';
import { readOrderProjection } from './orderLifecycle';

/**
 * Whether a paid membership still stands, and who holds one today (Customers Phase 4d). A leaf: no
 * commerce import, so pos/model can export it without an import cycle (guest invites read it).
 */

type ReadCtx = QueryCtx | MutationCtx;
type Membership = Doc<'customerMemberships'>;

/** Memberships read for one customer: one is active at a time, more only after a merge. */
export const MEMBERSHIPS_READ = 20;

/**
 * Whether a membership's sale still stands: its receipt is paid (not voided) and its row isn't fully
 * refunded or returned. A void or full refund ends the benefit from then on, without a write.
 */
export async function saleStands(ctx: ReadCtx, membership: Pick<Membership, 'orderId' | 'lineId'>) {
  const [order, line] = await Promise.all([
    readOrderProjection(ctx, () => ctx.db.get(membership.orderId)),
    readOrderProjection(ctx, () => ctx.db.get(membership.lineId)),
  ]);
  if (!order || order.status !== 'paid' || !line) return false;
  const paid = line.saleSnapshot?.paidShare ?? lineNet(line);
  const returned = line.saleSnapshot?.returnedAmount ?? 0;
  if (paid <= returned) return false;
  // Return items stores the amount on the sale snapshot and writes reporting mirrors. A direct
  // refund also exists for ordinary receipts that already have a modern sale snapshot.
  const refunds = await readOrderProjection(ctx, () => ctx.db.query('orderRefunds')
    .withIndex('by_lineId', q => q.eq('lineId', line._id)).take(MAX_ORDER_REFUNDS + 1));
  const directlyRefunded = refunds.reduce((sum, refund) => sum + (refund.returnId ? 0 : refund.amount), 0);
  return paid > returned + directlyRefunded;
}

/** The customer's memberships active today (ending today or later, started, sale standing). */
export async function activeMemberships(ctx: ReadCtx, customerId: Id<'customers'>, today = resortTodayIso()) {
  const current = await readOrderProjection(ctx, () => ctx.db.query('customerMemberships')
    .withIndex('by_customerId_and_endsOn', q => q.eq('customerId', customerId).gte('endsOn', today)).take(MEMBERSHIPS_READ + 1));
  if (current.length > MEMBERSHIPS_READ) throw new ConvexError({ code: 'membership_review', message: 'Review this customer’s membership history before taking payment.' });
  const active: Membership[] = [];
  for (const membership of current) {
    if (membership.startsOn <= today && await saleStands(ctx, membership)) active.push(membership);
  }
  return active;
}
