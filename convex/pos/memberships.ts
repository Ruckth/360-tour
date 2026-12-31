import { ConvexError, v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import { deskCustomerQuery, staffMutation, staffQuery } from '../auth/model';
import { readCommerceSettings } from '../commerce/model';
import { checkPlanTerms, membershipBenefit, membershipCategory, MEMBERSHIP_CATEGORIES, memberShares, memberSharesMatch } from '../shared/membership';
import { resortTodayIso } from '../shared/time';
import { openCustomer, reachReader, requireReach } from './private/customerScope';
import {
  activeMemberships, assertNoCurrentMembership, MEMBERSHIP_SWITCHED_OFF, membershipSaleLines, membershipSellable, membershipsOn,
  membershipMergePending, membershipState, quoteMemberShares, saleStands,
} from './private/membershipModel';
import { orderLines } from './private/orderLines';
import { assertRoom, CURRENCY, editableOrder, lineSnapshot, logOrder, orderForWrite, refreshOrder, swapOwnerArgs } from './private/orderModel';
import { canReadCheckoutOrder } from './private/checkoutAccess';

/**
 * Paid memberships (Customers Phase 4d): the owner's plans (Settings › Checkout rules), the sale at
 * Checkout and the profile's Membership card. Behind the `memberships` sale switch (absent reads Off).
 */

const category = v.union(...MEMBERSHIP_CATEGORIES.map(value => v.literal(value)));
const planTerms = { name: v.string(), price: v.number(), durationMonths: v.number(), discountPercent: v.number(), categories: v.array(category) };
const planView = v.object({
  _id: v.id('membershipPlans'), ...planTerms, archived: v.boolean(), benefit: v.string(),
});
type Plan = Doc<'membershipPlans'>;
const toView = (plan: Plan) => ({
  _id: plan._id, name: plan.name, price: plan.price, durationMonths: plan.durationMonths, discountPercent: plan.discountPercent,
  categories: plan.categories, archived: plan.archivedAt !== undefined, benefit: membershipBenefit(plan),
});
/** Plans are few: the owner sets them up by hand. */
const PLANS_READ = 100;

/** Settings › Checkout rules: every plan, current first. Owners and managers read; only the owner (settings) changes them. */
export const listPlans = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({ plans: v.array(planView), canEdit: v.boolean() }),
  handler: async ctx => {
    const plans = await ctx.db.query('membershipPlans').order('desc').take(PLANS_READ);
    return {
      plans: plans.sort((a, b) => Number(a.archivedAt !== undefined) - Number(b.archivedAt !== undefined)).map(toView),
      canEdit: ctx.staff.capabilities.settings,
    };
  },
});

/** A new plan. It never changes once created (sold memberships keep their terms anyway): stop selling it and create another. */
export const createPlan = staffMutation({
  capability: 'settings',
  args: planTerms,
  returns: v.id('membershipPlans'),
  handler: async (ctx, args) => {
    const terms = checkPlanTerms(args);
    const now = Date.now();
    return await ctx.db.insert('membershipPlans', { ...terms, createdAt: now, createdBy: ctx.staff.email, updatedAt: now });
  },
});

/** Stops (or resumes) selling a plan. Memberships already sold run to their end; a bill holding it can't be paid until it is removed. */
export const setPlanArchived = staffMutation({
  capability: 'settings',
  args: { planId: v.id('membershipPlans'), archived: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { planId, archived }) => {
    const plan = await ctx.db.get(planId);
    if (!plan) throw new ConvexError({ code: 'NOT_FOUND', message: 'Plan not found.' });
    const now = Date.now();
    await ctx.db.patch(planId, { archivedAt: archived ? plan.archivedAt ?? now : undefined, updatedAt: now });
    return null;
  },
});

const membershipView = v.object({
  name: v.string(), benefit: v.string(), discountPercent: v.number(), categories: v.array(category), startsOn: v.string(), endsOn: v.string(),
});
const viewOf = (membership: Doc<'customerMemberships'>) => ({
  name: membership.name, benefit: membershipBenefit(membership), discountPercent: membership.discountPercent,
  categories: membership.categories, startsOn: membership.startsOn, endsOn: membership.endsOn,
});

