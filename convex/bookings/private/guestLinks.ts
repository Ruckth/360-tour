import { ConvexError } from 'convex/values';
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

/** Active, non-merged customers whose phone or email matches the guest's, newest first. Bounded: ≤ 6 phone forms + 1 email, 5 rows each. */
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

/** The link the UI showed, so a change made meanwhile (another tab, the rule, a merge) isn't overwritten. */
function expectLink(booking: Doc<'bookings'>, expected: Id<'customers'> | null) {
	if ((booking.customerId ?? null) !== expected) throw new ConvexError('This stay’s customer changed. Review it again.');
}

/** Staff links the stay to a customer (refusing archived and merged profiles), replacing any link. */
export async function staffLinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, customer: Doc<'customers'> | null, expected: Id<'customers'> | null, actor: string) {
	const checked = assertCustomerCanLink(customer);
	expectLink(booking, expected);
	if (booking.customerId === checked._id && booking.customerLink?.source === 'staff') return;
	await writeLink(ctx, booking, { customerId: checked._id, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined }, { actor, kind: 'linked' });
}

/** Staff unlinks the stay, or leaves a stay under review unlinked. The rule never relinks it. */
export async function staffUnlinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, expected: Id<'customers'> | null, actor: string) {
	expectLink(booking, expected);
	if (!booking.customerId && booking.customerLink?.source === 'staff' && !booking.customerLinkReview) return;
	await writeLink(ctx, booking, { customerId: undefined, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined },
		{ actor, kind: booking.customerId ? 'unlinked' : 'left_unlinked' });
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
