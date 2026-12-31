import { v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { assertBookingRevision, resolveNotify } from '../../shared/bookingMoney';
import { cancelStayRecord, refundReplay, type RefundInput } from '../private/stayCorrections';
import { loadBooking, refundInput } from '../private/stays';
import { stayMoney } from '../../shared/stayMoney';
import { requestStayStripeRefund, requestStripeRows } from '../private/rangeRefunds';
import { cleanExceptionReason } from '../private/bookingTerms';
import { refuse } from '../../shared/refuse';
import { assertVisitsOnce, cancelStayVisits, visitsInput } from '../private/stayVisits';
import { cancelVisitsForUndo, feedNights, keepStaySave, onOpenBill, STAY_UNDO_MS, stayPress } from '../private/staySaves';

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
		/** One for each payment that goes back; `refund` is what older screens send. */
		refunds: v.optional(v.array(v.object(refundInput))),
		/** Spa visits of this stay cancelled with it, as staff saw them. */
		visits: v.optional(visitsInput),
		/** The guest never came: allowed from the day after check-in. */
		noShow: v.optional(v.boolean()),
		rangeCancellation: v.optional(v.union(v.literal('guest'), v.literal('resort'))),
		/**
		 * Cancelling outside the cancellation policy (for example refunding inside the no-refund
		 * window). Owners and managers only, like every booking correction; the reason is required
		 * and kept on the booking and in its history.
		 */
		policyExceptionReason: v.optional(v.string()),
		/**
		 * Cancelled on the calendar: it can be taken back with undoStay, and the guest hears of it when the time for that is
		 * over. The answer says whether it can: money that went back, a price range and a stay on an unpaid bill can't be undone.
		 */
		undoKey: v.optional(v.string())
	},
	returns: v.object({ replayed: v.boolean(), undo: v.optional(v.boolean()) }),
	handler: async (ctx, { undoKey, ...args }) => {
		const admin = ctx.admin;
		const { save: press, done } = await stayPress(ctx, undoKey, admin.email, args);
		if (done) return { replayed: true, undo: true };
		const policyException = cleanExceptionReason(args.policyExceptionReason);
		const visits = args.visits ?? [], asked = args.refunds ?? (args.refund ? [args.refund] : []);
		if (asked.length || policyException) requireApproval(ctx.operationsAccess);
		assertVisitsOnce(visits);
		const replayContext = JSON.stringify(['cancel', args.reason?.trim() ?? null, args.effectiveAt ?? null, args.notifyGuest ?? null, ...(args.rangeCancellation ? [args.rangeCancellation] : []), ...(policyException ? [policyException] : []),
			...(args.noShow ? ['no_show'] : []), ...(visits.length ? [visits] : []), ...(asked.length > 1 ? [asked.map(row => [row.idempotencyKey, row.amount])] : [])]);
		const refunds: RefundInput[] = asked.map(row => ({ ...row, replayContext }));
		if (refunds.length && await refundReplay(ctx, args.bookingId, refunds[0], admin.email)) return { replayed: true };
		const booking = await loadBooking(ctx, args.bookingId);
		const tell = resolveNotify(args.notifyGuest, booking);
		assertBookingRevision(booking, args.expectedRevision);
		if (booking.status === 'cancelled') refuse('refused', 'This booking is already cancelled.');
		const money = stayMoney(booking);
		const fullRefund = booking.rangeOffer && money.net > 0 && (args.rangeCancellation === 'resort' || !booking.rangeOffer.cancellationPolicy.trim());
		if (booking.rangeOffer && money.net > 0 && !args.rangeCancellation) refuse('refused', 'Choose whether the guest or resort cancelled the stay.');
		if (fullRefund && refunds.length) refuse('refused', 'Start the full refund from the original payment sources. Record any manual refund on the cancelled stay.');
		if (fullRefund) {
			requireApproval(ctx.operationsAccess);
			const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
			if (payments.length > 200) refuse('refused', 'Review the complete payment history before cancelling.');
			for (const payment of payments) {
				const amount = payment.amount - payment.refunded;
				if (payment.origin === 'online' && payment.status === 'recorded' && amount > 0) {
					await requestStayStripeRefund(ctx, payment, amount, 'Ranged stay cancellation requires a full refund', tell);
				}
			}
		}
		const save = !press || booking.rangeOffer || refunds.length || await onOpenBill(ctx, booking._id) ? null : press, known = save ? await feedNights(ctx, booking) : [];
		const recorded = await requestStripeRows(ctx, booking, refunds, tell);
		// Not told of the stay, they are not told of its spa visits either.
		if (save && visits.length) await cancelVisitsForUndo(ctx, save, booking, visits, { reason: args.reason, told: args.notifyGuest ?? true });
		else await cancelStayVisits(ctx, booking, visits, { actor: admin.email, reason: args.reason, tellGuest: args.notifyGuest });
		await cancelStayRecord(ctx, booking, {
			actor: admin.email, reason: args.reason, effectiveAt: args.effectiveAt, notifyGuest: args.notifyGuest, refunds: recorded, noShow: args.noShow, policyException,
			fullRangeRefund: fullRefund ? money.net : undefined, wait: save ? STAY_UNDO_MS : 0,
		});
		if (save) await keepStaySave(ctx, save, booking._id, 'cancelled', { feedNights: known, ...(visits.length ? { visits: true as const } : {}) });
		return { replayed: false, ...(press ? { undo: save !== null } : {}) };
	}
});
