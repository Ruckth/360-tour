import { ConvexError, v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { appendRecordHistory } from '../../audit/model';
import { staffMutation } from '../../auth/model';
import { customerWhenReopened } from '../../bookings/model';
import { attemptKey } from '../../shared/bookingMoney';
import { assertMoney } from '../../shared/money';
import { assertPrice, orderTitle } from '../../shared/orderMath';
import { refuse } from '../../shared/refuse';
import { stayMoney } from '../../shared/stayMoney';
import { requireCashierAction } from '../private/checkoutAccess';
import { reachReader, requireSource } from '../private/customerScope';
import { isOpenOrder } from '../private/orderLinks';
import { FEE_LABEL, stayFee } from '../private/orderLifecycle';
import { CURRENCY, LineFields, lineSnapshot, logOrder, orderForWrite, refreshOrder } from '../private/orderModel';

/**
 * A no-show fee for a villa, on a bill of its own that names the guest and the stay. Staff say how much: at most what the
 * stay costs over the money kept of it. The stay is referred to, not charged: it stays cancelled as a no-show with its own
 * money. One fee for each stay counts at a time; the same tap again, or the same fee from another screen, returns the
 * first bill (`replayed: true`).
 */
export const addStayFee = staffMutation({
	capability: 'checkout',
	args: { bookingId: v.id('bookings'), amount: v.number(), idempotencyKey: v.string() },
	handler: async (ctx, args) => {
		const actor = ctx.staff, key = attemptKey(args.idempotencyKey), fingerprint = JSON.stringify(['stay', args.bookingId, args.amount]);
		const prior = await ctx.db.query('appointmentFeeAttempts').withIndex('by_key', q => q.eq('key', key)).unique();
		if (prior) {
			if (prior.actor !== actor.email || prior.fingerprint !== fingerprint) throw new ConvexError('Fee attempt was already used with different details.');
			return { orderId: prior.orderId, replayed: true };
		}
		// As for any amount typed at the till.
		await requireCashierAction(ctx, actor, 'customPrice');
		await requireSource(ctx, actor, null, { bookingId: args.bookingId });
		const booking = await ctx.db.get(args.bookingId);
		if (booking?.status !== 'cancelled' || !booking.noShow) refuse('refused', 'Only a stay marked as a no-show can take a no-show fee.');
		if (booking.currency !== CURRENCY) refuse('refused', `This stay is in ${booking.currency}, so its fee can’t be taken at checkout.`);
		assertPrice(args.amount);
		assertMoney(args.amount, 'Fee');
		const most = Math.max(0, booking.total - stayMoney(booking).net);
		if (args.amount > most) refuse('refused', most > 0 ? `What was paid for the stay counts towards the fee, so it can be at most ฿${most / 100}.` : 'What was paid covers the whole price, so no fee can be added.');

		const attempt = (order: Doc<'orders'>, lineId: Doc<'orderLines'>['_id']) => ctx.db.insert('appointmentFeeAttempts', { key, actor: actor.email, fingerprint, orderId: order._id, lineId });
		const other = await stayFee(ctx, booking._id);
		if (other && isOpenOrder(other.order) && other.line.unitPrice === args.amount) {
			await attempt(other.order, other.line._id);
			return { orderId: other.order._id, replayed: true };
		}
		if (other) refuse('refused', `A no-show fee for this stay is already on ${orderTitle(other.order.orderNumber)}.`);

		// The no-show took off a customer who was linked by phone or email: the fee is still theirs to pay.
		const guest = await customerWhenReopened(ctx, booking);
		// Someone who may not open the customer still gets the guest's name from the stay.
		const customerId = guest && await reachReader(ctx, actor).customer(guest) ? guest : undefined;
		const order = await orderForWrite(ctx, { customerId }, actor);
		await ctx.db.patch(order._id, { tripBookingId: booking._id });
		const villa = (await ctx.db.get(booking.propertyId))?.name ?? 'Villa', now = Date.now();
		const line: LineFields = {
			kind: 'extra', name: `${FEE_LABEL.no_show} · ${villa}`,
			detail: [`${booking.checkIn} → ${booking.checkOut}`, booking.confirmationCode, 'no-show'].filter(Boolean).join(' · '),
			unitPrice: args.amount, currency: CURRENCY, qty: 1, fee: { kind: 'no_show', by: actor.email, at: now },
		};
		const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, catalogUnitPrice: line.unitPrice, createdAt: now });
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, actor.email, 'fee_added', { after: { ...lineSnapshot(line), lineId } });
		await appendRecordHistory(ctx, {
			entityType: 'booking', entityId: booking._id, actor: actor.email, kind: 'fee_added', after: { amount: args.amount, orderId: order._id },
		});
		await attempt(order, lineId);
		return { orderId: order._id, replayed: false };
	},
});
