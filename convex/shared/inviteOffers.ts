// Friend offers and personal invite codes (pure, no I/O).
// Categories and friend offers use the programme types from convex/shared/referralProgram.ts;
// this file maps an offer to its system coupon and makes invite codes.
import { v, type Infer } from 'convex/values';
import type { CouponBenefit, CouponScope } from './offers';
import type { CouponItemKind } from './guestCouponScope';
import { addMonths } from './membership';
import { resortMidnight, resortTodayIso } from './time';
import { CATEGORIES, PROGRAMME_DEFAULTS, categoryValidator, friendOfferValidator, type Category, type FriendOffer, type ProgrammeSettings } from './referralProgram';

export { type FriendOffer } from './referralProgram';
export const INVITE_CATEGORIES = CATEGORIES;
export type InviteCategory = Category;
export const inviteCategory = categoryValidator;
export type FriendOfferBenefit = FriendOffer['benefit'];
export type FriendOfferMinimum = FriendOffer['minimum'];

/** Default friend offers before the owner first saves the programme (`invites.offers`). */
export const INVITE_DEFAULT_OFFERS: readonly FriendOffer[] = PROGRAMME_DEFAULTS.invites.offers;

/** Who counts as a new guest: no earlier stay, or (strict) no earlier stay and no customer record. */
export type NewGuestRule = 'no_booking' | 'no_record';
export const newGuestRule = v.union(v.literal('no_booking'), v.literal('no_record'));
/** `invites.newGuestStrict`: on → no booking and no record; off → no booking. */
export const newGuestRuleFor = (strict: boolean): NewGuestRule => (strict ? 'no_record' : 'no_booking');
export const INVITE_DEFAULT_NEW_GUEST: NewGuestRule = newGuestRuleFor(PROGRAMME_DEFAULTS.invites.newGuestStrict);

/** The friend offers a programme version puts on the system coupons: none while invites are off. */
export const programmeInviteOffers = (settings: Pick<ProgrammeSettings, 'invites'>): readonly FriendOffer[] =>
	(settings.invites.on ? settings.invites.offers : []);

/**
 * When an inviter's resort credit ends: the start of the same resort date `validMonths` after it was
 * issued (issued 21 Jan, 12 months → usable through 20 Jan next year), so credit approved late from
 * Review still gets its full time.
 */
export const referralCreditExpiry = (issuedAt: number, validMonths: number): number =>
	resortMidnight(addMonths(resortTodayIso(issuedAt), validMonths));

/** A system coupon's code. Typed codes are letters, numbers and hyphens, so this can never be typed. */
export const inviteCouponCode = (category: InviteCategory) => `__invite_${category}`;
export const isSystemCouponCode = (code: string) => code.startsWith('__');

/** The coupon-version rules a friend offer becomes (immutable `couponVersions` fields). */
export type InviteVersionRules = {
	benefit: CouponBenefit;
	scope: CouponScope;
	eligibleKinds?: CouponItemKind[];
	minNights?: number;
	minEligibleSubtotal?: number;
	newGuest: NewGuestRule;
	onePerGuest: true;
};

const CATEGORY_TARGETS: Record<InviteCategory, Pick<InviteVersionRules, 'scope' | 'eligibleKinds'>> = {
	stays: { scope: 'accommodation' },
	spa: { scope: 'services', eligibleKinds: ['service', 'addon'] },
	dining: { scope: 'services', eligibleKinds: ['product'] },
};

export function inviteVersionRules(offer: FriendOffer, newGuest: NewGuestRule = INVITE_DEFAULT_NEW_GUEST): InviteVersionRules {
	return {
		// Coupon percentages are stored in basis points, like the offer.
		benefit: offer.benefit.kind === 'fixed' ? { kind: 'fixed', amount: offer.benefit.amount } : { kind: 'percent', percent: offer.benefit.bps },
		...CATEGORY_TARGETS[offer.category],
		...(offer.minimum.kind === 'nights' && offer.category === 'stays' ? { minNights: offer.minimum.nights } : {}),
		...(offer.minimum.kind === 'spend' ? { minEligibleSubtotal: offer.minimum.amount } : {}),
		newGuest, onePerGuest: true,
	};
}

