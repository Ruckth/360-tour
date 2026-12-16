import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { refuse } from '../../shared/refuse';
import { isSellerLine } from '../../shared/staffPay/lines';
import { canReadCheckoutOrder } from '../private/checkoutAccess';
import { correctionReplay, logOrder } from '../private/orderModel';
import { orderAllows } from '../private/orderStates';

const REASON_MAX = 300;

/**
 * Staff pay: who sold a row on a paid bill, changed by a manager or the owner with a reason. The
 * issued receipt never prints a seller and stays as it is; the change is an `orderCorrections` row
 * (`seller`, before and after) and an entry in the order's history. A retry with the same key
 * returns the first result.
 */
export const changePaidSeller = staffMutation({
  capability: 'approve',
  args: { orderId: v.id('orders'), lineId: v.id('orderLines'), sellerId: v.id('staff'), reason: v.string(), idempotencyKey: v.string() },
  returns: v.object({ sequence: v.number(), replayed: v.boolean() }),
  handler: async (ctx, args) => {
    if (!flags.staffPay()) refuse('STAFF_PAY_OFF', 'Staff pay is switched off.');
    const actor = ctx.staff;
    const order = await ctx.db.get(args.orderId);
    if (!order || !canReadCheckoutOrder(actor, order)) refuse('ORDER_NOT_FOUND', 'Order not found');
    const { key, existing } = await correctionReplay(ctx, order._id, args.idempotencyKey, 'seller');
    if (existing) {
      if (existing.lineId !== args.lineId || existing.sellerAfter !== args.sellerId) {
        refuse('CORRECTION_KEY_REUSED', 'This change was already used for something else. Start again.');
      }
      return { sequence: existing.sequence, replayed: true };
    }
    if (!orderAllows('receipt', order.status)) refuse('ORDER_NOT_PAID', 'Only a paid bill’s seller is changed here.');
    const line = await ctx.db.get(args.lineId);
    if (!line || line.orderId !== order._id) refuse('LINE_NOT_FOUND', 'Item not found on this bill');
    if (!isSellerLine(line)) refuse('NOT_SELLER_LINE', 'Only sold items have a seller. A service keeps its therapist.');
    const reason = args.reason.trim();
    if (!reason || reason.length > REASON_MAX) refuse('INVALID_REASON', `Give a reason of up to ${REASON_MAX} characters.`);
    const seller = await ctx.db.get(args.sellerId);
    if (!seller || seller.status !== 'active') refuse('STAFF_NOT_ACTIVE', 'Staff member not found');
    if (line.sellerId === seller._id) refuse('SELLER_UNCHANGED', `${seller.name} is already the seller.`);
    const previous = line.sellerId ? await ctx.db.get(line.sellerId) : null;
    const now = Date.now();
    const sequence = (order.correctionRevision ?? 0) + 1;
    await ctx.db.insert('orderCorrections', {
      orderId: order._id, sequence, kind: 'seller', reason, actor: actor.email, recordedAt: now, idempotencyKey: key,
      lineId: line._id, sellerBefore: line.sellerId ?? null, sellerAfter: seller._id,
    });
    await ctx.db.patch(line._id, { sellerId: seller._id });
    await ctx.db.patch(order._id, { correctionRevision: sequence, updatedAt: now });
    await logOrder(ctx, order._id, actor.email, 'seller_changed', {
      reason, before: { name: line.name, seller: previous?.name ?? 'No seller' }, after: { name: line.name, seller: seller.name },
    });
    // Staff pay PR5 schedules commission here.
    return { sequence, replayed: false };
  },
});
