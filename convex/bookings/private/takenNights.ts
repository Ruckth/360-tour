import { blocksNewBookings } from '../../shared/overlap';
import { addDays } from '../../shared/dates';
import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readRangeWithinBudget } from '../../lib/readBudget';
import { findBlockingNight, findOverlappingBookings, scanOverlappingDateBlocks } from './stayOverlap';

type ReadCtx = Pick<QueryCtx, 'db'>;

/** What has a night, and its own [from, checkout). `night` is a blocked night with no block of its own. */
export type TakenNights = { kind: 'stay' | 'hold' | 'block' | 'night' | 'import'; from: string; checkout: string };

/**
 * The first thing already taking a night of [start, end), for a refusal that names it; never the guest. `unchecked` when
 * there are too many blocks to read. `assertStayFree` stays the rule for whether the nights can be used.
 */
export async function firstTakenNights(ctx: ReadCtx, propertyId: Id<'properties'>, start: string, end: string): Promise<TakenNights | 'unchecked' | null> {
	const stay = (await findOverlappingBookings(ctx, propertyId, start, end)).find(blocksNewBookings);
	if (stay) return { kind: 'stay', from: stay.checkIn, checkout: stay.checkOut };
	const { blocks, complete } = await scanOverlappingDateBlocks(ctx, propertyId, start, end);
	if (blocks[0]) return { kind: 'block', from: blocks[0].start, checkout: blocks[0].end };
	if (!complete) return 'unchecked';
	const night = await findBlockingNight(ctx, propertyId, start, end);
	if (!night) return null;
	const oneNight = { from: night.date, checkout: addDays(night.date, 1) };
	if (!night.bookingId) return { kind: night.icalSourceId ? 'import' : 'night', ...oneNight };
	const held = await ctx.db.get(night.bookingId);
	return { kind: 'hold', from: held?.checkIn ?? oneNight.from, checkout: held?.checkOut ?? oneNight.checkout };
}

const byStart = (a: { start: string }, b: { start: string }) => a.start.localeCompare(b.start);

/**
 * Everything taking nights of one villa in [from, end): booked stays, date blocks, nights imported from calendar feeds and
 * the rest (`otherNights`: held for a booking not paid yet, or blocked with no date block).
 */
export async function takenNights(ctx: ReadCtx, propertyId: Id<'properties'>, from: string, end: string) {
	const [bookings, { blocks }, rows] = await Promise.all([
		findOverlappingBookings(ctx, propertyId, from, end),
		scanOverlappingDateBlocks(ctx, propertyId, from, end),
		readRangeWithinBudget(ctx, ctx.db.query('availability').withIndex('by_property_date', q => q.eq('propertyId', propertyId).gte('date', from).lt('date', end))),
	]);
	const stays = bookings.filter(blocksNewBookings), booked = new Set<string>(stays.map(booking => booking._id));
	const taken = rows.filter(row => row.status !== 'available');
	const nights = (picked: typeof rows) => [...new Set(picked.map(row => row.date))].sort();
	return {
		stays: stays.map(booking => ({ start: booking.checkIn, end: booking.checkOut })).sort(byStart),
		blocks: blocks.map(block => ({ start: block.start, end: block.end })).sort(byStart),
		importedNights: nights(taken.filter(row => row.icalSourceId)),
		otherNights: nights(taken.filter(row => !row.icalSourceId && !row.dateBlockId && !(row.bookingId && booked.has(row.bookingId)))),
	};
}
