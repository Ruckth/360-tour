import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readOnce } from '../../lib/readBudget';
import { appointmentRevision, blockMinutes, serviceMinutes } from '../../shared/appointmentWindow';
import { bedsClosed, bedsShort } from '../../shared/beds';
import { addDays } from '../../shared/dates';
import { oneMove, type Movable } from '../../shared/giveAway';
import { START_STEP_MS, type OpenRange } from '../../shared/places';
import { localDayRange, type Range } from '../../shared/schedule';
import { appointmentAddOnsMinutes } from '../../shared/serviceAddOns';
import { serviceOptions } from '../../shared/serviceOptions';
import { appointmentTermsLock } from '../../shared/serviceRange';
import { resortMidnight } from '../../shared/time';
import { appointmentsAround } from './beds';
import { askedForTheirs, paysNow } from './cover';
import { placeDays, type PlaceAsk, type PlaceDay, type PlacePerson } from './places';
import { activeStaff } from './rosterCells';
import { findServiceOption } from './serviceCatalog';
import { readDays } from './serviceSlots';

/*
 * What can be done when a massage fits nowhere at the time that was wanted, or nowhere that day: read only when
 * somebody is there already, by the rules the save checks with.
 */

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** How far ahead a next day is looked for: two reads of a week. */
const WEEKS = 2;
/** Bookings of one day that are tried. */
const MOST = 400;

type StaffId = Id<'staff'>;
/** `from`, `to`: the hours of the day the guest can come. */
export type Wish = { date: string; from: number; to: number };

const inside = ({ date, from, to }: Wish, start: number) => {
	const midnight = resortMidnight(date);
	return start >= midnight + from * HOUR && (to >= 24 || start < midnight + to * HOUR);
};

export type Room = { start: number; staffIds: StaffId[]; appointmentId: Id<'appointments'>; revision: number; guestName: string; at: number; from: StaffId; to: StaffId };

/** One other booking that can go to another free therapist at its own time, so these people have a place: at `near` itself, or with `anyTime` the closest to it that day. */
export async function roomFor(ctx: QueryCtx, ask: PlaceAsk, wish: Wish, { near, anyTime }: { near?: number; anyTime: boolean }, now: number): Promise<Room | null> {
	const [from, to] = localDayRange(wish.date), moving = new Set(ask.moving.map(row => row._id)), usable = new Set(ask.staff.map(one => one._id));
	const service = readOnce((id: Id<'services'>) => ctx.db.get(id));
	const others: { row: Doc<'appointments'>; can: StaffId[] }[] = [];
	for (const row of await appointmentsAround(ctx, from, to)) {
		// Who has come, asked for their therapist or is paying online now stays.
		if (row.start < from || row.start <= now || (row.status !== 'booked' && row.status !== 'arrived') || moving.has(row._id) || !usable.has(row.staffId) || askedForTheirs(row) || paysNow(row, now)) continue;
		const does = await service(row.serviceId), can = does?.status === 'active' ? does.staffIds.filter(id => id !== row.staffId) : [];
		if (can.length) others.push({ row, can });
	}
	if (!others.length || others.length > MOST) return null;
	const wanted = new Set([...usable, ...others.flatMap(({ can }) => can)]), staff = (await activeStaff(ctx)).filter(one => wanted.has(one._id));
	const occupyMs = Math.max(...ask.people.map(person => person.occupyMs), ...others.map(({ row }) => row.blockedUntil - row.start));
	const day = async (away: readonly Doc<'appointments'>[], everybody = false) => (await readDays(ctx, staff, [[from, to]], { occupyMs, moving: away, around: ask.choosing.shortestMs, everybody }))[0];
	const [as, without] = [await day(ask.moving, ask.beds !== null), await day([...ask.moving, ...others.map(({ row }) => row)])];
	const starts = as.starts.filter(start => start >= now && inside(wish, start) && (anyTime || start === near) && !(ask.beds && bedsClosed(ask.beds, false)
		&& bedsShort(ask.beds.have, as.inUse, ask.people.filter((_, i) => ask.bed[i]).map((person): Range => [start, start + person.occupyMs]), as.held)));
	if (near !== undefined) starts.sort((a, b) => Math.abs(a - near) - Math.abs(b - near) || a - b);
	const found = oneMove(ask.people, as.therapists, others.map(({ row, can }): Movable<StaffId> => ({
		key: row._id, start: row.start, occupyMs: row.blockedUntil - row.start, can, from: row.staffId,
		frees: (without.therapists.find(one => one.id === row.staffId)?.free ?? []).flatMap(([a, b]): Range[] => Math.max(a, row.start) < Math.min(b, row.blockedUntil) ? [[Math.max(a, row.start), Math.min(b, row.blockedUntil)]] : []),
	})), starts, ask.choosing);
	const row = found && others.find(one => one.row._id === found.key)!.row;
	return found && row && { start: found.start, staffIds: found.staffIds, appointmentId: row._id, revision: appointmentRevision(row), guestName: row.guestName, at: row.start, from: row.staffId, to: found.to };
}

