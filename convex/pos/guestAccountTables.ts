import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { loyaltyRule, pointsEntryKind } from '../shared/loyalty';
import { messageLanguage, pillowOption } from '../shared/guestProfileOptions';

export const guestAccountTables = {
	/**
	 * Guest account: binds one signed-in Clerk identity (`tokenIdentifier`, stable issuer|subject) to
	 * one customer. Created only by the guest's own claim, when their verified sign-in email matches
	 * exactly one active customer, and re-checked on every read (pos/private/guestIdentity.ts). Staff
	 * can remove a binding; the guest then claims again.
	 */
	guestAccounts: defineTable({
		tokenIdentifier: v.string(),
		subject: v.string(),
		customerId: v.id('customers'),
		/** The verified email the claim matched (trimmed, lower case). */
		emailNormalized: v.string(),
		/** Customer name at claim; editable profile names do not grant access to older automatic links. */
		stayIdentityName: v.optional(v.string()),
		/** Guest-selected names apply to reservations created after the name was recorded. */
		laterStayNames: v.optional(v.array(v.object({ name: v.string(), recordedAt: v.number() }))),
		/** Verified former addresses limited to bookings made before the address was replaced. */
		previousEmails: v.optional(v.array(v.object({ email: v.string(), replacedAt: v.number() }))),
		linkedAt: v.number(),
	})
		.index('by_tokenIdentifier', ['tokenIdentifier'])
		.index('by_customerId', ['customerId']),

	/**
	 * A contact change the signed-in guest started: they verify the new email or phone in Clerk, then
	 * confirm to copy it onto their customer record. `from` is the record's email or phone digits
	 * and `revision` its revision when it started; any edit in between voids it. One per sign-in;
	 * expires after a day.
	 */
	guestContactChanges: defineTable({
		tokenIdentifier: v.string(),
		bindingId: v.id('guestAccounts'),
		customerId: v.id('customers'),
		kind: v.union(v.literal('email'), v.literal('phone')),
		from: v.union(v.string(), v.null()),
		revision: v.number(),
		startedAt: v.number(),
		expiresAt: v.number(),
	}).index('by_tokenIdentifier', ['tokenIdentifier']),

	/**
	 * Stay preferences the signed-in guest set themselves (pos/guestProfileOptions.ts): one row per
	 * customer, kept off the customer document so guest edits never contend with Checkout's revision.
	 * The guest sees and edits them; staff see them on the profile. Never staff notes.
	 */
	guestStayPreferences: defineTable({
		customerId: v.id('customers'),
		dietary: v.optional(v.string()),
		pillow: v.optional(pillowOption),
		occasion: v.optional(v.string()),
		messageLanguage: v.optional(messageLanguage),
		revision: v.number(),
		updatedAt: v.number(),
		updatedBy: v.string(),
	}).index('by_customerId', ['customerId']),

	/**
	 * A signed-in guest's request about their personal data (pos/guestPrivacy.ts). A deletion request
	 * opens one manual follow-up (`followUpId`) that staff work in To chase; the guest's status follows
	 * that task (open or snoozed: received; done: handled). At most one open request per customer.
	 */
	guestDataRequests: defineTable({
		customerId: v.id('customers'),
		kind: v.literal('deletion'),
		tokenIdentifier: v.string(),
		followUpId: v.id('followUps'),
		/** The confirmation wording version the guest agreed to (shared/guestProfileOptions). */
		wording: v.string(),
		requestedAt: v.number(),
		/** The resort date the reply is due by. */
		respondBy: v.string(),
	}).index('by_customerId_and_requestedAt', ['customerId', 'requestedAt']),

	/**
	 * Current guest points configuration (one row, key `default`). The indexed record history holds
	 * its effective-dated revisions for work that finished in a prior window.
	 */
	loyaltyProgram: defineTable({
		key: v.literal('default'),
		status: v.union(v.literal('on'), v.literal('off')),
		rule: loyaltyRule,
		activeFrom: v.number(),
		/** The resort date of `activeFrom`. */
		activeFromDate: v.string(),
		revision: v.number(),
		updatedAt: v.number(),
		updatedBy: v.string(),
	}).index('by_key', ['key']),

	/**
	 * A customer's points balance, kept with every entry: what the ledger adds up to. The whole
	 * balance ends after `expiresOn` (resort date), pushed out by each earning.
	 */
	pointsAccounts: defineTable({
		customerId: v.id('customers'),
		balance: v.number(),
		earned: v.number(),
		reversed: v.number(),
		expired: v.number(),
		redeemed: v.number(),
		lastEarnedOn: v.union(v.string(), v.null()),
		/** Null with nothing to expire. */
		expiresOn: v.union(v.string(), v.null()),
		/** Counts the times the whole balance ended; a holding from an earlier count holds nothing live. */
		epoch: v.optional(v.number()),
		updatedAt: v.number(),
	})
		.index('by_customerId', ['customerId'])
		.index('by_expiresOn', ['expiresOn']),

	/**
	 * What one finished stay or service (`sourceKey`) has given one customer: `total` points net of
	 * reversals (including any that later ended), of which `live` are still in the balance at account
	 * `epoch`. A re-check reads these rows, never the ledger, so history length can't cut it short.
	 * `rule`, `programRevision` and `earnedOn` are the source's first earning, the same on every row.
	 */
	pointsHoldings: defineTable({
		sourceKey: v.string(),
		customerId: v.id('customers'),
		total: v.number(),
		live: v.number(),
		epoch: v.number(),
		rule: loyaltyRule,
		programRevision: v.number(),
		earnedOn: v.string(),
		updatedAt: v.number(),
	})
		.index('by_sourceKey_and_customerId', ['sourceKey', 'customerId'])
		.index('by_customerId', ['customerId']),

	/**
	 * Append-only points ledger, for history. `sourceKey` (`stay:<id>`, `service:<id>`) names the
	 * finished stay or service an entry came from; `pointsHoldings` carries what each source holds.
	 * Never edited or deleted.
	 */
	pointsEntries: defineTable({
		customerId: v.id('customers'),
		kind: pointsEntryKind,
		points: v.number(),
		at: v.number(),
		businessDate: v.string(),
		sourceKey: v.optional(v.string()),
		bookingId: v.optional(v.id('bookings')),
		appointmentId: v.optional(v.id('appointments')),
		/** What earned, for the guest's history: a villa or service name. */
		label: v.string(),
		/** The rule and net paid amount (satang, THB) the earning was worked out from. */
		basis: v.optional(v.object({ amount: v.number(), rule: loyaltyRule, programRevision: v.number() })),
	})
		.index('by_customerId_and_at', ['customerId', 'at'])
		.index('by_bookingId', ['bookingId'])
		.index('by_appointmentId', ['appointmentId']),
};
