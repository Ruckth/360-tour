import { onlineRangeMinimum } from '../../shared/rangedPrice';
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { internal } from '../../_generated/api';
import { adminMutation, adminQuery, internalMutation, internalQuery, type MutationCtx, publicAction, publicQuery, requireApproval } from '../../auth/model';
import { assertNotOnOpenOrder, keepVisitPayment, keepVisitRefund } from '../../pos/model';
import { appointmentRevision, serviceMinutes } from '../../shared/appointmentWindow';
import { demoCode } from '../../shared/codes';
import { locales } from '../../shared/conciergeCopy';
import { roundMoney } from '../../shared/orderMath';
import {
	appointmentHoldExpiresAt,
	isPendingServiceHold,
	needsServiceDeposit,
	serviceCheckoutExpiresAt,
	serviceRangeReviewValidator,
} from '../../shared/serviceRange';
import { includedServiceVat } from '../../shared/serviceVat';
import { assertFresh, recordAppointmentChange } from '../private/appointmentChanges';
import { appointmentMoney, fullyRefundedAppointment } from '../private/appointmentFinance';
import { currentServiceDepositOffer } from '../private/serviceCatalog';
import { bedProblemFor } from '../private/beds';
import { assertStaffFree, SLOT_CONFLICT } from '../private/serviceSlots';
import { publicAppointmentPayResult, serviceStripeCheckoutResult } from '../validators';
import { refuse } from '../../shared/refuse';
import { appendRecordHistory } from '../../audit/model';
import { cardOfferedTo, STRIPE_API_VERSION } from '../../bookings/model';
import { normalizeEmail } from '../../shared/validation';
import { readEnv } from '../../lib/env';

const CHECKOUT_LIFETIME_SECONDS = 60 * 60;

function needsCaptureReview(message: string): never {
	throw new ConvexError({ code: 'STRIPE_CAPTURE_REVIEW', message });
}

function assertOnlineStripeMinimum(amount: number, currency: string) {
	const min = onlineRangeMinimum(currency);
  if (min === undefined || amount > 99_999_999) throw new ConvexError({ code: 'UNSUPPORTED_STRIPE_AMOUNT', message: 'Arrange payment at the desk for this currency or amount.' });
	if (!Number.isSafeInteger(amount) || amount < min) {
		throw new ConvexError({
			code: 'BELOW_STRIPE_MINIMUM',
			message: `Online card payments require at least ${(min / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency.toUpperCase()}.`,
		});
	}
}

function guestEmailOf(appointment: { guestEmail?: string }) {
	return appointment.guestEmail ? normalizeEmail(appointment.guestEmail) : null;
}

export const getForGuestPay = publicQuery({
	returns: publicAppointmentPayResult,
	reason: "Appointment access-token capability; returns only the specific appointment's non-PII offer, payment state, and receipt terms.",
	args: { appointmentId: v.string(), accessToken: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('appointments', args.appointmentId);
		if (!id || !args.accessToken.trim()) return null;
		const appointment = await ctx.db.get(id);
		if (!appointment || !appointment.accessToken || appointment.accessToken !== args.accessToken) return null;
		// eslint-disable-next-line convex-queries/no-clock -- payment: the hold and the Stripe checkout end at the server's time
		const now = Date.now();
		const depositPending = needsServiceDeposit(appointment) && !appointment.rangeFinal;
		const holdExpires = depositPending ? appointmentHoldExpiresAt(appointment) : undefined;
		const checkoutActive = appointment.rangeReview && serviceCheckoutExpiresAt(appointment) > now;
		const refreshOffer = depositPending && appointment.paymentStatus === 'unpaid'
			&& appointment.status !== 'cancelled' && appointment.status !== 'no_show' && !checkoutActive
			&& holdExpires !== undefined && now < holdExpires;
		const current = refreshOffer ? await currentServiceDepositOffer(ctx, appointment) : appointment.rangeOffer;
		const offer = current ?? appointment.rangeOffer;
		const changed = refreshOffer && current?.version !== appointment.rangeOffer?.version;
		const money = appointmentMoney(appointment);
		const holdExpired = holdExpires !== undefined && now >= holdExpires;
		let payState:
			| 'deposit_payable'
			| 'awaiting_final_price'
			| 'balance_payable'
			| 'settled'
			| 'refunded'
			| 'expired'
			| 'closed'
			| 'not_payable';
		if (appointment.paymentStatus === 'refunded') {
			payState = 'refunded';
		} else if (appointment.paymentStatus === 'paid') {
			payState = 'settled';
		} else if (appointment.status === 'cancelled' && (appointment.cancelledBy === 'system:expiry' || appointment.cancelledBy === 'system:stripe')) {
			payState = 'expired';
		} else if (appointment.status === 'cancelled' || appointment.status === 'no_show') {
			payState = 'closed';
		} else if (!appointment.rangeOffer) {
			payState = 'not_payable';
		} else if (appointment.coverage) {
			payState = 'settled';
		} else if (depositPending) {
			payState = holdExpired ? 'expired' : !current ? 'closed' : 'deposit_payable';
		} else if (!appointment.rangeFinal) {
			payState = 'awaiting_final_price';
		} else if (money.owed > 0) {
			payState = 'balance_payable';
		} else {
			payState = 'settled';
		}
		// Older Stripe return links did not include a stage. The last issued checkout
		// distinguishes a completed deposit from a balance that may still be processing.
		const latestCheckoutKind = payState === 'balance_payable' ? appointment.checkoutRequest?.kind ?? (
			await ctx.db.query('serviceStripeCheckoutAttempts')
				.withIndex('by_appointmentId_and_attempt', q => q.eq('appointmentId', appointment._id))
				.order('desc').first()
		)?.kind : undefined;
		const [paymentRows, refundRows] = await Promise.all([
			ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', appointment._id)).take(50),
			ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', appointment._id)).take(50),
		]);
		return {
			_id: appointment._id,
			confirmationCode: appointment.confirmationCode,
			serviceName: offer?.serviceName ?? appointment.serviceNameSnapshot,
			durationMin: Math.round(serviceMinutes(appointment)),
			start: appointment.start,
			end: appointment.end,
			currency: appointment.currency,
			status: appointment.status,
			paymentStatus: appointment.paymentStatus,
			payState,
			cardOffered: await cardOfferedTo(ctx, guestEmailOf(appointment)),
			revision: appointmentRevision(appointment),
			...(offer ? { offer } : {}),
			offerChanged: changed,
			...(latestCheckoutKind ? { latestCheckoutKind } : {}),
			...(appointment.rangeReview ? { rangeReview: appointment.rangeReview } : {}),
			...(appointment.rangeFinal ? { rangeFinal: appointment.rangeFinal, finalTotal: appointment.price } : {}),
			...(payState === 'deposit_payable' && holdExpires !== undefined ? { holdExpiresAt: holdExpires } : {}),
			...(appointment.receiptNumber ? { receiptNumber: appointment.receiptNumber } : {}),
			money: {
				gross: money.gross,
				refunded: money.refunded,
				net: money.net,
				owed: money.owed,
				depositDue: payState === 'deposit_payable' && offer ? offer.dueNow : 0,
				surplus: money.surplus,
			},
			payments: paymentRows
				.filter(row => row.status === 'recorded')
				.map(row => ({
					amount: row.amount,
					currency: row.currency,
					kind: row.kind ?? 'full',
					method: row.method,
					effectiveAt: row.effectiveAt,
				})),
			refunds: refundRows.map(row => ({
				amount: row.amount,
				currency: row.currency,
				method: row.method,
				reason: row.reason,
				status: row.status ?? 'recorded',
				effectiveAt: row.effectiveAt,
			})),
		};
	},
});

