import type { Doc, Id } from '../../_generated/dataModel';
import { type StaffActor } from '../../auth/model';
import { stayAddOnMaxForProperty } from '../../shared/stayAddOns';
import { liveFees, stayFee } from './orderLifecycle';
import { isOpenOrder } from './orderLinks';
import { linkedOpenOrder, openOrderCharging, type OrderSource } from './orderLinks';
import { orderTitle } from '../../shared/orderMath';
import { Line, Order, ReadCtx, isSourceRow, sourceIssue, stayAddOnUsedByStay } from './orderModel';
import { canAccessCheckoutOrderBranch } from './checkoutAccess';

/** Who, when and why an order was discarded, as the lists and the order screen show it. */
export type RestoreConflict = {
	kind: 'charged_elsewhere' | 'changed' | 'settled' | 'gone' | 'online' | 'link_shared' | 'customer';
	/** Blocking conflicts stop a restore unless `removeConflictingRows` takes those rows off. */
	blocking: boolean;
	lineId: Id<'orderLines'> | null;
	name: string;
	message: string;
	order: { _id: Id<'orders'>; title: string } | null;
};

/**
 * What restoring this discarded order would meet, row by row, without changing anything.
 * - Blocking: a stay, appointment or fee it carries is now on another open order. Restoring that
 *   row would put one source on two open orders (a second chargeable copy), so it is refused or,
 *   when asked, the row is taken off.
 * - Not blocking: the source changed, was paid, cancelled or deleted, or has an online checkout
 *   running. The row comes back exactly as it was (its source is never overwritten) and is flagged,
 *   so payment is refused until staff update or remove it, as for any open order.
 * - Not blocking: another open order is also linked to the same booking, or the linked customer was
 *   archived, merged or deleted.
 */
