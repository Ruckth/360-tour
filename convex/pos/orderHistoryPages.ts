import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { type QueryCtx, type StaffActor, staffQuery } from '../auth/model';
import { orderRefundView } from './private/orderRefunds';
import { openOrderReturn } from './private/orderLifecycle';
import { isCredit } from '../shared/commerce';
import { seenOnArg } from '../shared/customerToday';
import { maskedCorrections } from './private/creditViews';
import { correctionsWithinReach, reachReader } from './private/customerScope';
import { canAccessCheckoutOrderBranch, canReadCheckoutOrder } from './private/checkoutAccess';

const args = { orderId: v.id('orders'), paginationOpts: paginationOptsValidator };

async function authorize(ctx: QueryCtx, actor: StaffActor, orderId: Id<'orders'>, numItems: number) {
  const order = await ctx.db.get(orderId);
  if (!order || !canAccessCheckoutOrderBranch(actor, order) || !canReadCheckoutOrder(actor, order) &&
      (order.status !== 'paid' || (await openOrderReturn(ctx, orderId))?.operator !== actor.tokenIdentifier)) {
    throw new ConvexError('Order not found');
  }
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > 50) throw new ConvexError('Page size must be 1–50');
}

/** Independent cursors preserve each ledger's ordering and original documents. */
export const corrections = staffQuery({
  capability: 'checkout', args: { ...args, ...seenOnArg }, handler: async (ctx, input) => {
  await authorize(ctx, ctx.staff, input.orderId, input.paginationOpts.numItems);
  // Staff pay: a seller change moves no money, so it is not a payment correction (order history shows it).
  const page = await ctx.db.query('orderCorrections').withIndex('by_orderId_and_sellerAfter_and_sequence', q =>
    q.eq('orderId', input.orderId).eq('sellerAfter', undefined)).order('desc').paginate(input.paginationOpts);
  // The same masked projection as the receipt: prepaid credit restorations name no account.
  return { ...page, page: await maskedCorrections(ctx, await correctionsWithinReach(reachReader(ctx, ctx.staff), page.page)) };
} });

export const audit = staffQuery({
  capability: 'checkout', args, handler: async (ctx, input) => {
  await authorize(ctx, ctx.staff, input.orderId, input.paginationOpts.numItems);
  return await ctx.db.query('orderAudit').withIndex('by_orderId_and_at', q => q.eq('orderId', input.orderId)).order('desc').paginate(input.paginationOpts);
} });

export const bookingRefunds = staffQuery({
  capability: 'checkout', args, handler: async (ctx, input) => {
  await authorize(ctx, ctx.staff, input.orderId, input.paginationOpts.numItems);
  const page = await ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', input.orderId)).order('desc').paginate(input.paginationOpts);
  return { ...page, page: page.page.map(row => ({ sourceType: 'booking' as const, ...row })) };
} });

export const appointmentRefunds = staffQuery({
  capability: 'checkout', args, handler: async (ctx, input) => {
  await authorize(ctx, ctx.staff, input.orderId, input.paginationOpts.numItems);
  const page = await ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', input.orderId)).order('desc').paginate(input.paginationOpts);
  return { ...page, page: page.page.map(row => ({ sourceType: 'appointment' as const, ...row })) };
} });

/** POS refund amounts are integer satang; source ledgers above use major currency units. */
export const orderRefunds = staffQuery({
  capability: 'checkout', args, handler: async (ctx, input) => {
  await authorize(ctx, ctx.staff, input.orderId, input.paginationOpts.numItems);
  const page = await ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', input.orderId)).order('desc').paginate(input.paginationOpts);
  // Refunds to prepaid credit name no account (Customers Phase 4c): each voucher on the page is read once.
  const credit = new Set<Id<'vouchers'>>();
  for (const id of new Set(page.page.flatMap(row => row.method === 'voucher' ? [row.voucherId] : []))) {
    const voucher = await ctx.db.get(id);
    if (voucher && isCredit(voucher)) credit.add(id);
  }
  return { ...page, page: page.page.map(row => {
    const view = orderRefundView(row);
    // A refund to credit's key names its account: it is left out with the id.
    const shown = row.method === 'voucher' && credit.has(row.voucherId) ? (({ idempotencyKey: _key, ...rest }) => (void _key, rest))(view) : view;
    return {
      ...shown,
      ...(row.returnId ? { returnId: row.returnId } : {}),
      ...(row.method === 'voucher' ? credit.has(row.voucherId) ? { credit: true as const } : { voucherId: row.voucherId } : {}),
    };
  }) };
} });
