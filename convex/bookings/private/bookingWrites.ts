import { ConvexError, type Infer } from 'convex/values';
import type { termsAcceptanceValidator } from '../validators';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { MAX_STAY_NIGHTS, nightsBetween } from '../../shared/dates';
import { resortTodayIso } from '../../shared/time';
import { evaluateOffer, normalizeCouponCode } from '../../shared/offers';
import { findStaffGrantByEmail } from '../../auth/model';
import { ensureLinkedOrder } from '../../pos/model';
import { calculateDirectQuote } from '../../shared/pricing';
import { capacityFor, capacityRefusal } from '../../shared/guestCapacity';
import { assertPositiveInt, assertValidEmail, assertValidIsoDate } from '../../shared/validation';
import { assertInviteUse, captureAffiliateSnapshot, capturedInvite, couponForNewUse, couponUnavailable, couponVersion, holdCouponRedemption, promotionCode, resolveCouponCode, resolveMarketingAttribution, syncAffiliateCredit } from '../../marketing/model';
import { getEffectiveSettings, getGuestPolicy } from '../../settings/model';
import { policySnapshot } from '../../shared/guestPolicy';
import { type MarketingCapture } from '../../shared/marketingAttribution';
import { resortLocalParts } from '../../shared/time';
import { blockBookingDates } from './availabilityWrites';
import { appendBookingHistory, bookingSnapshot } from './money';
import { assertNoBookingOverlap, findBlockingNight, STAY_BLOCKED_ERROR, STAY_TAKEN_ERROR } from './stayOverlap';
import { evaluateRangeCoupon } from '../../shared/stayRange';
import { currentStayRangeOffer } from './stayRange';
import { applyGuestRule } from './guestLinks';
import { MESSAGE_LANGUAGES } from '../../shared/guestProfileOptions';
import { refuse } from '../../shared/refuse';
import { chatGuestDetails, guestDetailFields } from '../../notifications/model';
import type { HeardFrom } from '../../shared/heardFrom';
import { agentNameOf, type BookedThrough } from '../../shared/bookedThrough';
import type { SiteStayOf } from '../../shared/siteGuest';
import { phoneLast4 } from '../../shared/phone';

/** A supported site language, or nothing (pages then fall back to English). */
export function guestLocaleOf(locale: string | undefined) {
	return MESSAGE_LANGUAGES.find(language => language === locale);
}

export type BookingSource = 'web' | 'whatsapp' | 'messenger' | 'line' | 'instagram' | 'admin';

export type StayInput = {
	propertySlug: string;
	checkIn: string;
	checkOut: string;
	guests: number;
};

export type BookingInput = StayInput & {
	guestName: string;
	guestEmail?: string;
	guestPhone: string;
	source: BookingSource;
	chatSessionId?: Id<'conversations'>;
	/** Who created it (an admin's email), recorded on the booking, its history and its order. Defaults to the channel. */
	actor?: string;
	/** Historical entries made without telling the guest; lifecycle emails then skip the booking. */
	guestEmailsOff?: boolean;
	/** Why an archived villa is used (staff historical entry only); logged in the booking history. */
	archivedVillaReason?: string;
	/** Release 2: optional coupon code; see holdCouponRedemption. */
	couponCode?: string;
	/** How the code came (an invite pre-filled from its link, or typed); see bookings.create. */
	couponVia?: 'link' | 'typed';
	/**
	 * The signed-in guest's own record (web form only). The invite rules check it as the
	 * guest, as the POS does the order's customer, so a first-time guest's sign-up record is not an earlier one.
	 */
	guestCustomerId?: Id<'customers'>;
	/** Release 3a: untrusted browser capture; resolved by resolveMarketingAttribution. Ignored for admin bookings. */
	marketing?: MarketingCapture;
	/** The language staff chose (admin only). Guests' stays take `termsAcceptance.locale`. */
	guestLocale?: string;
	/** The proposal page's language; else the chat's is noticed. Never `guestLocale`. */
	noticedLocale?: string;
	/** The guest browser's zone and WhatsApp tick (guest-facing callers only). */
	guestTimeZone?: string;
	whatsappUpdates?: boolean;
	/** What the guest agreed to online; only guest-facing callers pass it (bookingTerms.ts). */
	termsAcceptance?: Infer<typeof termsAcceptanceValidator>;
	/** Staff only: unconfirmed, its nights are the guest's until the time to pay by in Settings has passed, as for a booking made online. */
	holdUntilPaid?: boolean;
	adminNotes?: string;
	/** Staff New booking only: how the guest said they heard of us (shared/heardFrom). */
	heardFrom?: HeardFrom;
	/** Staff only: where the booking was made (shared/bookedThrough), and by which agent. */
	bookedThrough?: BookedThrough;
	agentName?: string;
	/** Staff only: a guest of another site, on nights that site's calendar already closed. The villa is paid there. */
	siteStay?: SiteStayOf;
};

