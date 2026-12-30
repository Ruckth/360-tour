import { serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import { ConvexError, v } from 'convex/values';
import { adminMutation, requireApproval } from '../../auth/model';
import { assertNotOnOpenOrder } from '../../pos/model';
import { cleanReason } from '../../shared/bookingMoney';
import { demoCode } from '../../shared/codes';
import { roundMoney } from '../../shared/orderMath';
import { assertFinalRangePrice } from '../../shared/rangedPrice';
import { includedServiceVat } from '../../shared/serviceVat';
import { loadAppointment } from '../private/administration';
import { assertFresh, recordAppointmentChange } from '../private/appointmentChanges';
import { appointmentMoney } from '../private/appointmentFinance';
import { assertVisitReturnAvailable } from '../private/visitReturnGuard';

/**
 * Sets (or updates prior to balance settlement, or applies a post-settlement discount to)
 * the final unit price within the original frozen range bounds and records the disclosed condition.
 */
export const finalizeAppointmentRange = adminMutation({
	args: {
		appointmentId: v.id('appointments'),
		expectedRevision: v.number(),
		offerVersion: v.string(),
		price: v.number(),
		condition: v.string(),
		discount: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const offer = appointment.rangeOffer;
		const condition = cleanReason(args.condition, 'Applicable pricing condition')!;
		const discount = args.discount ?? 0;
		if (discount !== 0) requireApproval(ctx.operationsAccess);
		if (
			appointment.rangeFinal
			&& offer?.version === args.offerVersion
			&& appointment.rangeFinal.price === args.price
			&& appointment.rangeFinal.condition === condition
			&& (appointment.rangeFinal.discount ?? 0) === discount
		) {
			const money = appointmentMoney(appointment);
			return {
				settled: appointment.paymentStatus === 'paid',
				finalTotal: appointment.price,
				owed: money.owed,
				surplus: money.surplus,
				replayed: true,
			};
		}
		assertVisitReturnAvailable(appointment);
		assertFresh(appointment, args.expectedRevision);
		if (!offer || offer.version !== args.offerVersion) {
			throw new ConvexError('Review the original ranged offer before setting the final price.');
		}
		if (appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'refunded') {
			throw new ConvexError('Closed or refunded appointments cannot be finalized.');
		}
		const money = appointmentMoney(appointment);
		if (!appointment.coverage && (!appointment.rangeReview || money.net <= 0)) {
			throw new ConvexError('A reviewed deposit is required before setting the final price.');
		}
		if (serviceCheckoutExpiresAt(appointment) > Date.now()) {
			throw new ConvexError('Online checkout is in progress. Wait for it to finish or expire before updating the final price.');
		}
		await assertNotOnOpenOrder(ctx, { appointmentId: appointment._id }, 'This appointment');

		// Validate unit price strictly against the frozen original range (never altered by catalog edits).
		assertFinalRangePrice(
			{
				minimum: offer.minimum,
				maximum: offer.maximum,
				deposit: offer.deposit,
				conditions: offer.conditions,
				cancellationPolicy: offer.cancellationPolicy,
			},
			args.price,
			condition,
		);
		if (!Number.isSafeInteger(discount) || discount < 0 || discount > args.price) {
			throw new ConvexError('Discount must be between 0 and the final price.');
		}

		// After full settlement, only allow a subsequent discount on the same agreed unit price (which yields a refundable surplus).
		if (appointment.rangeFinal && appointment.paymentStatus === 'paid') {
			const previousDiscount = appointment.rangeFinal.discount ?? 0;
			if (args.price !== appointment.rangeFinal.price || discount <= previousDiscount) {
				throw new ConvexError('The final price is already settled. Record a refund or apply an additional discount instead.');
			}
		}

		const finalTotal = roundMoney(args.price - discount);
		const settled = money.net >= finalTotal;
		const surplus = Math.max(0, roundMoney(money.net - finalTotal));
		const owed = settled ? 0 : Math.max(0, roundMoney(finalTotal - money.net));
		const now = Date.now();

		await recordAppointmentChange(ctx, appointment, {
			rangeFinal: {
				price: args.price,
				...(discount > 0 ? { discount } : {}),
				condition,
				by: ctx.admin.email,
				at: now,
			},
			price: finalTotal,
			financialRevision: (appointment.financialRevision ?? 0) + 1,
			...(settled
				? {
					paymentStatus: 'paid' as const,
					paidAt: appointment.paidAt ?? now,
					paidBy: appointment.paidBy ?? ctx.admin.email,
					receiptVatShare: includedServiceVat(finalTotal),
					receiptNumber: appointment.receiptNumber ?? demoCode('SREC', appointment._id),
				}
				: {}),
		}, {
			actor: ctx.admin.email,
			kind: 'payment',
			reason: condition,
			effectiveAt: now,
			details: [
				{ field: 'finalPrice', from: appointment.rangeFinal?.price ?? null, to: args.price },
				...(discount > 0 || (appointment.rangeFinal?.discount ?? 0) > 0
					? [{ field: 'discount', from: appointment.rangeFinal?.discount ?? 0, to: discount }]
					: []),
				{ field: 'finalCondition', from: appointment.rangeFinal?.condition ?? null, to: condition },
			],
		});

		return { settled, finalTotal, owed, surplus, replayed: false };
	},
});
