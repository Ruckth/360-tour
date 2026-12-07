import { defineTable } from 'convex/server';
import { v } from 'convex/values';

/**
 * My trip secret links (shop plan W2a-1, contract C). A grant is a random secret the guest holds in the
 * link; only its hash is stored. It opens one stay, in one scope, until it expires or a newer grant of the
 * same stay and scope replaces it. What the stay itself allows (the 30-day trip view, then a year of
 * receipts) is worked out from the stay on every read; `expiresAt` is the hard end set when the grant was
 * issued. Owned by bookings and spread into its tables; assembled only by convex/schema.ts.
 */
export const tripLinkScope = v.union(v.literal('trip_view'), v.literal('receipt_view'));

export const tripTables = {
	tripLinkGrants: defineTable({
		/** SHA-256 of the purpose-labelled secret (private/tripAccess.ts); the secret itself is never stored. */
		tokenHash: v.string(),
		bookingId: v.id('bookings'),
		/** `trip_view`: the stay, then its receipts. `receipt_view`: receipts only. */
		scope: tripLinkScope,
		/** 1 for the stay's first grant in this scope; each new grant takes the next number and replaces the one before. */
		version: v.number(),
		issuedAt: v.number(),
		/** Who asked for it: `system`, a staff identity, or the recovery flow. Never the guest's contact. */
		issuedBy: v.string(),
		/** Nothing opens after this, whatever later edits to the stay say. */
		expiresAt: v.number(),
		revokedAt: v.optional(v.number()),
		revokedReason: v.optional(v.union(v.literal('replaced'), v.literal('revoked'))),
	})
		.index('by_tokenHash', ['tokenHash'])
		.index('by_bookingId_and_scope_and_version', ['bookingId', 'scope', 'version'])
		.index('by_expiresAt', ['expiresAt']),
};
