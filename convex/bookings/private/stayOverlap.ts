import { blocksNewBookings, staysOverlap } from '../../shared/overlap';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { nightsBetween, stayDates } from '../../shared/dates';
import { readBudget, ReadBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { refuse } from '../../shared/refuse';
import { isItsNight } from '../../shared/siteGuest';

/** Rows read from each side of an overlap scan in step before refusing to answer. */
export const OVERLAP_SCAN_LIMIT = 1000;
/** Rows its later side reads alone first: more than a villa usually has from any day on. */
const READ_ALONE = 40;

/** Availability rows one night can reasonably hold: a booking hold, a host block and one per OTA feed. */
export const MAX_ROWS_PER_NIGHT = 20;

export const STAY_TAKEN_ERROR = 'These dates are no longer available. Please choose different dates.';

export const STAY_BLOCKED_ERROR = 'Some of these dates are blocked. Please choose different dates.';

export const OVERLAP_INCOMPLETE_ERROR =
	'Too many bookings to check these dates safely. Please contact us to book them.';

export const NIGHT_ROWS_ERROR = 'Too many availability records on these dates to check them safely.';

/**
 * Everything overlapping a window is on both sides: it starts before the window ends and ends after it starts. So
 * whichever side ends first has it all, however long the other one is. The side that ends after the window's start goes
 * first, alone: usually it ends within `READ_ALONE` rows, and nothing is read twice. Past them both are read in step.
 */
async function lockstepOverlap<T extends { _id: string }>(
	startsBefore: AsyncIterator<T>,
	endsAfter: AsyncIterator<T>,
	overlaps: (row: T) => boolean,
	budget: ReadBudget,
	stopWhen?: (row: T) => boolean
): Promise<{ rows: T[]; complete: boolean }> {
	const found = new Map<string, T>();
	try {
		if (!budget.range()) return { rows: [], complete: false };
		for (let read = 0; read < READ_ALONE + OVERLAP_SCAN_LIMIT; read++) {
			if (read === READ_ALONE && !budget.range()) break;
			const steps = await Promise.all(read < READ_ALONE ? [endsAfter.next()] : [startsBefore.next(), endsAfter.next()]);
			for (const step of steps) {
				if (step.done) continue;
				if (!budget.document(step.value)) return { rows: [...found.values()], complete: false };
				if (!overlaps(step.value)) continue;
				found.set(step.value._id, step.value);
				if (stopWhen?.(step.value)) return { rows: [...found.values()], complete: true };
			}
			if (steps.some(step => step.done)) return { rows: [...found.values()], complete: true };
		}
	} finally {
		await Promise.all([startsBefore.return?.(), endsAfter.return?.()]);
	}
	return { rows: [...found.values()], complete: false };
}

/** Bookings (any status) of one villa overlapping [checkIn, checkOut). See `lockstepOverlap`. */
export async function scanOverlappingBookings(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	stopWhen?: (booking: Doc<'bookings'>) => boolean
): Promise<{ bookings: Doc<'bookings'>[]; complete: boolean }> {
	if (checkOut <= checkIn) return { bookings: [], complete: true };
	const { rows, complete } = await lockstepOverlap(
		ctx.db
			.query('bookings')
			.withIndex('by_property_checkIn', (q) => q.eq('propertyId', propertyId).lt('checkIn', checkOut))
			.order('desc')
			[Symbol.asyncIterator](),
		ctx.db
			.query('bookings')
			.withIndex('by_property_checkOut', (q) => q.eq('propertyId', propertyId).gt('checkOut', checkIn))
			[Symbol.asyncIterator](),
		(booking) => staysOverlap({ start: booking.checkIn, end: booking.checkOut }, checkIn, checkOut),
		readBudget(ctx),
		stopWhen
	);
	return { bookings: rows, complete };
}

export async function scanOverlappingDateBlocks(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	from: string,
	to: string
): Promise<{ blocks: Doc<'dateBlocks'>[]; complete: boolean }> {
	if (to <= from) return { blocks: [], complete: true };
	const { rows, complete } = await lockstepOverlap(
		ctx.db
			.query('dateBlocks')
			.withIndex('by_property_start', (q) => q.eq('propertyId', propertyId).lt('start', to))
			.order('desc')
			[Symbol.asyncIterator](),
		ctx.db
			.query('dateBlocks')
			.withIndex('by_propertyId_and_end', (q) => q.eq('propertyId', propertyId).gt('end', from))
			[Symbol.asyncIterator](),
		(block) => staysOverlap(block, from, to),
		readBudget(ctx)
	);
	return { blocks: rows, complete };
}

/** Like `scanOverlappingBookings`, but throws instead of returning a partial list. */
export async function findOverlappingBookings(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	stopWhen?: (booking: Doc<'bookings'>) => boolean
): Promise<Doc<'bookings'>[]> {
	const { bookings, complete } = await scanOverlappingBookings(ctx, propertyId, checkIn, checkOut, stopWhen);
	if (!complete) {
		throw readBudget(ctx).exhausted ? new ReadBudgetExceeded() : new Error(OVERLAP_INCOMPLETE_ERROR);
	}
	return bookings;
}

/** Throws if another confirmed/completed booking overlaps the stay. */
export async function assertNoBookingOverlap(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	excludeBookingId?: Id<'bookings'>
): Promise<void> {
	const conflicts = (booking: Doc<'bookings'>) => booking._id !== excludeBookingId && blocksNewBookings(booking);
	const overlapping = await findOverlappingBookings(ctx, propertyId, checkIn, checkOut, conflicts);
	if (overlapping.some(conflicts)) refuse('refused', STAY_TAKEN_ERROR);
}

/** An imported night that is, or may be, our own sent back; one sold there since (`again`) is not. */
export const isOurs = (row: Pick<Doc<'availability'>, 'echo'>) => row.echo === 'sure' || row.echo === 'unsure';

/**
 * Nights other sites were told about for this stay. One of them closing such a night (`isOurs`) says nothing
 * new, so it never stops the stay itself from being confirmed, paid or shortened. A cancelled stay has none.
 */
function toldFor(booking: Pick<Doc<'bookings'>, 'status' | 'checkIn' | 'checkOut'> | null): ReadonlySet<string> {
	return new Set(booking && booking.status !== 'cancelled' ? stayDates(booking.checkIn, booking.checkOut) : []);
}

/** Whether an imported night never stops this stay: it is the stay itself, sent back or listed on the site its guest booked on. */
export function itselfElsewhere(booking: Pick<Doc<'bookings'>, 'status' | 'checkIn' | 'checkOut' | 'siteStay'> | null): (row: Pick<Doc<'availability'>, 'date' | 'echo' | 'icalSourceId'>) => boolean {
	const told = toldFor(booking);
	return row => (isOurs(row) && told.has(row.date)) || isItsNight(booking?.siteStay, row);
}

/**
 * First availability row in [checkIn, checkOut) that blocks the stay. Reads every row of the
 * range (a night can have several: one per OTA feed, a host block, a booking), refusing ranges
 * with more rows than `MAX_ROWS_PER_NIGHT` per night. `ignoreBookingId` skips the booking's own hold,
 * and its nights coming back from other sites.
 */
export async function findBlockingNight(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	checkIn: string,
	checkOut: string,
	ignoreBookingId?: Id<'bookings'>
): Promise<Doc<'availability'> | null> {
	const budget = readBudget(ctx);
	const maxRows = Math.max(1, nightsBetween(checkIn, checkOut)) * MAX_ROWS_PER_NIGHT;
	if (!budget.range()) throw new ReadBudgetExceeded();
	const itself = itselfElsewhere(ignoreBookingId ? await ctx.db.get(ignoreBookingId) : null);
	let read = 0;
	for await (const row of ctx.db
		.query('availability')
		.withIndex('by_property_date', (q) =>
			q.eq('propertyId', propertyId).gte('date', checkIn).lt('date', checkOut)
		)) {
		if (++read > maxRows) refuse('refused', NIGHT_ROWS_ERROR);
		if (!budget.document(row)) throw new ReadBudgetExceeded();
		if (row.status === 'available') continue;
		if (ignoreBookingId && (row.bookingId === ignoreBookingId || itself(row))) continue;
		return row;
	}
	return null;
}

/**
 * Every night of [from, to) a stay can't have: exactly the ones `assertStayFree` refuses. The date pickers and the
 * calendar's empty places read this, so what looks free there is what a save takes. `stay`: one that keeps or moves
 * its own nights. `bookings` are the ones read on the way, of any status.
 */
export async function takenDates(
	ctx: Pick<QueryCtx, 'db'>, propertyId: Id<'properties'>, from: string, to: string, stay: Doc<'bookings'> | null = null
): Promise<{ taken: string[]; bookings: Doc<'bookings'>[] }> {
	const budget = readBudget(ctx), dates = new Set<string>(), itself = itselfElsewhere(stay), maxRows = Math.max(1, nightsBetween(from, to)) * MAX_ROWS_PER_NIGHT;
	if (!budget.range()) throw new ReadBudgetExceeded();
	let read = 0;
	for await (const row of ctx.db.query('availability').withIndex('by_property_date', (q) => q.eq('propertyId', propertyId).gte('date', from).lt('date', to))) {
		if (++read > maxRows) refuse('refused', NIGHT_ROWS_ERROR);
		if (!budget.document(row)) throw new ReadBudgetExceeded();
		// The stay keeps its own nights, also where another site closed them because of it.
		if (row.status !== 'available' && !(stay && row.bookingId === stay._id) && !itself(row)) dates.add(row.date);
	}
	const bookings = await findOverlappingBookings(ctx, propertyId, from, to);
	for (const booking of bookings) {
		if (booking._id === stay?._id || !blocksNewBookings(booking)) continue;
		for (const date of stayDates(booking.checkIn > from ? booking.checkIn : from, booking.checkOut < to ? booking.checkOut : to)) dates.add(date);
	}
	return { taken: [...dates].sort(), bookings };
}

/** Every availability row of one night, refusing more than `MAX_ROWS_PER_NIGHT`. */
export async function nightRows(
	ctx: Pick<QueryCtx, 'db'>,
	propertyId: Id<'properties'>,
	date: string
): Promise<Doc<'availability'>[]> {
	const budget = readBudget(ctx);
	if (!budget.range()) throw new ReadBudgetExceeded();
	const rows = await ctx.db
		.query('availability')
		.withIndex('by_property_date', (q) => q.eq('propertyId', propertyId).eq('date', date))
		.take(MAX_ROWS_PER_NIGHT + 1);
	if (rows.length > MAX_ROWS_PER_NIGHT) refuse('refused', NIGHT_ROWS_ERROR);
	for (const row of rows) if (!budget.document(row)) throw new ReadBudgetExceeded();
	return rows;
}