/** The offer a system coupon version gives, as the guest sees it. */
export function offerFromVersion(category: InviteCategory, rules: Pick<InviteVersionRules, 'benefit' | 'minNights' | 'minEligibleSubtotal'>): Omit<FriendOffer, 'id'> {
	return {
		category,
		benefit: rules.benefit.kind === 'fixed' ? { kind: 'fixed', amount: rules.benefit.amount } : { kind: 'percent', bps: rules.benefit.percent },
		minimum: rules.minNights !== undefined ? { kind: 'nights', nights: rules.minNights }
			: rules.minEligibleSubtotal !== undefined ? { kind: 'spend', amount: rules.minEligibleSubtotal } : { kind: 'none' },
	};
}

/** A friend offer as guests see it (no id). */
export const friendOfferView = v.object({
	category: friendOfferValidator.fields.category,
	benefit: friendOfferValidator.fields.benefit,
	minimum: friendOfferValidator.fields.minimum,
});

// ---------------------------------------------------------------- codes

/** Uppercase letters and digits 2–9 (no 0 or 1, which read as O and I). */
export const INVITE_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ23456789';
export const INVITE_FALLBACK_PREFIX = 'GUEST';
/** What a generated code looks like: 1–6 letters then 2–3 random characters, or GUEST + 4. */
export const INVITE_CODE_PATTERN = /^[A-Z]{1,6}[A-Z2-9]{2,3}$|^GUEST[A-Z2-9]{4}$/;

/** The inviter's first name as shown to a friend: the first word of the name, nothing else. */
export function inviteFirstName(name: string): string {
	return name.normalize('NFC').trim().split(/\s+/)[0]?.slice(0, 40) ?? '';
}

/** The first name in Latin capitals (accents dropped), at most 6, or '' when it has no Latin letters. */
export function latinCodePrefix(name: string): string {
	const first = inviteFirstName(name).normalize('NFKD').replace(/[̀-ͯ]/g, '').toUpperCase();
	const latin = first.replace(/[^A-Z]/g, '');
	// A name written in another script with a stray Latin letter would give a misleading prefix.
	return latin.length === first.length ? latin.slice(0, 6) : '';
}

/** `random()` returns a fraction in [0, 1). */
export function randomInviteChars(count: number, random: () => number): string {
	let out = '';
	for (let index = 0; index < count; index++) out += INVITE_CODE_ALPHABET[Math.floor(random() * INVITE_CODE_ALPHABET.length) % INVITE_CODE_ALPHABET.length];
	return out;
}

/**
 * Candidate codes in the order they are tried: the Latin first name with 2 random characters,
 * then with 3, then GUEST + 4. A name without Latin letters goes straight to GUEST + 4.
 */
export function inviteCodeCandidates(name: string, random: () => number, attempts = 4): string[] {
	const prefix = latinCodePrefix(name);
	const named = prefix ? [
		...Array.from({ length: attempts }, () => prefix + randomInviteChars(2, random)),
		...Array.from({ length: attempts }, () => prefix + randomInviteChars(3, random)),
	] : [];
	return [...named, ...Array.from({ length: attempts * 2 }, () => INVITE_FALLBACK_PREFIX + randomInviteChars(4, random))];
}

/** The friend's landing link for a code. */
export const invitePath = (code: string) => `/i/${code}`;

/** Who invited the guest, stored on `bookings.promotion.invite` and `orders.promotion.invite`. First name only. */
export const promotionInvite = v.object({
	customerId: v.id('customers'),
	code: v.string(),
	firstName: v.string(),
	via: v.union(v.literal('typed'), v.literal('link')),
});
export type PromotionInvite = Infer<typeof promotionInvite>;
