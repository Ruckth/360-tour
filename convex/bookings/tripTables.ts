import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';

/**
 * My trip secret links (shop plan W2a-1, contract C). A grant is a random secret the guest holds in the
 * link; only its hash is stored. It opens one stay, in one scope, until it expires or a newer grant of the
 * same stay and scope replaces it. What the stay itself allows (the 30-day trip view, then a year of
 * receipts) is worked out from the stay on every read; `expiresAt` is the hard end set when the grant was
 * issued. Owned by bookings and spread into its tables; assembled only by convex/schema.ts.
 */
export const tripLinkScope = v.union(v.literal('trip_view'), v.literal('receipt_view'));

/** One recovery send (W2a-2): `queued` → `sending` → `sent`, with `retry` between attempts, or `failed`. */
export const tripDeliveryState = v.union(
	v.literal('queued'), v.literal('sending'), v.literal('retry'), v.literal('sent'), v.literal('failed'),
);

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
		/** Hash of the email, phone and customer the stay had when this link was made for them (private/tripAccess.ts). */
		sentTo: v.optional(v.string()),
		/** The link that reached the guest instead. Should that turn out not to have, this one may open again. */
		replacedBy: v.optional(v.id('tripLinkGrants')),
	})
		.index('by_tokenHash', ['tokenHash'])
		.index('by_bookingId_and_scope_and_version', ['bookingId', 'scope', 'version'])
		.index('by_expiresAt', ['expiresAt']),

	/**
	 * "Find my trip" sends (W2a-2), in the delivery-job shape W5a takes over (contract D). One row per
	 * accepted dispatch: a fresh link for one stay, emailed only to the address stored on that stay. The
	 * new link replaces the old one only once the provider accepts the email. Rows are deleted a week
	 * after they were queued; no endpoint returns them.
	 */
	tripRecoveryDeliveries: defineTable({
		/** `trip_recovery:<bookingId>`: the newest row of a key is the stay's current dispatch. */
		dispatchKey: v.string(),
		kind: v.literal('trip_recovery'),
		bookingId: v.id('bookings'),
		/** The stay's stored address when the dispatch was accepted. If the stay's address changes, nothing is sent. */
		recipient: v.string(),
		/** The language of the page the request came from. */
		locale: messageLanguage,
		state: tripDeliveryState,
		/** Sends started so far. */
		attempts: v.number(),
		/** When the next step is due: the send (`queued`, `retry`), the end of its lease (`sending`), or deletion (`sent`, `failed`). */
		nextAt: v.number(),
		createdAt: v.number(),
		firstSendAt: v.optional(v.number()),
		/** When the provider accepted the email; the stay's cooldown runs from here. */
		sentAt: v.optional(v.number()),
		/** The grant this email carries; issued on the first attempt and kept for every retry. */
		grantId: v.optional(v.id('tripLinkGrants')),
		grantVersion: v.optional(v.number()),
		/**
		 * The prepared email while it is in flight, so every retry sends the same message under the same
		 * provider key. It holds the secret link, so it is cleared as soon as the dispatch ends.
		 */
		envelope: v.optional(v.object({ from: v.string(), to: v.string(), subject: v.string(), html: v.string(), text: v.string() })),
		providerId: v.optional(v.string()),
		/** Why the last attempt did not go out: a fixed code, never provider text or the address. */
		issue: v.optional(v.string()),
	})
		.index('by_dispatchKey', ['dispatchKey'])
		.index('by_state_and_nextAt', ['state', 'nextAt']),
};
