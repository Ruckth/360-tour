import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { guestKnows } from '../../notifications/model';
import { billPlaces, putBackOnBill } from '../../pos/model';
import { appointmentRevision, movedWindow } from '../../shared/appointmentWindow';
import { usesBed } from '../../shared/beds';
import { MAX_GIVEN, needsCover } from '../../shared/cover';
import { attemptKey } from '../../shared/bookingMoney';
import { sha256 } from '../../shared/displayTokens';
import { MAX_TOGETHER } from '../../shared/places';
import { refuse } from '../../shared/refuse';
import { blocksTime, type Range } from '../../shared/schedule';
import { resortTime24 } from '../../shared/time';
import { loadAppointment } from './administration';
import { assertAppointmentStatusPayment, assertFresh, cancelAppointmentRecord, recordAppointmentChange } from './appointmentChanges';
import { checkMove, createDeskAppointment, NOTHING_MOVED, recordMove, type CheckedMove, type DeskAppointmentCaller, type DeskAppointmentInput } from './appointmentCommands';
import { APPOINTMENT_LOOKBACK, assertBedsFree, bedsFor, bedsMissing, blocksStaffTime, boundedIntegrityRows, mostBedsUsed } from './beds';
import { askedForTheirs } from './cover';
import { teamFor } from './places';
import { overlappingTimeOff, SLOT_CONFLICT, staffBusyRanges } from './serviceSlots';
import { undoTimeOff } from './timeOffSaves';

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
const SAME_THERAPIST = 'Choose a different therapist for each person';
const GROUP_CHANGED = 'The booking you are adding to was changed. Look at the calendar, then start again.';
const KEY_USED = 'This was saved already with other details. Look at the calendar, then start again.';

type SaveRow = Doc<'appointmentSaves'>['rows'][number];
type Save = { key: string; actor: string; fingerprint: string };

/** The first answer to this save, when it is asked again because the answer was lost. */
export async function savedBefore(ctx: MutationCtx, key: string, actor: string, args: object): Promise<{ save: Save; before: Doc<'appointmentSaves'> | null }> {
	const save = { key: attemptKey(key), actor, fingerprint: await sha256(JSON.stringify(args)) };
	const before = await ctx.db.query('appointmentSaves').withIndex('by_key', q => q.eq('key', save.key)).unique();
	if (before && (before.actor !== actor || before.fingerprint !== save.fingerprint)) refuse('refused', KEY_USED);
	return { save, before };
}

