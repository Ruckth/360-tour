import { ConvexError, v } from 'convex/values';
import { canReadCheckoutOrder, staffMutation, staffQuery } from '../auth/model';
import { readCommerceSettings, readDefaultBranch } from '../commerce/model';
import { assertMoney } from '../shared/money';
import { creditPayer, spendableCredit } from './private/creditSpend';
import { assertRoom, CURRENCY, lineSnapshot, logOrder, orderForWrite, refreshOrder, swapOwnerArgs } from './private/orderModel';
import { readOrderProjection } from './private/orderLifecycle';

/**
 * Prepaid guest credit at Checkout (Customers Phase 4c-b): the payer's credit to spend, and a top-up
 * row. Behind the `credit` sale switch (off by default) and the new payments panel. Amounts only:
 * no credit account id reaches the browser, and spending names an amount the server resolves.
 */

/** Whether this staff member may use credit now: the switch is on for them and the till is on new payments. */
async function creditOpen(ctx: Parameters<typeof readCommerceSettings>[0], role: string | null, approve: boolean) {
  const settings = await readCommerceSettings(ctx);
  const sale = settings.saleSwitches.credit ?? 'off';
  return settings.paymentsMode === 'attempts' && !(settings.cutover && !settings.cutover.activatedAt) &&
    (sale === 'everyone' || (sale === 'managers' && approve && role !== 'cashier'));
}

/**
 * The order's own payer's credit at its selling branch, amount only: what the Credit tender may take
 * (primary account first, at most two). Null when credit is off for this staff member, the order has
 * no payer or isn't readable; `merging` while the payer's profiles are being merged (spending waits).
 */
export const payerCredit = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders') },
  handler: async (ctx, { orderId }) => {
    const order = await readOrderProjection(ctx, () => ctx.db.get(orderId));
    if (!order || !canReadCheckoutOrder(ctx.staff, order) || !order.customerId) return null;
    if (!await creditOpen(ctx, ctx.staff.role, ctx.staff.capabilities.approve)) return null;
    const branch = order.stockBranchId ? await readOrderProjection(ctx, () => ctx.db.get(order.stockBranchId!)) : await readDefaultBranch(ctx);
    if (!branch) return null;
    try {
      const payer = await creditPayer(ctx, order);
      return { available: (await spendableCredit(ctx, payer._id, branch._id)).available, merging: false };
    } catch (error) {
      if (error instanceof ConvexError && (error.data as { code?: string })?.code === 'credit_merging') return { available: 0, merging: true };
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
    if (!await creditOpen(ctx, ctx.staff.role, ctx.staff.capabilities.approve)) throw new ConvexError('Credit is switched off at this till.');
    assertMoney(args.amount, 'Top-up');
    if (args.amount > TOP_UP_MAX) throw new ConvexError('A top-up is at most ฿100,000.');
    const order = await orderForWrite(ctx, { orderId: args.orderId, swapOwner: args.swapOwner }, ctx.staff);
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
