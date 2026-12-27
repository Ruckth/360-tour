import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readTripLink } from './tripAccess';

/** What shows that somebody has a booking's success page, or its My trip link. */
export type GuestCapability = { bookingId: string; accessToken: string } | { token: string };

/**
 * The stay such a page opens, and since when its holder has had it: the booking's success page from the
 * booking on, a My trip link from the day it was made. Null for every page that doesn't work.
 */
export async function stayByCapability(ctx: QueryCtx, given: GuestCapability, now = Date.now()): Promise<{ stay: Doc<'bookings'>; since: number } | null> {
	if ('token' in given) {
		const open = await readTripLink(ctx, given.token, now);
		return open?.access === 'trip' ? { stay: open.booking, since: open.issuedAt } : null;
	}
	const id: Id<'bookings'> | null = ctx.db.normalizeId('bookings', given.bookingId);
	const stay = id ? await ctx.db.get(id) : null;
	return stay?.accessToken && given.accessToken === stay.accessToken ? { stay, since: stay.createdAt } : null;
}
