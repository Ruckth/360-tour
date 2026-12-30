import { v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { keepEntryCorrection } from '../../pos/model';
import { assertBookingRevision, cleanReason, effectiveTime, type BookingPatch } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { manualPaymentMethod } from '../../shared/financeValidators';
import { paymentAmendBlocker } from '../private/stayCorrections';
import { loadBooking } from '../private/stays';
import { refuse } from '../../shared/refuse';

/**
 * Corrects how or when a hand-entered payment was received (wrong method, wrong date, note). The
 * amount is not changed here: cancel a mistaken entry instead. Order and online payments refuse.
 */
export const amendPayment = adminMutation({
	right: 'bookings',
	args: {
		bookingId: v.id('bookings'),
		paymentId: v.id('bookingPayments'),
		expectedRevision: v.number(),
		method: v.optional(manualPaymentMethod),
		effectiveAt: v.optional(v.number()),
		note: v.optional(v.string()),
		reason: v.string()
	},
	handler: async (ctx, args) => {
		requireApproval(ctx.operationsAccess);
		const admin = ctx.admin;
		const booking = await loadBooking(ctx, args.bookingId);
		assertBookingRevision(booking, args.expectedRevision);
		const payment = await ctx.db.get(args.paymentId);
		if (!payment || payment.bookingId !== booking._id) refuse('refused', 'That payment belongs to another booking.');
		const blocked = paymentAmendBlocker(payment);
		if (blocked) refuse('refused', blocked);
		const reason = cleanReason(args.reason, 'Reason for the correction')!;
		const method = args.method ?? payment.method;
		const effectiveAt = args.effectiveAt === undefined ? payment.effectiveAt : effectiveTime(args.effectiveAt);
		const note = args.note === undefined ? payment.note : cleanReason(args.note, 'Note', false);
		if (method === payment.method && effectiveAt === payment.effectiveAt && note === payment.note) refuse('refused', 'Nothing changed.');
		const now = Date.now();
		await ctx.db.patch(payment._id, { method, effectiveAt, note, amendedAt: now, amendedBy: admin.email });
		const patch: BookingPatch = booking.paidAt === payment.effectiveAt && effectiveAt !== payment.effectiveAt ? { paidAt: effectiveAt } : {};
		await writeBooking(ctx, booking, patch, {
			actor: admin.email, kind: 'payment_amended', reason, effectiveAt,
			details: { paymentId: payment._id, before: { method: payment.method, effectiveAt: payment.effectiveAt, note: payment.note ?? null }, after: { method, effectiveAt, note: note ?? null } }
		});
		await keepEntryCorrection(ctx, payment, admin.email, reason);
	}
});
