import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { adminMutation, requireApproval } from '../../auth/model';
import { keepEntryCorrection } from '../../pos/model';
import { getGuestPolicy } from '../../settings/model';
import { assertBookingRevision, assertNoLiveCheckout, bookingRevision, cleanReason } from '../../shared/bookingMoney';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import { holdLapses, keepsNights } from '../../shared/stayHold';
import { releaseBookingDates } from '../private/availabilityWrites';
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
		const updated = await writeBooking(ctx, booking, await stayPaymentReversalPatch(ctx, booking, gross),
			{ actor: admin.email, kind: 'payment_cancelled', reason, details: { amount, paymentId } });
		if (booking.status === 'pending') await withoutDeposit(ctx, booking, updated);
		if (entry) await keepEntryCorrection(ctx, entry, admin.email, reason);
	}
});

/**
 * The only money on a stay that isn't confirmed was entered by mistake: it stands as it did before. One staff entered
 * gives its nights back; an online one waits for the guest's payment again, for as long as a new booking does, so that
 * the right amount can be recorded without the stay going meanwhile.
 */
async function withoutDeposit(ctx: MutationCtx, before: Doc<'bookings'>, now: Doc<'bookings'>) {
	if (keepsNights(before) && !keepsNights(now)) return await releaseBookingDates(ctx, now);
	if (holdLapses(before) || !holdLapses(now)) return;
	const until = Date.now() + (await getGuestPolicy(ctx)).newStayHoldMinutes * 60_000;
	if (bookingHoldExpiresAt(now) >= until) return;
	await ctx.db.patch(now._id, { unpaidHoldExpiresAt: until });
	await ctx.scheduler.runAt(until, internal.bookings.maintenance.expireBookingHold, { bookingId: now._id, expectedRevision: bookingRevision(now) });
}
