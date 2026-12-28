import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { sourceRule } from '../services/private/pay/ledger';
import { lineNet } from '../shared/orderMath';
import { saleTypeOfLine } from '../shared/staffPay/lines';

/**
 * What Staff pay > Month worked out itself before `commissionGaps`: every bill of the month, line by line. Kept, with
 * no limits, as the second opinion the stored rows are compared with (testing/reportCompare).
 */
export async function oldMissingSellers(ctx: QueryCtx, from: number, to: number) {
  const found: Array<{ kind: 'seller' | 'therapist'; orderId: Id<'orders'>; lineId: Id<'orderLines'>; name: string; amount: number; receiptNumber?: number }> = [];
  for (const order of await ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', from).lt('paymentEffectiveAt', to)).collect()) {
    if (order.status !== 'paid') continue;
    for (const line of await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).collect()) {
      const type = saleTypeOfLine(line);
      if (!type || (type === 'service' ? line.staffId : line.sellerId)) continue;
      if (type === 'service') {
        const link = await ctx.db.query('orderLineLinks').withIndex('by_lineId_and_status', q => q.eq('lineId', line._id).eq('status', 'active')).first();
        if (link?.appointmentId || (await sourceRule(ctx, 'line:' + line._id))?.shares?.length) continue;
      }
      const refunds = await ctx.db.query('orderRefunds').withIndex('by_lineId', q => q.eq('lineId', line._id)).collect();
      const amount = (line.saleSnapshot?.paidShare ?? lineNet(line)) - refunds.reduce((sum, refund) => sum + refund.amount, 0);
      if (amount > 0) found.push({ kind: type === 'service' ? 'therapist' : 'seller', orderId: order._id, lineId: line._id, name: line.name, amount,
        ...(order.receiptNumber !== undefined ? { receiptNumber: order.receiptNumber } : {}) });
    }
  }
  return found;
}