export const beginCheckout = internalMutation({
	args: {
		appointmentId: v.id('appointments'),
		accessToken: v.string(),
		rangeReview: v.optional(serviceRangeReviewValidator),
		expectedRevision: v.optional(v.number()),
		siteUrl: v.string(),
	},
	handler: async (ctx, args) => {
		let appointment = await ctx.db.get(args.appointmentId);
		if (!appointment || !appointment.accessToken || appointment.accessToken !== args.accessToken) {
			throw new ConvexError('Appointment access denied');
		}
		if (!appointment.rangeOffer || appointment.coverage) {
			throw new ConvexError('This appointment does not require online payment.');
		}
		if (appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'paid' || appointment.paymentStatus === 'refunded') {
			throw new ConvexError('Appointment is no longer payable.');
		}
		await assertNotOnOpenOrder(ctx, { appointmentId: appointment._id }, 'This appointment');
		const now = Date.now();
		let kind: 'deposit' | 'balance';
		let amount: number;
		let offerVersion: string;
		let expectedRevision: number | undefined;
		let serviceName: string;

		if (appointment.amountPaid === 0 && !appointment.rangeFinal) {
			if (now >= appointmentHoldExpiresAt(appointment)) {
				throw new ConvexError({ code: 'hold_expired', message: 'This appointment hold expired. Please book a new time.' });
			}
			const offer = appointment.rangeReview && serviceCheckoutExpiresAt(appointment) > now
				? appointment.rangeOffer
				: await currentServiceDepositOffer(ctx, appointment);
			if (!offer) {
				throw new ConvexError({ code: 'service_range_changed', message: 'This service offer is no longer available. Please choose another option.' });
			}
			if (!args.rangeReview || args.rangeReview.version !== offer.version || !locales.some(l => l === args.rangeReview!.locale)) {
				throw new ConvexError({ code: 'service_range_changed', message: 'Review the current price range, deposit, and pricing conditions before paying.' });
			}
			if (!appointment.rangeReview || appointment.rangeOffer.version !== offer.version) {
				const accepted = {
					version: offer.version,
					locale: args.rangeReview.locale,
					acceptedAt: now,
					channel: 'payment_link' as const,
				};
				await ctx.db.patch(appointment._id, {
					rangeOffer: offer,
					rangeReview: accepted,
					price: offer.minimum,
					serviceNameSnapshot: offer.serviceName,
				});
				appointment = { ...appointment, rangeOffer: offer, rangeReview: accepted, price: offer.minimum, serviceNameSnapshot: offer.serviceName };
			}
			kind = 'deposit';
			amount = offer.dueNow;
			offerVersion = offer.version;
			serviceName = offer.serviceName;
		} else if (appointment.rangeFinal) {
			const money = appointmentMoney(appointment);
			if (money.owed <= 0) throw new ConvexError('No balance remains on this appointment.');
			if (args.expectedRevision !== undefined && args.expectedRevision !== appointmentRevision(appointment)) {
				throw new ConvexError({ code: 'service_range_changed', message: 'The final bill changed. Review the updated amount before paying.' });
			}
			kind = 'balance';
			amount = money.owed;
			offerVersion = appointment.rangeOffer.version;
			expectedRevision = appointmentRevision(appointment);
			serviceName = appointment.rangeOffer.serviceName;
		} else {
			throw new ConvexError('Deposit already received. Waiting for staff to finalize the price.');
		}

		if (!await cardOfferedTo(ctx, guestEmailOf(appointment))) {
			throw new ConvexError({ code: 'card_unavailable', message: 'Card is not available for this appointment. Contact the resort to pay.' });
		}
		assertOnlineStripeMinimum(amount, appointment.currency);

		if (appointment.stripeCheckoutUrl && (appointment.stripeCheckoutExpiresAt ?? 0) > now) {
			if ((appointment.stripeCheckoutAmount ?? 0) !== amount) {
				throw new ConvexError('Checkout amount changed. Wait for the current checkout to expire.');
			}
			return { checkoutUrl: appointment.stripeCheckoutUrl, request: null };
		}
		const durationMin = Math.round(serviceMinutes(appointment));
		if (
			appointment.checkoutRequest
			&& appointment.checkoutRequest.expiresAt > now + 30 * 60 * 1000
			&& appointment.checkoutRequest.amount === amount
			&& appointment.checkoutRequest.kind === kind
			&& appointment.checkoutRequest.currency === appointment.currency
			&& appointment.checkoutRequest.serviceName === serviceName
			&& appointment.checkoutRequest.durationMin === durationMin
			&& appointment.checkoutRequest.start === appointment.start
			&& appointment.checkoutRequest.offerVersion === offerVersion
			&& appointment.checkoutRequest.expectedRevision === expectedRevision
			&& appointment.checkoutRequest.guestEmail === appointment.guestEmail
			&& appointment.checkoutRequest.siteUrl === args.siteUrl
		) {
			return { checkoutUrl: null, request: appointment.checkoutRequest };
		}
		const request = {
			attempt: (appointment.checkoutAttempt ?? 0) + 1,
			expiresAt: (Math.floor(now / 1000) + CHECKOUT_LIFETIME_SECONDS) * 1000,
			amount,
			kind,
			currency: appointment.currency,
			serviceName,
			durationMin,
			start: appointment.start,
			siteUrl: args.siteUrl,
			guestEmail: appointment.guestEmail,
			offerVersion,
			...(expectedRevision !== undefined ? { expectedRevision } : {}),
		};
		await ctx.db.insert('serviceStripeCheckoutAttempts', {
			appointmentId: appointment._id,
			attempt: request.attempt,
			kind,
			amount: request.amount,
			currency: request.currency,
			serviceId: appointment.serviceId,
			start: appointment.start,
			durationMin,
			offerVersion,
			...(expectedRevision !== undefined ? { expectedRevision } : {}),
			expiresAt: request.expiresAt,
		});
		if (kind === 'deposit') {
			await ctx.scheduler.runAt(request.expiresAt, internal.services.maintenance.expireAppointmentHold, {
				appointmentId: appointment._id,
				expectedRevision: appointmentRevision(appointment),
			});
		}
		await ctx.db.patch(appointment._id, {
			checkoutAttempt: request.attempt,
			checkoutRequest: request,
			...(kind === 'deposit' ? { holdExpiresAt: request.expiresAt } : {}),
			stripeCheckoutSessionId: undefined,
			stripeCheckoutUrl: undefined,
			stripeCheckoutExpiresAt: undefined,
			stripeCheckoutAmount: undefined,
		});
		return { checkoutUrl: null, request };
	},
});

