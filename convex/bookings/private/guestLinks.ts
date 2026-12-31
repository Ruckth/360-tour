import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { assertCustomerCanLink, exactCustomer, markCustomerValueStale, schedulePointsSource, withoutErasing } from '../../pos/model';
import { identityPhone, phoneLookupDigits } from '../../shared/phone';
import { holdLapsed } from '../../shared/stayHold';
import { appendRecordHistory } from '../../audit/model';

/**
 * The staying guest's customer profile (bookings.customerId). The guest and the payer
 * (orders.customerId) can be different people, so nothing here touches orders.
 *
 * The contact rule finds candidates by any stored digit form of the guest phone, or the
 * normalized email. It links automatically only when exactly one active customer is found and
 * that customer's phone is the same number (the same canonical E.164, Thailand by default) or
 * their email is exactly the guest's. Several candidates, a phone and an email that point to
 * different customers, or a lone candidate that doesn't confirm, go to staff review. A staff
 * decision (link, unlink, or leave unlinked) is never changed by the rule. Every change appends
 * a `bookingCustomer` history row holding the exact fields before and after, which Undo restores.
 */

/** History rows for a booking's customer link: entityType `bookingCustomer`, entityId the booking. */
export const GUEST_LINK_HISTORY = 'bookingCustomer';

/** Active customers read per contact form. Two distinct matches already make the link ambiguous. */
const MATCHES_PER_FORM = 5;

type GuestContact = Pick<Doc<'bookings'>, 'guestPhone' | 'guestEmailNormalized'>;
type LinkFields = Pick<Doc<'bookings'>, 'customerId' | 'customerLink' | 'customerLinkReview'>;
type LinkKind = 'linked' | 'unlinked' | 'left_unlinked' | 'review' | 'merged' | 'undone';

/** Active, non-merged customers whose phone (any stored digit form) or email matches the guest's, newest first. Bounded: ≤ 8 phone forms + 1 email, 5 rows each. */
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

/**
 * Whether a customer is this guest by canonical identity: exactly the same email, or two fields that
 * are each wholly a phone number with the same E.164. A number inside free text confirms nobody.
 */
export function confirmsGuest(customer: Pick<Doc<'customers'>, 'phone' | 'emailNormalized'>, guest: GuestContact) {
	if (guest.guestEmailNormalized && customer.emailNormalized === guest.guestEmailNormalized) return true;
	const phone = identityPhone(guest.guestPhone);
	return phone !== undefined && identityPhone(customer.phone) === phone;
}

/** Who the guest is, for history rows and Undo: the identity phone (else the phone's digits) and normalized email. */
export function guestIdentity(guest: GuestContact) {
	return { phone: identityPhone(guest.guestPhone) ?? guest.guestPhone.replace(/\D/g, ''), email: guest.guestEmailNormalized ?? null };
}

/** What the contact rule decides: one confirmed candidate → link; several, or one that doesn't confirm → review; none → nothing. */
export function guestRuleOutcome(candidates: readonly Doc<'customers'>[], guest: GuestContact): { customerId?: Id<'customers'>; review?: 'pending' } {
	if (candidates.length === 0) return {};
	if (candidates.length === 1 && confirmsGuest(candidates[0], guest)) return { customerId: candidates[0]._id };
	return { review: 'pending' };
}

/**
 * Whether a guest contact edit changes who the guest is: the canonical phone (its digits when it
 * can't be read as one number) or the normalized email. A reformat (0812345678 → +66812345678) doesn't.
 */
/**
 * The guest a change was decided for, as Undo checks it: the contact identity plus the normalized
 * guest name, so renaming the guest on a shared organizer phone also blocks Undo. The auto-link
 * rule stays contact-based (guestIdentity).
 */
function undoIdentity(booking: Pick<Doc<'bookings'>, 'guestName' | 'guestPhone' | 'guestEmailNormalized'>) {
	return { ...guestIdentity(booking), name: booking.guestName.trim().toLocaleLowerCase().replace(/\s+/g, ' ') };
}

export function guestIdentityChanged(before: GuestContact, after: GuestContact) {
	const a = guestIdentity(before), b = guestIdentity(after);
	return a.phone !== b.phone || a.email !== b.email;
}

/** The exact link fields, as stored in each history row's before and after. */
function snapshot(fields: LinkFields) {
	return {
		customerId: fields.customerId ?? null, source: fields.customerLink?.source ?? null, review: fields.customerLinkReview ?? null,
		linkedAt: fields.customerLink?.at ?? null, linkedBy: fields.customerLink?.by ?? null,
	};
}
type Snapshot = ReturnType<typeof snapshot>;

