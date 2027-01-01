import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { guestKnows } from '../../notifications/model';
import { assertNotOnOpenOrder, billPlaces, putBackOnBill } from '../../pos/model';
import { appointmentRevision, movedWindow, serviceMinutes } from '../../shared/appointmentWindow';
import { usesBed } from '../../shared/beds';
import { MAX_GIVEN, needsCover } from '../../shared/cover';
import { attemptKey } from '../../shared/bookingMoney';
import { sha256 } from '../../shared/displayTokens';
import { MAX_TOGETHER } from '../../shared/places';
import { refuse } from '../../shared/refuse';
import { blocksTime, type Range } from '../../shared/schedule';
import { resortTime24 } from '../../shared/time';
import { loadAppointment, serviceChange } from './administration';
import { assertAppointmentStatusPayment, assertFresh, cancelAppointmentRecord, recordAppointmentChange } from './appointmentChanges';
import { checkMove, createDeskAppointment, NOTHING_MOVED, recordMove, type CheckedMove, type DeskAppointmentCaller, type DeskAppointmentInput } from './appointmentCommands';
import { APPOINTMENT_LOOKBACK, assertBedsFree, bedsFor, bedsMissing, blocksStaffTime, boundedIntegrityRows, mostBedsUsed } from './beds';
import { askedForTheirs, beingPaid } from './cover';
import { teamFor } from './places';
import { overlappingTimeOff, SLOT_CONFLICT, staffBusyRanges } from './serviceSlots';
import { undoTimeOff } from './timeOffSaves';
import { undoWaiting } from './waiting';

/**
 * What the calendar's bar saves: one to four people who start together, booked, moved or cancelled in one mutation,
 * all or none, and taken back once right after. Each person goes through the same checked steps as one alone
 * (createDeskAppointment, checkMove); here is only what makes them one. The caller checks permission first.
 */

/** Undo is for right after. Later, somebody cancels or moves it as any other booking. */
const UNDO_MS = 10 * 60_000;

/** What the history of a booking taken back with Undo says. */
const UNDONE = 'Undone right after booking';
export const UNDO_LATE = 'Too late to undo. Move or cancel it on the calendar.';
export const UNDO_CHANGED = 'Can’t undo: this booking was changed since.';
export const UNDO_STAY_CANCELLED = 'Can’t undo: the stay was cancelled since. Book the massage again on the calendar.';
const SAME_THERAPIST = 'Choose a different therapist for each person';
const GROUP_CHANGED = 'The booking you are adding to was changed. Look at the calendar, then start again.';
const ROOM_GONE = 'Another booking can’t make room here any more. Look at the calendar, then choose a place again.';
const KEY_USED = 'This was saved already with other details. Look at the calendar, then start again.';

type SaveRow = Doc<'appointmentSaves'>['rows'][number];
type Save = { key: string; actor: string; fingerprint: string };

/** One press, and what it saved before when it is asked again because the answer was lost. Its key is refused with other details. */
export async function pressBefore<Saved extends Save>(key: string, actor: string, args: object, find: (key: string) => Promise<Saved | null>): Promise<{ save: Save; before: Saved | null }> {
	const save = { key: attemptKey(key), actor, fingerprint: await sha256(JSON.stringify(args)) }, before = await find(save.key);
	if (before && (before.actor !== actor || before.fingerprint !== save.fingerprint)) refuse('refused', KEY_USED);
	return { save, before };
}

export const savedBefore = (ctx: MutationCtx, key: string, actor: string, args: object) =>
	pressBefore(key, actor, args, key => ctx.db.query('appointmentSaves').withIndex('by_key', q => q.eq('key', key)).unique());

/** Keeps the save for a retry and for Undo, with each booking's revision as it is now: call it last. */
export async function keepSave(ctx: MutationCtx, save: Save, rows: readonly Omit<SaveRow, 'revision'>[], more: Pick<Doc<'appointmentSaves'>, 'told' | 'bedsBefore' | 'marked' | 'timeOff' | 'waiting'> = {}): Promise<Doc<'appointmentSaves'>> {
	const saved: SaveRow[] = [];
	for (const row of rows) saved.push({ ...row, revision: appointmentRevision(await loadAppointment(ctx, row.appointmentId)) });
	const id = await ctx.db.insert('appointmentSaves', { ...save, savedAt: Date.now(), rows: saved, ...more });
	return (await ctx.db.get(id))!;
}

