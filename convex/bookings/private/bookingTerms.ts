import { ConvexError, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { appendBookingHistory } from './money';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { locales } from '../../shared/conciergeCopy';
import { getEffectiveSettings } from '../../settings/model';
import type { acceptedTermsInput, termsAcceptanceValidator } from '../validators';
import { refuse } from '../../shared/refuse';

export type TermsAcceptance = Infer<typeof termsAcceptanceValidator>;

/**
 * The guest terms page copy as of this date: every message the Terms page can show
 * (`Legal.lastUpdated`, `Legal.contactTitle`, `Legal.returnHome`, `Legal.terms` and
 * `GuestPolicy.terms` in every `messages/*.json`). Changing that copy must bump this, the
 * `Legal.lastUpdated` date and `BOOKING_TERMS_FINGERPRINT` (tests/unit/booking-terms-copy.test.ts
 * fails otherwise, and also fails if the page shows copy outside those messages), so a stored version
 * always names the exact wording, recoverable from git. The code values the page prints into that copy
 * (free pickup nights, free late check-out time, contact email) are pinned by the same fingerprint. The
 * hold minutes and times come from Settings, whose changes are kept in the settings record history; the
 * cancellation text is fingerprinted into each version below.
 */
export const BOOKING_TERMS_VERSION = '2026-12-30';
export const BOOKING_TERMS_FINGERPRINT = '173fe62bbc38eb';

/** Stable 53-bit change detector (cyrb53), not a security hash: the stored text is the evidence. */
export function textFingerprint(text: string) {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** What the guest is shown: one version names both the terms wording and the policy text. */
export function bookingTermsForPolicy(cancellationPolicy: string) {
	return { version: `${BOOKING_TERMS_VERSION}.${BOOKING_TERMS_FINGERPRINT}.${textFingerprint(cancellationPolicy)}`, cancellationPolicy };
}

export async function currentBookingTerms(ctx: QueryCtx) {
	return bookingTermsForPolicy((await getEffectiveSettings(ctx)).cancellationPolicy);
}

/**
 * The cancellation text a stay was created under (W11 `policySnapshot`; a blank one is ''), or
 * undefined for stays from before snapshots. A guest agreeing later (the proposal or pay page) agrees
 * to this text, not to whatever Settings say by then.
 */
export function stayPolicyText(booking: Pick<Doc<'bookings'>, 'policySnapshot'> | null | undefined) {
	return booking?.policySnapshot ? booking.policySnapshot.cancellationText ?? '' : undefined;
}

/** The terms shown for agreement on an existing stay: the policy it was booked under, else today's. */
export async function stayBookingTerms(ctx: QueryCtx, booking: Pick<Doc<'bookings'>, 'policySnapshot'>) {
	const frozen = stayPolicyText(booking);
	return frozen === undefined ? await currentBookingTerms(ctx) : bookingTermsForPolicy(frozen);
}

/**
 * The snapshot for a guest who agreed on `via`; undefined when the page sent no agreement (an
 * older page or an API caller), so nothing is claimed; `terms_changed` when the page showed an
 * older version, so an acceptance of text the guest didn't see is never stored.
 */
export async function acceptedTermsSnapshot(
	ctx: QueryCtx,
	accepted: Infer<typeof acceptedTermsInput> | undefined,
	via: TermsAcceptance['via'],
	frozenCancellationPolicy?: string
): Promise<TermsAcceptance | undefined> {
	if (!accepted) return undefined;
	const current = frozenCancellationPolicy === undefined
		? await currentBookingTerms(ctx)
		: bookingTermsForPolicy(frozenCancellationPolicy);
	if (accepted.version !== current.version) {
		throw new ConvexError({ code: 'terms_changed', message: 'The booking terms changed. Review them and agree again.' });
	}
	const locale = locales.find((supported) => supported === accepted.locale);
	if (!locale) throw new ConvexError({ code: 'invalid_terms_locale', message: 'The booking terms are unavailable in this language.' });
	return { version: current.version, termsVersion: BOOKING_TERMS_VERSION, locale, cancellationPolicy: current.cancellationPolicy, acceptedAt: Date.now(), via };
}

export async function recordFirstTermsAcceptance(ctx: MutationCtx, booking: Doc<'bookings'>, acceptance: TermsAcceptance | undefined) {
	if (!acceptance || booking.termsAcceptance) return;
	await ctx.db.patch(booking._id, { termsAcceptance: acceptance });
	await appendBookingHistory(ctx, booking._id, { actor: 'system:guest', kind: 'terms_accepted', before: { termsAcceptance: null }, after: { termsAcceptance: acceptance } });
}

/** Staff must give a reason for cancelling outside the policy; owners and managers only (adminMutation). */
export function cleanExceptionReason(reason: string | undefined) {
	if (reason === undefined) return undefined;
	const trimmed = reason.trim();
	if (!trimmed) refuse('refused', 'Give the reason for the cancellation policy exception.');
	if (trimmed.length > 500) refuse('refused', 'Keep the exception reason to 500 characters.');
	return trimmed;
}
