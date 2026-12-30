import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { adminMutation, requireApproval } from '../../auth/model';
import { keepEntryCorrection } from '../../pos/model';
import { assertBookingRevision, assertNoLiveCheckout, cleanReason } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { stayMoney } from '../../shared/stayMoney';
import { roundMoney } from '../../shared/orderMath';
import { paymentCancelBlocker, stayPaymentReversalPatch } from '../private/stayCorrections';
import { loadBooking } from '../private/stays';
import { refuse } from '../../shared/refuse';

export const cancelPayment = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		expectedRevision: v.number(),
		paymentId: v.id('bookingPayments'),
		reason: v.string()
	},
	handler: async (ctx, args) => {
		requireApproval(ctx.operationsAccess);
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		assertNoLiveCheckout(booking);
		const reason = cleanReason(args.reason, 'Reason')!;
		const money = stayMoney(booking);
		const now = Date.now();
		let amount = 0;
		let paymentId: Id<'bookingPayments'> | undefined;
		let entry: Doc<'bookingPayments'> | undefined;
		if (args.paymentId) {
			const payment = await ctx.db.get(args.paymentId);
			if (!payment || payment.bookingId !== booking._id) refuse('refused', 'That payment belongs to another booking.');
			const blocked = paymentCancelBlocker(booking, payment);
			if (blocked) refuse('refused', blocked);
			await ctx.db.patch(payment._id, { status: 'cancelled', cancelledAt: now, cancelledBy: admin.email, cancelReason: reason });
			amount = payment.amount;
			paymentId = payment._id;
			entry = payment;
		}

		const gross = roundMoney(money.gross - amount);
		await writeBooking(ctx, booking, await stayPaymentReversalPatch(ctx, booking, gross),
			{ actor: admin.email, kind: 'payment_cancelled', reason, details: { amount, paymentId } });
		if (entry) await keepEntryCorrection(ctx, entry, admin.email, reason);
	}
});
