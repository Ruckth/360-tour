import { scheduleOrderCommission } from '../../services/model';
import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { staffMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { refuse } from '../../shared/refuse';
import { isSellerLine } from '../../shared/staffPay/lines';
import { canReadCheckoutOrder } from '../private/checkoutAccess';
import { correctionReplay, logOrder } from '../private/orderModel';
import { orderAllows } from '../private/orderStates';

const REASON_MAX = 300;
/** Lines one press can give the same seller: as many as Pay › Month lists. */
const LINES_AT_ONCE = 50;

type Change = { orderId: Id<'orders'>; lineId: Id<'orderLines'>; expectedSellerId: Id<'staff'> | null; sellerId: Id<'staff'>; reason: string; idempotencyKey: string };

async function changeSeller(ctx: MutationCtx, actor: Parameters<typeof canReadCheckoutOrder>[0] & { email: string }, args: Change) {
  if (!flags.staffPay()) refuse('STAFF_PAY_OFF', 'Staff pay is switched off.');
  const order = await ctx.db.get(args.orderId);
  if (!order || !canReadCheckoutOrder(actor, order)) refuse('ORDER_NOT_FOUND', 'Order not found');
  const { key, existing } = await correctionReplay(ctx, order._id, args.idempotencyKey, 'seller');
  if (existing) {
    if (existing.lineId !== args.lineId || existing.sellerAfter !== args.sellerId || (existing.sellerBefore ?? null) !== args.expectedSellerId) {
      refuse('CORRECTION_KEY_REUSED', 'This change was already used for something else. Start again.');
    }
    return { replayed: true };
  }
  if (!orderAllows('receipt', order.status)) refuse('ORDER_NOT_PAID', 'Only a paid bill’s seller is changed here.');
  const line = await ctx.db.get(args.lineId);
  if (!line || line.orderId !== order._id) refuse('LINE_NOT_FOUND', 'Item not found on this bill');
  if (!isSellerLine(line)) refuse('NOT_SELLER_LINE', 'Only sold items have a seller. A service keeps its therapist.');
  const reason = args.reason.trim();
  if (!reason || reason.length > REASON_MAX) refuse('INVALID_REASON', `Give a reason of up to ${REASON_MAX} characters.`);
  const seller = await ctx.db.get(args.sellerId);
  if (!seller || seller.status !== 'active') refuse('STAFF_NOT_ACTIVE', 'Staff member not found');
  if ((line.sellerId ?? null) !== args.expectedSellerId) {
    refuse('SELLER_CHANGED', 'Who sold this changed since you opened it. Check the bill and try again.');
  }
  if (line.sellerId === seller._id) refuse('SELLER_UNCHANGED', `${seller.name} is already the seller.`);
  const previous = line.sellerId ? await ctx.db.get(line.sellerId) : null;
  const now = Date.now();
  // The money revision it was made on: a seller change produces none of its own.
  await ctx.db.insert('orderCorrections', {
    orderId: order._id, sequence: order.correctionRevision ?? 0, kind: 'seller', reason, actor: actor.email, recordedAt: now, idempotencyKey: key,
    lineId: line._id, sellerBefore: line.sellerId ?? null, sellerAfter: seller._id,
  });
  await ctx.db.patch(line._id, { sellerId: seller._id });
  await ctx.db.patch(order._id, { updatedAt: now });
  await logOrder(ctx, order._id, actor.email, 'seller_changed', {
    reason, before: { name: line.name, seller: previous?.name ?? 'No seller' }, after: { name: line.name, seller: seller.name },
  });
  await scheduleOrderCommission(ctx, order._id, now, 'seller_change', actor.email, line._id);
  return { replayed: false };
}

/**
 * Staff pay: who sold a row on a paid bill, changed by a manager or the owner with a reason. The
 * issued receipt never prints a seller and stays as it is; the change is an `orderCorrections` row
 * (`seller`, before and after) and an entry in the order's history. It moves no money, so it does
 * not advance the order's `correctionRevision` (an open refund or return stays valid) and is not
 * counted as a payment correction. `expectedSellerId` is the seller the manager saw (null: none);
 * a row changed since then is refused. A retry with the same key returns the first result.
 */
export const changePaidSeller = staffMutation({
  capability: 'approve',
  args: {
    orderId: v.id('orders'), lineId: v.id('orderLines'), expectedSellerId: v.union(v.id('staff'), v.null()), sellerId: v.id('staff'),
    reason: v.string(), idempotencyKey: v.string(),
  },
  returns: v.object({ replayed: v.boolean() }),
  handler: (ctx, args) => changeSeller(ctx, ctx.staff, args),
});

/**
 * The same seller for several paid rows that have none, each checked and kept exactly as one change is: all of them
 * or none. A retry with the same key changes nothing again.
 */
export const changePaidSellers = staffMutation({
  capability: 'approve',
  args: { lines: v.array(v.object({ orderId: v.id('orders'), lineId: v.id('orderLines') })), sellerId: v.id('staff'), reason: v.string(), idempotencyKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { lines, idempotencyKey, ...change }) => {
    if (!lines.length || lines.length > LINES_AT_ONCE || new Set(lines.map(line => line.lineId)).size !== lines.length) refuse('INVALID_LINES', `Choose 1–${LINES_AT_ONCE} items, each once.`);
    for (const line of lines) await changeSeller(ctx, ctx.staff, { ...line, ...change, expectedSellerId: null, idempotencyKey: `${idempotencyKey}:${line.lineId}` });
    return null;
  },
});