/** What the caller hears: each booking as it is now, in the order it was asked. `offBill`: Undo could not put it back on the bill it was on. */
export async function savedAppointments(ctx: MutationCtx, save: Doc<'appointmentSaves'>) {
	return await Promise.all(save.rows.map(async ({ appointmentId, offBill = false }) => {
		const appointment = await loadAppointment(ctx, appointmentId);
		return { appointmentId, confirmationCode: appointment.confirmationCode, status: appointment.status, staffId: appointment.staffId, start: appointment.start, revision: appointmentRevision(appointment), offBill };
	}));
}

export function assertPeople(count: number) {
	if (!count || count > MAX_TOGETHER) refuse('refused', `Choose 1 to ${MAX_TOGETHER} people`);
}

/** Books them all at `start`. Whoever has no `staffId` gets the therapist every screen marks. */
export async function bookPeople(ctx: MutationCtx, start: number, people: readonly Omit<DeskAppointmentInput, 'start'>[], caller: DeskAppointmentCaller): Promise<Id<'appointments'>[]> {
	assertPeople(people.length);
	const asked = people.flatMap(person => person.staffId ?? []);
	if (new Set(asked).size < asked.length) refuse('refused', SAME_THERAPIST);
	const team = asked.length === people.length ? asked
		: await teamFor(ctx, people.map(({ serviceId, durationMin, addOnIds, staffId }) => ({ serviceId, durationMin, addOnIds, staffId })), start);
	if (!team) refuse('refused', SLOT_CONFLICT);
	const booked: Id<'appointments'>[] = [];
	for (const [i, person] of people.entries()) booked.push((await createDeskAppointment(ctx, { ...person, start, staffId: team[i] }, caller)).appointmentId);
	return booked;
}

/** Bookings somebody is added to: still there, all at this start, and of one group. */
export async function loadGroup(ctx: MutationCtx, ids: readonly Id<'appointments'>[], start: number): Promise<Doc<'appointments'>[]> {
	const group = await Promise.all([...new Set(ids)].map(id => ctx.db.get(id)));
	const there = group.filter((one): one is Doc<'appointments'> => one !== null && blocksTime(one) && one.start === start);
	if (there.length < group.length || new Set(there.flatMap(one => one.togetherId ?? [])).size > 1) refuse('refused', GROUP_CHANGED);
	return there;
}

/**
 * Gives people who came together their mark, and those they join theirs if they have none. It is not a change of
 * the booking: no revision, no history. The answer: which of `group` had none, for Undo.
 */
export async function markTogether(ctx: MutationCtx, booked: readonly Id<'appointments'>[], group: readonly Doc<'appointments'>[]): Promise<Id<'appointments'>[]> {
	if (booked.length + group.length < 2) return [];
	const togetherId = group.find(one => one.togetherId)?.togetherId ?? crypto.randomUUID();
	const marked = group.filter(one => !one.togetherId).map(one => one._id);
	for (const id of [...booked, ...marked]) await ctx.db.patch(id, { togetherId });
	return marked;
}

/** Undo of an added person: whoever got their mark from it has none again, unless somebody else shares it by now. */
async function unmark(ctx: MutationCtx, { marked = [], rows }: Doc<'appointmentSaves'>) {
	const mine = new Set<string>([...marked, ...rows.map(row => row.appointmentId)]);
	const group = (await Promise.all(marked.map(id => ctx.db.get(id)))).filter(one => one !== null);
	const togetherId = group.find(one => one.togetherId)?.togetherId;
	if (!togetherId) return;
	for (const start of new Set(group.map(one => one.start))) {
		for await (const other of ctx.db.query('appointments').withIndex('by_start', q => q.eq('start', start))) {
			if (other.togetherId === togetherId && !mine.has(other._id) && blocksTime(other)) return;
		}
	}
	for (const one of group) if (one.togetherId === togetherId) await ctx.db.patch(one._id, { togetherId: undefined });
}

type PersonOf = { appointmentId: Id<'appointments'>; expectedRevision: number };
/** `shorter`: another length of the same massage, as it was on screen with its price. */
type PersonMove = PersonOf & { staffId: Id<'staff'>; shorter?: { durationMin: number; price: number } };
/** The one other booking that goes to another therapist, so the place it leaves is free. Its time stays. */
export type RoomMove = PersonOf & { staffId: Id<'staff'> };

