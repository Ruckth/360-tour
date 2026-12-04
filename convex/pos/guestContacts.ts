import { ConvexError, v } from 'convex/values';
import type { UserIdentity } from 'convex/server';
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { authenticatedMutation, authenticatedQuery } from '../auth/model';
import { appendRecordHistory } from '../settings/model';
import { phoneLookupDigits } from '../shared/phone';
import { cleanCustomer, customerValues } from './private/customerModel';
import { changedGuestEmail, keptCustomer, resolveGuest, verifiedEmail } from './private/guestIdentity';

/**
 * The signed-in guest changes the email or phone on their customer record. The new value is never
 * typed here: the guest verifies it in Clerk (and makes it primary), and `confirm` copies Clerk's
 * verified value. Ownership rests on the sign-in's binding while the record still had the contact
 * the change started from, so any edit in between (the record's revision), an archive or a merge
 * voids the change. A new email or phone already on another active record is refused.
 * The record's previous details stay on earlier receipts and bookings (their own snapshots).
 */

const PENDING_MS = 24 * 3_600_000;
type Identity = Pick<UserIdentity, 'tokenIdentifier' | 'subject' | 'email' | 'emailVerified' | 'phoneNumber' | 'phoneNumberVerified'>;
const kind = v.union(v.literal('email'), v.literal('phone'));

const digits = (value: string | undefined) => value?.replace(/\D/g, '') || null;
function verifiedPhone(identity: Identity) {
	return identity.phoneNumberVerified === true && identity.phoneNumber?.trim() ? identity.phoneNumber.trim() : null;
}

async function pendingChange(ctx: QueryCtx, identity: Identity) {
	const change = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
	return change && change.expiresAt > Date.now() ? change : null;
}

/** The record the change belongs to, still bound to this sign-in and unchanged since the change started; else null. */
async function changeRecord(ctx: QueryCtx, identity: Identity, change: Doc<'guestContactChanges'>) {
	const binding = await ctx.db.query('guestAccounts').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
	if (!binding || binding._id !== change.bindingId) return null;
	const customer = await keptCustomer(ctx, await ctx.db.get(binding.customerId));
	if (!customer || customer._id !== change.customerId || customer.archivedAt !== undefined) return null;
	const current = change.kind === 'email' ? customer.emailNormalized ?? null : customer.phoneDigits ?? null;
	if (current !== change.from || (customer.revision ?? 0) !== change.revision) return null;
	// Email changes replace the current Clerk address. Revalidate the original binding and its
	// uniqueness against the previously verified address. A phone change still needs the live one.
	const original = change.kind === 'email'
		? { ...identity, email: binding.emailNormalized, emailVerified: true }
		: identity;
	const resolved = await resolveGuest(ctx, original);
	return resolved.status === 'linked' && resolved.binding._id === change.bindingId ? customer : null;
}

/** What Clerk now verifies for the change, when it differs from the record; else null (not verified yet). */
function targetFor(identity: Identity, change: Doc<'guestContactChanges'>) {
	if (change.kind === 'email') {
		const email = verifiedEmail(identity);
		return email && email !== change.from ? email : null;
	}
	const phone = verifiedPhone(identity);
	return phone && digits(phone) !== change.from ? phone : null;
}

export const pending = authenticatedQuery({
	args: {},
	returns: v.union(v.null(), v.object({ id: v.id('guestContactChanges'), kind, target: v.union(v.string(), v.null()), expiresAt: v.number() })),
	handler: async ctx => {
		const change = await pendingChange(ctx, ctx.identity);
		if (!change || !await changeRecord(ctx, ctx.identity, change)) return null;
		return { id: change._id, kind: change.kind, target: targetFor(ctx.identity, change), expiresAt: change.expiresAt };
	},
});

