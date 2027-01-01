import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { inGroups, readOnce } from '../../lib/readBudget';
import { openOrderCharging, paymentLocked } from '../../pos/model';
import { coverUntil, joinAway, MAX_GIVEN, needsCover, type Away } from '../../shared/cover';
import { giveAway, type GiveUnit } from '../../shared/giveAway';
import { fitsAt, freeStretches, type Therapist } from '../../shared/places';
import { localDayRange, mergeRanges, type Range } from '../../shared/schedule';
import { serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import { resortLocalParts } from '../../shared/time';
import { APPOINTMENT_LOOKBACK } from './beds';
import { activeStaff } from './rosterCells';
import { choosingFor, overlappingTimeOff, readDays } from './serviceSlots';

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

/** The guest asked for the therapist they are with: nobody else without asking them first. */
export const askedForTheirs = (visit: Pick<Doc<'appointments'>, 'askedStaffId' | 'staffId'>) => visit.askedStaffId !== undefined && visit.askedStaffId === visit.staffId;

/** Being paid online now: it keeps its therapist until that is done. */
export const paysNow = (visit: Doc<'appointments'>, now: number) => serviceCheckoutExpiresAt(visit) > now;

/** Online, or on a bill that is being paid at the till now: that payment is for the therapist on the bill, so the booking stays until it is done. */
export async function beingPaid(ctx: QueryCtx | MutationCtx, visit: Doc<'appointments'>, now: number): Promise<boolean> {
	const bill = paysNow(visit, now) || await openOrderCharging(ctx, { appointmentId: visit._id });
	return bill === true || bill !== null && paymentLocked(bill);
}

/** People who start together are one unit: booked together, with the same start. */
const unitOf = (visit: Doc<'appointments'>) => visit.togetherId ? `${visit.togetherId}@${visit.start}` : visit._id;

function grouped<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
	const groups = new Map<string, T[]>();
	for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
	return groups;
}

const overlap = ([a, b]: Range, [from, to]: Range): Range[] => Math.max(a, from) < Math.min(b, to) ? [[Math.max(a, from), Math.min(b, to)]] : [];

/** Who else does this massage: nobody once it isn't sold any more. */
export const othersWhoDo = (service: Doc<'services'> | null, staffId: Id<'staff'>) => service?.status === 'active' ? service.staffIds.filter(id => id !== staffId) : [];

/** What its therapist has free once this booking is with somebody else. `without`: the day without it. */
export const freedBy = (without: readonly Therapist<Id<'staff'>>[], { staffId, start, blockedUntil }: Doc<'appointments'>): Range[] =>
	(without.find(one => one.id === staffId)?.free ?? []).flatMap(stretch => overlap(stretch, [start, blockedUntil]));

type Cover = { gives: Id<'staff'> | null; could: Id<'staff'>[]; paying: boolean };

/**
 * Who takes over each of these bookings at its own time (`gives`, null: nobody in one press), and who else is free then
 * (`could`). Left out of the one press, with whoever came along: a guest who asked for their therapist, and one whose booking is being paid now (`paying`).
 */
export async function planCover(ctx: QueryCtx, rows: readonly Doc<'appointments'>[], now: number): Promise<Map<Id<'appointments'>, Cover>> {
	const plan = new Map<Id<'appointments'>, Cover>();
	if (!rows.length) return plan;
	const visits = rows.slice(0, MAX_GIVEN), service = readOnce((id: Id<'services'>) => ctx.db.get(id));
	const does = new Map(await Promise.all(visits.map(async ({ _id, serviceId, staffId }) => [_id, othersWhoDo(await service(serviceId), staffId)] as const)));
	const paid = new Map(await Promise.all(visits.map(async visit => [visit._id, await beingPaid(ctx, visit, now)] as const)));
	const wanted = new Set([...visits.map(visit => visit.staffId), ...[...does.values()].flat()]);
	const staff = (await activeStaff(ctx)).filter(one => wanted.has(one._id)), here = new Set<string>(staff.map(one => one._id)), choosing = await choosingFor(ctx);
	const days = grouped(visits, visit => resortLocalParts(visit.start).date);
	await inGroups([...days].map(([date, those]) => async () => {
		const occupyMs = Math.max(...those.map(visit => visit.blockedUntil - visit.start));
		const [{ therapists }] = await readDays(ctx, staff, [localDayRange(date)], { occupyMs, moving: those, around: choosing.shortestMs });
		// Everybody is still where they are; a place becomes free when its booking is given away.
		const day = therapists.map((one): Therapist<Id<'staff'>> => {
			const theirs = mergeRanges(those.filter(visit => visit.staffId === one.id).map((visit): Range => [visit.start, visit.blockedUntil]));
			return theirs.length ? { ...one, free: one.free.flatMap(stretch => freeStretches(theirs.flatMap(range => overlap(range, stretch)), stretch)) } : one;
		});
		const units = [...grouped(those, unitOf)].filter(([, people]) => !people.some(visit => askedForTheirs(visit) || paid.get(visit._id))).map(([key, people]): { unit: GiveUnit<Id<'staff'>>; ids: Id<'appointments'>[] } => ({
			ids: people.map(visit => visit._id),
			unit: { key, start: people[0].start, people: people.map(visit => ({
				occupyMs: visit.blockedUntil - visit.start, can: does.get(visit._id)!.filter(id => here.has(id)), from: visit.staffId, frees: freedBy(therapists, visit),
			})) },
		}));
		const teams = giveAway(units.map(({ unit }) => unit), day, choosing);
		for (const visit of those) plan.set(visit._id, { gives: null, paying: paid.get(visit._id)!, could: day.filter(one => does.get(visit._id)!.includes(one.id) && fitsAt(one, visit.start, visit.blockedUntil - visit.start)).map(one => one.id) });
		for (const { unit, ids } of units) teams.get(unit.key)?.forEach((staffId, i) => { plan.get(ids[i])!.gives = staffId; });
	}), 5);
	return plan;
}