/**
 * Checkout's membership panel for an order: whether this staff member can sell a plan to its payer
 * (`plans`, empty otherwise), the payer's active membership, and `stale` when the rows' member prices
 * no longer match it (a membership bought, ended or merged since): payment is refused until they are
 * updated (`refreshMemberPrices`). Null when memberships are off or the order isn't readable.
 */
export const orderMembership = staffQuery({
  capability: 'checkout',
  args: {
    orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')),
    // The Checkout clock changes this key at resort midnight, refreshing the subscription.
    // The server date below determines eligibility.
    resortDate: v.optional(v.string()),
  },
  returns: v.union(v.null(), v.object({
    plans: v.array(planView), memberships: v.array(membershipView), stale: v.boolean(), selling: v.boolean(),
    merging: v.boolean(),
  })),
  handler: async (ctx, { orderId, customerId }) => {
    const order = orderId ? await ctx.db.get(orderId) : null;
    if (orderId && (!order || !canReadCheckoutOrder(ctx.staff, order))) return null;
    const settings = await readCommerceSettings(ctx);
    const lines = order?.status === 'draft' ? await orderLines(ctx, order._id) : [];
    if (!membershipsOn(settings)) {
      // Rows priced while the switch was on still need updating before payment.
      return lines.some(line => line.memberDiscount)
        ? { plans: [], memberships: [], stale: true, selling: false, merging: false }
        : null;
    }
    const payerId = order ? order.customerId : customerId;
    if (!payerId) {
      return lines.some(line => line.memberDiscount)
        ? { plans: [], memberships: [], stale: true, selling: false, merging: false }
        : null;
    }
    if (!order && !membershipSellable(settings, ctx.staff)) return null;
    // Checkout's ?customer= entry names anyone: someone with their own list only a customer they may bill.
    if (!order) await requireReach(ctx, ctx.staff, payerId, { created: true });
    // A customer-prefilled sale can begin with a membership. Without an order, return only
    // sale eligibility, and leave the member's current plan to Checkout on a readable order.
    const payer = await ctx.db.get(payerId);
    if (!order && (!payer || payer.mergedInto || payer.archivedAt)) return null;
    const merging = (!order || lines.some(line => membershipCategory(line) || line.membershipPlanId)) && await membershipMergePending(ctx, payerId);
    // eslint-disable-next-line convex-queries/no-clock -- prices: a membership's discount holds on the server's day
    const today = resortTodayIso();
    const active = await activeMemberships(ctx, payerId, today);
    const stale = order?.status === 'draft' && !memberSharesMatch(lines, memberShares(lines, active));
    const selling = membershipSaleLines(lines).length > 0;
    const sellable = (!order || order.status === 'draft') && payer && !payer.mergedInto && !payer.archivedAt &&
      !active.length && !merging && !selling && membershipSellable(settings, ctx.staff);
    // A payer someone with their own list doesn't reach: the bill's own price rows stay right, their plan is not told.
    const open = !order || await reachReader(ctx, ctx.staff).customer(payerId);
    const plans = sellable && open ? (await ctx.db.query('membershipPlans').withIndex('by_archivedAt', q => q.eq('archivedAt', undefined)).take(PLANS_READ)).map(toView) : [];
    return { plans, memberships: order && open ? active.map(viewOf) : [], stale, selling, merging };
  },
});

/**
 * Adds a membership sale row for the order's payer: the plan at its price, no discount or quantity.
 * Paying the bill starts the membership. Without `orderId` it starts the order with `customerId` as
 * payer (Checkout's ?customer= entry); with one, `customerId` (the payer the screen shows) must still
 * be the order's payer. Refused while the payer is a member, or when the bill already sells one.
 */