export const saveCheckoutSession = internalMutation({
	args: {
		appointmentId: v.id('appointments'),
		accessToken: v.string(),
		sessionId: v.string(),
		url: v.string(),
		expiresAt: v.number(),
		attempt: v.number(),
		amount: v.number(),
		kind: v.union(v.literal('deposit'), v.literal('balance')),
		currency: v.string(),
		offerVersion: v.string(),
		expectedRevision: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const appointment = await ctx.db.get(args.appointmentId);
		if (!appointment || appointment.accessToken !== args.accessToken || appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'paid' || appointment.paymentStatus === 'refunded') {
			refuse('refused', 'Appointment is no longer payable');
		}
		if (
			appointment.checkoutAttempt !== args.attempt
			|| appointment.currency !== args.currency
			|| appointment.rangeOffer?.version !== args.offerVersion
			|| (args.kind === 'balance' && args.expectedRevision !== undefined && appointmentRevision(appointment) !== args.expectedRevision)
		) {
			refuse('refused', 'Appointment changed during checkout. Please start a new checkout.');
		}
		const currentDue = args.kind === 'deposit'
			? (appointment.amountPaid === 0 ? appointment.rangeOffer.dueNow : 0)
			: appointmentMoney(appointment).owed;
		if (currentDue !== args.amount || !Number.isSafeInteger(args.amount) || args.amount <= 0 || !Number.isSafeInteger(args.expiresAt) || args.expiresAt <= Date.now()) {
			refuse('refused', 'Invalid checkout amount or expiry');
		}
		if (appointment.stripeCheckoutSessionId === args.sessionId) return;
		if (
			appointment.checkoutRequest?.attempt !== args.attempt
			|| appointment.checkoutRequest.amount !== args.amount
			|| appointment.checkoutRequest.kind !== args.kind
			|| appointment.checkoutRequest.currency !== args.currency
			|| appointment.checkoutRequest.offerVersion !== args.offerVersion
		) {
			refuse('refused', 'Appointment changed during checkout. Please start a new checkout.');
		}
		if (appointment.stripeCheckoutSessionId && appointment.stripeCheckoutSessionId !== args.sessionId) {
			refuse('refused', 'A different checkout already exists');
		}
		const attempt = await ctx.db
			.query('serviceStripeCheckoutAttempts')
			.withIndex('by_appointmentId_and_attempt', q => q.eq('appointmentId', appointment._id).eq('attempt', args.attempt))
			.unique();
		if (attempt) {
			await ctx.db.patch(attempt._id, { sessionId: args.sessionId, expiresAt: args.expiresAt });
		} else {
			await ctx.db.insert('serviceStripeCheckoutAttempts', {
				appointmentId: appointment._id,
				attempt: args.attempt,
				sessionId: args.sessionId,
				kind: args.kind,
				amount: args.amount,
				currency: args.currency,
				serviceId: appointment.serviceId,
				start: appointment.start,
				durationMin: Math.round(serviceMinutes(appointment)),
				offerVersion: args.offerVersion,
				...(args.expectedRevision !== undefined ? { expectedRevision: args.expectedRevision } : {}),
				expiresAt: args.expiresAt,
			});
		}
		await ctx.db.patch(appointment._id, {
			stripeCheckoutAmount: args.amount,
			stripeCheckoutSessionId: args.sessionId,
			stripeCheckoutUrl: args.url,
			stripeCheckoutExpiresAt: args.expiresAt,
			...(args.kind === 'deposit' ? { holdExpiresAt: Math.max(appointment.holdExpiresAt ?? 0, args.expiresAt) } : {}),
			checkoutRequest: undefined,
		});
		await ctx.scheduler.runAt(args.expiresAt, internal.services.payments.stripe.expireCheckout, {
			appointmentId: args.appointmentId,
			sessionId: args.sessionId,
		});
	},
});