/** How many of them fit that day, one after the other: what the calendar counts (placesLeft). */
function left(day: PlaceDay, wish: Wish, people: PlaceAsk['people']): number {
	const size = Math.max(...people.map(person => person.occupyMs));
	let count = 0, free = -Infinity;
	const starts = ({ first, last }: OpenRange) => Array.from({ length: (last - first) / START_STEP_MS + 1 }, (_, i) => first + i * START_STEP_MS).filter(start => inside(wish, start));
	if (people.length === 1) {
		for (const { open } of day.therapists) for (const range of open) {
			const those = starts(range);
			if (those.length) count += Math.floor((those[those.length - 1] - those[0]) / size) + 1;
		}
		return count;
	}
	for (const start of [...new Set(day.therapists.flatMap(({ open }) => open.flatMap(starts)))].sort((a, b) => a - b)) if (start >= free) { count++; free = start + size; }
	return count;
}

/** The longest shorter length of the same massage that has a place that day, with its price. For several people only when they all have the same. */
export async function shorterFor(ctx: QueryCtx, ask: PlaceAsk, wanted: readonly PlacePerson[], wish: Wish, now: number): Promise<{ durationMin: number; price: number; currency: string; left: number } | null> {
	const [first] = wanted, [moving] = ask.moving;
	if ('breakMin' in first) return null;
	if ('appointmentId' in first && (wanted.length > 1 || appointmentTermsLock(moving, now) || moving.rangeOffer)) return null;
	const like = (one: PlacePerson) => 'serviceId' in one ? `${one.serviceId} ${one.durationMin ?? ''} ${[...one.addOnIds ?? []].sort().join()}` : '';
	if (wanted.some(one => like(one) !== like(first))) return null;
	const service = await ctx.db.get('appointmentId' in first ? moving.serviceId : first.serviceId);
	if (service?.status !== 'active') return null;
	const options = serviceOptions(service), minutes = 'appointmentId' in first ? serviceMinutes(moving) : findServiceOption(service, first.durationMin)!.durationMin;
	// What they have beside the massage and its turnaround stays as long.
	const more = 'appointmentId' in first ? appointmentAddOnsMinutes(moving) : ask.people[0].occupyMs / MINUTE - blockMinutes(minutes, service.bufferMin);
	for (const option of options.filter(one => one.durationMin < minutes && !one.rangedPrice).sort((a, b) => b.durationMin - a.durationMin)) {
		const people = ask.people.map(person => ({ ...person, occupyMs: blockMinutes(option.durationMin + more, service.bufferMin) * MINUTE }));
		const [day] = await placeDays(ctx, { ...ask, people }, [localDayRange(wish.date)], now), fits = left(day, wish, people);
		if (fits) return { durationMin: option.durationMin, price: option.price, currency: service.currency, left: fits };
	}
	return null;
}

/** The next day with a place, at the time of day that was wanted. */
export async function nextDayFor(ctx: QueryCtx, ask: PlaceAsk, wish: Wish, now: number): Promise<{ date: string; left: number } | null> {
	for (let week = 0; week < WEEKS; week++) {
		const dates = Array.from({ length: 7 }, (_, i) => addDays(wish.date, 1 + week * 7 + i));
		for (const day of await placeDays(ctx, ask, dates.map(date => localDayRange(date)), now)) {
			const fits = left(day, { ...wish, date: day.date }, ask.people);
			if (fits) return { date: day.date, left: fits };
		}
	}
	return null;
}