/** The bookings a save is about, each once and as this person saw them. */
async function loadPeople(ctx: MutationCtx, people: readonly PersonOf[]): Promise<Doc<'appointments'>[]> {
	const appointments: Doc<'appointments'>[] = [];
	for (const { appointmentId, expectedRevision } of people) {
		const appointment = await loadAppointment(ctx, appointmentId);
		assertFresh(appointment, expectedRevision);
		appointments.push(appointment);
	}
	if (new Set(appointments.map(row => row._id)).size < people.length) refuse('refused', 'Choose each booking once');
	return appointments;
}

/** When this therapist is with somebody else between these times. */
async function otherBookings(ctx: MutationCtx, staffId: Id<'staff'>, from: number, to: number, without: readonly Id<'appointments'>[]): Promise<Range[]> {
	const found: Range[] = [];
	for await (const row of boundedIntegrityRows(ctx.db.query('appointments').withIndex('by_staff_start', q => q.eq('staffId', staffId).gte('start', from - APPOINTMENT_LOOKBACK).lt('start', to)))) {
		if (row.blockedUntil > from && !without.includes(row._id) && blocksStaffTime(row, to, Date.now())) found.push([Math.max(row.start, from), Math.min(row.blockedUntil, to)]);
	}
	return found;
}

/** When this therapist is off between these times. */
async function timeOffBetween(ctx: MutationCtx, staffId: Id<'staff'>, from: number, to: number): Promise<Range[]> {
	const found: Range[] = [];
	for await (const off of overlappingTimeOff(ctx, staffId, from, to)) found.push([Math.max(off.start, from), Math.min(off.end, to)]);
	return found;
}

const asTimes = (ranges: readonly Range[]) => ranges.map(([from, to]) => ({ from, to }));

/** Where they are now, for Undo: read before they change. */
async function asBefore(ctx: MutationCtx, appointments: readonly Doc<'appointments'>[]) {
	const all = appointments.map(row => row._id), rows: Omit<SaveRow, 'revision'>[] = [];
	for (const { _id, start: from, blockedUntil, staffId } of appointments) {
		const staff = await ctx.db.get(staffId);
		// Nobody can be on a shift that was never there: Undo must not hold that against them.
		const busy = staff ? await staffBusyRanges(ctx, staff, from, blockedUntil, all) : [];
		const booked = await otherBookings(ctx, staffId, from, blockedUntil, all), off = await timeOffBetween(ctx, staffId, from, blockedUntil);
		rows.push({ appointmentId: _id, before: { start: from, staffId, busy: asTimes(busy), ...(booked.length ? { booked: asTimes(booked) } : {}), ...(off.length ? { off: asTimes(off) } : {}) } });
	}
	const beds = await bedsFor(ctx, {});
	const bedsBefore = beds?.whenFull === 'never' ? await mostBedsUsed(ctx, appointments.map((row): Range => [row.start, row.blockedUntil])) : undefined;
	return { rows, more: bedsBefore === undefined ? {} : { bedsBefore } };
}

/** A shorter length of the same massage, at its price now. By itself it is the same change as on the full page (serviceChange). */
async function shorterTerms(ctx: MutationCtx, appointment: Doc<'appointments'>, { durationMin, price }: NonNullable<PersonMove['shorter']>) {
	if (durationMin >= serviceMinutes(appointment)) refuse('refused', 'Choose a shorter length');
	if (appointment.rangeOffer) refuse('refused', 'This massage has a price range. Change its length on the full page.');
	const { end, blockedUntil, ...terms } = await serviceChange(ctx, appointment, appointment.serviceId, { durationMin });
	if (terms.rangeOffer || terms.price !== price) refuse('refused', 'The price changed. Look at it again, then save.');
	return { window: { start: appointment.start, end, blockedUntil }, terms };
}

const meet = (a: CheckedMove, b: CheckedMove) => a.staff._id === b.staff._id && a.window.start < b.window.blockedUntil && a.window.blockedUntil > b.window.start;

/**
 * One other booking goes to another therapist at its own time, for people who start at `start` with one of `team`: never
 * one whose guest asked for the therapist they have, who is paying now, or whose time has come. `moving`: who changes place in the same save.
 */
