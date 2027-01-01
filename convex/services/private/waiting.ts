import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { withoutErasing } from '../../pos/model';
import { addDays } from '../../shared/dates';
import { MAX_TOGETHER, startsIn } from '../../shared/places';
import { refuse } from '../../shared/refuse';
import { localDayRange } from '../../shared/schedule';
import { resortMidnight, resortTodayIso } from '../../shared/time';
import { TIMES } from '../../shared/timeWish';
import { assertValidIsoDate } from '../../shared/validation';
import { placeAsk, placeDays, type PlaceAsk } from './places';
import { findServiceOption } from './serviceCatalog';
import { guestDetails, overlappingTimeOff } from './serviceSlots';

/**
 * Guests who wait for a place: put on the list from the calendar's bar, or when their booking is cancelled because nobody
 * is free, and off it with the booking that is made for them. Every change goes with the save it is part of (together.ts),
 * so Undo takes both back. The caller checks permission first.
 */

/** The list is read whole, by every screen that shows it. */
export const WAITING_LIMIT = 200;
/** Named after a cancellation, and looked at for it, those who wait longest first. */
const FITS = 3, LOOKED_AT = 20;
/** Days of somebody's leave that is taken away. */
const FREED_DAYS = 31;
const HOUR = 3_600_000;

type Waiting = Doc<'spaWaiting'>;
type WaitingChange = NonNullable<Doc<'appointmentSaves'>['waiting']>;
export type WaitingInput = Omit<Waiting, '_id' | '_creationTime' | 'createdBy' | 'createdAt' | 'goneAt' | 'booked'>;

/** Everybody on the list for `today` or later, by the day they wished for, and on one day who waits longest first. */
export const stillWaiting = (ctx: Pick<QueryCtx, 'db'>, today: string) =>
	ctx.db.query('spaWaiting').withIndex('by_goneAt_and_date', q => q.eq('goneAt', undefined).gte('date', today)).take(WAITING_LIMIT);

/** As a booking of theirs on that day would be: who may see a phone there may see it here. */
export function asVisit(row: Waiting) {
	const [midnight, end] = localDayRange(row.date);
	return { attendeeId: row.customerId, status: 'booked' as const, start: midnight + TIMES[row.time ?? 'any'].from * HOUR, end };
}

/** Puts a guest on the list. */
export async function keepWaiting(ctx: MutationCtx, input: WaitingInput, actor: string): Promise<WaitingChange> {
	const now = Date.now(), today = resortTodayIso(now);
	const { guestName, guestPhone, guestEmail, notes } = guestDetails({ ...input, guestPhone: input.guestPhone ?? '' }, { requireContact: false });
	if (!guestName) refuse('refused', 'Say who is waiting: the list needs a name');
	if (guestName.length > 200) refuse('refused', 'The name must be at most 200 characters');
	if (!Number.isInteger(input.people) || input.people < 1 || input.people > MAX_TOGETHER) refuse('refused', `Choose 1 to ${MAX_TOGETHER} people`);
	assertValidIsoDate(input.date, 'Day');
	if (input.date < today) refuse('refused', 'This day has passed. Choose another one.');
	const service = await ctx.db.get(input.serviceId);
	if (!service || service.status !== 'active') refuse('refused', 'Service unavailable');
	if (!findServiceOption(service, input.durationMin)) refuse('refused', 'This duration is no longer offered. Choose another length.');
	const wish = input.staffId && await ctx.db.get(input.staffId);
	if (input.staffId && (!wish || wish.status !== 'active' || !service.staffIds.includes(wish._id))) refuse('refused', `${wish?.name ?? 'This therapist'} doesn't perform ${service.name}`);
	if ((await stillWaiting(ctx, today)).length >= WAITING_LIMIT) refuse('refused', `The waiting list is full (${WAITING_LIMIT}). Take somebody off it first.`);
	const waitingId = await ctx.db.insert('spaWaiting', {
		guestName, ...(guestPhone ? { guestPhone } : {}), ...(guestEmail ? { guestEmail } : {}), ...(input.guestLocale ? { guestLocale: input.guestLocale } : {}),
		...(input.customerId ? { customerId: input.customerId } : {}), ...(input.bookingId ? { bookingId: input.bookingId } : {}),
		serviceId: service._id, durationMin: input.durationMin, people: input.people, date: input.date, ...(input.time ? { time: input.time } : {}),
		...(wish ? { staffId: wish._id } : {}), ...(notes ? { notes } : {}), createdBy: actor, createdAt: now,
	});
	return { waitingId, was: 'new' };
}

