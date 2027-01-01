import { v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { assertFresh, cancelAppointmentRecord } from '../private/appointmentChanges';
import { loadAppointment } from '../private/administration';
import { refuse } from '../../shared/refuse';
import { appointmentRevision } from '../../shared/appointmentWindow';
import { attemptKey } from '../../shared/bookingMoney';
import { refundMethod } from '../../shared/financeValidators';
import { recordAppointmentRefund } from '../private/appointmentFinance';

/** Payments of one visit a cancel can give back. */
const MAX_REFUNDS = 10;

/** Keeps the record and its payment state; frees the staff member's time. `refunds`: money already given back, one row for each payment, recorded in the same save. */
export const cancelAppointment = adminMutation({
	args: { appointmentId: v.id('appointments'), expectedRevision: v.number(), reason: v.optional(v.string()), tellGuest: v.optional(v.boolean()),
		refunds: v.optional(v.array(v.object({
			amount: v.number(), currency: v.string(), method: refundMethod, reason: v.string(), idempotencyKey: v.string(), effectiveAt: v.optional(v.number()),
			paymentId: v.optional(v.id('appointmentPayments')), orderId: v.optional(v.id('orders')), pendingProvider: v.optional(v.boolean()),
		})))
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const refunds = args.refunds ?? [];
		if (refunds.length) requireApproval(ctx.operationsAccess);
		if (refunds.length > MAX_REFUNDS) refuse('refused', `Give back at most ${MAX_REFUNDS} payments at a time.`);
		const recordRefunds = async () => {
			for (const refund of refunds) {
				const current = await loadAppointment(ctx, args.appointmentId);
				await recordAppointmentRefund(ctx, current, { ...refund, expectedRevision: appointmentRevision(current) }, admin.email);
			}
		};
		// The answer was lost: the same cancel again finds its refunds recorded, or is refused when they differ.
		if (appointment.status === 'cancelled' && refunds.length && await ctx.db.query('appointmentRefunds').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', attemptKey(refunds[0].idempotencyKey))).first()) {
			await recordRefunds();
			return;
		}
		assertFresh(appointment, args.expectedRevision);
		if (appointment.status !== 'booked' && appointment.status !== 'arrived') refuse('refused', 'Appointment cannot be cancelled');
		await cancelAppointmentRecord(ctx, appointment, { actor: admin.email, reason: args.reason, tellGuest: args.tellGuest });
		await recordRefunds();
	}
});
