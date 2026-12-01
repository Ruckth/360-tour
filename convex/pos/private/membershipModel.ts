import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { readCommerceSettings, type CommerceSettings } from '../../commerce/model';
import { membershipCategory, membershipEndsOn, memberShares, memberSharesMatch, type MemberLine } from '../../shared/membership';
import { lineNet, MAX_ORDER_REFUNDS } from '../../shared/orderMath';
import { resortTodayIso } from '../../shared/time';
import { readOrderProjection } from './orderLifecycle';

/**
 * Paid memberships (Customers Phase 4d). Plans live in `membershipPlans`; a sale row (`extra` with
 * `membershipPlanId`) starts a `customerMemberships` row for the payer when the bill is paid. While
 * active, the payer's open orders carry its percent on eligible rows (`orderLines.memberDiscount`),
 * recomputed with the coupon on every edit (refreshOrder) and checked again at payment, then frozen.
 */

type ReadCtx = QueryCtx | MutationCtx;
type Line = Doc<'orderLines'>;
type Membership = Doc<'customerMemberships'>;

/** Memberships read for one customer: one is active at a time, more only after a merge. */
const MEMBERSHIPS_READ = 20;
/** Memberships a merge batch moves. */
export const MEMBERSHIP_MERGE_BATCH = 50;

export const MEMBERSHIP_SWITCHED_OFF = 'Memberships are switched off at this till.';

/** Member prices apply while the `memberships` switch is on (for anyone) on new payments. */
export function membershipsOn(settings: Pick<CommerceSettings, 'saleSwitches' | 'paymentsMode' | 'cutover'>) {
  return (settings.saleSwitches.memberships ?? 'off') !== 'off' && settings.paymentsMode === 'attempts' && !(settings.cutover && !settings.cutover.activatedAt);
}

/** Whether this staff member may sell a plan: the switch allows their role. */
export function membershipSellable(settings: Pick<CommerceSettings, 'saleSwitches' | 'paymentsMode' | 'cutover'>, actor: Pick<StaffActor, 'role'>) {
  const flag = settings.saleSwitches.memberships ?? 'off';
  return membershipsOn(settings) && (flag === 'everyone' || (flag === 'managers' && actor.role !== 'cashier'));
}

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