async function roomMove(ctx: MutationCtx, room: RoomMove, start: number, team: readonly Id<'staff'>[], moving: readonly Id<'appointments'>[]): Promise<CheckedMove> {
	const [appointment] = await loadPeople(ctx, [room]), now = Date.now();
	if (moving.includes(appointment._id)) refuse('refused', 'Choose each booking once');
	if ((appointment.status !== 'booked' && appointment.status !== 'arrived') || appointment.start <= now) refuse('refused', ROOM_GONE);
	if (askedForTheirs(appointment)) refuse('refused', `${appointment.guestName.trim() || 'This guest'} asked for their therapist, so that booking stays. Choose another time.`);
	if (await beingPaid(ctx, appointment, now)) refuse('refused', ROOM_GONE);
	if (room.staffId === appointment.staffId || !team.includes(appointment.staffId) || appointment.blockedUntil <= start) refuse('refused', ROOM_GONE);
	return await checkMove(ctx, appointment, { start: appointment.start, staffId: room.staffId, moving: [...moving, appointment._id] });
}

/** Another booking is moved only where it is in the way of one of these. */
function assertInTheWay(was: Doc<'appointments'>, now: readonly { staffId: Id<'staff'>; start: number; blockedUntil: number }[]) {
	if (!now.some(one => one.staffId === was.staffId && one.start < was.blockedUntil && one.blockedUntil > was.start)) refuse('refused', ROOM_GONE);
}

/**
 * Books them as `bookPeople` does, after one other booking made room. `rows` is what Undo needs of that one. Its guest
 * hears of it as of any other change of therapist.
 */
export async function bookWithRoom(ctx: MutationCtx, start: number, people: readonly Omit<DeskAppointmentInput, 'start'>[], caller: DeskAppointmentCaller, room: RoomMove) {
	const move = await roomMove(ctx, room, start, people.flatMap(person => person.staffId ?? []), []), { rows, more } = await asBefore(ctx, [move.appointment]);
	await recordMove(ctx, move, caller.actor, true);
	const booked = await bookPeople(ctx, start, people, caller);
	assertInTheWay(move.appointment, await Promise.all(booked.map(id => loadAppointment(ctx, id))));
	return { booked, rows: rows.map(row => ({ ...row, told: true })), more };
}

const bedWindows = (moves: readonly Pick<CheckedMove, 'service' | 'window'>[]) => moves
	.filter(({ service, window }) => usesBed(service) && window.blockedUntil > Date.now()).map(({ window }): Range => [window.start, window.blockedUntil]);

/**
 * Moves people who start together to one other start, or to other therapists, and with them the one booking that makes
 * room (`room`). The answer is what `keepSave` keeps for Undo.
 */
export async function movePeople(ctx: MutationCtx, start: number, people: readonly PersonMove[], { actor, told, room }: { actor: string; told: boolean; room?: RoomMove }) {
	assertPeople(people.length);
	const appointments = await loadPeople(ctx, people);
	if (!appointments.every(blocksTime)) refuse('refused', 'This appointment cannot be rescheduled');
	const moving = [...appointments.map(row => row._id), ...(room ? [room.appointmentId] : [])];
	if (new Set(people.map(person => person.staffId)).size < people.length) refuse('refused', SAME_THERAPIST);
	if (appointments.some(row => row.start !== appointments[0].start)) refuse('refused', 'Only people who start together move together');
	if (appointments.every((row, i) => row.start === start && row.staffId === people[i].staffId && !people[i].shorter)) refuse('refused', NOTHING_MOVED);
	const moves: CheckedMove[] = [];
	for (const [i, appointment] of appointments.entries()) {
		const { staffId, shorter } = people[i], less = shorter && await shorterTerms(ctx, appointment, shorter);
		moves.push({ ...await checkMove(ctx, less ? { ...appointment, ...less.window } : appointment, { start, staffId, moving }), appointment, terms: less?.terms });
	}
	if (moves.some(move => move.window.end <= Date.now())) refuse('refused', 'This time is already over. Choose a later time.');
	const gives = room && await roomMove(ctx, room, start, people.map(person => person.staffId), appointments.map(row => row._id));
	// Each was checked as if the others were gone.
	if (gives && moves.some(move => meet(move, gives))) refuse('refused', SLOT_CONFLICT);
	if (gives) assertInTheWay(gives.appointment, moves.map(({ staff, window }) => ({ staffId: staff._id, ...window })));
	await assertBedsFree(ctx, { beds: await bedsFor(ctx, {}), wanted: bedWindows(moves), moving: appointments });
	const kept = await asBefore(ctx, [...appointments, ...(gives ? [gives.appointment] : [])]);
	const rows = kept.rows.map((row, i) => i >= people.length ? { ...row, told: true } : moves[i].terms ? { ...row, before: { ...row.before!, terms: termsOf(appointments[i]) } } : row);
	// Whoever keeps both their time and their therapist has nothing to record.
	for (const move of moves) if (move.terms || move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, actor, told);
	if (gives) await recordMove(ctx, gives, actor, true);
	return { rows, more: { ...kept.more, told } };
}

