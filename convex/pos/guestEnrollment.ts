import { ConvexError, v, type Infer } from 'convex/values';
import type { UserIdentity } from 'convex/server';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { authenticatedMutation, authenticatedQuery } from '../auth/model';
import { appendRecordHistory } from '../settings/model';
import { ENROLLMENT_WORDING_VERSION } from '../shared/guestProfileOptions';
import { EMAIL_MAX, NAME_MAX } from './private/customerModel';
import { markCustomerValueStale } from './private/customerValueQueue';
import { resolveGuest } from './private/guestIdentity';

/**
 * First-time guest account enrollment (self-service). A signed-in guest whose verified email matches
 * no customer record at all may, after explicitly agreeing, have the resort create one record from
 * that verified email and the name they enter; the sign-in is bound to it in the same transaction.
 *
 * Never a bypass of the claim rules (pos/private/guestIdentity.ts): enrollment is refused when the
 * email is unverified, when this sign-in already has a binding (contact changed, archived: those
 * recover through claim or the resort), when any active record has the email (claim it, or it is
 * shared/claimed elsewhere), and when an archived or merged record has it (the resort restores or
 * links it). Only `no_match` with no record of any state enrolls.
 */

const ineligibleReason = v.union(
	v.literal('email_unverified'),
	/** An active record has this email: claim it, or it is shared or held by another sign-in. */
	v.literal('has_record'),
	/** An archived or merged record has this email: the resort restores or links it. */
	v.literal('previous_record'),
	/** This sign-in already has a binding that no longer matches: recover it from the account page. */
	v.literal('already_bound'),
);
export type IneligibleReason = Infer<typeof ineligibleReason>;

const eligibilityResult = v.union(
	v.object({ status: v.literal('linked') }),
	v.object({ status: v.literal('eligible'), email: v.string(), suggestedName: v.string(), wording: v.string() }),
	v.object({ status: v.literal('ineligible'), reason: ineligibleReason }),
);
type Eligibility = Infer<typeof eligibilityResult>;

function suggestedName(identity: UserIdentity) {
	const name = (identity.name ?? [identity.givenName, identity.familyName].filter(Boolean).join(' ')).trim().replace(/\s+/g, ' ');
	return name.slice(0, NAME_MAX);
}

async function eligibility(ctx: QueryCtx, identity: UserIdentity): Promise<Eligibility> {
	const resolved = await resolveGuest(ctx, identity);
	if (resolved.status === 'linked') return { status: 'linked' };
	if (resolved.reason === 'email_unverified' || !resolved.email) return { status: 'ineligible', reason: 'email_unverified' };
	if (resolved.binding) return { status: 'ineligible', reason: 'already_bound' };
	if (resolved.reason !== 'no_match') return { status: 'ineligible', reason: 'has_record' };
	const email = resolved.email;
	// Any state: archived and merged records keep their email; one existing means this person is known.
	const previous = await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', email)).first();
	if (previous) return { status: 'ineligible', reason: 'previous_record' };
	if (email.length > EMAIL_MAX) return { status: 'ineligible', reason: 'has_record' };
	return { status: 'eligible', email, suggestedName: suggestedName(identity), wording: ENROLLMENT_WORDING_VERSION };
}

/** Whether this sign-in may create its guest record now, and why not. */
export const status = authenticatedQuery({
	args: {},
	returns: eligibilityResult,
	handler: async ctx => eligibility(ctx, ctx.identity),
});

const enrollResult = v.union(
	v.object({ status: v.literal('linked'), created: v.boolean() }),
	v.object({ status: v.literal('ineligible'), reason: ineligibleReason }),
);

async function createGuestRecord(ctx: MutationCtx, identity: UserIdentity, email: string, name: string, agreement: string) {
	const now = Date.now();
	const actor = `guest-account:${email}`;
	const customerId = await ctx.db.insert('customers', { name, email, emailNormalized: email, revision: 0, createdBy: actor, createdAt: now, updatedAt: now });
	await ctx.db.insert('guestAccounts', { tokenIdentifier: identity.tokenIdentifier, subject: identity.subject, customerId, emailNormalized: email, stayIdentityName: name, linkedAt: now });
	// The agreement version is the evidence of the guest's consent to create the record.
	await appendRecordHistory(ctx, {
		entityType: 'customer', entityId: customerId, actor, kind: 'created', reason: 'Guest account sign-up',
		after: { name, email, source: 'guest_account', agreement },
	});
	await markCustomerValueStale(ctx, [customerId]);
	return customerId;
}

/**
 * Creates the guest's record and binds this sign-in, after the guest ticked the agreement. Idempotent:
 * a repeat (double submit, retry) returns `linked` without creating another record.
 */
export const enroll = authenticatedMutation({
	args: { name: v.string(), agreement: v.string() },
	returns: enrollResult,
	handler: async (ctx, args) => {
		const state = await eligibility(ctx, ctx.identity);
		if (state.status === 'linked') return { status: 'linked' as const, created: false };
		if (state.status === 'ineligible') return state;
		if (args.agreement !== ENROLLMENT_WORDING_VERSION) throw new ConvexError({ code: 'WORDING_CHANGED', message: 'The wording changed. Read it again and agree.' });
		const name = args.name.trim().replace(/\s+/g, ' ');
		if (!name || name.length > NAME_MAX) throw new ConvexError({ code: 'INVALID_NAME', message: `Enter your name (at most ${NAME_MAX} characters).` });
		await createGuestRecord(ctx, ctx.identity, state.email, name, args.agreement);
		const linked = await resolveGuest(ctx, ctx.identity);
		if (linked.status !== 'linked') throw new ConvexError({ code: 'ENROLL_FAILED', message: 'We could not set up your account. Try again.' });
		return { status: 'linked' as const, created: true };
	},
});
