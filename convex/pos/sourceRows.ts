import { v } from 'convex/values';
import { internalMutation } from '../auth/model';
import { orderSellingBranch } from '../shared/branchTypes';
import { billPlaceValidator } from '../shared/orderRow';
import { markBillChaseStale } from './private/customerChaseQueue';
import { isOpenOrder } from './private/orderLinks';
import { deleteVisitRow, MAX_LINES, orderLines } from './private/orderLines';
import { appointmentAttachable, appointmentLine, linkFirstSource, lineSnapshot, logOrder, refreshOrder, visitAddOnLines } from './private/orderModel';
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

/** Puts a visit back on the unpaid bill its cancellation took it off, with what the till had changed on its rows. Runs inside the Undo itself (`putBackOnBill`). */
export const putBack = internalMutation({
  args: { appointmentId: v.id('appointments'), together: v.array(v.id('appointments')), place: billPlaceValidator, actor: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { appointmentId, together, place, actor }): Promise<boolean> => {
    const [visit, order] = await Promise.all([ctx.db.get(appointmentId), ctx.db.get(place.orderId)]);
    if (!visit || !appointmentAttachable(visit) || !order || !isOpenOrder(order) || paymentLocked(order) || order.customerId !== place.customerId) return false;
    const there = await orderLines(ctx, order._id), ours = new Set<string | undefined>(together);
    // It was emptied, and is the next guest's by now.
    if (place.alone && there.some(row => !ours.has(row.appointmentId ?? row.addOnAppointmentId))) return false;
    const own = await appointmentLine(ctx, visit), rows = [own, ...await visitAddOnLines(ctx, visit)];
    if (there.length + rows.length > MAX_LINES) return false;
    for (const row of rows) {
      const { discount, priceOverride, coverage } = place.rows.find(kept => kept.addOnId === ('serviceAddOnId' in row ? row.serviceAddOnId : undefined)) ?? {};
      await ctx.db.insert('orderLines', { orderId: order._id, ...row, discount, priceOverride, ...(coverage && { coverage, unitPrice: 0, catalogUnitPrice: 0 }), createdAt: Date.now() });
      const grant = coverage && !orderSellingBranch(order) ? await ctx.db.get(coverage.grantId) : null;
      if (grant) await ctx.db.patch(order._id, { creditBranchId: grant.branchId });
    }
    await linkFirstSource(ctx, order, { appointmentId }, visit);
    await markBillChaseStale(ctx, order);
    await refreshOrder(ctx, order._id);
    await logOrder(ctx, order._id, actor, 'source_attached', { after: lineSnapshot(own), reason: 'Undo' });
    return true;
  },
});
