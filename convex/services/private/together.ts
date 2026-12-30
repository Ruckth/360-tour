import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appointmentRevision, movedWindow, UNDONE } from '../../shared/appointmentWindow';
import { usesBed } from '../../shared/beds';
import { attemptKey } from '../../shared/bookingMoney';
import { sha256 } from '../../shared/displayTokens';
import { MAX_TOGETHER } from '../../shared/places';
import { refuse } from '../../shared/refuse';
import { blocksTime, type Range } from '../../shared/schedule';
import { resortTime24 } from '../../shared/time';
import { loadAppointment } from './administration';
import { assertFresh, cancelAppointmentRecord } from './appointmentChanges';
import { checkMove, createDeskAppointment, NOTHING_MOVED, recordMove, type CheckedMove, type DeskAppointmentCaller, type DeskAppointmentInput } from './appointmentCommands';
import { assertBedsFree, bedsFor, bedsMissing, mostBedsUsed } from './beds';
import { teamFor } from './places';
import { SLOT_CONFLICT, staffBusyRanges } from './serviceSlots';

/**
 * What the calendar's bar saves: one to four people who start together, booked or moved in one mutation, all
 * or none, and taken back once right after. Each person goes through the same checked steps as one alone
 * (createDeskAppointment, checkMove); here is only what makes them one. The caller checks permission first.
 */

/** Undo is for right after. Later, somebody cancels or moves it as any other booking. */
const UNDO_MS = 10 * 60_000;

export const UNDO_LATE = 'Too late to undo. Move or cancel it on the calendar.';
export const UNDO_CHANGED = 'Can’t undo: this booking was changed since.';
const SAME_THERAPIST = 'Choose a different therapist for each person';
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
export async function keepSave(ctx: MutationCtx, save: Save, rows: readonly Omit<SaveRow, 'revision'>[], more: Pick<Doc<'appointmentSaves'>, 'told' | 'bedsBefore'> = {}): Promise<Doc<'appointmentSaves'>> {
	const saved: SaveRow[] = [];
	for (const row of rows) saved.push({ ...row, revision: appointmentRevision(await loadAppointment(ctx, row.appointmentId)) });
	const id = await ctx.db.insert('appointmentSaves', { ...save, savedAt: Date.now(), rows: saved, ...more });
	return (await ctx.db.get(id))!;
}