/** Keeps the save for a retry and for Undo, with each booking's revision as it is now: call it last. */
export async function keepSave(ctx: MutationCtx, save: Save, rows: readonly Omit<SaveRow, 'revision'>[], more: Pick<Doc<'appointmentSaves'>, 'told' | 'bedsBefore' | 'marked' | 'timeOff'> = {}): Promise<Doc<'appointmentSaves'>> {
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
type PersonMove = PersonOf & { staffId: Id<'staff'> };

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

/** Where they are now, for Undo: read before they change. */
async function asBefore(ctx: MutationCtx, appointments: readonly Doc<'appointments'>[]) {
	const all = appointments.map(row => row._id), rows: Omit<SaveRow, 'revision'>[] = [];
	for (const { _id, start: from, blockedUntil, staffId } of appointments) {
		const staff = await ctx.db.get(staffId);
		// Nobody can be on a shift that was never there: Undo must not hold that against them.
		const busy = staff ? await staffBusyRanges(ctx, staff, from, blockedUntil, all) : [];
		const booked = await otherBookings(ctx, staffId, from, blockedUntil, all);
		rows.push({ appointmentId: _id, before: { start: from, staffId, busy: busy.map(([from, to]) => ({ from, to })), ...(booked.length ? { booked: booked.map(([from, to]) => ({ from, to })) } : {}) } });
	}
	const beds = await bedsFor(ctx, {});
	const bedsBefore = beds?.whenFull === 'never' ? await mostBedsUsed(ctx, appointments.map((row): Range => [row.start, row.blockedUntil])) : undefined;
	return { rows, more: bedsBefore === undefined ? {} : { bedsBefore } };
}

const bedWindows = (moves: readonly Pick<CheckedMove, 'service' | 'window'>[]) => moves
	.filter(({ service, window }) => usesBed(service) && window.blockedUntil > Date.now()).map(({ window }): Range => [window.start, window.blockedUntil]);

/** Moves people who start together to one other start, or to other therapists. The answer is what `keepSave` keeps for Undo. */
export async function movePeople(ctx: MutationCtx, start: number, people: readonly PersonMove[], { actor, told }: { actor: string; told: boolean }) {
	assertPeople(people.length);
	const appointments = await loadPeople(ctx, people);
	if (!appointments.every(blocksTime)) refuse('refused', 'This appointment cannot be rescheduled');
	const moving = appointments.map(row => row._id);
	if (new Set(people.map(person => person.staffId)).size < people.length) refuse('refused', SAME_THERAPIST);
	if (appointments.some(row => row.start !== appointments[0].start)) refuse('refused', 'Only people who start together move together');
	if (appointments.every((row, i) => row.start === start && row.staffId === people[i].staffId)) refuse('refused', NOTHING_MOVED);
	const moves: CheckedMove[] = [];
	for (const [i, appointment] of appointments.entries()) moves.push(await checkMove(ctx, appointment, { start, staffId: people[i].staffId, moving }));
	if (moves.some(move => move.window.end <= Date.now())) refuse('refused', 'This time is already over. Choose a later time.');
	await assertBedsFree(ctx, { beds: await bedsFor(ctx, {}), wanted: bedWindows(moves), moving: appointments });
	const kept = await asBefore(ctx, appointments);
	// Whoever keeps both their time and their therapist has nothing to record.
	for (const move of moves) if (move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, actor, told);
	return { ...kept, more: { ...kept.more, told } };
}

/**
 * Gives bookings whose therapist is away to others, each at its own time. Refused as one when somebody took one of these
 * places meanwhile, when one needs nobody any more, or when its guest asked for the therapist they have.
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
		moves.push(await checkMove(ctx, appointment, { start, staffId: people[i].staffId, moving }));
	}
	// Each was checked as if the others were gone, so here nobody gets two of them at once.
	if (moves.some((one, i) => moves.some((other, j) => j < i && other.staff._id === one.staff._id && other.window.start < one.window.blockedUntil && other.window.blockedUntil > one.window.start))) refuse('refused', SLOT_CONFLICT);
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
		appointments.push(appointment);
	}
	const moving = appointments.map(row => row._id);
	const back: CheckedMove[] = [], rows = [...save.rows];
	for (const [i, { before }] of save.rows.entries()) {
		if (!before) continue;
		const appointment = appointments[i], window = movedWindow(appointment, before.start);
		const [staff, service] = await Promise.all([ctx.db.get(before.staffId), ctx.db.get(appointment.serviceId)]);
		if (!staff || !service || staff.status !== 'active' || newlyBusy(await staffBusyRanges(ctx, staff, window.start, window.blockedUntil, moving), before.busy)
			// Time off that was there then must not hide a booking that came after it was taken away.
			|| newlyBusy(await otherBookings(ctx, staff._id, window.start, window.blockedUntil, moving), before.booked ?? [])) {
			refuse('refused', `Can’t undo: ${staff?.name ?? 'the therapist'} isn’t free at ${resortTime24(before.start)} any more.`);
		}
		back.push({ appointment, staff, service, window, reason: 'Undo', warnings: [] });
	}
	if (back.length) {
		const short = await bedsMissing(ctx, { beds: await bedsFor(ctx, {}), wanted: bedWindows(back), moving: appointments });
		if (short && short.needed > (save.bedsBefore ?? 0)) refuse('refused', `Can’t undo: the beds are full at ${resortTime24(short.from)} now.`);
		for (const [i, move] of back.entries()) {
			const { cancelled, guestKnew, bill } = rows[i];
			if (cancelled) {
				assertAppointmentStatusPayment(move.appointment, cancelled);
				await recordAppointmentChange(ctx, move.appointment, { status: cancelled, cancelledAt: undefined, cancelledBy: undefined, cancellationReason: undefined }, { actor: save.actor, kind: 'status', reason: 'Undo', tellGuest: save.told, guestKnew });
				if (bill && !await putBackOnBill(ctx, { appointmentId: move.appointment._id, together: moving, place: bill, actor: save.actor })) rows[i] = { ...rows[i], offBill: true };
			} else if (move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, save.actor, save.told);
		}
	} else {
		for (const appointment of appointments) await cancelAppointmentRecord(ctx, appointment, { actor: save.actor, reason: UNDONE, undone: true });
		await unmark(ctx, save);
	}
	const undone = { undoneAt: Date.now(), rows };
	await ctx.db.patch(save._id, undone);
	return { ...save, ...undone };
}

export async function loadSave(ctx: MutationCtx, key: string, actor: string): Promise<Doc<'appointmentSaves'>> {
	const save = await ctx.db.query('appointmentSaves').withIndex('by_key', q => q.eq('key', attemptKey(key))).unique();
	if (!save || save.actor !== actor) refuse('refused', UNDO_LATE);
	return save;
}
