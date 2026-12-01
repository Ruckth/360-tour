import { ConvexError, v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { canReadCheckoutOrder, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { readCommerceSettings, readDefaultBranch } from '../commerce/model';
import { assertMoney } from '../shared/money';
import { coversBranch, creditAllowed, creditPayer, spendableCredit } from './private/creditSpend';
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

/** The order's selling branch (its own, else the default), if this staff member works there. */
async function sellingBranch(ctx: QueryCtx, actor: StaffActor, order: Doc<'orders'>) {
  const branch = order.stockBranchId ? await readOrderProjection(ctx, () => ctx.db.get(order.stockBranchId!)) : await readDefaultBranch(ctx);
  return branch && branch.state !== 'archived' && coversBranch(actor, branch._id) ? branch : null;
}

/**
 * The order's own payer's credit at its selling branch, amount only: what the Credit tender may take
 * (primary account first, at most two). Null when credit is off for this staff member, the order has
 * no payer, isn't readable, or sells at a branch they don't work at; `merging` while the payer's
 * profiles are being merged (spending waits). `customerId` and `branchId` say whose and where, so a
 * screen's choice to use it resets when either changes.
 */
export const payerCredit = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders') },
  handler: async (ctx, { orderId }) => {
    const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
    if (!order || !canReadCheckoutOrder(ctx.staff, order) || !order.customerId) return null;
    if (!await creditOpen(ctx, ctx.staff)) return null;
    const branch = await sellingBranch(ctx, ctx.staff, order);
    if (!branch) return null;
    const where = { customerId: order.customerId, branchId: branch._id };
    try {
      const payer = await creditPayer(ctx, order);
      return { available: (await spendableCredit(ctx, payer._id, branch._id)).available, merging: false, ...where };
    } catch (error) {
      if (error instanceof ConvexError && (error.data as { code?: string })?.code === 'credit_merging') return { available: 0, merging: true, ...where };
      if (error instanceof ConvexError) return null;
      throw error;
    }
  },
});

/** Most one top-up may add. */
const TOP_UP_MAX = 100_000_00;

/**
 * Adds a credit top-up row for the order's payer: a custom amount, paid like any row, added to the
 * payer's credit at the selling branch once the bill is paid. Needs a payer on the order, and credit
 * switched on for this staff member on new payments.
 */
export const addCreditTopUp = staffMutation({
  capability: 'checkout',
  args: { ...swapOwnerArgs, orderId: v.id('orders'), amount: v.number() },
  handler: async (ctx, args) => {
    if (!await creditOpen(ctx, ctx.staff)) throw new ConvexError('Credit is switched off at this till.');
    assertMoney(args.amount, 'Top-up');
    if (args.amount > TOP_UP_MAX) throw new ConvexError('A top-up is at most ฿100,000.');
    const order = await orderForWrite(ctx, { orderId: args.orderId, swapOwner: args.swapOwner }, ctx.staff);
    if (!await sellingBranch(ctx, ctx.staff, order)) throw new ConvexError({ code: 'BRANCH_FORBIDDEN', message: "You don't have access to this branch." });
    const payer = order.customerId ? await ctx.db.get(order.customerId) : null;
    if (!payer || payer.mergedInto || payer.archivedAt) throw new ConvexError('Choose the guest who gets the credit first.');
    await assertRoom(ctx, order._id);
    const line = { kind: 'voucher' as const, name: 'Credit top-up', unitPrice: args.amount, catalogUnitPrice: args.amount, currency: CURRENCY, qty: 1, topUp: true as const };
    const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, createdAt: Date.now() });
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, ctx.staff.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
    return { orderId: order._id, lineId };
  },
});
