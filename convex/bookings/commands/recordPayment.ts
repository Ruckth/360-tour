import { v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { stayMoney } from '../../shared/stayMoney';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import { assertBookingRevision, attemptKey, cleanReason } from '../../shared/bookingMoney';
import { manualPaymentMethod } from '../../shared/financeValidators';
import { assertNotOnOpenOrder } from '../../pos/model';
import { stayDepositDue, stayRangeReviewValidator } from '../../shared/stayRange';
import { assertStayRangeReviewed, payableStayRangeOffer } from '../private/stayRange';
import { loadBooking, recordStayPayment } from '../private/stays';
import { refuse } from '../../shared/refuse';

/**
 * Records money received at the desk for everything the stay owes: how it was paid, the business
 * date it was received (any past date) and an optional note. Nothing is charged. Retrying with the
 * same `idempotencyKey` returns the first result.
 */
export const recordPayment = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		/** The balance staff reviewed; refused if the stay now owes something else. */
		expectedAmount: v.number(),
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
			return { paymentId: replay._id, replayed: true };
		}
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		await assertNotOnOpenOrder(ctx, { bookingId: booking._id }, 'This stay');
		const note = cleanReason(args.note, 'Note', false);
		let rangeDeposit: number | undefined;
		if (booking.rangeOffer && !booking.rangeFinal) {
			if (booking.status === 'pending' && bookingHoldExpiresAt(booking) <= Date.now()) refuse('refused', 'The deposit hold expired. Create a new stay.');
			const offer = await payableStayRangeOffer(ctx, booking, await ctx.db.get(booking.propertyId));
			const review = assertStayRangeReviewed(offer, args.rangeReview);
			rangeDeposit = offer ? stayDepositDue(offer, stayMoney(booking).net, booking.providerRefundWaived) : undefined;
			if (!booking.rangeReview) await ctx.db.patch(booking._id, { rangeOffer: offer, rangeReview: review });
		}
		const { paymentId } = await recordStayPayment(ctx, booking._id, {
			origin: 'manual', method: args.method, actor: admin.email, paymentLabel: 'admin',
			effectiveAt: args.effectiveAt, note, idempotencyKey: key, notifyGuest: args.notifyGuest, expectedAmount: args.expectedAmount, rangeDeposit
		});
		if (!paymentId) refuse('refused', 'Nothing is owed on this stay.');
		return { paymentId, replayed: false };
	}
});