/** Server-only policy: callers must authenticate the admin before enabling any relaxation. */
type StayPolicy = {
	allowPastCheckIn?: boolean;
	admin?: boolean;
	/**
	 * Allow the villa's desk allowance above `maxGuests`. Only authenticated staff commands set it; it never
	 * follows from `source`, so chat bookings (even from staff-owned channels mapped to 'admin') stay at the max.
	 */
	staffCapacity?: boolean;
	/** Entered by someone who opens only customers with a visit today (applyGuestRule). */
	exactGuestLink?: boolean;
	/** The desk may save a guest who left no phone. */
	phoneOptional?: boolean;
	/** Accept an archived (not draft) villa, for recording a past stay there. */
	allowArchivedProperty?: boolean;
};

export const PROPERTY_UNAVAILABLE = 'Property is not available for booking';

/** Why a guest's stay can't be booked as asked; the guest can fix it by choosing another stay. */
export type StayRefusalReason =
	| { code: 'dates_unavailable' }
	| { code: 'min_nights'; minNights: number }
	| { code: 'too_far_ahead'; maxAdvanceDays: number }
	| { code: 'same_day_closed' }
	| { code: 'villa_unavailable' };

/** A booking-rule refusal. Its message is unchanged for staff callers; `reason` is for guests. */
export class StayRefusal extends Error {
	constructor(message: string, readonly reason: StayRefusalReason) {
		super(message);
	}
}

/**
 * The public booking form's view of an expected refusal: ConvexError `{ code: 'stay_refused',
 * reason, message }` so the guest is told what to change. Anything else stays unexpected (null).
 */
export function guestStayRefusal(error: unknown): ConvexError<{ code: 'stay_refused'; reason: StayRefusalReason; message: string }> | null {
	if (error instanceof StayRefusal) return new ConvexError({ code: 'stay_refused', reason: error.reason, message: error.message });
	// A held stay and a confirmed one look the same to the public: one message, so occupancy can't be told apart.
	if (error instanceof Error && (error.message === STAY_TAKEN_ERROR || error.message === STAY_BLOCKED_ERROR)) {
		return new ConvexError({ code: 'stay_refused', reason: { code: 'dates_unavailable' }, message: STAY_TAKEN_ERROR });
	}
	return null;
}

/** Throws unless an archived villa is explicitly allowed for this (historical) stay. */
export function assertBookableProperty(property: Doc<'properties'>, policy: StayPolicy = {}) {
	if (property.status === 'active') return;
	if (property.status === 'archived' && policy.allowArchivedProperty) return;
	throw new StayRefusal(PROPERTY_UNAVAILABLE, { code: 'villa_unavailable' });
}

export async function loadProperty(
	ctx: QueryCtx | MutationCtx,
	slug: string,
	policy: StayPolicy = {}
): Promise<Doc<'properties'>> {
	const property = await ctx.db
		.query('properties')
		.withIndex('by_slug', (q) => q.eq('slug', slug))
		.first();

	if (!property) {
		refuse('not_found', 'Property not found');
	}
	assertBookableProperty(property, policy);

	return property;
}

/** Throws unless [checkIn, checkOut) is free of other confirmed bookings and blocked nights. */
export async function assertStayFree(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	excludeBookingId?: Id<'bookings'>
): Promise<void> {
	await assertNoBookingOverlap(ctx, propertyId, checkIn, checkOut, excludeBookingId);
	if (await findBlockingNight(ctx, propertyId, checkIn, checkOut, excludeBookingId)) {
		refuse('refused', STAY_BLOCKED_ERROR);
	}
}