/** What the guest of a booking waits for instead of it: the same massage on the same day. `people`: how many of them are cancelled with it. */
export async function waitInstead(ctx: MutationCtx, appointment: Doc<'appointments'>, people: number, time: Waiting['time'], actor: string): Promise<WaitingChange> {
	const { guestName, guestPhone, guestEmail, guestLocale, attendeeId, bookingId, serviceId, serviceDurationMin, start, blockedUntil, askedStaffId, notes } = appointment;
	const service = await ctx.db.get(serviceId), asked = askedStaffId && await ctx.db.get(askedStaffId);
	let wish = asked && asked.status === 'active' && service?.staffIds.includes(asked._id) ? asked._id : undefined;
	// Whoever they asked for is away: then any place helps them.
	if (wish) for await (const off of overlappingTimeOff(ctx, wish, start, blockedUntil)) { void off; wish = undefined; break; }
	return await keepWaiting(ctx, {
		guestName: guestName.trim() || 'Walk-in', guestPhone, guestEmail, guestLocale, customerId: attendeeId, bookingId,
		serviceId, durationMin: serviceDurationMin ?? Math.round((appointment.end - start) / 60_000), people, date: resortTodayIso(start), time, staffId: wish, notes,
	}, actor);
}

/** Takes a guest off the list, with the booking made for them (`booked`) or without. Nothing when somebody did that before. */
export async function endWaiting(ctx: MutationCtx, waitingId: Id<'spaWaiting'>, booked: boolean): Promise<WaitingChange | undefined> {
	const row = await ctx.db.get(waitingId);
	if (booked && row?.booked) refuse('refused', `${row.guestName} was booked from the waiting list already. Look at the calendar.`);
	if (!row || row.goneAt !== undefined) return undefined;
	await ctx.db.patch(waitingId, { goneAt: Date.now(), ...(booked ? { booked } : {}) });
	return { waitingId, was: 'open' };
}

/** Undo: whoever came off the list is on it again, and whoever was put on it is off. */
export async function undoWaiting(ctx: MutationCtx, { waitingId, was }: WaitingChange): Promise<void> {
	const row = await ctx.db.get(waitingId);
	// Erased meanwhile: then nobody comes back.
	if (!row) return;
	if (was === 'open') await ctx.db.patch(waitingId, { goneAt: undefined, booked: undefined });
	else if (row.booked) refuse('refused', `Can’t undo: ${row.guestName} was booked from the waiting list since.`);
	else await ctx.db.delete(waitingId);
}

/** A therapist's time that is free again. */
export type Freed = { staffId: Id<'staff'>; from: number; to: number };
type Fit = { waitingId: Id<'spaWaiting'>; guestName: string; start: number; staffId: Id<'staff'> };

/** Where one of them fits in the time that came free: the start closest to its beginning that they can come at, with a bed. */
async function fitFor(ctx: QueryCtx, row: Waiting, ask: PlaceAsk, freed: readonly Freed[], now: number): Promise<Fit | null> {
	const day = localDayRange(row.date), { from, to } = TIMES[row.time ?? 'any'], occupyMs = Math.max(...ask.people.map(person => person.occupyMs));
	const [{ therapists, short }] = await placeDays(ctx, ask, [day], now), noBed = new Set(short.map(one => one.start));
	const starts = freed.flatMap(one => startsIn(therapists.find(person => person.id === one.staffId)?.open ?? [])
		.filter(start => start < one.to && start + occupyMs > one.from && start >= day[0] + from * HOUR && start < day[0] + to * HOUR && !noBed.has(start))
		.map(start => ({ start, staffId: one.staffId, far: Math.abs(start - Math.max(one.from, day[0])) })));
	const [best] = starts.sort((a, b) => a.far - b.far || a.start - b.start);
	return best ? { waitingId: row._id, guestName: row.guestName, start: best.start, staffId: best.staffId } : null;
}

/** Who on the list fits in time that just came free, whoever waits longest first. */
export async function whoFits(ctx: QueryCtx, freed: readonly Freed[], now: number): Promise<Fit[]> {
	const days = new Set<string>();
	for (const { from, to } of freed) for (let date = resortTodayIso(Math.max(from, now)); resortMidnight(date) < to && days.size < FREED_DAYS; date = addDays(date, 1)) days.add(date);
	const rows = (await withoutErasing(ctx, (await Promise.all([...days].map(date => ctx.db.query('spaWaiting').withIndex('by_goneAt_and_date', q => q.eq('goneAt', undefined).eq('date', date)).take(LOOKED_AT)))).flat(), row => row.customerId))
		.sort((a, b) => a.createdAt - b.createdAt);
	const fits: Fit[] = [];
	for (const row of rows.slice(0, LOOKED_AT)) {
		const service = await ctx.db.get(row.serviceId), theirs = freed.filter(one => service?.staffIds.includes(one.staffId) && (!row.staffId || row.staffId === one.staffId));
		if (!theirs.length) continue;
		const ask = await placeAsk(ctx, Array.from({ length: row.people }, (_, i) => ({ serviceId: row.serviceId, durationMin: row.durationMin, ...(i ? {} : { staffId: row.staffId }) })));
		const fit = 'problem' in ask ? null : await fitFor(ctx, row, ask, theirs, now);
		if (fit && fits.push(fit) === FITS) break;
	}
	return fits;
}