export const addMembershipSale = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), planId: v.id('membershipPlans') },
  returns: v.object({ orderId: v.id('orders'), lineId: v.id('orderLines') }),
  handler: async (ctx, args) => {
    if (!membershipSellable(await readCommerceSettings(ctx), ctx.staff)) throw new ConvexError(MEMBERSHIP_SWITCHED_OFF);
    if (!args.orderId && !args.customerId) throw new ConvexError('Choose the guest who becomes the member first.');
    const plan = await ctx.db.get(args.planId);
    if (!plan || plan.archivedAt !== undefined) throw new ConvexError({ code: 'membership_review', message: 'This plan is no longer sold.' });
    const order = await orderForWrite(ctx, { orderId: args.orderId, customerId: args.customerId, swapOwner: args.swapOwner }, ctx.staff);
    if (args.orderId && args.customerId && order.customerId !== args.customerId) {
      throw new ConvexError({ code: 'MEMBERSHIP_PAYER_CHANGED', message: 'The guest on this order changed. Review it again.' });
    }
    const payer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (!payer || payer.mergedInto || payer.archivedAt) throw new ConvexError('Choose the guest who becomes the member first.');
    if (membershipSaleLines(await orderLines(ctx, order._id)).length) throw new ConvexError({ code: 'membership_review', message: 'Sell one membership per bill.' });
    if (await membershipMergePending(ctx, payer._id)) {
      throw new ConvexError({ code: 'membership_review', message: 'Finish the in-progress customer merge before selling a membership.' });
    }
    await assertNoCurrentMembership(ctx, payer._id);
    await assertRoom(ctx, order._id);
    const line = {
      kind: 'extra' as const, name: `Membership · ${plan.name}`, detail: `${plan.durationMonths} month${plan.durationMonths === 1 ? '' : 's'} · ${membershipBenefit(plan)}`,
      unitPrice: plan.price, catalogUnitPrice: plan.price, currency: CURRENCY, qty: 1, membershipPlanId: plan._id,
    };
    const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, createdAt: Date.now() });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
    return { orderId: order._id, lineId };
  },
});

/** Brings an unpaid order's member prices up to date with the payer's memberships now (and the coupon with them). */
export const refreshMemberPrices = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, orderId: v.id('orders') },
  returns: v.null(),
  handler: async (ctx, { orderId, swapOwner }) => {
    const order = await editableOrder(ctx, orderId, ctx.staff, swapOwner);
    const lines = await orderLines(ctx, order._id);
    if (memberSharesMatch(lines, await quoteMemberShares(ctx, order, lines))) return null;
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'member_prices_updated', {});
    return null;
  },
});

/**
 * The profile's Membership card (company-wide staff with Customers): the active membership, if any,
 * and the latest ones with their state. Separate from the earned value tier.
 */
export const customerMembership = deskCustomerQuery({
  capability: 'customers',
  permission: 'money',
  args: { customerId: v.id('customers'), resortDate: v.optional(v.string()) },
  returns: v.object({
    active: v.array(v.object({ ...membershipView.fields, id: v.id('customerMemberships') })),
    history: v.array(v.object({ ...membershipView.fields, id: v.id('customerMemberships'), state: v.union(v.literal('active'), v.literal('expired'), v.literal('ended'), v.literal('upcoming')) })),
    selling: v.boolean(),
  }),
  handler: async (ctx, { customerId }) => {
    await openCustomer(ctx, ctx.staff, 'money', customerId);
    // eslint-disable-next-line convex-queries/no-clock -- prices: a membership's discount holds on the server's day
    const today = resortTodayIso();
    const rows = await ctx.db.query('customerMemberships').withIndex('by_customerId_and_endsOn', q => q.eq('customerId', customerId)).order('desc').take(10);
    const history = [];
    const active = await activeMemberships(ctx, customerId, today);
    const activeIds = new Set(active.map(row => row._id));
    for (const row of rows) {
      const state = activeIds.has(row._id) ? 'active' as const : membershipState(row, await saleStands(ctx, row), today);
      history.push({ ...viewOf(row), id: row._id, state });
    }
    return {
      active: active.map(row => ({ ...viewOf(row), id: row._id })),
      history,
      selling: membershipsOn(await readCommerceSettings(ctx)),
    };
  },
});
