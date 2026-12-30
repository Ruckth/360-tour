import { availabilityGetBlockedDatesResult, availabilityGetBlockedDatesByPropertyResult, availabilityIsAvailableResult } from '../validators';
import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { type QueryCtx, adminQuery, internalQuery, publicQuery } from '../../auth/model';
import { assertStayDates } from '../private/bookingWrites';
import { MAX_STAY_NIGHTS, nightsBetween, stayDates } from '../../shared/dates';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { findBlockingNight, findOverlappingBookings, isOurs, MAX_ROWS_PER_NIGHT, toldFor } from '../private/stayOverlap';
import { blocksNewBookings } from '../../shared/overlap';
import { assertValidIsoDate } from '../../shared/validation';
import { refuse } from '../../shared/refuse';

/** Longest date window one read may cover: today plus a year (366 dates). */
export const MAX_RANGE_DAYS = 366;

/** Most villas one multi-villa read may name. */
export const MAX_PROPERTY_IDS = 100;

/** Villa-dates one multi-villa read may cover, e.g. 100 villas × 31 nights. */
import { MAX_PROPERTY_DAYS } from '../../shared/calendar';
export { MAX_PROPERTY_DAYS } from '../../shared/calendar';

/** Validates an inclusive [startDate, endDate] window and returns how many dates it covers. */
function rangeDays(startDate: string, endDate: string): number {
	assertValidIsoDate(startDate, 'Start date');
	assertValidIsoDate(endDate, 'End date');
	if (endDate < startDate) refuse('refused', 'End date must be on or after start date');
	const days = nightsBetween(startDate, endDate) + 1;
	if (days > MAX_RANGE_DAYS) refuse('refused', `Choose at most ${MAX_RANGE_DAYS} days`);
	return days;
}

/**
 * Every availability row of a villa in [startDate, endDate]. A night can have several rows, so
 * this reads them all; a range holding far more rows than any real calendar, or a call whose
 * reads pass the shared invocation budget, is refused rather than answered from a partial read.
 */
async function* availabilityRows(
	ctx: QueryCtx,
	propertyId: Id<'properties'>,
	startDate: string,
	endDate: string,
	days: number
) {
	const budget = readBudget(ctx);
	if (!budget.range()) throw new ReadBudgetExceeded();
	let read = 0;
	for await (const row of ctx.db
		.query('availability')
		.withIndex('by_property_date', (q) =>
			q.eq('propertyId', propertyId).gte('date', startDate).lte('date', endDate)
		)) {
		if (++read > days * MAX_ROWS_PER_NIGHT) {
			refuse('refused', 'Too many availability rows in this range. Choose a shorter range.');
		}
		if (!budget.document(row)) throw new ReadBudgetExceeded();
		yield row;
	}
}

/** Unavailable dates, ascending and each listed once. */
async function blockedDates(
	ctx: QueryCtx,
	propertyId: Id<'properties'>,
	startDate: string,
	endDate: string,
	days: number
): Promise<string[]> {
	const dates: string[] = [];
	for await (const row of availabilityRows(ctx, propertyId, startDate, endDate, days)) {
		if (row.status !== 'available' && dates[dates.length - 1] !== row.date) dates.push(row.date);
	}
	return dates;
}

/** Unavailable dates of one villa in [startDate, endDate]; the booking date picker loads a month at a time. */
export const getBlockedDates = publicQuery({
  returns: availabilityGetBlockedDatesResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: {
		propertyId: v.id('properties'),
		startDate: v.string(),
		endDate: v.string()
	},
	handler: async (ctx, args) => {
		const days = rangeDays(args.startDate, args.endDate);
		return await blockedDates(ctx, args.propertyId, args.startDate, args.endDate, days);
	}
});

export const getAdminBlockedDates = adminQuery({
	right: 'bookings',
	args: {
		propertyId: v.id('properties'),
		startDate: v.string(),
		endDate: v.string(),
		excludeBookingId: v.optional(v.id('bookings'))
	},
	handler: async (ctx, args) => {
		const days = rangeDays(args.startDate, args.endDate);
		const dates = new Set<string>();
		const told = toldFor(args.excludeBookingId ? await ctx.db.get(args.excludeBookingId) : null);
		for await (const row of availabilityRows(ctx, args.propertyId, args.startDate, args.endDate, days)) {
			// The stay being edited keeps its own nights, also where another site closed them because of it.
			if (row.status !== 'available' && (!args.excludeBookingId || row.bookingId !== args.excludeBookingId) && !(isOurs(row) && told.has(row.date))) {
				dates.add(row.date);
			}
		}
		const end = new Date(`${args.endDate}T00:00:00Z`);
		end.setUTCDate(end.getUTCDate() + 1);
		const exclusiveEnd = end.toISOString().slice(0, 10);
		const bookings = await findOverlappingBookings(ctx, args.propertyId, args.startDate, exclusiveEnd);
		for (const booking of bookings) {
			if (booking._id === args.excludeBookingId || !blocksNewBookings(booking)) continue;

			const start = booking.checkIn > args.startDate ? booking.checkIn : args.startDate;
			const stop = booking.checkOut < exclusiveEnd ? booking.checkOut : exclusiveEnd;
			for (const date of stayDates(start, stop)) dates.add(date);
		}
		return [...dates].sort();
	}
});

