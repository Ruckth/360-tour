import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertBookingRevision } from '../../shared/bookingMoney';
import { cancelStayRecord, refundReplay, type RefundInput } from '../private/stayCorrections';
import { loadBooking, refundInput } from '../private/stays';
import { stayMoney } from '../../shared/stayMoney';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { cleanExceptionReason } from '../private/bookingTerms';
import { refuse } from '../../shared/refuse';
import { visitStays } from '../../shared/stayCancel';
import { assertFresh, cancelAppointmentRecord } from '../../services/model';
import { MAX_STAY_APPOINTMENTS } from '../private/stayAppointments';

const VISIT_STAYS = { over: 'was cancelled already', done: 'is already done', session: 'was paid with a package session', paid: 'was paid' } as const;

/**
 * Cancels a stay and optionally records an already-issued refund. For ranged stays that require a
 * full refund, return Stripe payments through their original charges and track outstanding refunds. `notifyGuest` defaults to no for stays that
 * started before today.
 */
export const cancelStay = adminMutation({
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		reason: v.optional(v.string()),
		effectiveAt: v.optional(v.number()),
		notifyGuest: v.optional(v.boolean()),
		refund: v.optional(v.object(refundInput)),
		/** One for each payment that goes back; `refund` is what older screens send. */
		refunds: v.optional(v.array(v.object(refundInput))),
		/** Spa visits of this stay cancelled with it, as staff saw them. */
		visits: v.optional(v.array(v.object({ appointmentId: v.id('appointments'), expectedRevision: v.number() }))),
		/** The guest never came: allowed from the day after check-in. */
		noShow: v.optional(v.boolean()),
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
		const visits = args.visits ?? [], asked = args.refunds ?? (args.refund ? [args.refund] : []);
		if (visits.length > MAX_STAY_APPOINTMENTS || new Set(visits.map(visit => visit.appointmentId)).size !== visits.length) refuse('refused', 'Choose each spa visit once.');
		const replayContext = JSON.stringify(['cancel', args.reason?.trim() ?? null, args.effectiveAt ?? null, args.notifyGuest ?? null, ...(args.rangeCancellation ? [args.rangeCancellation] : []), ...(policyException ? [policyException] : []),
			...(args.noShow ? ['no_show'] : []), ...(visits.length ? [visits] : []), ...(asked.length > 1 ? [asked.map(row => [row.idempotencyKey, row.amount])] : [])]);
		const refunds: RefundInput[] = asked.map(row => ({ ...row, replayContext }));
		if (refunds.length && await refundReplay(ctx, args.bookingId, refunds[0], admin.email)) return { replayed: true };
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		if (booking.status === 'cancelled') refuse('refused', 'This booking is already cancelled.');
		const money = stayMoney(booking);
		const fullRefund = booking.rangeOffer && money.net > 0 && (args.rangeCancellation === 'resort' || !booking.rangeOffer.cancellationPolicy.trim());
		if (booking.rangeOffer && money.net > 0 && !args.rangeCancellation) refuse('refused', 'Choose whether the guest or resort cancelled the stay.');
		if (fullRefund && refunds.length) refuse('refused', 'Start the full refund from the original payment sources. Record any manual refund on the cancelled stay.');
		if (fullRefund) {
			const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
			if (payments.length > 200) refuse('refused', 'Review the complete payment history before cancelling.');
			for (const payment of payments) {
				const amount = payment.amount - payment.refunded;
				if (payment.origin === 'online' && payment.status === 'recorded' && amount > 0) {
					await requestStayStripeRefund(ctx, payment, amount, 'Ranged stay cancellation requires a full refund');
				}
			}
		}
		const recorded: RefundInput[] = [];
		for (const refund of refunds) {
			if (!booking.rangeOffer || refund.method !== 'stripe') { recorded.push(refund); continue; }
			const source = refund.paymentId ? await ctx.db.get(refund.paymentId) : null;
			if (!source || source.bookingId !== booking._id || source.currency !== refund.currency ||
				refund.amount > money.net || !refund.reason.trim()) refuse('refused', 'Select the original Stripe payment and give the refund reason.');
			await requestStayStripeRefund(ctx, source, refund.amount, refund.reason.trim());
		}
		for (const { appointmentId, expectedRevision } of visits) {
			const visit = await ctx.db.get(appointmentId);
			if (visit?.bookingId !== booking._id) refuse('refused', 'That spa visit belongs to another stay.');
			assertFresh(visit, expectedRevision);
			const stays = visitStays(visit);
			if (stays) refuse('refused', `${visit.serviceNameSnapshot ?? 'A spa visit'} ${VISIT_STAYS[stays]}. Untick it, then cancel the stay.`);
			await cancelAppointmentRecord(ctx, visit, { actor: admin.email, reason: args.reason });
		}
		await cancelStayRecord(ctx, booking, {
			actor: admin.email, reason: args.reason, effectiveAt: args.effectiveAt, notifyGuest: args.notifyGuest, refunds: recorded, noShow: args.noShow, policyException,
			fullRangeRefund: fullRefund ? money.net : undefined,
		});
		return { replayed: false };
	}
});