const termsOf = ({ end, blockedUntil, price, serviceDurationMin, serviceNameSnapshot }: Doc<'appointments'>) => ({ end, blockedUntil, price, serviceDurationMin, serviceNameSnapshot });

/**
 * Gives bookings whose therapist is away to others, each at its own time. Refused as one when somebody took one of these
 * places meanwhile, when one needs nobody any more or is being paid now, or when its guest asked for the therapist they have.
 */
export async function givePeople(ctx: MutationCtx, people: readonly PersonMove[], actor: string) {
	if (!people.length || people.length > MAX_GIVEN) refuse('refused', `Give away 1 to ${MAX_GIVEN} bookings at a time`);
	const appointments = await loadPeople(ctx, people), moving = appointments.map(row => row._id), moves: CheckedMove[] = [];
	for (const [i, appointment] of appointments.entries()) {
		const who = appointment.guestName.trim() || 'This booking', { start, blockedUntil, staffId } = appointment;
		const away: Doc<'staffTimeOff'>[] = [];
		for await (const off of overlappingTimeOff(ctx, staffId, start, blockedUntil)) away.push(off);
		if (people[i].staffId === staffId || !needsCover(appointment, away, Date.now())) refuse('refused', `${who} doesn’t need somebody else any more. Look at the list again.`);
		if (askedForTheirs(appointment)) refuse('refused', `${who} asked for their therapist. Ask them first, then move that booking by itself.`);
		if (await beingPaid(ctx, appointment, Date.now())) refuse('refused', `${who} is being paid now. Try again once that is done.`);
		moves.push(await checkMove(ctx, appointment, { start, staffId: people[i].staffId, moving }));
	}
	// Each was checked as if the others were gone, so here nobody gets two of them at once.
	if (moves.some((one, i) => moves.some((other, j) => j < i && meet(one, other)))) refuse('refused', SLOT_CONFLICT);
	const kept = await asBefore(ctx, appointments);
	for (const move of moves) await recordMove(ctx, move, actor, true);
	return { rows: kept.rows, more: { ...kept.more, told: true } };
}

/** Cancels them, each with its payments as they are. The answer is what `keepSave` keeps for Undo. */
export async function cancelPeople(ctx: MutationCtx, people: readonly PersonOf[], { actor, reason, told }: { actor: string; reason?: string; told: boolean }) {
	const appointments = await loadPeople(ctx, people), kept = await asBefore(ctx, appointments);
	const bills = await billPlaces(ctx, appointments.map(row => row._id));
	const rows: Omit<SaveRow, 'revision'>[] = [];
	for (const [i, appointment] of appointments.entries()) {
		const { status } = appointment, guestKnew = !told && await guestKnows(ctx, appointment);
		if (status !== 'booked' && status !== 'arrived') refuse('refused', `${appointment.guestName.trim() || 'This booking'} can’t be cancelled any more. Look at the calendar.`);
		await cancelAppointmentRecord(ctx, appointment, { actor, reason, tellGuest: told });
		rows.push({ ...kept.rows[i], cancelled: status, guestKnew, bill: bills.get(appointment._id) });
	}
	return { rows, more: { ...kept.more, told } };
}

/** A cancelled stay takes no new massage, so Undo brings none back to one that was cancelled `since`. */
export async function assertStayStillTakes(ctx: MutationCtx, { bookingId }: Pick<Doc<'appointments'>, 'bookingId'>, since: number): Promise<void> {
	const stay = bookingId && await ctx.db.get(bookingId);
	if (stay && stay.status === 'cancelled' && (stay.cancelledAt ?? Infinity) >= since) refuse('refused', UNDO_STAY_CANCELLED);
}

/** Whether `now` holds a moment that `then` did not. */
const newlyBusy = (now: readonly Range[], then: readonly { from: number; to: number }[]) => now.some(([start, end]) => {
	let from = start;
	for (const known of [...then].sort((a, b) => a.from - b.from)) if (known.from <= from && known.to > from) from = known.to;
	return from < end;
});

/**
 * Takes a save back, once: what was booked is cancelled, what was moved or cancelled is again where and as it was.
 * Refused when one of them was changed since, or when something newer is in its old place. Asked again, it answers
 * the same. A cancelled visit was taken off its unpaid bill and goes back on it; if it can't, the save says so (`offBill`).
 */
