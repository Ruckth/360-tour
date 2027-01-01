import { releaseDraftRange } from '../private/retailRange';
import { assertNoActivePayment } from '../private/paymentAttempt';
import { assertHandoverEditable } from '../private/handoverCustody';
import { v } from 'convex/values';
import { staffMutation } from '../../auth/model';
import { assertLineAsSeen, swapOwnerArgs, editableLine, isSourceRow, lineSnapshot, logOrder, refreshOrder, sourceIssue } from '../private/orderModel';
import { deleteVisitRow } from '../private/orderLines';
import { refuse } from '../../shared/refuse';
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
		await releaseDraftRange(ctx, line, admin.email);
		if (line.addOnAppointmentId && !['settled', 'gone'].includes((await sourceIssue(ctx, line))?.kind ?? '')) {
			refuse('ADD_ON_ROW', `${line.name} goes with the appointment above it. Take the appointment off the bill, change its add-ons, then add it again.`);
		}
		const addOns = await deleteVisitRow(ctx, line);
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, admin.email, 'line_removed', { before: { ...lineSnapshot(line), ...(addOns.length ? { addOns: addOns.map(row => ({ name: row.name, unitPrice: row.unitPrice })) } : {}) } });
		if (line.fee && line.feeAppointmentId) {
			await appendRecordHistory(ctx, {
				entityType: 'appointment', entityId: line.feeAppointmentId, actor: admin.email, kind: 'fee_removed',
				before: { feeKind: line.fee.kind, amount: line.unitPrice, orderId: order._id }
			});
		}
	}
});
