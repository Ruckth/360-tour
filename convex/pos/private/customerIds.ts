import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readOnce } from '../../lib/readBudget';
import { refuse } from '../../shared/refuse';

/**
 * One customer with every profile merged into it: more than this refuses instead of answering in part. No merge
 * goes past it, whatever the switches, so none makes a customer nobody can open; the widest read (health results,
 * about 21 index ranges a profile) stays within the 4,096 of one Convex function. Once the visit page is in use a
 * merge stops earlier (visits/private/merge).
 */
export const CUSTOMER_ID_LIMIT = 150;

/** The profile this one was merged into, at the end of every merge; itself when it wasn't. */
export async function keptProfile(ctx: Pick<QueryCtx, 'db'>, customerId: Id<'customers'>): Promise<Doc<'customers'> | null> {
	let customer = await ctx.db.get(customerId);
	for (let step = 0; customer?.mergedInto; step++) {
		if (step >= CUSTOMER_ID_LIMIT) refuse('too_many_profiles', 'This customer has too many merged profiles to open safely. Contact support.');
		customer = await ctx.db.get(customer.mergedInto);
	}
	return customer;
}

/** Whether two ids are one person's: the same profile, or profiles merged into the same one. */
export async function samePerson(ctx: QueryCtx, one: Id<'customers'>, other: Id<'customers'>) {
	if (one === other) return true;
	const [a, b] = await Promise.all([keptProfile(ctx, one), keptProfile(ctx, other)]);
	return a !== null && a._id === b?._id;
}

/** samePerson for one call that asks it of the same people again and again: each profile is followed once. */
export function samePersonReader(ctx: QueryCtx): (one: Id<'customers'>, other: Id<'customers'>) => Promise<boolean> {
	const kept = readOnce((id: Id<'customers'>) => keptProfile(ctx, id));
	return async (one, other) => {
		if (one === other) return true;
		const a = await kept(one);
		return a !== null && (a._id === other || a._id === (await kept(other))?._id);
	};
}

/**
 * The kept profile first, then every profile merged into it; empty when the profile doesn't exist.
 */
export async function customerProfiles(ctx: Pick<QueryCtx, 'db'>, customerId: Id<'customers'>): Promise<Doc<'customers'>[]> {
	const kept = await keptProfile(ctx, customerId);
	if (!kept) return [];
	const profiles = new Map([[kept._id, kept]]);
	for (const id of profiles.keys()) {
		for (const alias of await ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', id)).take(CUSTOMER_ID_LIMIT + 1)) profiles.set(alias._id, alias);
		if (profiles.size > CUSTOMER_ID_LIMIT) refuse('too_many_profiles', 'This customer has too many merged profiles to open safely. Contact support.');
	}
	return [...profiles.values()];
}

/**
 * Every id one person's records may carry: the kept profile first, then all profiles merged into it.
 * Visit records keep the id they were written with, so every read of them goes through this. An id of a
 * merged profile gives the same set as the kept one. Empty when the profile doesn't exist.
 */
export async function customerIdSet(ctx: Pick<QueryCtx, 'db'>, customerId: Id<'customers'>): Promise<Id<'customers'>[]> {
	return (await customerProfiles(ctx, customerId)).map(profile => profile._id);
}
