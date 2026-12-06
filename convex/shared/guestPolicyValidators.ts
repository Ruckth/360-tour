import { v } from 'convex/values';

/**
 * The Convex validators for the guest policy (shared/guestPolicy). They are kept apart because
 * building a validator runs at import, so a bundler keeps it even when unused: every guest page
 * imports shared/guestPolicy, and these would otherwise ship in the site's entry chunk.
 */

/** The allowlisted policy fields the public settings query returns. */
export const guestPolicyValidator = v.object({
	checkInLocal: v.string(),
	checkOutLocal: v.string(),
	cancellationText: v.union(v.string(), v.null()),
	newStayHoldMinutes: v.number(),
	policyRevision: v.number(),
});

/** What a stay keeps of the policy in force when it was created (`bookings.policySnapshot`). */
export const policySnapshotValidator = v.object({
	policyRevision: v.number(),
	cancellationText: v.union(v.string(), v.null()),
	checkInLocal: v.string(),
	checkOutLocal: v.string(),
	at: v.number(),
});

/** The cancellation terms a guest sees for their own stay (shared/guestPolicy `stayTerms`). */
export const stayTermsValidator = v.union(
	v.object({ saved: v.literal(true), cancellationText: v.union(v.string(), v.null()) }),
	v.object({ saved: v.literal(false) }),
);