/** A history row's stored snapshot, checked field by field; null when it isn't one (Undo refuses those). */
function readSnapshot(value: unknown): Snapshot | null {
	if (!value || typeof value !== 'object') return null;
	const row = value as Record<string, unknown>;
	const nullable = (field: unknown, type: 'string' | 'number') => field === null || typeof field === type;
	const ok = nullable(row.customerId, 'string') && (row.source === null || row.source === 'auto' || row.source === 'staff')
		&& (row.review === null || row.review === 'pending') && nullable(row.linkedAt, 'number') && nullable(row.linkedBy, 'string')
		&& (row.source === null) === (row.linkedAt === null) && (row.source === null) === (row.linkedBy === null);
	return ok ? row as Snapshot : null;
}

/**
 * Writes the link fields, their history row (with the guest identity they were decided for and
 * who made the change: `staff`, or `system` for the contact rule, lifecycle cleanup, merge moves
 * and the existing-bookings job) and the booking's pointer to that row, in one transaction.
 * Returns the row id (the change Undo refers to; only staff rows can be undone).
 */
async function writeLink(ctx: MutationCtx, booking: Doc<'bookings'>, next: LinkFields, entry: { actor: string; kind: LinkKind; origin: 'staff' | 'system'; reason?: string }) {
	const changeId = await appendRecordHistory(ctx, {
		entityType: GUEST_LINK_HISTORY, entityId: booking._id, actor: entry.actor, kind: entry.kind,
		...(entry.reason ? { reason: entry.reason } : {}), before: snapshot(booking), after: { ...snapshot(next), guest: undoIdentity(booking), origin: entry.origin },
	});
	await ctx.db.patch(booking._id, { customerId: next.customerId, customerLink: next.customerLink, customerLinkReview: next.customerLinkReview, customerLinkChangeId: changeId });
	// Every link change goes through here: the stay leaves one customer's value and joins another's.
	await markCustomerValueStale(ctx, [booking.customerId, next.customerId]);
	if (entry.kind !== 'merged' && (booking.customerId !== next.customerId || booking.customerLink?.source !== next.customerLink?.source)) await schedulePointsSource(ctx, `stay:${booking._id}`);
	return changeId;
}

/**
 * Whether a stay can carry an automatic link or a pending review: not cancelled (expired holds are
 * cancelled by `expireHold`), and not an unpaid online hold already past its deadline but not yet
 * swept. For any other stay the rule's outcome is "no auto link, no review".
 */
export function linkableStay(booking: Doc<'bookings'>) {
	return booking.status !== 'cancelled' && (booking.source === 'admin' || !holdLapsed(booking, Date.now()));
}

/** Clears an auto link or pending review from a stay that can't carry one; staff decisions stay. No customer reads. */
async function clearAutoDecision(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string) {
	if (booking.customerLink?.source === 'staff' || (!booking.customerId && !booking.customerLinkReview)) return;
	await writeLink(ctx, booking, { customerId: undefined, customerLink: undefined, customerLinkReview: undefined }, { actor, kind: booking.customerId ? 'unlinked' : 'review', origin: 'system' });
}

/**
 * The status-change hook (`writeBooking`), acting on eligibility only:
 * - a stay that can't carry an automatic decision now (cancelled, expired or lapsed hold) loses
 *   its auto link and pending review; staff decisions stay;
 * - a stay that becomes eligible again (reopen, restore) gets the contact rule;
 * - eligible to eligible (confirm, payment recovery) does nothing: no customer reads, no writes,
 *   so a confirmation never undoes a merge or a staff decision.
 */
export async function applyGuestEligibility(ctx: MutationCtx, before: Doc<'bookings'>, after: Doc<'bookings'>, actor: string) {
	if (!linkableStay(after)) return await clearAutoDecision(ctx, after, actor);
	if (!linkableStay(before)) await applyGuestRule(ctx, after, actor);
}

/**
 * A cancellation made at `since` is taken back: the stay is the customer's it was, also when the contact rule would
 * choose anew by now. Not when the link was decided since, or when that customer was archived, merged or is being erased.
 */
