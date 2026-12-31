import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { addDays } from '../../shared/dates';
import { assertValidTime, blocksTime, localDayRange, patternDay, planUncovers } from '../../shared/schedule';
import type { DayPlan } from '../../shared/serviceScheduleTypes';
import { refuse } from '../../shared/refuse';
import { resortLocalParts } from '../../shared/time';
import { assertValidIsoDate } from '../../shared/validation';
import { RosterConflict, STALE_ROSTER } from './administration';
import { patternsForRange } from './rosterHistory';
import { APPOINTMENT_LOOKBACK, overlappingTimeOff } from './serviceSlots';

/**
 * The roster's cell rules and writes, shared by the Roster screen (services/roster.ts) and Ask AI's shift change.
 */

export type ReadCtx = Pick<QueryCtx, 'db'>;
export type Staff = Doc<'staff'>;
export type Appointment = Doc<'appointments'>;

const MAX_CELLS = 1000;

export const cellKey = (staffId: Id<'staff'>, date: string) => `${staffId}|${date}`;

export function snapshot(row: Doc<'staffDays'> | null | undefined): DayPlan | null {
	return row ? { shifts: row.shifts, breaks: row.breaks, ...(row.note ? { note: row.note } : {}) } : null;
}

export function samePlan(a: DayPlan, b: DayPlan): boolean {
	const shape = (plan: DayPlan) => JSON.stringify([
		plan.shifts.map((s) => [s.start, s.end]),
		plan.breaks.map((b) => [b.start, b.end, b.label]),
		plan.note ?? ''
	]);
	return shape(a) === shape(b);
}

export const MAX_BREAKS = 4;

/** A break put on the calendar is so many quarter hours. */
export function assertBreakMinutes(minutes: number) {
	if (!Number.isInteger(minutes) || minutes % 15 || minutes < 15 || minutes > 240) refuse('refused', 'Choose a break of 15 minutes to 4 hours');
}

/** Sorted, non-overlapping shifts; breaks inside a shift. Off (no shifts) drops breaks. */
export function normalizePlan(input: { shifts: DayPlan['shifts']; breaks: DayPlan['breaks']; note?: string }): DayPlan {
	if (input.shifts.length > 4 || input.breaks.length > MAX_BREAKS) refuse('refused', `At most 4 shifts and ${MAX_BREAKS} breaks per day`);
	const range = (row: { start: string; end: string }) => {
		assertValidTime(row.start);
		assertValidTime(row.end);
		if (row.start >= row.end) refuse('shift_end_before_start', 'Start must be before end');
	};
	const shifts = input.shifts.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start));
	shifts.forEach(range);
	for (let i = 1; i < shifts.length; i++) {
		if (shifts[i].start < shifts[i - 1].end) refuse('shifts_overlap', 'Shifts cannot overlap');
	}
	const breaks = shifts.length
		? input.breaks.map(({ start, end, label }) => ({ start, end, label: label.trim() || 'Break' })).sort((a, b) => a.start.localeCompare(b.start))
		: [];
	breaks.forEach(range);
	for (const b of breaks) {
		if (!shifts.some((s) => s.start <= b.start && b.end <= s.end)) refuse('break_outside_shift', 'Breaks must fall inside a shift');
	}
	for (let i = 1; i < breaks.length; i++) {
		if (breaks[i].start < breaks[i - 1].end) refuse('refused', 'Breaks cannot overlap');
	}
	const note = input.note?.trim();
	if (note && note.length > 200) refuse('refused', 'Note must be at most 200 characters');
	return { shifts, breaks, ...(note ? { note } : {}) };
}

export async function activeStaff(ctx: ReadCtx): Promise<Staff[]> {
	const staff = await ctx.db.query('staff').withIndex('by_status', (q) => q.eq('status', 'active')).take(200);
	return staff.sort((a, b) => a.name.localeCompare(b.name) || a._id.localeCompare(b._id));
}

/** Overrides for every person on dates in [first, last], keyed by cell. */
export async function overridesByCell(ctx: ReadCtx, first: string, last: string) {
	const rows = new Map<string, Doc<'staffDays'>>();
	for await (const row of ctx.db.query('staffDays').withIndex('by_date', (q) => q.gte('date', first).lte('date', last))) {
		rows.set(cellKey(row.staffId, row.date), row);
	}
	return rows;
}