export const expireCheckout = internalMutation({
	args: { appointmentId: v.string(), sessionId: v.string() },
	handler: async (ctx, args) => {
		const id = ctx.db.normalizeId('appointments', args.appointmentId);
		const appointment = id ? await ctx.db.get(id) : null;
		if (!appointment) {
			await recordOrphan(ctx, `service-expiry:${args.sessionId}`, { appointmentId: args.appointmentId, type: 'expiry' });
			return;
		}
		if (appointment.stripeCheckoutSessionId !== args.sessionId) return;
		if (appointment.status === 'cancelled' || appointment.status === 'no_show' || appointment.paymentStatus === 'paid' || appointment.paymentStatus === 'refunded') return;
		const now = Date.now();
		if ((appointment.stripeCheckoutExpiresAt ?? 0) > now) return;
		const attempt = await ctx.db
			.query('serviceStripeCheckoutAttempts')
			.withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId))
			.unique();
		if (appointment.amountPaid > 0) {
			// Deposit is already paid; balance checkout expiry clears session fields without cancelling the slot.
			await recordAppointmentChange(ctx, appointment, {
				stripeCheckoutSessionId: undefined,
				stripeCheckoutUrl: undefined,
				stripeCheckoutExpiresAt: undefined,
				stripeCheckoutAmount: undefined,
				checkoutRequest: undefined,
			}, { actor: 'system:stripe', kind: 'payment', reason: 'Balance checkout expired', details: [{ field: 'sessionId', from: args.sessionId, to: null }] });
			if (attempt) await ctx.db.patch(attempt._id, { expiredRevision: appointmentRevision(appointment) + 1 });
			return;
		}
		if (!isPendingServiceHold(appointment) || appointmentHoldExpiresAt(appointment) > now) return;
		await recordAppointmentChange(ctx, appointment, {
			status: 'cancelled',
			cancelledAt: now,
			cancelledBy: 'system:stripe',
			cancellationReason: 'Deposit hold expired',
			holdExpiresAt: undefined,
			stripeCheckoutUrl: undefined,
			checkoutRequest: undefined,
		}, { actor: 'system:stripe', kind: 'cancelled', reason: 'Deposit hold expired', details: [{ field: 'sessionId', from: args.sessionId, to: null }] });
		if (attempt) await ctx.db.patch(attempt._id, { expiredRevision: appointmentRevision(appointment) + 1 });
	},
});