export async function restoreGuestLink(ctx: MutationCtx, booking: Doc<'bookings'>, cleared: Doc<'bookings'>['customerLinkChangeId'], since: number, actor: string) {
	const change = cleared && await ctx.db.get(cleared), before = change && change.kind === 'unlinked' && change.recordedAt >= since ? readSnapshot(change.before) : null;
	if (!before?.customerId || before.source !== 'auto' || before.linkedAt === null || before.linkedBy === null || before.customerId === booking.customerId) return;
	const customer = await ctx.db.get(before.customerId as Id<'customers'>);
	if (!customer || customer.archivedAt || customer.mergedInto || !(await withoutErasing(ctx, [customer], one => one._id)).length) return;
	await writeLink(ctx, booking, { customerId: customer._id, customerLink: { source: 'auto', at: before.linkedAt, by: before.linkedBy }, customerLinkReview: undefined }, { actor, kind: 'linked', origin: 'system', reason: 'Undo' });
}

/** Whether an automatic link stays as it is: its customer is active and still confirms the contact. */
async function keepsLink(ctx: QueryCtx, booking: Doc<'bookings'>) {
	const linked = booking.customerId && await ctx.db.get(booking.customerId);
	return Boolean(linked && !linked.archivedAt && !linked.mergedInto && confirmsGuest(linked, booking));
}

const ruleCandidates = async (ctx: QueryCtx, booking: Doc<'bookings'>) => await withoutErasing(ctx, await guestCandidates(ctx, booking), customer => customer._id);

/** Who a cancelled stay will be for once it is opened again: what applyGuestRule decides then. */
export async function customerWhenReopened(ctx: QueryCtx, booking: Doc<'bookings'>): Promise<Id<'customers'> | undefined> {
	if (booking.customerLink?.source === 'staff' || await keepsLink(ctx, booking)) return booking.customerId;
	return guestRuleOutcome(await ruleCandidates(ctx, booking), booking).customerId;
}

/**
 * The contact rule. Runs when a booking is created, when its guest identity changes, and when a
 * stay becomes eligible again (`applyGuestEligibility`). Leaves staff decisions alone, and keeps
 * an auto link whose customer still confirms the contact; otherwise the auto link and review flag
 * follow the contact, and a cancelled stay or lapsed hold gets neither. Returns what the booking ends up with.
 * `exact`: for someone who opens only customers with a visit today, whom this link may open: it is made only
 * where the visit page would make it (exactCustomer), and goes to review otherwise.
 */
export async function applyGuestRule(ctx: MutationCtx, booking: Doc<'bookings'>, actor: string, { exact = false } = {}): Promise<'staff' | 'linked' | 'review' | 'none'> {
	if (booking.customerLink?.source === 'staff') return 'staff';
	// A cancelled stay or lapsed hold keeps no auto link and leaves Needs review.
	if (!linkableStay(booking)) { await clearAutoDecision(ctx, booking, actor); return 'none'; }
	if (await keepsLink(ctx, booking)) return 'linked';
	let outcome = guestRuleOutcome(await ruleCandidates(ctx, booking), booking);
	if (exact && outcome.customerId) {
		const people = await Promise.all([booking.guestPhone, booking.guestEmailNormalized].map(contact => exactCustomer(ctx, contact)));
		if (!people.some(person => person?._id === outcome.customerId)) outcome = { review: 'pending' };
	}
	const result = outcome.customerId ? 'linked' : outcome.review ? 'review' : 'none';
	if (outcome.customerId === booking.customerId && outcome.review === booking.customerLinkReview) return result;
	await writeLink(ctx, booking, {
		customerId: outcome.customerId,
		customerLink: outcome.customerId ? { source: 'auto', at: Date.now(), by: actor } : undefined,
		customerLinkReview: outcome.review,
	}, { actor, kind: outcome.customerId ? 'linked' : outcome.review ? 'review' : 'unlinked', origin: 'system' });
	return result;
}

/**
 * A stay's link as a screen shows it: the customer, who decided it, and whether it awaits review.
 * Staff writes send the state they saw, so a change made meanwhile (another tab, the contact
 * rule, a merge) is refused instead of overwritten.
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

/** Staff links the stay to a customer (refusing archived and merged profiles), replacing any link. `changeId` is null when nothing changed. */
export async function staffLinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, customer: Doc<'customers'> | null, expected: LinkState, actor: string) {
	const checked = assertCustomerCanLink(customer);
	expectLink(booking, expected);
	const next: LinkFields = { customerId: checked._id, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined };
	if (booking.customerId === checked._id && booking.customerLink?.source === 'staff' && !booking.customerLinkReview) return { state: linkState(booking), changeId: null, customer: checked };
	return { state: linkState(next), changeId: await writeLink(ctx, booking, next, { actor, kind: 'linked', origin: 'staff' }), customer: checked };
}

