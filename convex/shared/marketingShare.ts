import { addDays } from './dates';

/**
 * Marketing where staff already are (chat Insert, To chase, sidebar search, Today): which coupons
 * staff may hand to a guest today, which end soon, and how a typed search matches a coupon, link or
 * campaign. Pure: the caller reads the rows.
 */

/** The coupon fields these rules read, with its current rules. */
export type ShareCoupon = {
	status: 'draft' | 'active' | 'paused' | 'archived';
	system?: 'invite';
	used: number;
	held?: number;
	discountGranted: number;
	heldDiscount?: number;
};
export type ShareRules = {
	bookFrom?: string;
	bookTo?: string;
	usageLimit?: number;
	discountBudget?: number;
};

/**
 * Whether a guest could use this coupon if staff sent it today: switched on, not an invite-programme
 * coupon, inside its booking dates, with uses and budget left (held uses count, as at checkout).
 * The same reading as the Coupons list's "Active" state.
 */
export function couponShareableOn(coupon: ShareCoupon, rules: ShareRules, today: string) {
	if (coupon.status !== 'active' || coupon.system) return false;
	if (rules.usageLimit !== undefined && coupon.used + (coupon.held ?? 0) >= rules.usageLimit) return false;
	if (rules.discountBudget !== undefined && coupon.discountGranted + (coupon.heldDiscount ?? 0) >= rules.discountBudget) return false;
	if (rules.bookTo && rules.bookTo < today) return false;
	if (rules.bookFrom && rules.bookFrom > today) return false;
	return true;
}

/**
 * Whether staff may hand this coupon to a guest at all: not an invite-programme coupon, and not a
 * partner's (a booking with a partner's coupon credits that partner, so it is theirs to share).
 */
export const staffMaySendCoupon = (coupon: { system?: 'invite'; affiliateId?: string }) => !coupon.system && !coupon.affiliateId;

/**
 * Whether staff may send this short link: not a partner's own link, and not one carrying a partner's
 * coupon (opening it adds `?coupon=<code>`, and that coupon's partner becomes a credit candidate).
 * `coupon` is the link's coupon row, or null when it has none (or it was removed).
 */
export function staffMaySendLink(link: { affiliateId?: string }, coupon: { system?: 'invite'; affiliateId?: string } | null) {
	return !link.affiliateId && (coupon === null || staffMaySendCoupon(coupon));
}

/** Days ahead the Today line looks for coupons that stop taking bookings. */
export const COUPON_ENDING_DAYS = 2;

/** A shareable coupon whose last booking day is today or within the next `days` days. */
export function couponEndsWithin(coupon: ShareCoupon, rules: ShareRules, today: string, days = COUPON_ENDING_DAYS) {
	return couponShareableOn(coupon, rules, today) && rules.bookTo !== undefined && rules.bookTo <= addDays(today, days);
}

/** Search text as staff typed it: trimmed, lower case, inner spaces collapsed. Empty below 2 characters. */
export function marketingSearchText(raw: string) {
	const text = raw.trim().toLowerCase().replace(/\s+/g, ' ');
	return text.length < 2 ? '' : text.slice(0, 100);
}

/** A coupon code matches from its start ("song" finds SONGKRAN15), as staff read codes aloud. */
export const codeMatches = (code: string, text: string) => code.toLowerCase().startsWith(text.replace(/\s+/g, ''));

/** A link matches by the start of its slug (with or without "/") or any part of its name. */
export function linkMatches(link: { slug: string; name: string }, text: string) {
	const slug = text.replace(/^\/+/, '').replace(/\s+/g, '-');
	return (slug !== '' && link.slug.toLowerCase().startsWith(slug)) || link.name.toLowerCase().includes(text);
}

/** A campaign matches by any part of its name. */
export const campaignMatches = (campaign: { name: string }, text: string) => campaign.name.toLowerCase().includes(text);