export const createCheckout = publicAction({
	returns: serviceStripeCheckoutResult,
	reason: 'Appointment access-token capability; internal beginCheckout validates the specific payable ranged appointment.',
	args: {
		appointmentId: v.id('appointments'),
		accessToken: v.string(),
		rangeReview: v.optional(serviceRangeReviewValidator),
		expectedRevision: v.optional(v.number()),
	},
	handler: async (ctx, args): Promise<{ url: string }> => {
		const key = readEnv('STRIPE_SECRET_KEY');
		const siteUrl = readEnv('SITE_URL')?.replace(/\/+$/, '');
		if (!key || !siteUrl || (!/^https:\/\//.test(siteUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(siteUrl))) {
			refuse('refused', 'Payments are not configured');
		}
		const { checkoutUrl, request } = await ctx.runMutation(internal.services.payments.stripe.beginCheckout, { ...args, siteUrl });
		if (checkoutUrl) return { url: checkoutUrl };
		if (!request) refuse('refused', 'Could not start checkout');
		const amount = request.amount;
		if (!Number.isSafeInteger(amount) || amount < 1) refuse('refused', 'Invalid payment amount');
		const currency = request.currency.toLowerCase();
		if (!/^[a-z]{3}$/.test(currency)) refuse('refused', 'Invalid currency');
		const returnUrl = new URL('/booking/pay', request.siteUrl);
		returnUrl.searchParams.set('appointmentId', args.appointmentId);
		returnUrl.searchParams.set('token', args.accessToken);
		const successUrl = new URL(returnUrl.toString());
		successUrl.searchParams.set('paid', request.kind);
		const label = request.kind === 'deposit'
			? `${request.serviceName} (${request.durationMin} min) · Deposit`
			: `${request.serviceName} (${request.durationMin} min) · Final balance`;
		const body = new URLSearchParams({
			mode: 'payment',
			'payment_method_types[0]': 'card',
			success_url: successUrl.toString(),
			cancel_url: returnUrl.toString(),
			client_reference_id: args.appointmentId,
			'metadata[entityType]': 'appointment',
			'metadata[appointmentId]': args.appointmentId,
			'metadata[paymentKind]': request.kind,
			'metadata[offerVersion]': request.offerVersion,
			'payment_intent_data[metadata][entityType]': 'appointment',
			'payment_intent_data[metadata][appointmentId]': args.appointmentId,
			'line_items[0][price_data][currency]': currency,
			'line_items[0][price_data][unit_amount]': String(amount),
			'line_items[0][price_data][product_data][name]': label,
			'line_items[0][quantity]': '1',
			expires_at: String(request.expiresAt / 1000),
		});
		if (request.guestEmail) body.set('customer_email', request.guestEmail);
		const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${key}`,
				'Content-Type': 'application/x-www-form-urlencoded',
				'Idempotency-Key': `appointment-${args.appointmentId}-${request.attempt}`,
				'Stripe-Version': STRIPE_API_VERSION,
			},
			body,
		});
		const session = await response.json() as { id?: string; url?: string; expires_at?: number; error?: { message?: string } };
		if (!response.ok || !session.id || !session.url || !session.expires_at) {
			throw new Error(session.error?.message ?? 'Could not start checkout'); // invariant-only: provider data
		}
		await ctx.runMutation(internal.services.payments.stripe.saveCheckoutSession, {
			appointmentId: args.appointmentId,
			accessToken: args.accessToken,
			sessionId: session.id,
			url: session.url,
			expiresAt: session.expires_at * 1000,
			attempt: request.attempt,
			amount: request.amount,
			kind: request.kind,
			currency: request.currency,
			offerVersion: request.offerVersion,
			...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
		});
		return { url: session.url };
	},
});

const captureArgs = {
	appointmentId: v.string(),
	sessionId: v.string(),
	amountTotal: v.number(),
	currency: v.string(),
	paymentIntentId: v.string(),
};
type Capture = { appointmentId: string; sessionId: string; amountTotal: number; currency: string; paymentIntentId: string };

async function applyCapture(ctx: MutationCtx, args: Capture) {
	const id = ctx.db.normalizeId('appointments', args.appointmentId);
	let appointment = id ? await ctx.db.get(id) : null;
	if (!appointment) {
		if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch'); // invariant-only: Stripe webhook reconciliation
		await recordOrphan(ctx, `service-checkout:${args.sessionId}`, {
			appointmentId: args.appointmentId, type: 'checkout', amount: args.amountTotal, currency: args.currency, paymentIntentId: args.paymentIntentId,
		});
		return { orphaned: true as const };
	}
	if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch'); // invariant-only: Stripe webhook reconciliation
	if (appointment.currency.toLowerCase() !== args.currency.toLowerCase()) needsCaptureReview('Checkout currency mismatch');
	const key = `stripe-checkout:${args.sessionId}`;
	const replay = await ctx.db.query('appointmentPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
	if (replay) {
		if (replay.appointmentId !== appointment._id || replay.amount !== args.amountTotal || replay.providerPaymentIntentId !== args.paymentIntentId) {
			needsCaptureReview('Checkout replay mismatch');
		}
		return;
	}
	if (await ctx.db.query('appointmentPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', args.paymentIntentId)).first()) {
		needsCaptureReview('Checkout replay mismatch');
	}
	const saved = await ctx.db.query('serviceStripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
	const currentSession = appointment.stripeCheckoutSessionId === args.sessionId;
	const durationMin = Math.round(serviceMinutes(appointment));
	if (!saved) {
		needsCaptureReview('Checkout session mismatch');
	}
	if (
		saved.appointmentId !== appointment._id
		|| saved.attempt !== (appointment.checkoutAttempt ?? 0)
		|| saved.serviceId !== appointment.serviceId
		|| saved.start !== appointment.start
		|| saved.durationMin !== durationMin
		|| saved.currency !== appointment.currency
		|| saved.offerVersion !== appointment.rangeOffer?.version
		|| (!currentSession && saved.expiredRevision !== appointmentRevision(appointment))
	) {
		needsCaptureReview('Checkout session mismatch');
	}
	if (saved.amount !== args.amountTotal) needsCaptureReview('Checkout amount mismatch');

	const now = Date.now();
	if (saved.kind === 'deposit') {
		// Availability can release an expired hold before the cleanup mutation runs.
		const cancelledByExpiry = appointment.status === 'cancelled'
			&& (appointment.cancelledBy === 'system:expiry' || appointment.cancelledBy === 'system:stripe');
		const expiredUnpaidHold = isPendingServiceHold(appointment) && now >= appointmentHoldExpiresAt(appointment);
		if ((cancelledByExpiry || expiredUnpaidHold) && appointment.amountPaid === 0 && !appointment.rangeFinal) {
			const [service, staff] = await Promise.all([ctx.db.get(appointment.serviceId), ctx.db.get(appointment.staffId)]);
			if (!service || service.status !== 'active' || !staff || staff.status !== 'active' || appointment.start <= now) {
				needsCaptureReview('Service or appointment slot is no longer available after hold expired');
			}
			try {
				await assertStaffFree(ctx, staff, appointment.start, appointment.blockedUntil, appointment._id);
			} catch (error) {
				if (error instanceof Error && error.message === SLOT_CONFLICT) {
					needsCaptureReview('Appointment slot was reassigned after hold expired; refund deposit and notify guest');
				}
				throw error;
			}
			if (await bedProblemFor(ctx, appointment, appointment)) needsCaptureReview('Appointment slot was reassigned after hold expired; refund deposit and notify guest');
			if (appointment.status !== 'booked') {
				await recordAppointmentChange(ctx, appointment, {
					status: 'booked',
					cancelledAt: undefined,
					cancelledBy: undefined,
					cancellationReason: undefined,
					holdExpiresAt: undefined,
				}, { actor: 'system:stripe', kind: 'status', reason: 'Recovered expired hold after delayed Stripe deposit capture' });
				appointment = (await ctx.db.get(appointment._id))!;
			}
		}
		if (
			appointment.status === 'cancelled'
			|| appointment.status === 'no_show'
			|| appointment.paymentStatus === 'paid'
			|| appointment.paymentStatus === 'refunded'
			|| appointment.amountPaid !== 0
			|| appointment.rangeOffer?.dueNow !== args.amountTotal
		) {
			needsCaptureReview('Appointment is no longer eligible for deposit capture');
		}
		const paymentId = await ctx.db.insert('appointmentPayments', {
			appointmentId: appointment._id,
			amount: args.amountTotal,
			currency: appointment.currency,
			method: 'stripe',
			origin: 'online',
			kind: 'deposit',
			providerSessionId: args.sessionId,
			providerPaymentIntentId: args.paymentIntentId,
			effectiveAt: now,
			recordedAt: now,
			recordedBy: 'system:stripe',
			idempotencyKey: key,
			status: 'recorded',
			refunded: 0,
		});
		await recordAppointmentChange(ctx, appointment, {
			amountPaid: args.amountTotal,
			depositPaidAt: now,
			holdExpiresAt: undefined,
			stripePaymentIntentId: args.paymentIntentId,
			stripeCheckoutSessionId: undefined,
			stripeCheckoutUrl: undefined,
			stripeCheckoutExpiresAt: undefined,
			stripeCheckoutAmount: undefined,
			checkoutRequest: undefined,
			financialRevision: (appointment.financialRevision ?? 0) + 1,
		}, {
			actor: 'system:stripe',
			kind: 'payment',
			reason: 'Deposit captured via Stripe Checkout',
			effectiveAt: now,
			details: [
				{ field: 'paymentId', from: null, to: paymentId },
				{ field: 'method', from: null, to: 'stripe' },
			],
		});
		await keepVisitPayment(ctx, paymentId);
		return;
	}

	// Balance capture
	const money = appointmentMoney(appointment);
	if (
		!appointment.rangeFinal
		|| appointment.status === 'cancelled'
		|| appointment.status === 'no_show'
		|| appointment.paymentStatus !== 'unpaid'
		|| money.owed !== args.amountTotal
	) {
		needsCaptureReview('Appointment balance changed before Stripe capture');
	}
	const paymentId = await ctx.db.insert('appointmentPayments', {
		appointmentId: appointment._id,
		amount: args.amountTotal,
		currency: appointment.currency,
		method: 'stripe',
		origin: 'online',
		kind: 'balance',
		providerSessionId: args.sessionId,
		providerPaymentIntentId: args.paymentIntentId,
		effectiveAt: now,
		recordedAt: now,
		recordedBy: 'system:stripe',
		idempotencyKey: key,
		status: 'recorded',
		refunded: 0,
	});
	const totalPaid = roundMoney(money.gross + args.amountTotal);
	await recordAppointmentChange(ctx, appointment, {
		paymentStatus: 'paid',
		amountPaid: totalPaid,
		paidAt: now,
		paidBy: 'system:stripe',
		receiptVatShare: includedServiceVat(appointment.price),
		receiptNumber: appointment.receiptNumber ?? demoCode('SREC', appointment._id),
		stripePaymentIntentId: args.paymentIntentId,
		stripeCheckoutSessionId: undefined,
		stripeCheckoutUrl: undefined,
		stripeCheckoutExpiresAt: undefined,
		stripeCheckoutAmount: undefined,
		checkoutRequest: undefined,
		financialRevision: (appointment.financialRevision ?? 0) + 1,
	}, {
		actor: 'system:stripe',
		kind: 'payment',
		reason: 'Final balance captured via Stripe Checkout',
		effectiveAt: now,
		details: [
			{ field: 'paymentId', from: null, to: paymentId },
			{ field: 'method', from: null, to: 'stripe' },
		],
	});
	await keepVisitPayment(ctx, paymentId);
}

export const completeCheckout = internalMutation({
	args: captureArgs,
	handler: async (ctx, args) => applyCapture(ctx, args),
});

/** Nested mutation: failed capture/slot checks roll back cleanly before persisting a capture review. */
export const receiveCheckout = internalMutation({
	args: captureArgs,
	handler: async (ctx, args): Promise<{ orphaned?: boolean } | null> => {
		const previous = await ctx.db.query('serviceStripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
		if (previous) {
			if (
				previous.amount !== args.amountTotal
				|| previous.currency !== args.currency
				|| previous.paymentIntentId !== args.paymentIntentId
				|| previous.appointmentReference !== args.appointmentId
			) {
				throw new Error('Checkout review evidence mismatch'); // invariant-only: Stripe webhook reconciliation
			}
			return previous.reason === 'Appointment missing' && previous.status === 'open' ? { orphaned: true } : null;
		}
		let reason: string;
		try {
			const result = await ctx.runMutation(internal.services.payments.stripe.completeCheckout, args);
			if (!result?.orphaned) return result ?? null;
			reason = 'Appointment missing';
		} catch (error) {
			if (!(error instanceof ConvexError) || error.data?.code !== 'STRIPE_CAPTURE_REVIEW') throw error;
			reason = error.data.message;
		}
		await ctx.db.insert('serviceStripeCaptureReviews', {
			sessionId: args.sessionId,
			appointmentReference: args.appointmentId,
			paymentIntentId: args.paymentIntentId,
			amount: args.amountTotal,
			currency: args.currency,
			status: 'open',
			reason,
		});
		return reason === 'Appointment missing' ? { orphaned: true } : null;
	},
});

export const hasPaymentIntent = internalQuery({
	args: { paymentIntentId: v.string() },
	handler: async (ctx, { paymentIntentId }) => {
		const payment = await ctx.db.query('appointmentPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', paymentIntentId)).first();
		if (payment) return true;
		const appointment = await ctx.db.query('appointments').withIndex('by_stripePaymentIntentId', q => q.eq('stripePaymentIntentId', paymentIntentId)).first();
		return Boolean(appointment);
	},
});

/** Authoritative cumulative Stripe charge.refunded reconciliation for service payments. */
export const recordRefund = internalMutation({
	args: {
		paymentIntentId: v.string(),
		chargeId: v.string(),
		eventId: v.string(),
		eventCreated: v.number(),
		amountRefunded: v.number(),
		amount: v.number(),
		currency: v.string(),
		refunds: v.array(v.object({ id: v.string(), amount: v.number(), currency: v.string(), status: v.optional(v.string()) })),
	},
	handler: async (ctx, args) => {
		if (
			!args.chargeId.startsWith('ch_')
			|| !args.eventId.startsWith('evt_')
			|| !Number.isSafeInteger(args.eventCreated * 1000)
			|| args.eventCreated <= 0
			|| args.eventCreated * 1000 > Date.now() + 5 * 60_000
			|| !Number.isSafeInteger(args.amount)
			|| args.amount <= 0
			|| !Number.isSafeInteger(args.amountRefunded)
			|| args.amountRefunded < 0
			|| args.amountRefunded > args.amount
		) {
			throw new Error('Invalid provider refund amount or identifiers'); // invariant-only: Stripe webhook reconciliation
		}
		const source = await ctx.db.query('appointmentPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', args.paymentIntentId)).unique();
		const appointment = source
			? await ctx.db.get(source.appointmentId)
			: await ctx.db.query('appointments').withIndex('by_stripePaymentIntentId', q => q.eq('stripePaymentIntentId', args.paymentIntentId)).unique();
		if (!appointment) {
			await recordOrphan(ctx, args.eventId, { paymentIntentId: args.paymentIntentId, type: 'service_refund', amount: args.amountRefunded, currency: args.currency });
			return { orphaned: true as const };
		}
		if (appointment.currency.toLowerCase() !== args.currency.toLowerCase()) throw new Error('Refund currency mismatch'); // invariant-only: Stripe webhook reconciliation
		const checkpoint = await ctx.db.query('serviceStripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).unique();
		if (checkpoint && (checkpoint.appointmentId !== appointment._id || checkpoint.amount !== args.amount || checkpoint.paymentIntentId !== args.paymentIntentId || checkpoint.currency !== args.currency.toLowerCase())) {
			throw new Error('Charge identity mismatch'); // invariant-only: Stripe webhook reconciliation
		}
		if (checkpoint && checkpoint.cumulative >= args.amountRefunded) return;
		const payments = await ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', appointment._id)).take(201);
		const refunds = await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', appointment._id)).take(201);
		if (payments.length > 200 || refunds.length > 200) throw new Error('Financial entries need a complete reconciliation'); // invariant-only: Stripe webhook reconciliation
		const payment = payments.find(p => p.providerPaymentIntentId === args.paymentIntentId && p.origin === 'online' && p.status === 'recorded');
		if (!payment || payment.amount !== args.amount) throw new Error('Provider charge does not match recorded provider money'); // invariant-only: Stripe webhook reconciliation

		const manual = refunds.filter(r => r.method === 'stripe' && !r.providerEventId && (!r.paymentId || r.paymentId === payment._id));
		if (manual.some(r => !r.providerChargeId || !r.providerRefundId)) {
			throw new Error('Link manually recorded Stripe refunds to their actual charge/refund IDs before replaying this event'); // invariant-only: Stripe webhook reconciliation
		}
		const linked = manual.filter(r => r.providerChargeId === args.chargeId);
		const newlyConfirmed = linked.filter(r => r.status !== 'confirmed');
		for (const recorded of newlyConfirmed) {
			const evidence = args.refunds.find(r => r.id === recorded.providerRefundId);
			if (!evidence) throw new Error('Snapshot lacks the linked manual refund ID; reconcile using a complete later charge snapshot'); // invariant-only: Stripe webhook reconciliation
			if (!Number.isSafeInteger(evidence.amount) || evidence.amount !== recorded.amount || evidence.currency.toLowerCase() !== recorded.currency.toLowerCase() || (evidence.status && evidence.status !== 'succeeded')) {
				throw new Error('Linked manual refund differs from actual provider refund evidence'); // invariant-only: Stripe webhook reconciliation
			}
		}
		const linkedAmount = checkpoint ? 0 : linked.reduce((sum, r) => sum + r.amount, 0);
		const delta = args.amountRefunded - (checkpoint?.cumulative ?? 0) - linkedAmount;
		if (delta < 0) throw new Error('Provider cumulative amount is less than explicitly linked manual refunds'); // invariant-only: Stripe webhook reconciliation
		const money = appointmentMoney(appointment);
		const linkedUnappliedOnPayment = checkpoint ? 0 : roundMoney(linked.filter(r => r.paymentId !== payment._id).reduce((sum, r) => sum + r.amount, 0));
		if (roundMoney(payment.refunded + delta + linkedUnappliedOnPayment) > payment.amount) {
			throw new Error('Provider refund exceeds remaining source payment money'); // invariant-only: Stripe webhook reconciliation
		}
		if (delta > money.net) throw new Error('Provider refund exceeds remaining recorded money'); // invariant-only: Stripe webhook reconciliation

		const effectiveAt = args.eventCreated * 1000;
		for (const recorded of newlyConfirmed) {
			await ctx.db.patch(recorded._id, { status: 'confirmed', providerEventId: args.eventId });
		}
		if (delta > 0) {
			const refundId = await ctx.db.insert('appointmentRefunds', {
				appointmentId: appointment._id,
				amount: delta,
				currency: appointment.currency,
				method: 'stripe',
				status: 'confirmed',
				reason: 'Refund confirmed by Stripe charge.refunded',
				paymentId: payment._id,
				providerChargeId: args.chargeId,
				providerEventId: args.eventId,
				providerCumulative: args.amountRefunded,
				effectiveAt,
				recordedAt: Date.now(),
				recordedBy: 'system:stripe',
				idempotencyKey: `stripe:${args.chargeId}:${args.amountRefunded}`,
				netBefore: money.net,
				netAfter: roundMoney(money.net - delta),
			});
			await ctx.db.patch(payment._id, { refunded: roundMoney(payment.refunded + delta + linkedUnappliedOnPayment) });
			const netAfter = roundMoney(money.net - delta);
			await recordAppointmentChange(ctx, appointment, {
				amountPaid: money.gross,
				amountRefunded: roundMoney(money.refunded + delta),
				...(fullyRefundedAppointment(appointment, netAfter) ? { paymentStatus: 'refunded', refundedAt: appointment.refundedAt ?? effectiveAt } : {}),
				financialRevision: (appointment.financialRevision ?? 0) + 1,
			}, {
				actor: 'system:stripe',
				kind: 'payment',
				reason: 'Refund confirmed by Stripe charge.refunded',
				effectiveAt,
				details: [
					{ field: 'refundId', from: null, to: refundId },
					{ field: 'refundMethod', from: null, to: 'stripe' },
					{ field: 'refundAmount', from: null, to: delta },
				],
			});
			await keepVisitRefund(ctx, refundId);
		} else if (linkedUnappliedOnPayment > 0) {
			await ctx.db.patch(payment._id, { refunded: roundMoney(payment.refunded + linkedUnappliedOnPayment) });
		}

		const state = {
			appointmentId: appointment._id,
			chargeId: args.chargeId,
			paymentIntentId: args.paymentIntentId,
			amount: args.amount,
			currency: args.currency.toLowerCase(),
			cumulative: args.amountRefunded,
			eventId: args.eventId,
		};
		if (checkpoint) await ctx.db.patch(checkpoint._id, state);
		else await ctx.db.insert('serviceStripeRefundCharges', state);
	},
});

export const linkRecordedStripeRefund = adminMutation({
	args: {
		appointmentId: v.id('appointments'),
		refundId: v.id('appointmentRefunds'),
		expectedRevision: v.number(),
		chargeId: v.string(),
		providerRefundId: v.string(),
	},
	handler: async (ctx, args) => {
		requireApproval(ctx.operationsAccess);
		const appointment = await ctx.db.get(args.appointmentId);
		if (!appointment) refuse('not_found', 'Appointment not found');
		const refund = await ctx.db.get(args.refundId);
		if (!refund || refund.appointmentId !== appointment._id || refund.method !== 'stripe' || refund.providerEventId) {
			refuse('refused', 'Choose a manually recorded Stripe refund');
		}
		if (!/^ch_[A-Za-z0-9]+$/.test(args.chargeId) || !/^re_[A-Za-z0-9]+$/.test(args.providerRefundId)) {
			refuse('refused', 'Use actual Stripe charge and refund identifiers');
		}
		if (refund.providerChargeId === args.chargeId && refund.providerRefundId === args.providerRefundId) return;
		assertFresh(appointment, args.expectedRevision);
		if (refund.providerRefundId) refuse('refused', 'This refund is already linked');
		if (refund.orderId) refuse('refused', 'This refund came from the till, so it can’t be linked here. Open its receipt.');
		if (refund.paymentId) {
			const payment = await ctx.db.get(refund.paymentId);
			if (!payment || payment.origin !== 'online') refuse('refused', 'This refund references a manual payment, not an online Stripe payment');
		}
		if (await ctx.db.query('serviceStripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).first()) {
			refuse('refused', 'This charge was already reconciled; ask support to reconcile its manual entries');
		}
		const duplicateId = await ctx.db.query('appointmentRefunds').withIndex('by_providerRefundId', q => q.eq('providerRefundId', args.providerRefundId)).first();
		if (duplicateId) refuse('refused', 'Refund identifier already linked');
		await ctx.db.patch(refund._id, { providerChargeId: args.chargeId, providerRefundId: args.providerRefundId });
		await recordAppointmentChange(ctx, appointment, { financialRevision: (appointment.financialRevision ?? 0) + 1 }, {
			actor: ctx.admin.email,
			kind: 'payment',
			reason: 'Linked Stripe refund evidence',
			details: [
				{ field: 'refundId', from: null, to: refund._id },
				{ field: 'providerChargeId', from: null, to: args.chargeId },
				{ field: 'providerRefundId', from: null, to: args.providerRefundId },
			],
		});
	},
});

export const pendingCaptureReviews = adminQuery({
	args: { paginationOpts: paginationOptsValidator },
	handler: async (ctx, { paginationOpts }) => {
		if (!Number.isInteger(paginationOpts.numItems) || paginationOpts.numItems < 1 || paginationOpts.numItems > 25) {
			throw new ConvexError('Page size must be 1–25.');
		}
		return await ctx.db
			.query('serviceStripeCaptureReviews')
			.withIndex('by_status', q => q.eq('status', 'open'))
			.paginate({ ...paginationOpts, maximumRowsRead: 50 });
	},
});

export const resolveCaptureReview = adminMutation({
	args: { id: v.id('serviceStripeCaptureReviews'), resolution: v.string() },
	handler: async (ctx, { id, resolution }) => {
		requireApproval(ctx.operationsAccess);
		const note = resolution.trim();
		if (!note || note.length > 500) throw new ConvexError('Describe the resolution in 1–500 characters.');
		const row = await ctx.db.get(id);
		if (!row) throw new ConvexError('Review not found.');
		if (row.status === 'resolved') {
			if (row.resolution !== note || row.resolvedBy !== ctx.admin.email) throw new ConvexError('This review was already closed.');
			return;
		}
		await ctx.db.patch(id, { status: 'resolved', resolution: note, resolvedBy: ctx.admin.email, resolvedAt: Date.now() });
	},
});

async function recordOrphan(ctx: MutationCtx, eventId: string, details: Record<string, string | number>) {
	const existing = await ctx.db
		.query('recordChanges')
		.withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stripe_orphan').eq('entityId', eventId))
		.first();
	if (!existing) {
		await appendRecordHistory(ctx, { entityType: 'stripe_orphan', entityId: eventId, actor: 'system:stripe', kind: 'orphaned', after: details });
	}
}
