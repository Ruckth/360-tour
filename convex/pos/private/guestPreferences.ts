import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { EMPTY_PREFERENCES, type StayPreferences } from '../../shared/guestProfileOptions';

/** Reads of guest-stated stay preferences (pos/guestProfileOptions.ts), shared with the privacy export. */

/** Merged-away records a fallback read looks at (newest edit wins). */
const ALIAS_LIMIT = 10;

function view(row: Doc<'guestStayPreferences'>, own: boolean): StayPreferences {
	return {
		dietary: row.dietary ?? null, pillow: row.pillow ?? null, occasion: row.occasion ?? null, messageLanguage: row.messageLanguage ?? null,
		// A row inherited from a merged record is shown, but the kept record has no revision of its own yet.
		revision: own ? row.revision : 0, updatedAt: row.updatedAt,
	};
}

export const ownPreferencesRow = (ctx: QueryCtx, customerId: Id<'customers'>) =>
	ctx.db.query('guestStayPreferences').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();

/** The record's own preferences, or the newest of a record merged into it, or none. */
export async function readPreferences(ctx: QueryCtx, customerId: Id<'customers'>): Promise<{ preferences: StayPreferences; set: boolean; by: string | null }> {
	const own = await ownPreferencesRow(ctx, customerId);
	if (own) return { preferences: view(own, true), set: true, by: own.updatedBy };
	const aliases = await ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', customerId)).take(ALIAS_LIMIT);
	let newest: Doc<'guestStayPreferences'> | null = null;
	for (const alias of aliases) {
		const row = await ownPreferencesRow(ctx, alias._id);
		if (row && (!newest || row.updatedAt > newest.updatedAt)) newest = row;
	}
	return newest ? { preferences: view(newest, false), set: true, by: newest.updatedBy } : { preferences: EMPTY_PREFERENCES, set: false, by: null };
}
