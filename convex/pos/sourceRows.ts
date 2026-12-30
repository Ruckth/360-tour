import { v } from 'convex/values';
import { internalMutation } from '../auth/model';
import { markBillChaseStale } from './private/customerChaseQueue';
import { isOpenOrder } from './private/orderLinks';
import { deleteVisitRow } from './private/orderLines';
import { refreshOrder } from './private/orderModel';
import { paymentLocked } from './private/orderPaymentClaim';

/** Takes a cancelled or missed visit (or cancelled stay) off its unpaid bill. Runs inside the change itself (`dropSourceRow`). */
export const drop = internalMutation({
  args: { lineId: v.id('orderLines'), actor: v.string(), why: v.string() },
  returns: v.null(),
  handler: async (ctx, { lineId, actor, why }): Promise<null> => {
    const line = await ctx.db.get(lineId);
    const order = line && await ctx.db.get(line.orderId);
    if (!line || !order || !isOpenOrder(order) || paymentLocked(order)) return null;
    await markBillChaseStale(ctx, order);
    await deleteVisitRow(ctx, line);
    await ctx.db.insert('orderAudit', { orderId: order._id, lineId: line._id, at: Date.now(), actor, kind: 'source_removed', fromPrice: line.unitPrice, note: `${line.name}: ${why}` });
    await refreshOrder(ctx, order._id);
    return null;
  },
});
