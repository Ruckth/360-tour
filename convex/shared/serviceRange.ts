import { v, type Infer } from 'convex/values';
import { assertRangedPrice, DEFAULT_RANGE_CANCELLATION, rangeAmounts, type RangedPrice } from './rangedPrice';

/** Initial hold before payment starts (30 min); extended to Stripe session expiry when checkout starts. */
export const APPOINTMENT_HOLD_MS = 30 * 60 * 1000;

export const serviceRangeOfferValidator = v.object({
	version: v.string(),
	serviceId: v.id('services'),
	serviceSlug: v.string(),
	serviceName: v.string(),
	durationMin: v.number(),
	start: v.number(),
	currency: v.string(),
	minimum: v.number(),
	maximum: v.number(),
	deposit: v.number(),
	dueNow: v.number(),
	conditions: v.string(),
	cancellationPolicy: v.string(),
});

export const serviceRangeReviewValidator = v.object({
	version: v.string(),
	locale: v.string(),
});

export const serviceRangeAcceptedValidator = v.object({
	version: v.string(),
	locale: v.string(),
	acceptedAt: v.number(),
	channel: v.optional(v.union(v.literal('payment_link'), v.literal('desk'))),
});

export const serviceRangeFinalValidator = v.object({
	price: v.number(),
	discount: v.optional(v.number()),
	condition: v.string(),
	by: v.string(),
	at: v.number(),
});

export type ServiceRangeOffer = Infer<typeof serviceRangeOfferValidator>;
export type ServiceRangeReview = Infer<typeof serviceRangeReviewValidator>;
export type ServiceRangeAccepted = Infer<typeof serviceRangeAcceptedValidator>;
export type ServiceRangeFinal = Infer<typeof serviceRangeFinalValidator>;

/** Deterministic 64-bit FNV-1a pair hex fingerprint for versioned offers (pure, no runtime I/O). */
export function serviceRangeFingerprint(input: string): string {
	let h1 = 0x811c9dc5;
	let h2 = 0x9e3779b9;
	for (let i = 0; i < input.length; i++) {
		const c = input.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 0x01000193);
		h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b);
	}
	return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function buildServiceRangeOffer(input: {
	serviceId: ServiceRangeOffer['serviceId'];
	serviceSlug: string;
	serviceName: string;
	durationMin: number;
	start: number;
	currency: string;
	rangedPrice: RangedPrice;
}): ServiceRangeOffer {
	const range: RangedPrice = {
		minimum: input.rangedPrice.minimum,
		maximum: input.rangedPrice.maximum,
		deposit: input.rangedPrice.deposit,
		conditions: input.rangedPrice.conditions.trim(),
		...(input.rangedPrice.cancellationPolicy?.trim()
			? { cancellationPolicy: input.rangedPrice.cancellationPolicy.trim() }
			: {}),
	};
	assertRangedPrice(range);
	const amounts = rangeAmounts(range, 1);
	const disclosure = {
		serviceId: input.serviceId,
		serviceSlug: input.serviceSlug,
		serviceName: input.serviceName,
		durationMin: input.durationMin,
		start: input.start,
		currency: input.currency,
		minimum: amounts.minimum,
		maximum: amounts.maximum,
		deposit: amounts.deposit,
		dueNow: amounts.deposit,
		conditions: range.conditions,
		cancellationPolicy: range.cancellationPolicy ?? DEFAULT_RANGE_CANCELLATION,
	};
	return {
		...disclosure,
		version: `service-range.1.${serviceRangeFingerprint(JSON.stringify(disclosure))}`,
	};
}

type CheckoutWindow = { stripeCheckoutExpiresAt?: number; checkoutRequest?: { expiresAt: number } };

/** A provider request can already be in flight before its session URL is saved. */
export function serviceCheckoutExpiresAt(appointment: CheckoutWindow): number {
	return Math.max(appointment.stripeCheckoutExpiresAt ?? 0, appointment.checkoutRequest?.expiresAt ?? 0);
}

/** Why an appointment's terms can't change: not booked or arrived, paid, refunded, a deposit (or range review) or a checkout in progress. */
export type TermsLock = 'status' | 'paid' | 'refunded' | 'deposit' | 'checkout';

/**
 * Whether what was booked (the service, its length or its add-ons) can still change, or why not. The server
 * also refuses while an open POS order charges the appointment; the sheet reads that from its financials.
 */
export function appointmentTermsLock(appointment: CheckoutWindow & {
	status: string; paymentStatus: 'unpaid' | 'paid' | 'refunded'; amountPaid?: number; rangeReview?: unknown;
}, now: number): TermsLock | null {
	if (appointment.status !== 'booked' && appointment.status !== 'arrived') return 'status';
	if (appointment.paymentStatus !== 'unpaid') return appointment.paymentStatus;
	if ((appointment.amountPaid ?? 0) > 0 || appointment.rangeReview) return 'deposit';
	return serviceCheckoutExpiresAt(appointment) > now ? 'checkout' : null;
}

/** Effective expiry for an unpaid ranged appointment hold (extended during active Stripe checkout). */
export function appointmentHoldExpiresAt(appointment: CheckoutWindow & {
	createdAt: number;
	holdExpiresAt?: number;
}): number {
	return Math.max(
		appointment.holdExpiresAt ?? appointment.createdAt + APPOINTMENT_HOLD_MS,
		serviceCheckoutExpiresAt(appointment),
	);
}

type DepositState = {
	rangeOffer?: ServiceRangeOffer;
	coverage?: unknown;
	amountPaid: number;
};

export function needsServiceDeposit(appointment: DepositState): boolean {
	return Boolean(appointment.rangeOffer && !appointment.coverage && appointment.amountPaid === 0);
}

/** Arrival or service start alone does not settle a deposit. Completed visits are final. */
export function isPendingServiceHold(appointment: DepositState & { status: string; paymentStatus: string }): boolean {
	return needsServiceDeposit(appointment) && appointment.paymentStatus === 'unpaid'
		&& (appointment.status === 'booked' || appointment.status === 'arrived' || appointment.status === 'in_service');
}
