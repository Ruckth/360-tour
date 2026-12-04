import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { ReadBudgetExceeded } from '../../lib/readBudget';
import { budgetedReads, mergedProfiles } from './customerReads';
import { keptCustomer, resolveGuest } from './guestIdentity';

/**
 * The linked guest behind a signed-in call, for the guest self-service modules (enrollment,
 * preferences, privacy). Same rule as pos/guestAccount.ts: the Clerk session resolves through
 * guestIdentity on every call; no endpoint takes a customer id.
 */

export type GuestIdentity = Parameters<typeof resolveGuest>[1];
export type GuestCtx = QueryCtx & { identity: GuestIdentity };
export type LinkedGuest = { customer: Doc<'customers'>; email: string; tokenIdentifier: string; binding: Doc<'guestAccounts'> };

export async function linkedGuest(ctx: GuestCtx): Promise<LinkedGuest | null> {
	const resolved = await resolveGuest(ctx, ctx.identity);
	return resolved.status === 'linked' ? { customer: resolved.customer, email: resolved.email, tokenIdentifier: ctx.identity.tokenIdentifier, binding: resolved.binding } : null;
}

export async function requireLinkedGuest(ctx: GuestCtx): Promise<LinkedGuest> {
	const guest = await linkedGuest(ctx);
	if (!guest) throw new ConvexError({ code: 'GUEST_NOT_LINKED', message: 'Connect your guest account first.' });
	return guest;
}

/** The audit actor for the guest's own writes (as pos/guestAccount.ts). */
export const guestActor = (guest: Pick<LinkedGuest, 'email'>) => `guest-account:${guest.email}`;

/** The guest's record plus every record merged into it (merges leave stays and services on the merged record). */
export const OWNER_LIMIT = 10;
export async function guestOwners(ctx: QueryCtx, customer: Doc<'customers'>) {
	let partial = false;
	const aliases: Doc<'customers'>[] = [];
	try {
		await mergedProfiles(ctx, customer._id, budgetedReads(ctx, () => { partial = true; }), aliases);
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		partial = true;
	}
	const all = [customer, ...aliases];
	return { owners: all.slice(0, OWNER_LIMIT), partial: partial || all.length > OWNER_LIMIT };
}

/** Customer ids the guest owns, kept record first. */
export async function guestOwnerIds(ctx: QueryCtx, customer: Doc<'customers'>): Promise<{ ids: Id<'customers'>[]; partial: boolean }> {
	const { owners, partial } = await guestOwners(ctx, customer);
	return { ids: owners.map(owner => owner._id), partial };
}

/** Explicit staff decisions and verified chat attendees may follow the kept customer after a merge. */
export async function ownsGuestCustomer(ctx: QueryCtx, customerId: Id<'customers'> | undefined, guest: LinkedGuest) {
	if (!customerId) return false;
	if (customerId === guest.customer._id) return true;
	return (await keptCustomer(ctx, await ctx.db.get(customerId)))?._id === guest.customer._id;
}

const bookingName = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Staff contact matching can rely on a shared phone. Account access needs stronger evidence. */
export function matchesGuestStay(stay: Doc<'bookings'>, guest: LinkedGuest) {
	const email = stay.guestEmailNormalized ?? stay.guestEmail?.trim().toLowerCase();
	const ownsEmail = !!email && (email === guest.email || guest.binding.previousEmails?.some(
		previous => previous.email === email && stay.createdAt <= previous.replacedAt,
	));
	const name = guest.binding.stayIdentityName;
	return ownsEmail && !!name && bookingName(name) === bookingName(stay.guestName);
}

/** Use for indexed reads whose owner has already been checked against the authenticated guest. */
export function canSeeGuestStay(stay: Doc<'bookings'>, owner: Doc<'customers'>, guest: LinkedGuest) {
	return stay.customerId === owner._id && (stay.customerLink?.source === 'staff' || matchesGuestStay(stay, guest));
}

/** Use for direct lookups where no indexed owner is available yet. */
export async function ownsGuestStay(ctx: QueryCtx, stay: Doc<'bookings'>, guest: LinkedGuest) {
	if (!stay.customerId) return false;
	if (stay.customerId === guest.customer._id) return canSeeGuestStay(stay, guest.customer, guest);
	const owner = await ctx.db.get(stay.customerId);
	return !!owner && (await keptCustomer(ctx, owner))?._id === guest.customer._id && canSeeGuestStay(stay, owner, guest);
}
