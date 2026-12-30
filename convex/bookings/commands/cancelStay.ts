import { v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { cancelStayRecord, refundReplay } from '../private/stayCorrections';
import { loadBooking, refundInput } from '../private/stays';
import { stayMoney } from '../../shared/stayMoney';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { cleanExceptionReason } from '../private/bookingTerms';
import { refuse } from '../../shared/refuse';

/**
 * Cancels a stay and optionally records an already-issued refund. For ranged stays that require a
 * full refund, return Stripe payments through their original charges and track outstanding refunds. `notifyGuest` defaults to no for stays that
 * started before today.
 */
export const cancelStay = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		reason: v.optional(v.string()),
		effectiveAt: v.optional(v.number()),
		notifyGuest: v.optional(v.boolean()),
		refund: v.optional(v.object(refundInput)),
		rangeCancellation: v.optional(v.union(v.literal('guest'), v.literal('resort'))),
		/**
		 * Cancelling outside the cancellation policy (for example refunding inside the no-refund
		 * window). Owners and managers only, like every booking correction; the reason is required
		 * and kept on the booking and in its history.
		 */
		policyExceptionReason: v.optional(v.string())
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const policyException = cleanExceptionReason(args.policyExceptionReason);
		if (args.refund || policyException) requireApproval(ctx.operationsAccess);
		const refund = args.refund ? { ...args.refund, replayContext: JSON.stringify(['cancel', args.reason?.trim() ?? null, args.effectiveAt ?? null, args.notifyGuest ?? null, ...(args.rangeCancellation ? [args.rangeCancellation] : []), ...(policyException ? [policyException] : [])]) } : undefined;
		if (refund) {
			const replay = await refundReplay(ctx, args.bookingId, refund, admin.email);
			if (replay) return { replayed: true };
		}
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		if (booking.status === 'cancelled') refuse('refused', 'This booking is already cancelled.');
		const money = stayMoney(booking);
		const fullRefund = booking.rangeOffer && money.net > 0 && (args.rangeCancellation === 'resort' || !booking.rangeOffer.cancellationPolicy.trim());
		if (booking.rangeOffer && money.net > 0 && !args.rangeCancellation) refuse('refused', 'Choose whether the guest or resort cancelled the stay.');
		if (fullRefund && refund) refuse('refused', 'Start the full refund from the original payment sources. Record any manual refund on the cancelled stay.');
		if (fullRefund) {
			requireApproval(ctx.operationsAccess);
			const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
			if (payments.length > 200) refuse('refused', 'Review the complete payment history before cancelling.');
			for (const payment of payments) {
				const amount = payment.amount - payment.refunded;
				if (payment.origin === 'online' && payment.status === 'recorded' && amount > 0) {
					await requestStayStripeRefund(ctx, payment, amount, 'Ranged stay cancellation requires a full refund');
				}
			}
		}
		let recordedRefund = refund;
		if (booking.rangeOffer && refund?.method === 'stripe') {
			const source = refund.paymentId ? await ctx.db.get(refund.paymentId) : null;
			if (!source || source.bookingId !== booking._id || source.currency !== refund.currency ||
				refund.amount > money.net || !refund.reason.trim()) refuse('refused', 'Select the original Stripe payment and give the refund reason.');
			await requestStayStripeRefund(ctx, source, refund.amount, refund.reason.trim());
			recordedRefund = undefined;
		}
		await cancelStayRecord(ctx, booking, {
			actor: admin.email, reason: args.reason, effectiveAt: args.effectiveAt, notifyGuest: args.notifyGuest, refund: recordedRefund, policyException,
			fullRangeRefund: fullRefund ? money.net : undefined,
		});
		return { replayed: false };
	}
});
