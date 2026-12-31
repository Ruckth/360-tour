import { releaseDraftRange } from '../private/retailRange';
import { assertNoActivePayment } from '../private/paymentAttempt';
import { markBillChaseStale } from '../private/customerChaseQueue';
import { assertHandoverEditable } from '../private/handoverCustody';
import { ConvexError, v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { staffMutation } from '../../auth/model';
import { attemptKey, cleanReason } from '../../shared/bookingMoney';
import { orderTitle } from '../../shared/orderMath';
import { orderLines } from '../private/orderLines';
import { lifecycleArgs, lineSnapshot, logOrder } from '../private/orderModel';
import { canAccessCheckoutOrderBranch } from '../private/checkoutAccess';
import { closedOrderMessage, orderAllows } from '../private/orderStates';
import { isBareBill, NOT_KEPT } from '../private/orderLifecycle';
import { pendingApproval } from '../private/staffApprovalState';
import { openHandoversForOrder } from '../private/handoverCustody';

/**
 * Discards an unpaid order staff no longer want: it leaves Unpaid orders and appears under
 * Discarded. Everything is kept: its number, rows, booking links, customer and history. While
 * discarded it can't be changed or paid, and it no longer holds its stays, appointments or fees,
 * so they can be charged on another order or recorded as paid elsewhere. The bookings and
 * appointments themselves are not touched (nothing is cancelled).
 *
 * `expectedRevision` is the order revision staff saw; `idempotencyKey` makes a retry after a lost
 * response return `replayed: true`. Paid and void orders refuse (void a paid order instead). An
 * empty order refuses: it is not listed, so there is nothing to discard.
 */
export const discardOrder = staffMutation({
  capability: 'checkout',
	args: { ...lifecycleArgs, reason: v.optional(v.string()) },
	handler: async (ctx, args) => {
		const admin = ctx.staff;
		const key = attemptKey(args.idempotencyKey);
		const order = await ctx.db.get(args.orderId);
		if (!order || !canAccessCheckoutOrderBranch(admin, order)) throw new ConvexError('Order not found');
		if (order.status === 'discarded') {
			if (order.lifecycleKey === key) return { replayed: true };
			throw new ConvexError('This order is already discarded.');
		}
		if (!orderAllows('discard', order.status)) {
			throw new ConvexError(order.status === 'paid' ? 'A paid order can’t be discarded. Void it instead.' : closedOrderMessage(order.status));
		}
		if (order.revision !== args.expectedRevision) throw new ConvexError('The order changed since you opened it. Review it and try again.');
		assertNoActivePayment(order);
		const reason = cleanReason(args.reason, 'Reason', false);
		await assertHandoverEditable(ctx, order);
		const lines = await orderLines(ctx, order._id);
		if (!lines.length) throw new ConvexError('This order has no items, so it isn’t listed and there is nothing to discard.');
		if (await ctx.db.query('orderPayments').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).first()) {
			throw new ConvexError('This order has payments recorded, so it can’t be discarded.');
		}
		for (const line of lines) if (line.retailRange) await releaseDraftRange(ctx, line, admin.email);
		const now = Date.now();
		await markBillChaseStale(ctx, order);
		await ctx.db.patch(order._id, {
			status: 'discarded', discardedAt: now, discardedBy: admin.email, discardReason: reason, lifecycleKey: key,
			revision: order.revision + 1, updatedAt: now
		});
		await logOrder(ctx, order._id, admin.email, 'discarded', {
			reason,
			before: {
				status: order.status, revision: order.revision, bookingId: order.bookingId, appointmentId: order.appointmentId, customerId: order.customerId,
				itemCount: order.itemCount, total: order.total, due: order.due, lines: lines.map(lineSnapshot)
			},
			after: { status: 'discarded' }
		});
		return { replayed: false };
	}
});

/** Changes of a bill read to see who worked on it; one with more is no price question. */
const CHANGES = 50;