/** Starts a change while the account is linked; replaces any earlier one. */
export const start = authenticatedMutation({
	args: { kind },
	returns: v.object({ id: v.id('guestContactChanges'), expiresAt: v.number() }),
	handler: async (ctx, args) => {
		const resolved = await resolveGuest(ctx, ctx.identity);
		if (resolved.status !== 'linked') throw new ConvexError({ code: 'GUEST_NOT_LINKED', message: 'Connect your guest account first.' });
		const earlier = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ctx.identity.tokenIdentifier)).unique();
		if (earlier) await ctx.db.delete(earlier._id);
		const now = Date.now();
		const from = args.kind === 'email' ? resolved.customer.emailNormalized ?? null : resolved.customer.phoneDigits ?? null;
		const id = await ctx.db.insert('guestContactChanges', { bindingId: resolved.binding._id, tokenIdentifier: ctx.identity.tokenIdentifier, customerId: resolved.customer._id, kind: args.kind, from, revision: resolved.customer.revision ?? 0, startedAt: now, expiresAt: now + PENDING_MS });
		return { id, expiresAt: now + PENDING_MS };
	},
});

/** Copies the Clerk-verified contact onto the record. `expectedTarget`: the value the guest reviewed. */
export const confirm = authenticatedMutation({
	args: { expectedChangeId: v.id('guestContactChanges'), expectedTarget: v.string() },
	returns: v.object({ revision: v.number() }),
	handler: async (ctx, args) => {
		const refused = (code: string, message: string) => new ConvexError({ code, message });
		const change = await pendingChange(ctx, ctx.identity);
		if (!change || change._id !== args.expectedChangeId) throw refused('NO_CONTACT_CHANGE', 'Review the current contact change.');
		const customer = await changeRecord(ctx, ctx.identity, change);
		if (!customer) throw refused('CONTACT_CHANGE_VOID', 'Your guest record changed. Contact the resort to update it.');
		const target = targetFor(ctx.identity, change);
		if (!target || target !== args.expectedTarget) throw refused('CONTACT_NOT_VERIFIED', 'Verify the new contact in your sign-in settings first.');
		const others = change.kind === 'email'
			? await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', target)).take(2)
			: (await Promise.all(phoneLookupDigits(target).map(form => ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', form)).take(2)))).flat();
		if (others.some(other => other._id !== customer._id)) throw refused('CONTACT_IN_USE', 'The resort could not update this contact.');
		const input = { name: customer.name, phone: customer.phone, email: customer.email, notes: customer.notes, ...(change.kind === 'email' ? { email: target } : { phone: target }) };
		let next: ReturnType<typeof cleanCustomer>;
		try {
			next = cleanCustomer(input, customer.phone);
		} catch (error) {
			if (error instanceof ConvexError) throw refused('INVALID_CONTACT', typeof error.data === 'string' ? error.data : 'This contact cannot be used.');
			throw error;
		}
		const revision = (customer.revision ?? 0) + 1;
		await ctx.db.patch(customer._id, { ...next, revision, updatedAt: Date.now() });
		const field = change.kind === 'email' ? 'email' : 'phone';
		await appendRecordHistory(ctx, {
			entityType: 'customer', entityId: customer._id, actor: `guest-account:${change.kind === 'email' ? target : verifiedEmail(ctx.identity)}`, kind: 'edited', reason: 'Guest account (verified contact)',
			before: { [field]: customerValues(customer)[field] ?? null }, after: { [field]: next[field] ?? null },
		});
		if (change.kind === 'email') {
			const binding = await ctx.db.query('guestAccounts').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ctx.identity.tokenIdentifier)).unique();
			if (binding) await ctx.db.patch(binding._id, changedGuestEmail(binding, target));
		}
		await ctx.db.delete(change._id);
		return { revision };
	},
});

export const cancel = authenticatedMutation({
	args: { expectedChangeId: v.id('guestContactChanges') },
	returns: v.null(),
	handler: async (ctx, args) => {
		const change = await ctx.db.query('guestContactChanges').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', ctx.identity.tokenIdentifier)).unique();
		if (change?._id === args.expectedChangeId) await ctx.db.delete(change._id);
		return null;
	},
});
