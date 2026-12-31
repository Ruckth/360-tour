import { v } from 'convex/values';
import { internalMutation, requireStaff } from '../auth/model';
import { markBillChaseStale } from './private/customerChaseQueue';
import { isOpenOrder } from './private/orderLinks';
import { orderLines } from './private/orderLines';
import { executeAddItem } from './private/lineCommands';
import { lineSnapshot, logOrder, refreshOrder } from './private/orderModel';
import { paymentLocked } from './private/orderPaymentClaim';

const bill = v.object({ orderId: v.id('orders'), revision: v.number() });

/**
 * Extras sold with a new stay, on one bill of their own that names the stay, as Checkout does it. Runs inside the
 * booking itself: with the same right and the same checks as adding them there. `revision`: the bill's, for `takeBack`.
 */
export const add = internalMutation({
  args: { bookingId: v.id('bookings'), extras: v.array(v.object({ stayAddOnId: v.id('stayAddOns'), qty: v.number() })) },
  returns: bill,
  handler: async (ctx, { bookingId, extras }) => {
    const staff = await requireStaff(ctx, 'checkout');
    let orderId: Awaited<ReturnType<typeof executeAddItem>>['orderId'] | undefined;
    for (const extra of extras) ({ orderId } = await executeAddItem(ctx, { orderId, item: { kind: 'stay_addon', ...extra, tripBookingId: bookingId } }, staff));
    return { orderId: orderId!, revision: (await ctx.db.get(orderId!))!.revision };
  },
});

/** Takes the extras of a stay that ended by itself off its unpaid bills: nobody can pay for them any more. A bill somebody is paying keeps them. */
export const drop = internalMutation({
  args: { bookingId: v.id('bookings'), actor: v.string(), why: v.string() },
  returns: v.null(),
  handler: async (ctx, { bookingId, actor, why }): Promise<null> => {
    const orders = await ctx.db.query('orders').withIndex('by_tripBookingId_and_status', q => q.eq('tripBookingId', bookingId).eq('status', 'draft')).take(20);
    for (const order of orders) {
      // A guest's own online order has its own end.
      if (order.guestSource || paymentLocked(order)) continue;
      const lines = await orderLines(ctx, order._id), extras = lines.filter(line => line.stayAddOnId);
      if (!extras.length) continue;
      await markBillChaseStale(ctx, order);
      for (const line of extras) await ctx.db.delete(line._id);
      if (extras.length === lines.length) await ctx.db.patch(order._id, { tripBookingId: undefined });
      await refreshOrder(ctx, order._id);
      await logOrder(ctx, order._id, actor, 'cleared', { before: { lines: extras.map(lineSnapshot) }, reason: why });
    }
    return null;
  },
});

/** Empties that bill again. False, and nothing changed, when somebody used it since. */
export const takeBack = internalMutation({
  args: { ...bill.fields, bookingId: v.id('bookings'), actor: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { orderId, revision, bookingId, actor }): Promise<boolean> => {
    const order = await ctx.db.get(orderId);
    if (!order || !isOpenOrder(order) || paymentLocked(order) || order.revision !== revision || order.tripBookingId !== bookingId) return false;
    const lines = await orderLines(ctx, orderId);
    for (const line of lines) await ctx.db.delete(line._id);
    await ctx.db.patch(orderId, { tripBookingId: undefined });
    await refreshOrder(ctx, orderId);
    await logOrder(ctx, orderId, actor, 'cleared', { before: { lines: lines.map(lineSnapshot) }, reason: 'Undo' });
    return true;
  },
});