export async function restoreConflicts(ctx: ReadCtx, order: Order, lines: Line[], actor: StaffActor): Promise<RestoreConflict[]> {
	const out: RestoreConflict[] = [];
	const hasStayAddOns = lines.some((line) => line.kind === 'stay_addon' && line.stayAddOnId);
	const tripBooking = hasStayAddOns && order.tripBookingId ? await ctx.db.get(order.tripBookingId) : null;
	if (hasStayAddOns && order.tripBookingId) {
		if (!tripBooking) {
			out.push({
				kind: 'gone', blocking: true, lineId: null, name: 'Stay',
				message: 'The linked stay no longer exists.', order: null,
			});
		} else if (tripBooking.status === 'cancelled') {
			out.push({
				kind: 'settled', blocking: true, lineId: null, name: 'Stay',
				message: 'The linked stay was cancelled.', order: null,
			});
		}
	}
	const tripStayLive = !order.tripBookingId || (tripBooking !== null && tripBooking.status !== 'cancelled');
	const usedByStay = hasStayAddOns && tripBooking && tripStayLive
		? await stayAddOnUsedByStay(ctx, tripBooking._id, { excludeOrderId: order._id })
		: null;
	const stayAddOnCache = new Map<Id<'stayAddOns'>, Doc<'stayAddOns'> | null>();
	const seenStayAddOnQty = new Map<Id<'stayAddOns'>, number>();
	for (const line of lines) {
		if (line.kind === 'stay_addon' && line.stayAddOnId && tripStayLive) {
			let addOn = stayAddOnCache.get(line.stayAddOnId);
			if (addOn === undefined) {
				addOn = await ctx.db.get(line.stayAddOnId);
				stayAddOnCache.set(line.stayAddOnId, addOn);
			}
			if (!addOn || addOn.status !== 'active') {
				out.push({
					kind: 'gone', blocking: true, lineId: line._id, name: line.name,
					message: `${line.name} is no longer offered.`, order: null,
				});
				continue;
			}
			const max = stayAddOnMaxForProperty(addOn, tripBooking?.propertyId);
			if (max === 0) {
				out.push({
					kind: 'changed', blocking: true, lineId: line._id, name: line.name,
					message: `${addOn.name} is not offered for this villa.`, order: null,
				});
				continue;
			}
			if (max !== null) {
				const usedOther = usedByStay?.get(addOn._id) ?? 0;
				const usedHere = seenStayAddOnQty.get(addOn._id) ?? 0;
				if (usedOther + usedHere + line.qty > max) {
					out.push({
						kind: 'changed', blocking: true, lineId: line._id, name: line.name,
						message: `At most ${max} of ${addOn.name} can be added for this stay.`, order: null,
					});
					continue;
				}
			}
			seenStayAddOnQty.set(addOn._id, (seenStayAddOnQty.get(addOn._id) ?? 0) + line.qty);
			continue;
		}
    if (line.retailRange) {
      out.push({ kind: 'changed', blocking: true, lineId: line._id, name: line.name, order: null,
        message: line.retailRange.sourceLineId ? 'Reopen the paid reservation to review its pickup balance.' : 'The stock hold was released. Review availability and the deposit for a new reservation.' });
      continue;
    }
		const stayFeeRow = line.fee && !line.feeAppointmentId && order.tripBookingId;
		if (!isSourceRow(line) && !stayFeeRow) continue;
		let other: Order | null = null;
		if (line.bookingId) other = await openOrderCharging(ctx, { bookingId: line.bookingId }, order._id);
		else if (line.appointmentId ?? line.addOnAppointmentId) other = await openOrderCharging(ctx, { appointmentId: (line.appointmentId ?? line.addOnAppointmentId)! }, order._id);
		else if (line.feeAppointmentId) other = (await liveFees(ctx, line.feeAppointmentId, order._id)).find((fee) => isOpenOrder(fee.order))?.order ?? null;
		else if (stayFeeRow) other = (await stayFee(ctx, stayFeeRow, order._id))?.order ?? null;
		if (other) {
			const visible = canAccessCheckoutOrderBranch(actor, other) ? { _id: other._id, title: orderTitle(other.orderNumber) } : null;
			out.push({
				kind: 'charged_elsewhere', blocking: true, lineId: line._id, name: line.name,
				message: `${line.name} is now on ${visible?.title ?? 'another order'}.`, order: visible
			});
			continue;
		}
		const issue = await sourceIssue(ctx, line);
		if (issue) out.push({ kind: issue.kind, blocking: false, lineId: line._id, name: line.name, message: issue.message, order: null });
	}
	const link: OrderSource | null = order.bookingId ? { bookingId: order.bookingId } : order.appointmentId ? { appointmentId: order.appointmentId } : null;
	if (link) {
		const other = await linkedOpenOrder(ctx, link);
		if (other && other._id !== order._id && canAccessCheckoutOrderBranch(actor, other)) {
			out.push({
				kind: 'link_shared', blocking: false, lineId: null, name: 'bookingId' in link ? 'Booking' : 'Appointment',
				message: `${orderTitle(other.orderNumber)} is also open for this booking. Both stay linked; nothing is charged twice.`,
				order: { _id: other._id, title: orderTitle(other.orderNumber) }
			});
		}
	}
	if (order.customerId) {
		const customer = await ctx.db.get(order.customerId);
		const message = !customer
			? 'The linked customer no longer exists. Link another customer or remove the link before paying.'
			: customer.mergedInto
				? 'The linked customer was merged into another profile. Review the customer before paying.'
				: customer.archivedAt
					? 'The linked customer is archived. The link stays; restore the profile or change the customer if needed.'
					: null;
		if (message) out.push({ kind: 'customer', blocking: false, lineId: null, name: customer?.name ?? 'Customer', message, order: null });
	}
	return out;
}

export const discardedInfo = (order: Order) => ({ at: order.discardedAt ?? order.updatedAt, by: order.discardedBy ?? null, reason: order.discardReason ?? null });
