import { v, type Infer } from 'convex/values';
import type { EffectiveSettings } from './siteSettings';

/**
 * The guest policy (W11, contract D): one source for the facts guests read on the Terms, the booking
 * summary, the pay page, the villa perks and from the AI concierge. Times, the cancellation text and
 * the hold come from Settings, so a change there reaches every mention without a release; the perks
 * below are fixed owner decisions. Pure: no ctx, no I/O.
 */
export type GuestPolicy = {
	/** Check-in from, resort time (HH:mm). */
	checkInLocal: string;
	/** Check-out by, resort time (HH:mm). */
	checkOutLocal: string;
	/** The Settings cancellation text, word for word; null when it is blank. */
	cancellationText: string | null;
	/** Minutes a new unpaid online stay holds its dates. A hold already running keeps its own end time. */
	newStayHoldMinutes: number;
	/**
	 * Changes only when one of the facts above changes (Settings `policyRevision`). A review screen
	 * sends the revision it showed; a stay is written only under that same revision.
	 */
	policyRevision: number;
};

/** The allowlisted policy fields the public settings query returns. */
export const guestPolicyValidator = v.object({
	checkInLocal: v.string(),
	checkOutLocal: v.string(),
	cancellationText: v.union(v.string(), v.null()),
	newStayHoldMinutes: v.number(),
	policyRevision: v.number(),
});

type PolicySettings = Pick<EffectiveSettings, 'checkInTime' | 'checkOutTime' | 'cancellationPolicy' | 'bookingRules' | 'policyRevision'>;

export function guestPolicyFrom(settings: PolicySettings): GuestPolicy {
	return {
		checkInLocal: settings.checkInTime,
		checkOutLocal: settings.checkOutTime,
		cancellationText: settings.cancellationPolicy.trim() || null,
		newStayHoldMinutes: settings.bookingRules.unpaidHoldMinutes,
		policyRevision: settings.policyRevision,
	};
}

/** Whether a guest would read different facts (the revision itself is not compared). */
export function policyChanged(before: GuestPolicy, after: GuestPolicy) {
	return before.checkInLocal !== after.checkInLocal || before.checkOutLocal !== after.checkOutLocal
		|| before.cancellationText !== after.cancellationText || before.newStayHoldMinutes !== after.newStayHoldMinutes;
}

/**
 * What a stay keeps of the policy in force when it was created (`bookings.policySnapshot`): the
 * cancellation text the guest booked under stays that version when Settings change later.
 */
export const policySnapshotValidator = v.object({
	policyRevision: v.number(),
	cancellationText: v.union(v.string(), v.null()),
	checkInLocal: v.string(),
	checkOutLocal: v.string(),
	at: v.number(),
});
export type PolicySnapshot = Infer<typeof policySnapshotValidator>;

export function policySnapshot(policy: GuestPolicy, at: number): PolicySnapshot {
	return { policyRevision: policy.policyRevision, cancellationText: policy.cancellationText, checkInLocal: policy.checkInLocal, checkOutLocal: policy.checkOutLocal, at };
}

/**
 * The cancellation terms a guest sees for their own stay, in the order staff see them
 * (admin `governingPolicy`): a ranged stay's saved offer, else the text the guest agreed to online
 * (`termsAcceptance`, bookings/private/bookingTerms), else the policy saved when the stay was created
 * (`policySnapshot`). A blank saved text is null: none was set. Stays from before both have
 * `saved: false`: their original wording is not known, so the guest is referred to staff rather than
 * shown today's text as theirs. A ranged stay not yet reviewed keeps its saved offer here until the
 * guest agrees to the re-quoted offer on the pay page; that review replaces the offer and the agreement.
 */
export const stayTermsValidator = v.union(
	v.object({ saved: v.literal(true), cancellationText: v.union(v.string(), v.null()) }),
	v.object({ saved: v.literal(false) }),
);
export type StayTerms = Infer<typeof stayTermsValidator>;

export function stayTerms(stay: { rangeOffer?: { cancellationPolicy: string }; termsAcceptance?: { cancellationPolicy: string }; policySnapshot?: PolicySnapshot }): StayTerms {
	if (stay.rangeOffer) return { saved: true, cancellationText: stay.rangeOffer.cancellationPolicy.trim() || null };
	if (stay.termsAcceptance) return { saved: true, cancellationText: stay.termsAcceptance.cancellationPolicy.trim() || null };
	if (stay.policySnapshot) return { saved: true, cancellationText: stay.policySnapshot.cancellationText };
	return { saved: false };
}

/** Direct-booking perks (owner decisions, 30 Nov 2026): free arrival pickup from this many nights; other rides are the paid transfer. */
export const FREE_ARRIVAL_PICKUP_MIN_NIGHTS = 3;
/** Direct bookings may stay until this resort time for free; anything later is a paid extra (W4). */
export const DIRECT_LATE_CHECKOUT_LOCAL = '14:00';

/**
 * The free late check-out time, or null when the normal check-out (HH:mm) is already that late or
 * later, so no perk is offered. Terms, perks and the concierge all use this.
 */
export function directLateCheckout(checkOutLocal: string): string | null {
	return checkOutLocal < DIRECT_LATE_CHECKOUT_LOCAL ? DIRECT_LATE_CHECKOUT_LOCAL : null;
}

/** The highest direct discount among the villas given, in basis points (0 when none): "save up to X% off our standard rate". */
export function maxDirectDiscount(villas: readonly { directDiscountPercent: number }[]) {
	return Math.max(0, ...villas.map((villa) => villa.directDiscountPercent));
}

/**
 * "Remember me on this device" (client-only, W1a-1): the privacy page describes it once offered.
 * Remembered details are name, email and phone only: never payment data or link grants.
 */
export const REMEMBER_ME_OFFERED: boolean = false;
/** Days remembered booking details stay on the device before they are dropped. */
export const REMEMBER_ME_DAYS = 180;
