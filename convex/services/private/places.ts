import { type Infer, v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { blockMinutes, canCorrectAppointmentTime, serviceMinutes } from '../../shared/appointmentWindow';
import { bedsClosed, bedsShort, usesBed, type BedRule, type BedsShort } from '../../shared/beds';
import { MAX_TOGETHER, openRanges, startsIn, teamAt, type Choosing, type OpenRange, type Person, type Therapist } from '../../shared/places';
import { refuse } from '../../shared/refuse';
import { blocksTime, localDateTimeUtc, localDayRange, type Range } from '../../shared/schedule';
import { appointmentAddOnsMinutes } from '../../shared/serviceAddOns';
import { serviceCheckoutExpiresAt } from '../../shared/serviceRange';
import type { DayPlan } from '../../shared/serviceScheduleTypes';
import { resortLocalParts } from '../../shared/time';
import { appointmentAddOns } from './addOns';
import { bedsFor } from './beds';
import { activeStaff, assertBreakMinutes, MAX_BREAKS } from './rosterCells';
import { findServiceOption } from './serviceCatalog';
import { choosingFor, readDays } from './serviceSlots';

/**
 * Where a massage fits, for one to four people who start together, over a day or a week. Built on the read
 * and the rules the other offers use (serviceSlots readDays, shared/places, shared/beds), so an empty place
 * here is one the save accepts.
 */

type ReadCtx = QueryCtx | MutationCtx;
type StaffId = Id<'staff'>;

const MINUTE = 60_000;

/** Somebody to book, a booking to move with its own length or a shorter one, or a break by itself. `staffId`: the therapist asked for; anybody who does it otherwise. */
export const placePersonValidator = v.union(
	v.object({ breakMin: v.number(), staffId: v.optional(v.id('staff')) }),
	v.object({ serviceId: v.id('services'), durationMin: v.optional(v.number()), addOnIds: v.optional(v.array(v.id('serviceAddOns'))), staffId: v.optional(v.id('staff')) }),
	v.object({ appointmentId: v.id('appointments'), durationMin: v.optional(v.number()), staffId: v.optional(v.id('staff')) }),
);
export type PlacePerson = Infer<typeof placePersonValidator>;

/** The people as the rules see them, who can take them, and the bookings that are moved. `rest`: it is a break. */
export type PlaceAsk = { people: Person<StaffId>[]; bed: boolean[]; staff: Doc<'staff'>[]; moving: Doc<'appointments'>[]; beds: BedRule | null; choosing: Choosing; rest?: true };

/** Everybody can have a break, and it needs no bed. */
async function breakAsk(ctx: ReadCtx, minutes: number, wish?: StaffId): Promise<PlaceAsk> {
	assertBreakMinutes(minutes);
	const staff = (await activeStaff(ctx)).filter(one => !wish || one._id === wish);
	return { people: [{ occupyMs: minutes * MINUTE, can: staff.map(one => one._id) }], bed: [false], staff, moving: [], beds: null, choosing: await choosingFor(ctx), rest: true };
}

/** What is free for a break, by the rules it is saved with (`normalizePlan`): inside one shift, and one more than the day has. */
function freeForBreak(date: string, plan: DayPlan | undefined, free: readonly Range[]): Range[] {
	if (!plan || plan.breaks.length >= MAX_BREAKS) return [];
	const shifts = plan.shifts.map((shift): Range => [localDateTimeUtc(date, shift.start), localDateTimeUtc(date, shift.end)]);
	return shifts.flatMap(([start, end]) => free.map(([from, to]): Range => [Math.max(from, start), Math.min(to, end)])).filter(([from, to]) => from < to).sort((a, b) => a[0] - b[0]);
}

/** Why one of these people fits nowhere at all (`person`: which one), or what to look for. */
export async function placeAsk(ctx: ReadCtx, wanted: readonly PlacePerson[]): Promise<PlaceAsk | { person: number; problem: string }> {
	if (!wanted.length || wanted.length > MAX_TOGETHER) refuse('refused', `Choose 1 to ${MAX_TOGETHER} people`);
	if (wanted.some(one => 'breakMin' in one) && wanted.length > 1) refuse('refused', 'A break is added by itself');
	const moving: Doc<'appointments'>[] = [];
	const found: { occupyMs: number; service: Doc<'services'> | null; ids: StaffId[] }[] = [];
	for (const [person, one] of wanted.entries()) {
		if ('breakMin' in one) return await breakAsk(ctx, one.breakMin, one.staffId);
		if ('appointmentId' in one) {
			const appointment = await ctx.db.get(one.appointmentId);
			if (!appointment || !blocksTime(appointment) || !canCorrectAppointmentTime(appointment, Date.now())) return { person, problem: 'This appointment cannot be rescheduled' };
			// As its move will be refused (checkMove).
			if (appointment.rangeOffer && serviceCheckoutExpiresAt(appointment) > Date.now()) return { person, problem: 'The guest is paying online now. It can be moved once that is done.' };
			if (moving.some(row => row._id === appointment._id)) refuse('refused', 'Choose each booking once');
			moving.push(appointment);
			const service = await ctx.db.get(appointment.serviceId);
			// Whoever has it keeps it, also when they no longer do this service.
			const ids = [...new Set([...(service?.status === 'active' ? service.staffIds : []), appointment.staffId])];
			const less = service && one.durationMin !== undefined && one.durationMin < serviceMinutes(appointment) ? findServiceOption(service, one.durationMin) : null;
			found.push({ occupyMs: less ? blockMinutes(less.durationMin + appointmentAddOnsMinutes(appointment), service!.bufferMin) * MINUTE : appointment.blockedUntil - appointment.start, service, ids });
			continue;
		}
		const service = await ctx.db.get(one.serviceId);
		if (!service || service.status !== 'active') return { person, problem: 'Service unavailable' };
		const option = findServiceOption(service, one.durationMin);
		if (!option) return { person, problem: 'This duration is no longer offered. Choose another length.' };
		const { addOns, problem } = await appointmentAddOns(ctx, service, one.addOnIds ?? [], { serviceMin: option.durationMin, turnaroundMin: service.bufferMin });
		if (problem) return { person, problem };
		found.push({ occupyMs: blockMinutes(option.durationMin + appointmentAddOnsMinutes({ addOns }), service.bufferMin) * MINUTE, service, ids: service.staffIds });
	}
	const everybody = await Promise.all([...new Set(found.flatMap(one => one.ids))].map(id => ctx.db.get(id)));
	const active = everybody.filter((one): one is Doc<'staff'> => one?.status === 'active');
	const people = found.map(({ occupyMs, ids }, i) => {
		const wish = wanted[i].staffId;
		return { occupyMs, can: active.filter(one => ids.includes(one._id) && (!wish || one._id === wish)).map(one => one._id) };
	});
	const nobody = people.findIndex(person => !person.can.length);
	if (nobody >= 0) {
		const wish = wanted[nobody].staffId, name = wish && (await ctx.db.get(wish))?.name;
		const what = found[nobody].service?.name ?? 'this service';
		return { person: nobody, problem: name ? `${name} doesn't perform ${what}` : `Nobody performs ${what}` };
	}
	const bed = found.map(({ service }) => usesBed(service ?? {}));
	return {
		people, bed, moving,
		staff: active.filter(one => people.some(person => person.can.includes(one._id))),
		beds: bed.includes(true) ? await bedsFor(ctx, {}) : null,
		choosing: await choosingFor(ctx),
	};
}

export type PlaceDay = {
	date: string;
	/** Somebody who can take one of them works that day. */
	rostered: boolean;
	/** `open`: the starts they can take somebody at while all the others fit too, joined. `free` and `massages`: what shared/places chooses with. */
	therapists: Array<Omit<Therapist<StaffId>, 'free'> & { free: Range[]; open: OpenRange[] }>;
	/** Starts that need more beds than there are. In `open` too, unless Settings says never. */
	short: Array<BedsShort & { start: number }>;
};

/** Each day's open places from `since` on: every start all of them can be saved at. `guest`: with the beds as for somebody who books online. */
export async function placeDays(ctx: ReadCtx, { people, bed, staff, moving, beds, choosing, rest }: PlaceAsk, days: readonly Range[], since: number, { guest = false } = {}): Promise<PlaceDay[]> {
	const occupyMs = Math.max(...people.map(person => person.occupyMs));
	const read = await readDays(ctx, staff, days, { occupyMs, moving, around: choosing.shortestMs, everybody: beds !== null });
	return read.map(({ date, starts, therapists: all, plans, rostered, inUse, held }) => {
		const therapists = rest ? all.map((one, i) => ({ ...one, free: freeForBreak(date, plans[i], one.free) })) : all;
		const later = starts.filter(start => start >= since);
		const wanted = (start: number) => people.filter((_, i) => bed[i]).map((person): Range => [start, start + person.occupyMs]);
		const missing = new Map(!beds ? [] : later.flatMap(start => {
			const short = bedsShort(beds.have, inUse, wanted(start), held);
			return short ? [[start, short] as const] : [];
		}));
		const never = beds !== null && bedsClosed(beds, guest);
		const open = openRanges(people, therapists, never ? later.filter(start => !missing.has(start)) : later);
		// Only where a bed is all that is missing: elsewhere nobody is free either.
		const free = startsIn([...(never ? openRanges(people, therapists, [...missing.keys()]) : open).values()].flat());
		return {
			date, rostered,
			therapists: therapists.map(one => ({ ...one, free: [...one.free], open: open.get(one.id) ?? [] })),
			short: free.flatMap(start => missing.has(start) ? [{ start, ...missing.get(start)! }] : []),
		};
	});
}

/** Who takes whom at this start, as every screen marks it (`teamAt`); null when they don't all fit. */
export async function teamFor(ctx: ReadCtx, wanted: readonly PlacePerson[], start: number): Promise<StaffId[] | null> {
	const ask = await placeAsk(ctx, wanted);
	if ('problem' in ask) refuse('refused', ask.problem);
	const { people, staff, moving, choosing } = ask;
	const day = localDayRange(resortLocalParts(start).date);
	const [{ therapists }] = await readDays(ctx, staff, [day], { occupyMs: Math.max(...people.map(person => person.occupyMs)), moving, around: choosing.shortestMs });
	return teamAt(people, therapists, start, choosing)?.staffIds ?? null;
}