export function membershipState(membership: Pick<Membership, 'startsOn' | 'endsOn'>, stands: boolean, today: string) {
  if (!stands) return 'ended' as const;
  if (today > membership.endsOn) return 'expired' as const;
  if (today < membership.startsOn) return 'upcoming' as const;
  return 'active' as const;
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

/** The member percent each row of an unpaid order should carry now: none without a payer or with the switch off. */
export async function quoteMemberShares(ctx: ReadCtx, order: Pick<Doc<'orders'>, 'customerId'>, lines: readonly MemberLine[], settings?: CommerceSettings, today?: string) {
  const eligible = order.customerId ? lines.filter(line => membershipCategory(line)) : [];
  const resolved = settings ?? await readCommerceSettings(ctx);
  if (!order.customerId || !membershipsOn(resolved) || !eligible.length) return new Map<string, { membershipId: Id<'customerMemberships'>; percent: number }>();
  return memberShares(eligible, await activeMemberships(ctx, order.customerId, today));
}

/** Only changed rows are written; the in-memory rows follow, so totals computed next agree. */
export async function writeMemberShares(ctx: MutationCtx, lines: Line[], shares: ReadonlyMap<string, { membershipId: Id<'customerMemberships'>; percent: number }>) {
  for (const line of lines) {
    const want = shares.get(line._id);
    const have = line.memberDiscount;
    if (want ? have?.membershipId === want.membershipId && have.percent === want.percent : !have) continue;
    await ctx.db.patch(line._id, { memberDiscount: want });
    line.memberDiscount = want;
  }
}

/** Refreshes an unpaid order's member prices (refreshOrder, before the coupon reads its base). */
export async function refreshMemberShares(ctx: MutationCtx, order: Pick<Doc<'orders'>, 'customerId'>, lines: Line[]) {
  // Nothing to read or write for an order that never had member prices and can't get any.
  if (!order.customerId && !lines.some(line => line.memberDiscount)) return;
  await writeMemberShares(ctx, lines, await quoteMemberShares(ctx, order, lines));
}

/** Whether an unpaid order's member prices differ from what its payer's memberships give now (after a payer change). */
export async function memberPricesStale(ctx: ReadCtx, orderId: Id<'orders'>) {
  const order = await ctx.db.get(orderId);
  if (!order || order.status !== 'draft') return false;
  const lines = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(100);
  return !memberSharesMatch(lines, await quoteMemberShares(ctx, order, lines));
}

/** The order's membership sale rows; Checkout allows one. */
export const membershipSaleLines = (lines: readonly Line[]) => lines.filter(line => line.membershipPlanId);

/** Whether the payer could buy a membership now: none active or still to come. */
export async function assertNoCurrentMembership(ctx: ReadCtx, customerId: Id<'customers'>, today = resortTodayIso()) {
  const current = await readOrderProjection(ctx, () => ctx.db.query('customerMemberships')
    .withIndex('by_customerId_and_endsOn', q => q.eq('customerId', customerId).gte('endsOn', today)).take(MEMBERSHIPS_READ + 1));
  if (current.length > MEMBERSHIPS_READ) throw new ConvexError({ code: 'membership_review', message: 'Review this customer’s membership history before taking payment.' });
  for (const membership of current) {
    if (await saleStands(ctx, membership)) {
      throw new ConvexError({ code: 'membership_active', message: `This guest is already a member (${membership.name}, until ${membership.endsOn}). A membership can't be renewed before it ends.` });
    }
  }
}

export async function membershipMergePending(ctx: ReadCtx, customerId: Id<'customers'>) {
  return Boolean(await readOrderProjection(ctx, () => ctx.db.query('customerMergeJobs')
    .withIndex('by_destinationId_and_status', q => q.eq('destinationId', customerId).eq('status', 'running')).first()));
}

/**
 * Payment check (start, settlement and the direct panel alike): member prices are what the payer's
 * memberships give now, and a sale row still sells an active plan, at its price, to a payer who has
 * none. Read-only; refuses with a typed code Checkout explains.
 */
export async function checkMembershipPayment(ctx: ReadCtx, order: Doc<'orders'>, lines: readonly Line[], settings: CommerceSettings, today = resortTodayIso()) {
  const sales = membershipSaleLines(lines);
  if (order.customerId && membershipsOn(settings) && (sales.length || lines.some(line => membershipCategory(line))) &&
      await membershipMergePending(ctx, order.customerId)) {
    throw new ConvexError({ code: 'membership_review', message: 'Finish the in-progress customer merge before taking payment.' });
  }
  const shares = await quoteMemberShares(ctx, order, lines, settings, today);
  if (!memberSharesMatch(lines, shares)) {
    throw new ConvexError({ code: 'membership_changed', message: "The guest's member prices changed. Update the prices before taking payment." });
  }
  if (!sales.length) return;
  if (!membershipsOn(settings)) throw new ConvexError({ code: 'sale_disabled', message: 'Memberships are switched off for new sales. Remove the membership before paying.' });
  if (sales.length > 1) throw new ConvexError({ code: 'membership_review', message: 'Sell one membership per bill.' });
  const [line] = sales;
  if (!order.customerId) throw new ConvexError({ code: 'membership_review', message: 'Choose the guest who becomes the member first.' });
  const payer = await readOrderProjection(ctx, () => ctx.db.get(order.customerId!));
  if (!payer || payer.archivedAt || payer.mergedInto) throw new ConvexError({ code: 'membership_review', message: 'Choose an active guest who becomes the member.' });
  const plan = await readOrderProjection(ctx, () => ctx.db.get(line.membershipPlanId!));
  if (!plan || plan.archivedAt !== undefined) throw new ConvexError({ code: 'membership_review', message: 'This plan is no longer sold. Remove it from the bill.' });
  if (line.qty !== 1 || line.discount || line.priceOverride || line.couponDiscount || line.memberDiscount || line.unitPrice !== plan.price || line.catalogUnitPrice !== plan.price) {
    throw new ConvexError({ code: 'membership_review', message: 'Sell a membership at its plan price, without a discount.' });
  }
  await assertNoCurrentMembership(ctx, order.customerId, today);
}

/** At settlement: starts the payer's membership for each sale row (at most one), with the plan's terms as sold. */
export async function issueMemberships(ctx: MutationCtx, order: Doc<'orders'>, lines: readonly Line[], actor: Pick<StaffActor, 'email'>, now: number) {
  for (const line of membershipSaleLines(lines)) {
    const plan = await ctx.db.get(line.membershipPlanId!);
    if (!plan || !order.customerId) throw new ConvexError({ code: 'membership_review', message: 'Review the membership before taking payment.' });
    if (await ctx.db.query('customerMemberships').withIndex('by_lineId', q => q.eq('lineId', line._id)).first()) continue;
    const startsOn = resortTodayIso(now);
    await ctx.db.insert('customerMemberships', {
      customerId: order.customerId, planId: plan._id, name: plan.name, price: plan.price, durationMonths: plan.durationMonths,
      discountPercent: plan.discountPercent, categories: plan.categories, startsOn, endsOn: membershipEndsOn(startsOn, plan.durationMonths),
      orderId: order._id, lineId: line._id, soldAt: now, soldBy: actor.email,
    });
  }
}

/** One merge batch: re-points the merged profile's memberships to the kept customer, unchanged otherwise. */
export async function moveMemberships(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'> }, limit = MEMBERSHIP_MERGE_BATCH) {
  const rows = await ctx.db.query('customerMemberships').withIndex('by_customerId_and_endsOn', q => q.eq('customerId', job.sourceId)).take(limit + 1);
  for (const row of rows.slice(0, limit)) await ctx.db.patch(row._id, { customerId: job.destinationId });
  return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}