/** Staff unlinks the stay, or leaves a stay under review unlinked; the rule never relinks it. `changeId` is null when nothing changed. */
export async function staffUnlinkGuest(ctx: MutationCtx, booking: Doc<'bookings'>, expected: LinkState, actor: string) {
	expectLink(booking, expected);
	const next: LinkFields = { customerId: undefined, customerLink: { source: 'staff', at: Date.now(), by: actor }, customerLinkReview: undefined };
	if (!booking.customerId && booking.customerLink?.source === 'staff' && !booking.customerLinkReview) return { state: linkState(booking), changeId: null };
	return { state: linkState(next), changeId: await writeLink(ctx, booking, next, { actor, kind: booking.customerId ? 'unlinked' : 'left_unlinked', origin: 'staff' }) };
}

/**
 * Undo of one staff change (link, unlink, leave unlinked, a review resolution): restores the exact
 * fields from before it (customer, who linked it and when, review). System rows (the contact rule,
 * lifecycle cleanup, merge moves, the existing-bookings job) can't be undone. Refused unless it is
 * still the stay's latest link change (the booking points at it), so an older Undo can't overwrite
 * a newer decision; when the guest changed since; when the earlier customer was archived or merged
 * since; and when it would put an auto link or pending review back on a cancelled or expired stay.
 * Writes its own history row.
 */
export async function undoGuestLink(ctx: MutationCtx, booking: Doc<'bookings'>, changeId: Id<'recordChanges'>, actor: string) {
	const change = await ctx.db.get(changeId);
	if (!change || change.entityType !== GUEST_LINK_HISTORY || change.entityId !== booking._id || !['linked', 'unlinked', 'left_unlinked'].includes(change.kind)) {
		throw new ConvexError('This change can’t be undone.');
	}
	if (booking.customerLinkChangeId !== changeId) throw new ConvexError('This stay changed again since. Review it before changing it.');
	const before = readSnapshot(change.before);
	const after = readSnapshot(change.after);
	const guest = (change.after as { guest?: { phone?: unknown; email?: unknown; name?: unknown } } | null)?.guest;
	if (!before || !after || !guest || typeof guest.phone !== 'string' || (guest.email !== null && typeof guest.email !== 'string') || typeof guest.name !== 'string') throw new ConvexError('This change can’t be undone.');
	const now = undoIdentity(booking);
	if ((change.after as { origin?: unknown }).origin !== 'staff') throw new ConvexError('This change can’t be undone.');
	if (guest.phone !== now.phone || guest.email !== now.email || guest.name !== now.name) throw new ConvexError('The guest on this stay changed since; link it again instead.');
	if ((before.source === 'auto' || before.review) && !linkableStay(booking)) throw new ConvexError('This stay was cancelled or its hold expired; link it again instead.');
	if (before.customerId) {
		const customer = await ctx.db.get(before.customerId as Id<'customers'>);
		if (customer?.mergedInto) {
			const kept = await ctx.db.get(customer.mergedInto);
			throw new ConvexError(`${customer.name} was merged into ${kept?.name ?? 'another customer'}; link the stay there instead.`);
		}
		if (!customer || customer.archivedAt) throw new ConvexError(`Restore ${customer?.name ?? 'the earlier customer'} first.`);
	}
	const restored: LinkFields = {
		customerId: (before.customerId ?? undefined) as Id<'customers'> | undefined,
		customerLink: before.source && before.linkedAt !== null && before.linkedBy !== null ? { source: before.source, at: before.linkedAt, by: before.linkedBy } : undefined,
		customerLinkReview: before.review ?? undefined,
	};
	await writeLink(ctx, booking, restored, { actor, kind: 'undone', origin: 'staff', reason: `Undo of ${change.kind}` });
	return { state: linkState(restored) };
}

/**
 * One bounded batch of a customer merge: moves up to `limit` of the source's stays to the kept
 * customer, keeping each link's provenance. The shrinking source index is the work queue.
 */
export async function moveGuestLinks(ctx: MutationCtx, job: { sourceId: Id<'customers'>; destinationId: Id<'customers'>; actor: string; reason: string }, limit: number) {
	const rows = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', job.sourceId)).take(limit + 1);
	for (const booking of rows.slice(0, limit)) {
		await writeLink(ctx, booking, { customerId: job.destinationId, customerLink: booking.customerLink, customerLinkReview: undefined }, { actor: job.actor, kind: 'merged', origin: 'system', reason: job.reason });
	}
	return { moved: Math.min(rows.length, limit), done: rows.length <= limit };
}
