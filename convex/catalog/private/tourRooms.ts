import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';

/** A tour has at most 50 rooms: adding and duplicating rooms refuse beyond it. */
export const MAX_TOUR_ROOMS = 50;

export async function propertyRooms(ctx: QueryCtx, propertyId: Id<'properties'>) {
	return await ctx.db.query('tourScenes').withIndex('by_property', (q) => q.eq('propertyId', propertyId)).take(MAX_TOUR_ROOMS);
}

export function sortTourRooms(rooms: Doc<'tourScenes'>[], slugs: string[]) {
	const rank = new Map<string, number>();
	for (const slug of slugs) if (!rank.has(slug)) rank.set(slug, rank.size);
	const position = (slug: string) => rank.get(slug) ?? rank.size;
	// The index reads in creation order, and the stable sort preserves ties.
	return rooms.sort((a, b) => position(a.slug) - position(b.slug));
}