/** What the caller hears: each booking as it is now, in the order it was asked. */
export async function savedAppointments(ctx: MutationCtx, save: Doc<'appointmentSaves'>) {
	return await Promise.all(save.rows.map(async ({ appointmentId }) => {
		const appointment = await loadAppointment(ctx, appointmentId);
		return { appointmentId, confirmationCode: appointment.confirmationCode, status: appointment.status, staffId: appointment.staffId, start: appointment.start, revision: appointmentRevision(appointment) };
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

type PersonMove = { appointmentId: Id<'appointments'>; expectedRevision: number; staffId: Id<'staff'> };

const bedWindows = (moves: readonly Pick<CheckedMove, 'service' | 'window'>[]) => moves
	.filter(({ service, window }) => usesBed(service) && window.blockedUntil > Date.now()).map(({ window }): Range => [window.start, window.blockedUntil]);

/** Moves people who start together to one other start, or to other therapists. The answer is what `keepSave` keeps for Undo. */
export async function movePeople(ctx: MutationCtx, start: number, people: readonly PersonMove[], { actor, told }: { actor: string; told: boolean }) {
	assertPeople(people.length);
	const appointments: Doc<'appointments'>[] = [];
	for (const person of people) {
		const appointment = await loadAppointment(ctx, person.appointmentId);
		assertFresh(appointment, person.expectedRevision);
		if (!blocksTime(appointment)) refuse('refused', 'This appointment cannot be rescheduled');
		appointments.push(appointment);
	}
	const moving = appointments.map(row => row._id);
	if (new Set(moving).size < moving.length) refuse('refused', 'Choose each booking once');
	if (new Set(people.map(person => person.staffId)).size < people.length) refuse('refused', SAME_THERAPIST);
	if (appointments.some(row => row.start !== appointments[0].start)) refuse('refused', 'Only people who start together move together');
	if (appointments.every((row, i) => row.start === start && row.staffId === people[i].staffId)) refuse('refused', NOTHING_MOVED);
	const moves: CheckedMove[] = [];
	for (const [i, appointment] of appointments.entries()) moves.push(await checkMove(ctx, appointment, { start, staffId: people[i].staffId, moving }));
	if (moves.some(move => move.window.end <= Date.now())) refuse('refused', 'This time is already over. Choose a later time.');
	const beds = await bedsFor(ctx, {});
	await assertBedsFree(ctx, { beds, wanted: bedWindows(moves), moving: appointments });
	const rows: Omit<SaveRow, 'revision'>[] = [];
	for (const { _id, start: from, blockedUntil, staffId } of appointments) {
		const staff = await ctx.db.get(staffId);
		// Nobody can be on a shift that was never there: Undo must not hold that against them.
		const busy = staff ? await staffBusyRanges(ctx, staff, from, blockedUntil, moving) : [];
		rows.push({ appointmentId: _id, before: { start: from, staffId, busy: busy.map(([from, to]) => ({ from, to })) } });
	}
	const bedsBefore = beds?.whenFull === 'never' ? await mostBedsUsed(ctx, appointments.map((row): Range => [row.start, row.blockedUntil])) : undefined;
	// Whoever keeps both their time and their therapist has nothing to record.
	for (const move of moves) if (move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, actor, told);
	return { rows, more: { told, ...(bedsBefore === undefined ? {} : { bedsBefore }) } };
}

/** Whether `now` holds a moment that `then` did not. */
const newlyBusy = (now: readonly Range[], then: readonly { from: number; to: number }[]) => now.some(([start, end]) => {
	let from = start;
	for (const known of [...then].sort((a, b) => a.from - b.from)) if (known.from <= from && known.to > from) from = known.to;
	return from < end;
});

/**
 * Takes a save back, once: what was booked is cancelled, what was moved goes back to where it was. Refused when
 * one of them was changed since, or when something newer is in its old place. Asked again, it answers the same.
 */
export async function undoSave(ctx: MutationCtx, save: Doc<'appointmentSaves'>): Promise<void> {
	if (save.undoneAt !== undefined) return;
	if (Date.now() - save.savedAt > UNDO_MS) refuse('refused', UNDO_LATE);
	const appointments: Doc<'appointments'>[] = [];
	for (const row of save.rows) {
		const appointment = await ctx.db.get(row.appointmentId);
		if (!appointment || appointmentRevision(appointment) !== row.revision) refuse('refused', UNDO_CHANGED);
		appointments.push(appointment);
	}
	const moving = appointments.map(row => row._id);
	const back: CheckedMove[] = [];
	for (const [i, { before }] of save.rows.entries()) {
		if (!before) continue;
		const appointment = appointments[i], window = movedWindow(appointment, before.start);
		const [staff, service] = await Promise.all([ctx.db.get(before.staffId), ctx.db.get(appointment.serviceId)]);
		if (!staff || !service || staff.status !== 'active' || newlyBusy(await staffBusyRanges(ctx, staff, window.start, window.blockedUntil, moving), before.busy)) {
			refuse('refused', `Can’t undo: ${staff?.name ?? 'the therapist'} isn’t free at ${resortTime24(before.start)} any more.`);
		}
		back.push({ appointment, staff, service, window, reason: 'Undo', warnings: [] });
	}
	if (back.length) {
		const short = await bedsMissing(ctx, { beds: await bedsFor(ctx, {}), wanted: bedWindows(back), moving: appointments });
		if (short && short.needed > (save.bedsBefore ?? 0)) refuse('refused', `Can’t undo: the beds are full at ${resortTime24(short.from)} now.`);
		for (const move of back) if (move.window.start !== move.appointment.start || move.staff._id !== move.appointment.staffId) await recordMove(ctx, move, save.actor, save.told);
	} else {
		for (const appointment of appointments) await cancelAppointmentRecord(ctx, appointment, { actor: save.actor, reason: UNDONE });
	}
	await ctx.db.patch(save._id, { undoneAt: Date.now() });
}

export async function loadSave(ctx: MutationCtx, key: string, actor: string): Promise<Doc<'appointmentSaves'>> {
	const save = await ctx.db.query('appointmentSaves').withIndex('by_key', q => q.eq('key', attemptKey(key))).unique();
	if (!save || save.actor !== actor) refuse('refused', UNDO_LATE);
	return save;
}