export async function undoSave(ctx: MutationCtx, save: Doc<'appointmentSaves'>): Promise<Doc<'appointmentSaves'>> {
	if (save.undoneAt !== undefined) return save;
	if (Date.now() - save.savedAt > UNDO_MS) refuse('refused', UNDO_LATE);
	if (save.timeOff) await undoTimeOff(ctx, save.timeOff, save.actor);
	const appointments: Doc<'appointments'>[] = [];
	for (const row of save.rows) {
		const appointment = await ctx.db.get(row.appointmentId);
		if (!appointment || appointmentRevision(appointment) !== row.revision) refuse('refused', UNDO_CHANGED);
		if (row.cancelled) await assertStayStillTakes(ctx, appointment, save.savedAt);
		appointments.push(appointment);
	}
	const moving = appointments.map(row => row._id), booked = appointments.filter((_, i) => !save.rows[i].before);
	const back: (CheckedMove & { at: number })[] = [], rows = [...save.rows];
	for (const [at, { before }] of save.rows.entries()) {
		if (!before) continue;
		const appointment = appointments[at], { start, terms } = before;
		// As for the shorter length itself: an open bill charges what the booking costs now.
		if (terms) await assertNotOnOpenOrder(ctx, { appointmentId: appointment._id }, 'This appointment');
		const window = terms ? { start, end: terms.end, blockedUntil: terms.blockedUntil } : movedWindow(appointment, start);
		const [staff, service] = await Promise.all([ctx.db.get(before.staffId), ctx.db.get(appointment.serviceId)]);
		if (!staff || !service || staff.status !== 'active' || newlyBusy(await staffBusyRanges(ctx, staff, window.start, window.blockedUntil, moving), before.busy)
			// Time off that was there then must not hide a booking that came after it was taken away.
			|| newlyBusy(await otherBookings(ctx, staff._id, window.start, window.blockedUntil, moving), before.booked ?? [])
			// Nor may a time outside their shift, which was no free time then either, hide time off that was added since.
			|| newlyBusy(await timeOffBetween(ctx, staff._id, window.start, window.blockedUntil), before.off ?? [])) {
			refuse('refused', `Can’t undo: ${staff?.name ?? 'the therapist'} isn’t free at ${resortTime24(before.start)} any more.`);
		}
		back.push({ at, appointment, staff, service, window, reason: 'Undo', warnings: [], ...(terms && { terms: { price: terms.price, serviceDurationMin: terms.serviceDurationMin, serviceNameSnapshot: terms.serviceNameSnapshot } }) });
	}
	// What was booked goes first: what made room for it comes back to that place.
	for (const appointment of booked) await cancelAppointmentRecord(ctx, appointment, { actor: save.actor, reason: UNDONE, undone: true });
	if (booked.length) await unmark(ctx, save);
	if (back.length) {
		const short = await bedsMissing(ctx, { beds: await bedsFor(ctx, {}), wanted: bedWindows(back), moving: appointments });
		if (short && short.needed > (save.bedsBefore ?? 0)) refuse('refused', `Can’t undo: the beds are full at ${resortTime24(short.from)} now.`);
		for (const { at, ...move } of back) {
			const { cancelled, guestKnew, bill, told = save.told } = rows[at];
			if (cancelled) {
				assertAppointmentStatusPayment(move.appointment, cancelled);
				await recordAppointmentChange(ctx, move.appointment, { status: cancelled, cancelledAt: undefined, cancelledBy: undefined, cancellationReason: undefined }, { actor: save.actor, kind: 'status', reason: 'Undo', tellGuest: told, guestKnew });
				if (bill && !await putBackOnBill(ctx, { appointmentId: move.appointment._id, together: moving, place: bill, actor: save.actor })) rows[at] = { ...rows[at], offBill: true };
			} else if (move.terms || move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, save.actor, told);
		}
	}
	if (save.waiting) await undoWaiting(ctx, save.waiting);
	const undone = { undoneAt: Date.now(), rows };
	await ctx.db.patch(save._id, undone);
	return { ...save, ...undone };
}

export async function loadSave(ctx: MutationCtx, key: string, actor: string): Promise<Doc<'appointmentSaves'>> {
	const save = await ctx.db.query('appointmentSaves').withIndex('by_key', q => q.eq('key', attemptKey(key))).unique();
	if (!save || save.actor !== actor) refuse('refused', UNDO_LATE);
	return save;
}
