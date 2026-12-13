import { releaseDraftRange } from '../private/retailRange';
import { assertStayRowsRemovable } from '../private/directPanels';
import { assertNoActivePayment } from '../private/paymentAttempt';
import { assertHandoverEditable } from '../private/handoverCustody';
import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { assertLineAsSeen, swapOwnerArgs, editableLine, isSourceRow, lineSnapshot, logOrder, refreshOrder } from '../private/orderModel';
import { appendRecordHistory } from '../../audit/model';

export const removeLine = staffMutation({
  capability: 'checkout',
	// `expected`: the quantity and price the row was read with (the pay panel's Remove); refused if it changed since.
	args: { ...swapOwnerArgs, lineId: v.id('orderLines'), expected: v.optional(v.object({ qty: v.number(), unitPrice: v.number() })) },
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const { line, order } = await editableLine(ctx, args.lineId, admin, args.swapOwner);
		if (args.expected) assertLineAsSeen(line, args.expected);
		if (isSourceRow(line)) assertNoActivePayment(order);
		await assertHandoverEditable(ctx, order, line);
		await assertStayRowsRemovable(ctx, order._id, [line]);
		await releaseDraftRange(ctx, line, admin.email);
		await ctx.db.delete(line._id);
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, admin.email, 'line_removed', { before: lineSnapshot(line) });
		if (line.fee && line.feeAppointmentId) {
			await appendRecordHistory(ctx, {
				entityType: 'appointment', entityId: line.feeAppointmentId, actor: admin.email, kind: 'fee_removed',
				before: { feeKind: line.fee.kind, amount: line.unitPrice, orderId: order._id }
			});
		}
	}
});