/** Non-cancelled appointments touching each cell in [first, last]. */
export async function appointmentsByCell(ctx: ReadCtx, first: string, last: string) {
	const cells = new Map<string, Appointment[]>();
	const from = localDayRange(first)[0];
	const to = localDayRange(last)[1];
	for await (const appointment of ctx.db.query('appointments').withIndex('by_start', (q) =>
		q.gte('start', from - APPOINTMENT_LOOKBACK).lt('start', to)
	)) {
		if (!blocksTime(appointment) || appointment.blockedUntil <= from) continue;
		const lastTouched = resortLocalParts(appointment.blockedUntil - 1).date;
		for (let date = resortLocalParts(appointment.start).date; date <= lastTouched; date = addDays(date, 1)) {
			if (date < first || date > last) continue;
			const key = cellKey(appointment.staffId, date);
			cells.set(key, [...(cells.get(key) ?? []), appointment]);
		}
	}
	return cells;
}

/** Time off labels touching each cell in [first, last]. */
export async function timeOffByCell(ctx: ReadCtx, staffIds: Id<'staff'>[], first: string, last: string, each?: (row: Doc<'staffTimeOff'>) => void) {
	const cells = new Map<string, string[]>();
	const from = localDayRange(first)[0];
	const to = localDayRange(last)[1];
	for (const staffId of staffIds) {
		for await (const row of overlappingTimeOff(ctx, staffId, from, to)) {
			each?.(row);
			const lastTouched = resortLocalParts(row.end - 1).date;
			for (let date = resortLocalParts(Math.max(row.start, from)).date; date <= lastTouched && date <= last; date = addDays(date, 1)) {
				const key = cellKey(staffId, date);
				cells.set(key, [...(cells.get(key) ?? []), row.label]);
			}
		}
	}
	return cells;
}

/** Upcoming appointments that the plan would leave outside working time on that date. */
export function uncovered(date: string, plan: DayPlan, appointments: Appointment[] | undefined, now: number): Appointment[] {
	return (appointments ?? []).filter((a) =>
		a.blockedUntil > now && planUncovers(date, plan, a.start, a.blockedUntil)
	);
}

export async function describeConflicts(ctx: ReadCtx, items: Array<{ staff: Staff; date: string; appointments: Appointment[] }>) {
	const serviceNames = new Map<string, string>();
	const conflicts: RosterConflict[] = [];
	for (const { staff, date, appointments } of items) {
		for (const a of appointments) {
			if (!serviceNames.has(a.serviceId)) serviceNames.set(a.serviceId, (await ctx.db.get(a.serviceId))?.name ?? 'Service');
			conflicts.push({
				staffId: staff._id, staffName: staff.name, date, appointmentId: a._id,
				start: a.start, end: a.end, guestName: a.guestName, confirmationCode: a.confirmationCode, serviceName: serviceNames.get(a.serviceId)!
			});
		}
	}
	return conflicts.sort((a, b) => a.start - b.start);
}

export async function newBatch(ctx: MutationCtx, email: string, label: string, extra: Pick<Partial<Doc<'rosterBatches'>>, 'status' | 'patterns'> = {}) {
	const batchId = await ctx.db.insert('rosterBatches', { label, status: 'done', createdByAdminEmail: email, createdAt: Date.now(), ...extra });
	await ctx.scheduler.runAfter(0, internal.services.roster.pruneBatches, { keep: batchId });
	return batchId;
}

export async function assertRosterIdle(ctx: ReadCtx) {
	const latest = await ctx.db.query('rosterBatches').order('desc').first();
	if (latest?.status === 'running' || latest?.status === 'undoing') {
		refuse('refused', 'A roster copy is still running — try again in a moment');
	}
}

/** Sets a cell to a plan (null = back to the weekly pattern), recording its previous state for undo. */
export async function writeCell(
	ctx: MutationCtx,
	batchId: Id<'rosterBatches'>,
	staffId: Id<'staff'>,
	date: string,
	existing: Doc<'staffDays'> | null | undefined,
	next: DayPlan | null,
	actor: string
) {
	await ctx.db.insert('rosterBatchItems', { batchId, staffId, date, previous: snapshot(existing) });
	await appendRecordHistory(ctx, { entityType: 'roster', entityId: staffId, actor, kind: next ? 'day_updated' : 'day_reset', effectiveAt: localDayRange(date)[0],
	 before: { date, override: snapshot(existing) }, after: { date, override: next } });
	if (!next) {
		if (existing) await ctx.db.delete(existing._id);
		return;
	}
	const fields = { shifts: next.shifts, breaks: next.breaks, note: next.note, updatedAt: Date.now() };
	if (existing) await ctx.db.patch(existing._id, fields);
	else await ctx.db.insert('staffDays', { staffId, date, ...fields });
}

