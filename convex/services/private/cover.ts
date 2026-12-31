import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups } from '../../lib/readBudget';
import { coverUntil, joinAway, needsCover, type Away } from '../../shared/cover';
import { APPOINTMENT_LOOKBACK } from './beds';
import { activeStaff } from './rosterCells';
import { overlappingTimeOff } from './serviceSlots';

/**
 * Bookings whose therapist is away (shared/cover): the calendar's and the roster's count, Today's list, the list to
 * give away and the save all read them here. Only time off is searched, so a day nobody is away costs one empty read per therapist.
 */

type ReadCtx = Pick<QueryCtx, 'db'>;

/** The most a count or a list reads and shows; `more` says there are others. */
export const COVER_LIMIT = 200;
const READ_LIMIT = 3000;
const STAFF_AT_ONCE = 20;

type Reading = { left: number; more: boolean };

/** One therapist's bookings inside this time off, in time order. `now`: nothing that is over by then. */
export async function bookingsWhileAway(ctx: ReadCtx, staffId: Id<'staff'>, away: readonly Away[], now: number, reading: Reading = { left: READ_LIMIT, more: false }): Promise<Doc<'appointments'>[]> {
	const found: Doc<'appointments'>[] = [], seen = new Set<string>();
	for (const off of joinAway(away)) {
		const from = Math.max(off.start, now);
		if (off.end <= from - APPOINTMENT_LOOKBACK) continue;
		for await (const visit of ctx.db.query('appointments').withIndex('by_staff_start', q => q.eq('staffId', staffId).gte('start', from - APPOINTMENT_LOOKBACK).lt('start', off.end))) {
			if (reading.left-- <= 0) { reading.more = true; return found; }
			if (seen.has(visit._id) || !needsCover(visit, [off], now)) continue;
			seen.add(visit._id);
			found.push(visit);
		}
	}
	return found;
}

export type NeedsCover = { visit: Doc<'appointments'>; until: number };

/** Everybody's bookings that need cover and take part of [from, to), in time order: these therapists', or all active ones'. */
export async function needingCover(ctx: QueryCtx, { from, to, now, staffIds }: { from: number; to: number; now: number; staffIds?: readonly Id<'staff'>[] }): Promise<{ rows: NeedsCover[]; more: boolean }> {
	const people = staffIds ?? (await activeStaff(ctx)).map(one => one._id);
	const reading: Reading = { left: READ_LIMIT, more: false };
	const found = await inGroups(people.map(staffId => async () => {
		const away: Away[] = [];
		// A booking of this time can reach a day to either side of it.
		const [first, last] = [from - APPOINTMENT_LOOKBACK, to + APPOINTMENT_LOOKBACK];
		for await (const off of overlappingTimeOff(ctx, staffId, first, last)) away.push({ start: Math.max(off.start, first), end: Math.min(off.end, last) });
		return away.length ? (await bookingsWhileAway(ctx, staffId, away, now, reading)).filter(visit => visit.start < to && visit.blockedUntil > from) : [];
	}), STAFF_AT_ONCE);
	const all = found.flat().sort((a, b) => a.start - b.start || (a._id < b._id ? -1 : 1));
	return { rows: all.slice(0, COVER_LIMIT).map(visit => ({ visit, until: coverUntil(visit) })), more: reading.more || all.length > COVER_LIMIT };
}