/**
 * Unavailable dates per active villa in [startDate, endDate], keyed by villa id (villas with none
 * are left out). Pass `propertyIds` (the booking UI asks for the villas it lists over the chosen
 * stay); the villa-days limit keeps one call to a short window. Without `propertyIds` it covers
 * every active villa, which clients from before the per-month loading still call: that path is
 * served only while the whole answer fits the shared read budget and is refused otherwise.
 */
export const getBlockedDatesByProperty = publicQuery({
  returns: availabilityGetBlockedDatesByPropertyResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: {
		startDate: v.string(),
		endDate: v.string(),
		propertyIds: v.optional(v.array(v.id('properties')))
	},
	handler: async (ctx, args) => {
		const days = rangeDays(args.startDate, args.endDate);
		let propertyIds: Id<'properties'>[];
		if (args.propertyIds) {
			propertyIds = [...new Set(args.propertyIds)];
			if (propertyIds.length > MAX_PROPERTY_IDS) refuse('refused', `Ask for at most ${MAX_PROPERTY_IDS} villas`);
			if (propertyIds.length * days > MAX_PROPERTY_DAYS) {
				refuse('refused', 'Too many villa nights at once. Choose fewer villas or a shorter range.');
			}
			const budget = readBudget(ctx);
			for (let index = 0; index < propertyIds.length; index++) budget.range();
			const properties = await Promise.all(propertyIds.map((id) => ctx.db.get(id)));
			for (const property of properties) budget.document(property);
			budget.assert();
			propertyIds = propertyIds.filter((_, index) => properties[index]?.status === 'active');
		} else {
			const budget = readBudget(ctx);
			budget.range();
			const properties = await ctx.db
				.query('properties')
				.withIndex('by_status', (q) => q.eq('status', 'active'))
				.take(MAX_PROPERTY_IDS + 1);
			for (const property of properties) budget.document(property);
			budget.assert();
			// Never answer for only part of the catalog.
			if (properties.length > MAX_PROPERTY_IDS) refuse('refused', 'Too many villas; ask for specific villas.');
			propertyIds = properties.map((property) => property._id);
		}

		const map: Record<string, string[]> = {};
		for (const propertyId of propertyIds) {
			const dates = await blockedDates(ctx, propertyId, args.startDate, args.endDate, days);
			if (dates.length > 0) map[propertyId] = dates;
		}
		return map;
	}
});

/** Whether [checkIn, checkOut) is free: no blocked night and no overlapping confirmed booking. */
export const isAvailable = publicQuery({
  returns: availabilityIsAvailableResult,
  reason: "Anonymous catalogue/availability read; existing active-status checks and public projection remain.",
	args: {
		propertyId: v.id('properties'),
		checkIn: v.string(),
		checkOut: v.string()
	},
	handler: async (ctx, args) => stayIsFree(ctx, args.propertyId, args.checkIn, args.checkOut)
});

/** The one availability truth behind `isAvailable` and `freeStays`. */
async function stayIsFree(ctx: QueryCtx, propertyId: Id<'properties'>, checkIn: string, checkOut: string): Promise<boolean> {
	assertValidIsoDate(checkIn, 'Check-in date');
	assertValidIsoDate(checkOut, 'Check-out date');
	if (checkOut <= checkIn) return false;
	// Longer stays can't be booked (assertStayDates), so they are never available.
	if (nightsBetween(checkIn, checkOut) > MAX_STAY_NIGHTS) return false;
	if (await findBlockingNight(ctx, propertyId, checkIn, checkOut)) return false;

	const overlapping = await findOverlappingBookings(ctx, propertyId, checkIn, checkOut, blocksNewBookings);
	return !overlapping.some(blocksNewBookings);
}

/**
 * Which of these villas are free for the stay, in one read for the concierge. Dates are held to the
 * guest booking rule (assertStayDates); inactive villas are never free. Reads share one budget, so a
 * calendar too large to check fully is refused rather than answered in part.
 */
export const freeStays = internalQuery({
	args: { propertyIds: v.array(v.id('properties')), checkIn: v.string(), checkOut: v.string() },
	returns: v.array(v.id('properties')),
	handler: async (ctx, args) => {
		assertStayDates(args.checkIn, args.checkOut);
		if (args.propertyIds.length > MAX_PROPERTY_IDS) refuse('refused', `Ask for at most ${MAX_PROPERTY_IDS} villas`);
		const checked = await Promise.all([...new Set(args.propertyIds)].map(async propertyId => {
			const property = await ctx.db.get(propertyId);
			return property?.status === 'active' && await stayIsFree(ctx, propertyId, args.checkIn, args.checkOut) ? propertyId : null;
		}));
		return checked.filter(propertyId => propertyId !== null);
	}
});
