import type { UserIdentity } from 'convex/server';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

/**
 * Who a signed-in guest is. The only key is the Clerk identity's `tokenIdentifier` (issuer|subject,
 * stable for the Clerk user). A guest owns a customer record only when:
 * - their Clerk email is verified, and
 * - exactly one active (not archived, not merged) customer has that email, and
 * - no other sign-in already holds that customer.
 * The binding is written only by the guest's own `claim`, and every read re-checks it: when staff
 * change the record's email, archive it, or the guest's Clerk email changes, the account stops
 * serving data until it matches again. A name, a phone number, a booking's access link or a
 * shared/duplicated email never establish ownership.
 */

export type UnlinkedReason = 'email_unverified' | 'not_claimed' | 'no_match' | 'ambiguous' | 'claimed_elsewhere' | 'contact_changed' | 'archived';

export type GuestResolution =
	| { status: 'linked'; customer: Doc<'customers'>; binding: Doc<'guestAccounts'>; email: string }
	| { status: 'unlinked'; reason: UnlinkedReason; email: string | null; binding: Doc<'guestAccounts'> | null; candidate: Doc<'customers'> | null };

/** Active customers sharing one email are read up to this many (more is still ambiguous). */
const EMAIL_MATCHES = 10;
/** Merge chains are short; a longer one is treated as changed rather than walked. */
const MERGE_HOPS = 8;

type Identity = Pick<UserIdentity, 'tokenIdentifier' | 'subject' | 'email' | 'emailVerified'>;

/** The verified sign-in email, trimmed and lower case, or null. */
export function verifiedEmail(identity: Identity) {
	const email = identity.emailVerified === true ? identity.email?.trim().toLowerCase() : undefined;
	return email && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/** The kept customer a merged record points to (the record itself when not merged); null for a broken or overlong chain. */
export async function keptCustomer(ctx: QueryCtx, customer: Doc<'customers'> | null) {
	let current = customer;
	for (let hop = 0; current?.mergedInto; hop++) {
		if (hop >= MERGE_HOPS) return null;
		current = await ctx.db.get(current.mergedInto);
	}
	return current;
}

async function emailCandidates(ctx: QueryCtx, email: string) {
	const rows = await ctx.db.query('customers')
		.withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email).eq('archivedAt', undefined))
		.take(EMAIL_MATCHES);
	return rows.filter(row => !row.mergedInto);
}

export async function resolveGuest(ctx: QueryCtx, identity: Identity): Promise<GuestResolution> {
	const email = verifiedEmail(identity);
	const binding = await ctx.db.query('guestAccounts').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
	const unlinked = (reason: UnlinkedReason, candidate: Doc<'customers'> | null = null): GuestResolution => ({ status: 'unlinked', reason, email, binding, candidate });
	if (!email) return unlinked('email_unverified');
	if (binding) {
		const kept = await ctx.db.get(binding.customerId);
		if (!kept || kept.mergedInto) return unlinked('contact_changed');
		if (kept.archivedAt !== undefined) return unlinked('archived');
		if (kept.emailNormalized !== email) return unlinked('contact_changed');
		if ((await emailCandidates(ctx, email)).length !== 1) return unlinked('ambiguous');
		const holder = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', kept._id)).first();
		if (holder && holder.tokenIdentifier !== identity.tokenIdentifier) return unlinked('claimed_elsewhere');
		if (binding.emailNormalized !== email) return unlinked('contact_changed', kept);
		return { status: 'linked', customer: kept, binding, email };
	}
	const candidates = await emailCandidates(ctx, email);
	if (candidates.length === 0) return unlinked('no_match');
	if (candidates.length > 1) return unlinked('ambiguous');
	const [candidate] = candidates;
	const holder = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', candidate._id)).first();
	if (holder) return unlinked('claimed_elsewhere');
	return unlinked('not_claimed', candidate);
}

/** Preserve former verified addresses only for earlier stays on this binding. */
export function changedGuestEmail(binding: Doc<'guestAccounts'>, email: string) {
	const previousEmails = [
		{ email: binding.emailNormalized, replacedAt: Date.now() },
		...(binding.previousEmails ?? []).filter(previous => previous.email !== binding.emailNormalized && previous.email !== email),
	].slice(0, 10);
	return { emailNormalized: email, previousEmails };
}

/** A first claim links an unclaimed record. Recovery refreshes a binding to that same record. */
export async function claimGuest(ctx: MutationCtx, identity: Identity): Promise<GuestResolution> {
	const resolved = await resolveGuest(ctx, identity);
	if (resolved.status !== 'unlinked' || !resolved.candidate || !resolved.email) return resolved;
	if (resolved.binding) {
		if (resolved.reason !== 'contact_changed' || resolved.candidate._id !== resolved.binding.customerId) return resolved;
		await ctx.db.patch(resolved.binding._id, changedGuestEmail(resolved.binding, resolved.email));
	} else if (resolved.reason === 'not_claimed') {
		await ctx.db.insert('guestAccounts', { tokenIdentifier: identity.tokenIdentifier, subject: identity.subject, customerId: resolved.candidate._id, emailNormalized: resolved.email, stayIdentityName: resolved.candidate.name, linkedAt: Date.now() });
	}
	return resolveGuest(ctx, identity);
}

/** Preserve the verified sign-in when staff consolidate the same identity. A different address or an
 * existing destination sign-in leaves the destination's access alone. Pending contact edits lapse. */
export async function mergeGuestBinding(ctx: MutationCtx, source: Doc<'customers'>, destination: Doc<'customers'>) {
	const binding = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', source._id)).unique();
	if (!binding) return;
	const pending = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', binding.tokenIdentifier)).unique();
	if (pending) await ctx.db.delete(pending._id);
	const holder = await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', destination._id)).unique();
	if (!holder && binding.emailNormalized === destination.emailNormalized && binding.emailNormalized === source.emailNormalized) {
		await ctx.db.patch(binding._id, { customerId: destination._id });
	} else {
		await ctx.db.delete(binding._id);
	}
}

type ServiceAttendeeProof = NonNullable<Doc<'channelEvents'>['serviceAttendee']>;

/** Captures verified self-attendance on one authenticated chat message. */
export async function serviceAttendeeForTurn(ctx: MutationCtx, seen: { email: string; linkedAt: number }): Promise<ServiceAttendeeProof | undefined> {
	const identity = await ctx.auth.getUserIdentity();
	if (!identity) return undefined;
	const guest = await resolveGuest(ctx, identity);
	if (guest.status !== 'linked' || guest.email !== seen.email || guest.binding.linkedAt !== seen.linkedAt) return undefined;
	return { accountId: guest.binding._id, customerId: guest.customer._id, email: guest.email };
}

/** Recheck the account and attendee when the durable confirmation turn commits the appointment. */
export async function confirmServiceAttendee(ctx: MutationCtx, proof: ServiceAttendeeProof | undefined) {
	if (!proof) return null;
	const binding = await ctx.db.get(proof.accountId);
	if (!binding) return null;
	const guest = await resolveGuest(ctx, {
		tokenIdentifier: binding.tokenIdentifier, subject: binding.subject, email: proof.email, emailVerified: true,
	});
	return guest.status === 'linked' && guest.binding._id === proof.accountId && guest.customer._id === proof.customerId
		? proof
		: null;
}