/** Whether only this person ever touched the bill: a colleague may be adding to it at another till. */
async function onlyTheirs(ctx: MutationCtx, orderId: Id<'orders'>, email: string) {
	const changes = await ctx.db.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', (q) => q.eq('entityType', 'order').eq('entityId', orderId)).take(CHANGES);
	return changes.length < CHANGES && changes.every((change) => change.actor === email);
}

/**
 * The bill the till turns away from. One with only tapped items (a price question) leaves Unpaid for Discarded;
 * every other stays as it is. Never refused: leaving a bill must not fail.
 */
export const leaveBill = staffMutation({
  capability: 'checkout',
	args: { orderId: v.id('orders') },
	/** The bill's title when it was set aside. */
	returns: v.union(v.null(), v.string()),
	handler: async (ctx, { orderId }) => {
		const staff = ctx.staff;
		const order = await ctx.db.get(orderId);
		if (!order || order.status !== 'draft' || order.createdBy !== staff.email || !canAccessCheckoutOrderBranch(staff, order)) return null;
		const lines = await orderLines(ctx, orderId);
		if (!isBareBill(order, lines)
			|| await ctx.db.query('orderPayments').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).first()
			|| await pendingApproval(ctx, orderId)
			|| !await onlyTheirs(ctx, orderId, staff.email)
			|| (await openHandoversForOrder(ctx, order)).some((row) => row.withGuest > 0)) return null;
		const now = Date.now();
		await markBillChaseStale(ctx, order);
		await ctx.db.patch(orderId, { status: 'discarded', discardedAt: now, discardedBy: staff.email, discardReason: NOT_KEPT, revision: order.revision + 1, updatedAt: now });
		await logOrder(ctx, orderId, staff.email, 'discarded', {
			reason: NOT_KEPT,
			before: { status: order.status, revision: order.revision, itemCount: order.itemCount, total: order.total, due: order.due, lines: lines.map(lineSnapshot) },
			after: { status: 'discarded' }
		});
		return orderTitle(order.orderNumber);
	}
});

/** "Keep it": the person who just left a bill takes it back, and it is kept from then on. */
export const keepBill = staffMutation({
  capability: 'checkout',
	args: { orderId: v.id('orders') },
	returns: v.null(),
	handler: async (ctx, { orderId }) => {
		const staff = ctx.staff;
		const order = await ctx.db.get(orderId);
		if (!order || !canAccessCheckoutOrderBranch(staff, order)) throw new ConvexError('Order not found');
		if (order.status === 'draft' && order.kept) return null;
		if (order.status !== 'discarded' || order.discardReason !== NOT_KEPT || order.discardedBy !== staff.email) {
			throw new ConvexError('This bill can’t be taken back here. Ask a manager to restore it from Discarded.');
		}
		await markBillChaseStale(ctx, order);
		await ctx.db.patch(orderId, { status: 'draft', kept: true, discardedAt: undefined, discardedBy: undefined, discardReason: undefined, revision: order.revision + 1, updatedAt: Date.now() });
		await logOrder(ctx, orderId, staff.email, 'restored', { before: { status: 'discarded', discardReason: NOT_KEPT }, after: { status: 'draft' } });
		return null;
	}
});

const LABEL_LENGTH = 40;

/** The short label on an open bill; an empty one takes it off. A longer one is refused rather than cut. */
export const labelOrder = staffMutation({
  capability: 'checkout',
  args: { orderId: v.id('orders'), label: v.string() },
  returns: v.null(),
  handler: async (ctx, { orderId, label }) => {
    const order = await ctx.db.get(orderId);
    if (!order || !canAccessCheckoutOrderBranch(ctx.staff, order)) throw new ConvexError('Order not found');
    if (order.status !== 'draft') throw new ConvexError('Only an open bill can be labelled.');
    const text = label.trim();
    if (text.length > LABEL_LENGTH) throw new ConvexError(`Keep the label to ${LABEL_LENGTH} characters.`);
    await ctx.db.patch(orderId, { label: text || undefined });
    return null;
  },
});
