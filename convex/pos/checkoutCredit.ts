import { ConvexError, v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { canReadCheckoutOrder, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { readCommerceSettings } from '../commerce/model';
import { assertMoney } from '../shared/money';
import { coversBranch, creditAllowed, creditBranchId, creditPayer, spendableCredit } from './private/creditSpend';
import { assertRoom, CURRENCY, lineSnapshot, logOrder, orderForWrite, refreshOrder, swapOwnerArgs } from './private/orderModel';
import { readOrderProjection } from './private/orderLifecycle';

/**
 * Prepaid guest credit at Checkout (Customers Phase 4c-b): the payer's credit to spend, and a top-up
 * row. Behind the `credit` sale switch (off by default) and the new payments panel. Amounts only:
 * no credit account id reaches the browser, and spending names an amount the server resolves.
 */

/** Whether this staff member may use credit now: the switch is on for them and the till is on new payments. */
async function creditOpen(ctx: QueryCtx, actor: StaffActor) {
  const settings = await readCommerceSettings(ctx);
  return settings.paymentsMode === 'attempts' && !(settings.cutover && !settings.cutover.activatedAt) && creditAllowed(settings, actor);
}

/**
 * The order's credit selling branch (see `creditBranchId`: its stock or pinned credit branch, else the
 * screen's working branch, else the default), if it is active and this staff member works there.
 */
async function sellingBranch(ctx: QueryCtx, actor: StaffActor, order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'>, preferred?: Id<'branches'>) {
  const id = await creditBranchId(ctx, order, preferred);
  const branch = id ? await readOrderProjection(ctx, () => ctx.db.get(id)) : null;
  return branch && branch.state === 'active' && coversBranch(actor, branch._id) ? branch : null;
}

/**
 * The order's own payer's credit at its selling branch, amount only: what the Credit tender may take
 * from their one funded account there. `branchId`: the screen's working branch, used when the order
 * has no stock branch or pinned credit branch (a pinned branch takes precedence). Null when credit
 * is off for this staff member, the order has no payer, isn't readable, or sells at a branch they
 * don't work at; `merging` while the payer's profiles are being merged (spending waits).
 * `customerId` and `branchId` say whose and where (send both back when spending, and reset a
 * screen's choice when either changes). `goodwill`: how much of `available` is adjusted credit,
 * spent first as a discount: only the part of a credit amount past it is a paid credit tender, which
 * takes one of the bill's payment rows (`COMMERCE_LIMITS.sale.paymentRows`, shared with external tenders).
 */
export const payerCredit = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders'), branchId: v.optional(v.id('branches')) },
  handler: async (ctx, { orderId, branchId: preferred }) => {
    const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
    if (!order || !canReadCheckoutOrder(ctx.staff, order) || !order.customerId) return null;
    if (!await creditOpen(ctx, ctx.staff)) return null;
    const branch = await sellingBranch(ctx, ctx.staff, order, preferred);
    if (!branch) return null;
    const where = { customerId: order.customerId, branchId: branch._id };
    try {
      const payer = await creditPayer(ctx, order);
      const { available, goodwill } = await spendableCredit(ctx, payer._id, branch._id);
      return { available, goodwill, merging: false, ...where };
    } catch (error) {
      if (error instanceof ConvexError && (error.data as { code?: string })?.code === 'credit_merging') return { available: 0, goodwill: 0, merging: true, ...where };
      if (error instanceof ConvexError) return null;
      throw error;
    }
  },
});

/** Most one top-up may add. */
const TOP_UP_MAX = 100_000_00;

/**
 * Adds a credit top-up row for the order's payer: a custom amount, paid like any row, added to the
 * payer's credit at the selling branch once the bill is paid. Without `orderId` it starts the order
 * with `customerId` as its payer in the same transaction (Checkout's ?customer= entry); with one,
 * `customerId` (the payer the screen shows) must still be the order's payer. `branchId`: the
 * screen's working branch, used when the order has no stock branch or pinned credit branch (refused
 * with `BRANCH_CHANGED` when it differs from one); the selling branch is pinned to the order with the row. Needs credit switched on for this staff member
 * on new payments, and access to the selling branch.
 */
export const addCreditTopUp = staffMutation({
  capability: 'checkout',
  args: {
    ...swapOwnerArgs, orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')),
    branchId: v.optional(v.id('branches')), amount: v.number(),
  },
  handler: async (ctx, args) => {
    if (!await creditOpen(ctx, ctx.staff)) throw new ConvexError('Credit is switched off at this till.');
    assertMoney(args.amount, 'Top-up');
    if (args.amount > TOP_UP_MAX) throw new ConvexError('A top-up is at most ฿100,000.');
    if (!args.orderId && !args.customerId) throw new ConvexError('Choose the guest who gets the credit first.');
    const order = await orderForWrite(ctx, { orderId: args.orderId, customerId: args.customerId, swapOwner: args.swapOwner }, ctx.staff);
    // A screen still showing another payer never tops up the guest now linked.
    if (args.orderId && args.customerId && order.customerId !== args.customerId) {
      throw new ConvexError({ code: 'CREDIT_PAYER_CHANGED', message: 'The guest on this order changed. Review it again.' });
    }
    // A branch another write pinned (stock, or an earlier top-up) is never swapped for the screen's.
    const pinned = order.stockBranchId ?? order.creditBranchId;
    if (args.branchId && pinned && pinned !== args.branchId) {
      throw new ConvexError({ code: 'BRANCH_CHANGED', message: 'This order sells at another branch. Review it again.' });
    }
    const branch = await sellingBranch(ctx, ctx.staff, order, args.branchId);
    if (!branch) throw new ConvexError({ code: 'BRANCH_FORBIDDEN', message: "You don't have access to this branch." });
    const payer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (!payer || payer.mergedInto || payer.archivedAt) throw new ConvexError('Choose the guest who gets the credit first.');
    await assertRoom(ctx, order._id);
    // The row's credit goes to this branch: it stays pinned while the order has a top-up row, even
    // once a stock branch is released with the order's last product.
    if (order.creditBranchId !== branch._id) await ctx.db.patch(order._id, { creditBranchId: branch._id });
    const line = { kind: 'voucher' as const, name: 'Credit top-up', unitPrice: args.amount, catalogUnitPrice: args.amount, currency: CURRENCY, qty: 1, topUp: true as const };
    const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, createdAt: Date.now() });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
    return { orderId: order._id, lineId };
  },
});