/** Validates the date pair and returns the number of nights. */
export function assertStayDates(checkIn: string, checkOut: string, { allowPastCheckIn = false } = {}): number {
	assertValidIsoDate(checkIn, 'Check-in date');
	assertValidIsoDate(checkOut, 'Check-out date');
	if (!allowPastCheckIn && checkIn < resortTodayIso()) {
		// Also reached when a guest's check-in rolls past Bangkok midnight while they book.
		throw new StayRefusal('Check-in date cannot be in the past', { code: 'dates_unavailable' });
	}
	if (checkOut <= checkIn) {
		refuse('refused', 'Check-out must be after check-in');
	}
	const nights = nightsBetween(checkIn, checkOut);
	if (!Number.isFinite(nights) || nights <= 0) {
		refuse('refused', 'Check-out must be after check-in');
	}
	if (nights > MAX_STAY_NIGHTS) refuse('refused', `A stay cannot exceed ${MAX_STAY_NIGHTS} nights`);
	return nights;
}

/** Staff bookings may use the villa's desk allowance above `maxGuests`; the website and chat may not. */
export function assertCapacity(property: Doc<'properties'>, guests: number, { staff = false }: { staff?: boolean } = {}): void {
	assertPositiveInt(guests, 'Guest count');
	if (guests > capacityFor(property, { staff })) refuse('refused', capacityRefusal(property, { staff }));
}

/** Trims and validates guest contact details. Guests book with a phone; the desk also writes down people who left none (`phoneOptional`). */
export function cleanGuestDetails(input: { guestName: string; guestPhone: string; guestEmail?: string }, { phoneOptional = false } = {}) {
	const guestName = input.guestName.trim();
	const guestPhone = input.guestPhone.trim();
	const guestEmail = input.guestEmail?.trim() || undefined;
	if (!guestName) refuse('refused', 'Guest name is required');
	if (!guestPhone && !phoneOptional) refuse('refused', 'Guest phone is required');
	if (guestEmail) assertValidEmail(guestEmail);
	return { guestName, guestPhone, guestEmail };
}

/** The exact-lookup forms stored with a booking's guest details (see schema `guestPhoneDigits`). */
export function guestLookupFields(guest: { guestPhone: string; guestEmail?: string }) {
	const guestPhoneDigits = guest.guestPhone.replace(/\D/g, '');
	return {
		guestPhoneDigits,
		guestPhoneLast4: phoneLast4(guestPhoneDigits) ?? '',
		guestEmailNormalized: guest.guestEmail?.trim().toLowerCase() || undefined
	};
}

/** Validates a stay (dates, capacity, overlap, blocked dates) and prices it. */
export async function quoteBookableStay(ctx: QueryCtx | MutationCtx, input: StayInput, policy: StayPolicy = {}) {
	assertValidIsoDate(input.checkIn, 'Check-in date');
	assertValidIsoDate(input.checkOut, 'Check-out date');
	assertPositiveInt(input.guests, 'Guest count');

	const property = await loadProperty(ctx, input.propertySlug, policy);
	assertCapacity(property, input.guests, { staff: Boolean(policy.staffCapacity) });
	const nights = assertStayDates(input.checkIn, input.checkOut, policy);
	if (!policy.admin) {
		const { bookingRules: rules } = await getEffectiveSettings(ctx);
		const local = resortLocalParts(Date.now());
		if (input.checkIn < local.date) throw new StayRefusal('Check-in date cannot be in the past', { code: 'dates_unavailable' });
		if (nights < rules.minNights) throw new StayRefusal(`Minimum stay is ${rules.minNights} nights.`, { code: 'min_nights', minNights: rules.minNights });
		if (nightsBetween(local.date, input.checkIn) > rules.maxAdvanceDays)
			throw new StayRefusal(`Check-in must be within ${rules.maxAdvanceDays} days.`, { code: 'too_far_ahead', maxAdvanceDays: rules.maxAdvanceDays });
		if (input.checkIn === local.date && rules.sameDayCutoff && local.time >= rules.sameDayCutoff)
			throw new StayRefusal(`Same-day check-in closes at ${rules.sameDayCutoff} resort time.`, { code: 'same_day_closed' });
	}
	await assertStayFree(ctx, property._id, input.checkIn, input.checkOut);

	return { property, nights, quote: calculateDirectQuote(property, nights) };
}

/**
 * The nights another site sold to this guest: they cost nothing here. That site's calendar closes them already, which is
 * no conflict; whoever creates the booking holds them right after (blockBookingDates), which checks everything else.
 */
async function siteStayQuote(ctx: MutationCtx, input: StayInput, policy: StayPolicy) {
	const property = await loadProperty(ctx, input.propertySlug, policy), nights = assertStayDates(input.checkIn, input.checkOut, policy);
	assertCapacity(property, input.guests, { staff: Boolean(policy.staffCapacity) });
	await assertNoBookingOverlap(ctx, property._id, input.checkIn, input.checkOut);
	return { property, nights, quote: calculateDirectQuote({ ...property, pricePerNight: 0 }, nights) };
}

