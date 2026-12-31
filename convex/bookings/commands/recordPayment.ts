import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { stayMoney } from '../../shared/stayMoney';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import { assertBookingRevision, attemptKey, bookingRevision, cleanReason } from '../../shared/bookingMoney';
import { manualPaymentMethod } from '../../shared/financeValidators';
import { assertNotOnOpenOrder } from '../../pos/model';
import { stayDepositDue, stayRangeReviewValidator } from '../../shared/stayRange';
import { assertStayRangeReviewed, payableStayRangeOffer } from '../private/stayRange';
import { loadBooking, recordStayPayment } from '../private/stays';
import { formatMoney } from '../private/guestEmailLayout';
import { refuse } from '../../shared/refuse';

/**
 * Records money received at the desk for everything the stay owes, or a deposit (`amount`): how it was paid, the business
 * date it was received (any past date) and an optional note. Nothing is charged. A deposit leaves the stay's status as it
 * is and keeps its nights; the balance paid confirms it. Retrying with the same `idempotencyKey` returns the first result.
 */
export const recordPayment = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		/** The balance staff reviewed; refused if the stay now owes something else. */
		expectedAmount: v.number(),
		/** What was received, when it is less than the balance. */
		amount: v.optional(v.number()),
		method: manualPaymentMethod,
		effectiveAt: v.optional(v.number()),
		note: v.optional(v.string()),
		idempotencyKey: v.string(),
		notifyGuest: v.optional(v.boolean()),
		rangeReview: v.optional(stayRangeReviewValidator)
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const key = attemptKey(args.idempotencyKey);
		const replay = await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', (q) => q.eq('idempotencyKey', key)).first();
		if (replay) {
			if (replay.bookingId !== args.bookingId) refuse('refused', 'This payment attempt was already used for another booking.');
			// The same press sent again with another amount typed meanwhile: what counted the first time is what is recorded.
			if (args.amount === undefined ? replay.amount < args.expectedAmount : replay.amount !== args.amount) refuse('refused', `This payment was already recorded as ${formatMoney(replay.amount, replay.currency)}. Close and check the payments.`);
			return { paymentId: replay._id, replayed: true, ...(args.amount === undefined ? {} : { revision: bookingRevision(await loadBooking(ctx, args.bookingId)) }) };
		}
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		await assertNotOnOpenOrder(ctx, { bookingId: booking._id }, 'This stay');
		const note = cleanReason(args.note, 'Note', false);
		if (booking.rangeOffer && args.amount !== undefined && args.amount !== args.expectedAmount) {
			refuse('refused', 'A stay with a price range has its own deposit. Record it in full.');
		}
		let rangeDeposit: number | undefined;
		if (booking.rangeOffer && !booking.rangeFinal) {
			if (booking.status === 'pending' && bookingHoldExpiresAt(booking) <= Date.now()) refuse('refused', 'The deposit hold expired. Create a new stay.');
			const offer = await payableStayRangeOffer(ctx, booking, await ctx.db.get(booking.propertyId));
			const review = assertStayRangeReviewed(offer, args.rangeReview);
			rangeDeposit = offer ? stayDepositDue(offer, stayMoney(booking).net, booking.providerRefundWaived) : undefined;
			if (!booking.rangeReview) await ctx.db.patch(booking._id, { rangeOffer: offer, rangeReview: review });
		}
		const { paymentId, booking: updated } = await recordStayPayment(ctx, booking._id, {
			origin: 'manual', method: args.method, actor: admin.email, paymentLabel: 'admin',
			effectiveAt: args.effectiveAt, note, idempotencyKey: key, notifyGuest: args.notifyGuest, expectedAmount: args.expectedAmount, rangeDeposit,
			...(args.amount === undefined ? {} : { amount: args.amount, partLeavesStatus: true })
		});
		if (!paymentId) refuse('refused', 'Nothing is owed on this stay.');
		// After a deposit: the booking right after it, for what is offered next.
		return { paymentId, replayed: false, ...(args.amount === undefined ? {} : { revision: bookingRevision(updated) }) };
	}
});