/** Staff by id for the cells, rejecting unknown or archived people and bad dates. */
export async function cellStaff(ctx: ReadCtx, cells: Array<{ staffId: Id<'staff'>; date: string }>) {
	if (!cells.length) refuse('refused', 'Select at least one cell');
	if (cells.length > MAX_CELLS) refuse('refused', `Select at most ${MAX_CELLS} cells at once`);
	if (new Set(cells.map((c) => cellKey(c.staffId, c.date))).size !== cells.length) refuse('refused', 'Cells must be distinct');
	const staff = new Map<Id<'staff'>, Staff>();
	for (const cell of cells) {
		assertValidIsoDate(cell.date, 'Date');
		if (staff.has(cell.staffId)) continue;
		const person = await ctx.db.get(cell.staffId);
		if (!person) refuse('not_found', 'Staff member not found');
		if (person.status !== 'active') refuse('refused', `${person.name} is archived`);
		staff.set(person._id, person);
	}
	return staff;
}

type CellChange = { staffId: Id<'staff'>; date: string; expectedPlan?: DayPlan };

/**
 * What setting these cells would do, without writing: the cells that would change, the upcoming appointments the plan
 * would leave outside working time, and the time off it would schedule over. `plan` null = back to the pattern.
 * A cell only keeps an override row when it differs from the pattern.
 */
export async function planCells(ctx: ReadCtx, cells: CellChange[], plan: DayPlan | null) {
	await assertRosterIdle(ctx);
	const staff = await cellStaff(ctx, cells);
	const dates = cells.map((c) => c.date).sort();
	const [first, last] = [dates[0], dates[dates.length - 1]];
	const patterns = await patternsForRange(ctx, [...staff.values()], first, last);
	const overrides = await overridesByCell(ctx, first, last);
	const appointments = await appointmentsByCell(ctx, first, last);
	const now = Date.now();
	const changes: Array<{ staff: Staff; date: string; existing?: Doc<'staffDays'>; next: DayPlan | null }> = [];
	const blocked: Array<{ staff: Staff; date: string; appointments: Appointment[] }> = [];
	for (const cell of cells) {
		const person = staff.get(cell.staffId)!;
		const key = cellKey(cell.staffId, cell.date);
		const existing = overrides.get(key);
		const pattern = patternDay(patterns.get(person._id)!(cell.date).pattern, cell.date);
		if (cell.expectedPlan && !samePlan(existing ? snapshot(existing)! : pattern, cell.expectedPlan)) refuse('refused', STALE_ROSTER);
		const target = plan ?? pattern;
		const next = samePlan(target, pattern) ? null : target;
		if (existing ? next && samePlan(next, snapshot(existing)!) : !next) continue; // no change
		const orphaned = uncovered(cell.date, target, appointments.get(key), now);
		if (orphaned.length) blocked.push({ staff: person, date: cell.date, appointments: orphaned });
		else changes.push({ staff: person, date: cell.date, existing, next });
	}
	const conflicts = await describeConflicts(ctx, blocked);
	const timeOff = plan?.shifts.length ? await timeOffByCell(ctx, [...staff.keys()], first, last) : new Map<string, string[]>();
	const warnings = cells.flatMap((c) => (timeOff.get(cellKey(c.staffId, c.date)) ?? []).map((reason) => ({
		staffId: c.staffId, staffName: staff.get(c.staffId)!.name, date: c.date, label: reason
	})));
	return { changes, conflicts, warnings };
}

/** Shared by applyCells, resetCells and Ask AI's shift change: all or nothing, unless conflicts are skipped. */
export async function setCells(
	ctx: MutationCtx,
	email: string,
	label: string,
	cells: CellChange[],
	plan: DayPlan | null,
	skipConflicts = false
) {
	const { changes, conflicts, warnings } = await planCells(ctx, cells, plan);
	if (conflicts.length && !skipConflicts) return { ok: false as const, conflicts };
	if (!changes.length) return { ok: true as const, batchId: null, changed: 0, warnings, skipped: conflicts };
	const batchId = await newBatch(ctx, email, label);
	for (const change of changes) await writeCell(ctx, batchId, change.staff._id, change.date, change.existing, change.next, email);
	return { ok: true as const, batchId, changed: changes.length, warnings, skipped: conflicts };
}