export async function createBookingRecord(ctx: MutationCtx, input: BookingInput, policy: StayPolicy = {}) {
	const { guestName, guestPhone, guestEmail } = cleanGuestDetails(input, policy);
	const { property, nights, quote } = input.siteStay ? await siteStayQuote(ctx, input, policy) : await quoteBookableStay(ctx, input, { ...policy, admin: input.source === 'admin' });
	const code = normalizeCouponCode(input.couponCode ?? '');
	// An ordinary coupon, or (GUEST_INVITES_ENABLED) a guest's invite code naming the stays friend offer.
	const resolved = code ? await resolveCouponCode(ctx, code, 'stay', { via: input.couponVia }) : null;
	const coupon = resolved?.coupon ?? null;
	const invite = resolved?.invite;
	if (code && !coupon) couponUnavailable({ code: 'not_found' });
	const rules = coupon ? await couponVersion(ctx, coupon._id, coupon.currentVersion) : null;
	const priced = coupon && rules ? (amount: number) => evaluateOffer({
		lines: [{ id: 'accommodation', kind: 'accommodation', propertySlug: property.slug, checkIn: input.checkIn, checkOut: input.checkOut, nights, amount }],
		directDiscountPercent: property.directDiscountPercent, today: resortTodayIso(), currency: property.currency,
		coupon: couponForNewUse(coupon, rules)
	}) : null;
	// A price-range stay has no price yet: its code is checked now and taken off when staff set the final rate (rangeFinal.ts).
	const offer = priced && (property.rangedPrice ? evaluateRangeCoupon(property.rangedPrice, rate => priced(rate * nights)) : priced(quote.subtotal));
	if (offer?.couponStatus === 'invalid') couponUnavailable(offer.problem!);
	if (offer?.couponStatus === 'applied' && offer.total === 0) {
		throw new ConvexError({ code: 'coupon_unavailable', message: "This code covers the whole stay, so it can't be booked online. Please contact us.", problem: { code: 'nothing_eligible' } });
	}
	const rangeOffer = input.siteStay ? undefined : await currentStayRangeOffer(ctx, property, { checkIn: input.checkIn, checkOut: input.checkOut, nights }, offer?.couponStatus === 'applied' ? code : undefined);
	const actor = input.actor ?? `system:${input.source}`;

	const accessToken = crypto.randomUUID();
	const { guestPhoneDigits, guestPhoneLast4, guestEmailNormalized } = guestLookupFields({ guestPhone, guestEmail });
	// Friend offers: never the inviter, first visit only, once per guest. Checked before this stay exists.
	if (invite && rules && offer?.couponStatus === 'applied') {
		await assertInviteUse(ctx, { invite, guest: { customerId: input.guestCustomerId, emailNormalized: guestEmailNormalized, phoneDigits: guestPhoneDigits }, version: rules });
	}
	// W1a: the language the guest booked in (pay pages order the ways to pay by it), or the one staff chose.
	const guestLocale = guestLocaleOf(input.source === 'admin' ? input.guestLocale : input.termsAcceptance?.locale);
	const chat = input.chatSessionId ? await chatGuestDetails(ctx, input.chatSessionId) : {};
	const details = await guestDetailFields(ctx, {
		noticedLocale: input.noticedLocale ?? chat.locale,
		timeZone: input.guestTimeZone ?? chat.timeZone,
		whatsappUpdates: input.whatsappUpdates,
	});
	const createdAt = Date.now();
	// The policy in force now: it sets the hold and is saved with the stay (its cancellation text stays this version).
	const guestPolicy = await getGuestPolicy(ctx);
	const marketingAttribution = input.source !== 'admin' && input.marketing
		? await resolveMarketingAttribution(ctx, input.marketing, createdAt) : undefined;
	const holds = input.source !== 'admin' || rangeOffer !== undefined || input.holdUntilPaid === true;
	const unpaidHoldExpiresAt = !holds ? undefined
		: createdAt + guestPolicy.newStayHoldMinutes * 60_000;
	const bookingId = await ctx.db.insert('bookings', {
		propertyId: property._id,
		guestName,
		...(guestEmail ? { guestEmail } : {}),
		guestPhone,
		guestPhoneDigits,
		guestPhoneLast4,
		...(guestEmailNormalized ? { guestEmailNormalized } : {}),
		source: input.source,
		...(marketingAttribution ? { marketingAttribution } : {}),
		...(input.chatSessionId ? { chatSessionId: input.chatSessionId } : {}),
		...(input.source === 'admin' && input.heardFrom ? { heardFrom: input.heardFrom } : {}),
		...(input.source === 'admin' && input.bookedThrough ? { bookedThrough: input.bookedThrough, agentName: agentNameOf(input.bookedThrough, input.agentName) } : {}),
		...(input.siteStay ? { siteStay: input.siteStay } : {}),
		...(input.adminNotes ? { adminNotes: input.adminNotes } : {}),
		checkIn: input.checkIn,
		checkOut: input.checkOut,
		guests: input.guests,
		nights,
		subtotal: rangeOffer ? 0 : (offer?.subtotal ?? quote.subtotal),
		discountAmount: rangeOffer ? 0 : (offer?.discount ?? quote.discountAmount),
		total: rangeOffer ? 0 : (offer?.total ?? quote.directTotal),
		currency: quote.currency,
		rangeOffer,
		accessToken,
		amountPaid: 0, amountRefunded: 0,
		paymentStatus: 'pending',
		status: 'pending',
		revision: 0,
		createdBy: actor,
		...(input.guestEmailsOff ? { guestEmailsOff: true } : {}),
		...(input.termsAcceptance && input.source !== 'admin' ? { termsAcceptance: input.termsAcceptance } : {}),
		...(guestLocale ? { guestLocale } : {}),
		...details,
		policySnapshot: policySnapshot(guestPolicy, createdAt),
		createdAt,
		unpaidHoldExpiresAt
	});
	if (coupon && offer?.couponStatus === 'applied' && !rangeOffer) {
		const redemptionId = await holdCouponRedemption(ctx, { coupon, couponVersion: coupon.currentVersion, discount: offer.discount, bookingId });
		await ctx.db.patch(bookingId, { promotion: { couponId: coupon._id, couponVersion: coupon.currentVersion, code: promotionCode(coupon, invite), discount: offer.discount, redemptionId, ...(invite ? { invite } : {}) } });
	}
	const staffOrder = input.source === 'admin' || Boolean(guestEmail && (await findStaffGrantByEmail(ctx, guestEmail.toLowerCase()))?.role === 'owner');
	// The friend offer's inviter, re-checked now that the stay exists (it never counts against itself).
	const affiliateInvite = invite && rules && offer?.couponStatus === 'applied' && !rangeOffer ? await capturedInvite(ctx, {
		invite, version: rules, exclude: { bookingId },
		guest: { customerId: input.guestCustomerId, emailNormalized: guestEmailNormalized, phoneDigits: guestPhoneDigits },
	}) : undefined;
	const affiliateSnapshot = await captureAffiliateSnapshot(ctx, {
		linkId: marketingAttribution?.last?.linkId, marketing: input.source !== 'admin' ? input.marketing : undefined,
		couponId: coupon && offer?.couponStatus === 'applied' && !rangeOffer ? coupon._id : undefined, propertySlug: property.slug, guestEmail, staff: staffOrder,
		guestPhone, ...(affiliateInvite ? { invite: affiliateInvite } : {}),
	});
	await ctx.db.patch(bookingId, {affiliateSnapshot});
	await syncAffiliateCredit(ctx, {bookingId}, actor);
	// The staying guest's customer profile, when the contact matches exactly one (guestLinks.ts).
	await applyGuestRule(ctx, (await ctx.db.get(bookingId))!, actor, { exact: policy.exactGuestLink });
	const created = (await ctx.db.get(bookingId))!;
	if (holds) {
		await blockBookingDates(ctx, created, bookingId);
		await ctx.scheduler.runAt(
			unpaidHoldExpiresAt!,
			internal.bookings.maintenance.expireBookingHold,
			{ bookingId, expectedRevision: created.revision ?? 0 }
		);
	}
	await appendBookingHistory(ctx, bookingId, {
		actor, kind: 'created',
		...(input.archivedVillaReason ? { reason: input.archivedVillaReason } : {}),
		after: { ...bookingSnapshot(created), ...(property.status !== 'active' ? { villaStatus: property.status } : {}) }
	});
	// Every booking has its order from the start, empty until staff open it at checkout.
	await ensureLinkedOrder(ctx, { bookingId }, actor);

	return { bookingId, accessToken };
}
