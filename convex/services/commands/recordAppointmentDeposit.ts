import { ConvexError, v } from 'convex/values';
import { adminMutation } from '../../auth/model';
import { assertNotOnOpenOrder } from '../../pos/model';
import { attemptKey, effectiveTime } from '../../shared/bookingMoney';
import { locales } from '../../shared/conciergeCopy';
import { manualPaymentMethod } from '../../shared/financeValidators';
import { assertMoney } from '../../shared/money';
import { appointmentHoldExpiresAt, buildServiceRangeOffer, serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import { loadAppointment, MINUTE } from '../private/administration';
import { assertFresh, recordAppointmentChange } from '../private/appointmentChanges';
import { findServiceOption } from '../private/serviceCatalog';
import { assertVisitReturnAvailable } from '../private/visitReturnGuard';

/** Records a disclosed deposit collected at the desk for a ranged service appointment. */
export const recordAppointmentDeposit = adminMutation({
	args: {
		appointmentId: v.id('appointments'),
		expectedRevision: v.number(),
		offerVersion: v.string(),
		locale: v.optional(v.string()),
		method: manualPaymentMethod,
		effectiveAt: v.optional(v.number()),
		idempotencyKey: v.string(),
	},
	handler: async (ctx, args) => {
		const appointment = await loadAppointment(ctx, args.appointmentId);
		const key = attemptKey(args.idempotencyKey);
		const replay = await ctx.db.query('appointmentPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
		if (replay) {
			if (replay.kind !== 'deposit' || replay.appointmentId !== appointment._id || replay.method !== args.method || (args.effectiveAt !== undefined && replay.effectiveAt !== args.effectiveAt)) {
				throw new ConvexError('Deposit attempt key was already used for different details.');
			}
			return { paymentId: replay._id, replayed: true };
		}
		assertVisitReturnAvailable(appointment);
		assertFresh(appointment, args.expectedRevision);
		if (!appointment.rangeOffer) throw new ConvexError('This appointment does not use ranged pricing.');
		if (appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'refunded') {
			throw new ConvexError('Closed appointment cannot accept a deposit.');
		}
		if (appointment.coverage) throw new ConvexError('This appointment is covered by a package entitlement and requires no deposit.');
		if (appointment.amountPaid > 0 || appointment.rangeFinal) {
			throw new ConvexError('A deposit was already recorded for this appointment.');
		}
		if (Date.now() >= appointmentHoldExpiresAt(appointment)) {
			throw new ConvexError('This appointment hold expired. Please book a new time.');
		}
		if (serviceCheckoutExpiresAt(appointment) > Date.now()) {
			throw new ConvexError('Online checkout is in progress. Wait for it to finish or expire before recording a desk deposit.');
		}
		await assertNotOnOpenOrder(ctx, { appointmentId: appointment._id }, 'This appointment');
		const service = await ctx.db.get(appointment.serviceId);
		if (!service || service.status !== 'active' || service.currency !== appointment.currency) {
			throw new ConvexError('This service is no longer active for a new deposit.');
		}
		const durationMin = Math.round((appointment.end - appointment.start) / MINUTE);
		const option = findServiceOption(service, durationMin);
		if (!option?.rangedPrice) {
			throw new ConvexError('This service no longer uses ranged pricing.');
		}
		const offer = buildServiceRangeOffer({
			serviceId: service._id,
			serviceSlug: service.slug,
			serviceName: service.name,
			durationMin: option.durationMin,
			start: appointment.start,
			currency: service.currency,
			rangedPrice: option.rangedPrice,
		});
		if (offer.version !== args.offerVersion) {
			throw new ConvexError({ code: 'service_range_changed', message: 'The pricing range or conditions changed. Review the latest offer with the guest before recording the deposit.' });
		}
		const locale = args.locale && locales.some(item => item === args.locale) ? args.locale : 'en';
		assertMoney(offer.dueNow, 'Deposit');
		const effectiveAt = effectiveTime(args.effectiveAt);
		const now = Date.now();
		const paymentId = await ctx.db.insert('appointmentPayments', {
			appointmentId: appointment._id,
			amount: offer.dueNow,
			currency: appointment.currency,
			method: args.method,
			origin: 'desk',
			kind: 'deposit',
			effectiveAt,
			recordedAt: now,
			recordedBy: ctx.admin.email,
			idempotencyKey: key,
			status: 'recorded',
			refunded: 0,
		});
		await recordAppointmentChange(ctx, appointment, {
			rangeOffer: offer,
			rangeReview: { version: offer.version, locale, acceptedAt: now, channel: 'desk' },
			price: offer.minimum,
			amountPaid: offer.dueNow,
			depositPaidAt: effectiveAt,
			holdExpiresAt: undefined,
			financialRevision: (appointment.financialRevision ?? 0) + 1,
		}, {
			actor: ctx.admin.email,
			kind: 'payment',
			reason: 'Disclosed deposit recorded at the desk',
			effectiveAt,
			details: [
				{ field: 'paymentId', from: null, to: paymentId },
				{ field: 'method', from: null, to: args.method },
			],
		});
		return { paymentId, replayed: false };
	},
});
