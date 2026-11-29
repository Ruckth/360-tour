import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { assertCustomerCanLink } from '../../pos/model';
import { appendRecordHistory } from '../../settings/model';
import { phoneLookupDigits } from '../../shared/phone';

/**
 * The staying guest's customer profile (bookings.customerId). The guest and the payer
 * (orders.customerId) can be different people, so nothing here touches orders.
 *
 * The contact rule links a booking only when its guest phone (any stored digit form) or email
 * matches exactly one active customer. More than one match, or a phone and an email that point
 * to different customers, goes to staff review instead. A staff decision (link, unlink, or leave
 * unlinked) is never changed by the rule. Every change appends a `bookingCustomer` history row.
 */

/** History rows for a booking's customer link: entityType `bookingCustomer`, entityId the booking. */
export const GUEST_LINK_HISTORY = 'bookingCustomer';

/** Active customers read per contact form. Two distinct matches already make the link ambiguous. */
const MATCHES_PER_FORM = 5;

type GuestContact = Pick<Doc<'bookings'>, 'guestPhone' | 'guestEmailNormalized'>;
type LinkFields = Pick<Doc<'bookings'>, 'customerId' | 'customerLink' | 'customerLinkReview'>;
type LinkKind = 'linked' | 'unlinked' | 'left_unlinked' | 'review' | 'merged';

/** Active, non-merged customers whose phone or email matches the guest's, newest first. Bounded: ≤ 8 phone forms + 1 email, 5 rows each. */
export async function guestCandidates(ctx: QueryCtx, guest: GuestContact) {
	const email = guest.guestEmailNormalized;
	const reads = [
		...phoneLookupDigits(guest.guestPhone).map(digits => ctx.db.query('customers')
			.withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits).eq('archivedAt', undefined)).take(MATCHES_PER_FORM)),
		...(email ? [ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email).eq('archivedAt', undefined)).take(MATCHES_PER_FORM)] : []),
	];
	const found = new Map<Id<'customers'>, Doc<'customers'>>();
	// A merge archives its source, so the index already leaves merged profiles out; this keeps the rule explicit.
	for (const customer of (await Promise.all(reads)).flat()) if (!customer.mergedInto && !customer.archivedAt) found.set(customer._id, customer);
	return [...found.values()].sort((a, b) => b._creationTime - a._creationTime);
}

/** What the contact rule decides for a set of matches: one → link, several → review, none → nothing. */
export function guestRuleOutcome(candidates: readonly { _id: Id<'customers'> }[]): { customerId?: Id<'customers'>; review?: 'pending' } {
	if (candidates.length === 1) return { customerId: candidates[0]._id };
	return candidates.length > 1 ? { review: 'pending' } : {};
}

async function writeLink(ctx: MutationCtx, booking: Doc<'bookings'>, next: LinkFields, entry: { actor: string; kind: LinkKind; reason?: string }) {
	await ctx.db.patch(booking._id, { customerId: next.customerId, customerLink: next.customerLink, customerLinkReview: next.customerLinkReview });
	const state = (fields: LinkFields) => ({ customerId: fields.customerId ?? null, source: fields.customerLink?.source ?? null, review: fields.customerLinkReview ?? null });
	await appendRecordHistory(ctx, {
		entityType: GUEST_LINK_HISTORY, entityId: booking._id, actor: entry.actor, kind: entry.kind,
		...(entry.reason ? { reason: entry.reason } : {}), before: state(booking), after: state(next),
	});
}

/**
 * Applies the contact rule to a booking created or whose guest contact changed. Leaves staff
 * decisions alone; otherwise the auto link and review flag follow the current contact. Returns
 * what the booking ends up with.
 */
export async function applyGuestRule(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string): Promise<'staff' | 'linked' | 'review' | 'none'> {
	if (booking.customerLink?.source === 'staff') return 'staff';
	const outcome = guestRuleOutcome(await guestCandidates(ctx, booking));
	const result = outcome.customerId ? 'linked' : outcome.review ? 'review' : 'none';
	if (outcome.customerId === booking.customerId && outcome.review === booking.customerLinkReview) return result;
	await writeLink(ctx, booking, {
		customerId: outcome.customerId,
		customerLink: outcome.customerId ? { source: 'auto', at: Date.now(), by: actor } : undefined,
		customerLinkReview: outcome.review,
	}, { actor, kind: outcome.customerId ? 'linked' : outcome.review ? 'review' : 'unlinked' });
	return result;
}

/**
 * A stay's link as a screen shows it: the customer, who decided it, and whether it awaits review.
 * Staff writes send the state they saw, so a change made meanwhile (another tab linking, leaving it
 * unlinked or reopening review, the contact rule, a merge) is refused instead of overwritten.
 */
export const linkStateValidator = v.object({
	customerId: v.union(v.id('customers'), v.null()),
	source: v.union(v.literal('auto'), v.literal('staff'), v.null()),
	review: v.boolean(),
});
export type LinkState = Infer<typeof linkStateValidator>;

export function linkState(booking: LinkFields): LinkState {
	return { customerId: booking.customerId ?? null, source: booking.customerLink?.source ?? null, review: booking.customerLinkReview === 'pending' };
}

function expectLink(booking: Doc<'bookings'>, expected: LinkState) {
	const current = linkState(booking);
	if (current.customerId !== expected.customerId || current.source !== expected.source || current.review !== expected.review) {
		throw new ConvexError('This stay’s customer changed. Review it again.');
	}
}

/** Staff links the stay to a customer (refusing archived and merged profiles), replacing any link. Returns the new state. */
export async function staffLinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, customer: Doc<'customers'> | null, expected: LinkState, actor: string): Promise<LinkState> {
	const checked = assertCustomerCanLink(customer);
	expectLink(booking, expected);
	const next: LinkFields = { customerId: checked._id, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined };
	if (booking.customerId === checked._id && booking.customerLink?.source === 'staff' && !booking.customerLinkReview) return linkState(next);
	await writeLink(ctx, booking, next, { actor, kind: 'linked' });
	return linkState(next);
}

/**
 * Staff unlinks the stay, or leaves a stay under review unlinked; the rule never relinks it. With
 * `reopenReview` (Undo of a review decision) the stay goes back to review instead. Returns the new state.
 */
export async function staffUnlinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, expected: LinkState, actor: string, reopenReview = false): Promise<LinkState> {
	expectLink(booking, expected);
	const next: LinkFields = reopenReview
		? { customerId: undefined, customerLink: undefined, customerLinkReview: 'pending' }
		: { customerId: undefined, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined };
	const same = linkState(next);
	const now = linkState(booking);
	if (now.customerId === same.customerId && now.source === same.source && now.review === same.review) return same;
	await writeLink(ctx, booking, next, { actor, kind: reopenReview ? 'review' : booking.customerId ? 'unlinked' : 'left_unlinked' });
	return same;
}

/**
 * One bounded batch of a customer merge: moves up to `limit` of the source's stays to the kept
 * customer, keeping each link's provenance. The shrinking source index is the work queue.
 */
export async function moveGuestLinks(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'>; actor: string; reason: string }, limit: number) {
	const rows = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	for (const booking of rows.slice(0, limit)) {
		await writeLink(ctx, booking, { customerId: job.destinationId, customerLink: booking.customerLink, customerLinkReview: undefined }, { actor: job.actor, kind: 'merged', reason: job.reason });
	}
	return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}
