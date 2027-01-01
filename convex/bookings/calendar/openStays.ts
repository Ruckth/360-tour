import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { adminQuery, canAccessResortDesk } from '../../auth/model';
import { inGroups, readBudget, ReadBudgetExceeded, whileRoom } from '../../lib/readBudget';
import { nightsBetween } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { keepsNights } from '../../shared/stayHold';
import { assertValidIsoDate } from '../../shared/validation';
import { takenDates } from '../private/stayOverlap';
import { MAX_CALENDAR_VILLAS } from '../private/stays';

/** A month on screen with some days before it, and the longest stay the bar books after the last of them. */
const MAX_OPEN_DAYS = 150;
/** Villas read side by side. */
const VILLAS_AT_ONCE = 10;

const openVilla = v.object({
	propertyId: v.id('properties'),
	/** Nights a save would refuse, ascending. Null: too much stands there to check, so nothing may look free. */
	taken: v.union(v.null(), v.array(v.string())),
	/** Stays somebody wrote down that keep no nights: a save goes through, and whoever saves should know of them. */
	asks: v.array(v.object({ name: v.string(), from: v.string(), to: v.string() })),
});

async function villaNights(ctx: QueryCtx, property: Doc<'properties'>, from: string, to: string, stay: Doc<'bookings'> | null) {
	try {
		readBudget(ctx).assert();
		const { taken, bookings } = await takenDates(ctx, property._id, from, to, stay);
		const asks = bookings.filter(booking => booking._id !== stay?._id && booking.status === 'pending' && !keepsNights(booking));
		return { propertyId: property._id, taken, asks: asks.map(({ guestName, checkIn, checkOut }) => ({ name: guestName, from: checkIn, to: checkOut })) };
	} catch (error) {
		if (error instanceof ReadBudgetExceeded) return { propertyId: property._id, taken: null, asks: [] };
		throw error;
	}
}

/**
 * Which nights of [from, to) each villa has left, for a stay in the hand: the same rule a save goes by (`takenDates`).
 * How long the stay is, for how many and at what price is worked out on the screen, so changing them asks nothing.
 * `bookingId`: a stay that moves or gets longer; its own nights are free for it.
 */
export const openStays = adminQuery({
	right: 'bookings',
	args: { from: v.string(), to: v.string(), bookingId: v.optional(v.id('bookings')) },
	returns: v.array(openVilla),
	handler: async (ctx, { from, to, bookingId }) => {
		if (!(await canAccessResortDesk(ctx, 'bookings'))) return [];
		assertValidIsoDate(from, 'From date');
		assertValidIsoDate(to, 'To date');
		if (to <= from) refuse('refused', 'To date must be after from date');
		if (nightsBetween(from, to) > MAX_OPEN_DAYS) refuse('refused', `Show at most ${MAX_OPEN_DAYS} days at a time`);
		const budget = readBudget(ctx);
		budget.range();
		const stay = bookingId ? await ctx.db.get(bookingId) : null;
		const villas = await ctx.db.query('properties').withIndex('by_status', q => q.eq('status', 'active')).take(MAX_CALENDAR_VILLAS);
		for (const villa of villas) budget.document(villa);
		return await inGroups(villas.map(villa => () => villaNights(ctx, villa, from, to, stay)), whileRoom(ctx, VILLAS_AT_ONCE));
	},
});
