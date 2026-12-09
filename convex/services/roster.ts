import { resortTodayIso as rosterDate } from '../shared/time';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { adminMutation, adminQuery, internalMutation } from '../auth/model';
import { appendRecordHistory } from '../settings/model';
import { patternForDate, patternsForRange, writeWeeklyPattern } from './private/rosterHistory';
import { APPOINTMENT_LOOKBACK, TIME_OFF_LOOKBACK } from './private/serviceSlots';
import { assertValidTime, blocksTime, effectivePlan, localDayRange, patternDay, planUncovers } from '../shared/schedule';
import { addDays, weekdayOf } from '../shared/dates';
import { type DayPlan, type RosterBreak } from '../shared/serviceScheduleTypes';
import { resortLocalParts } from '../shared/time';
import { assertValidIsoDate } from '../shared/validation';
import { RosterConflict, STALE_ROSTER } from './private/administration';
import { refuse } from '../shared/refuse';

/**
 * Staff roster: the weekly pattern on `staff` plus per-date overrides in `staffDays`.
 * Every bulk action is one `rosterBatches` row with the previous state of each cell it touched,
 * so the latest action can be undone. Changes that would leave an upcoming appointment outside
 * working time are refused and the appointments are returned instead.
 */

type ReadCtx = QueryCtx | MutationCtx;

type Staff = Doc<'staff'>;

type Appointment = Doc<'appointments'>;

type Pattern = Pick<Staff, 'workingHours' | 'breaks'>;

const shiftValidator = v.object({ start: v.string(), end: v.string() });

const breakValidator = v.object({ start: v.string(), end: v.string(), label: v.string() });

const planValidator = v.object({ shifts: v.array(shiftValidator), breaks: v.array(breakValidator), note: v.optional(v.string()) });

/** `expectedPlan` is the day the operator reviewed; a cell saved differently since then is refused, not overwritten. */
const cellValidator = v.object({ staffId: v.id('staff'), date: v.string(), expectedPlan: v.optional(planValidator) });

const MAX_CELLS = 1000;

const MAX_WEEKS = 52;

/** Cells written per transaction by copyWeek; bigger copies continue in scheduled chunks. */
const CELLS_PER_TX = 2000;

const MAX_SKIPPED_LISTED = 200;

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const cellKey = (staffId: Id<'staff'>, date: string) => `${staffId}|${date}`;

function snapshot(row: Doc<'staffDays'> | null | undefined): DayPlan | null {
	return row ? { shifts: row.shifts, breaks: row.breaks, ...(row.note ? { note: row.note } : {}) } : null;
}

function samePlan(a: DayPlan, b: DayPlan): boolean {
	const shape = (plan: DayPlan) => JSON.stringify([
		plan.shifts.map((s) => [s.start, s.end]),
		plan.breaks.map((b) => [b.start, b.end, b.label]),
		plan.note ?? ''
	]);
	return shape(a) === shape(b);
}

function assertWeekStart(date: string, label = 'Week start') {
	assertValidIsoDate(date, label);
}

/** Sorted, non-overlapping shifts; breaks inside a shift. Off (no shifts) drops breaks. */
function normalizePlan(input: { shifts: DayPlan['shifts']; breaks: DayPlan['breaks']; note?: string }): DayPlan {
	if (input.shifts.length > 4 || input.breaks.length > 4) refuse('refused', 'At most 4 shifts and 4 breaks per day');
	const range = (row: { start: string; end: string }) => {
		assertValidTime(row.start);
		assertValidTime(row.end);
		if (row.start >= row.end) refuse('refused', 'Start must be before end');
	};
	const shifts = input.shifts.map(({ start, end }) => ({ start, end })).sort((a, b) => a.start.localeCompare(b.start));
	shifts.forEach(range);
	for (let i = 1; i < shifts.length; i++) {
		if (shifts[i].start < shifts[i - 1].end) refuse('refused', 'Shifts cannot overlap');
	}
	const breaks = shifts.length
		? input.breaks.map(({ start, end, label }) => ({ start, end, label: label.trim() || 'Break' })).sort((a, b) => a.start.localeCompare(b.start))
		: [];
	breaks.forEach(range);
	for (const b of breaks) {
		if (!shifts.some((s) => s.start <= b.start && b.end <= s.end)) refuse('refused', 'Breaks must fall inside a shift');
	}
	for (let i = 1; i < breaks.length; i++) {
		if (breaks[i].start < breaks[i - 1].end) refuse('refused', 'Breaks cannot overlap');
	}
	const note = input.note?.trim();
	if (note && note.length > 200) refuse('refused', 'Note must be at most 200 characters');
	return { shifts, breaks, ...(note ? { note } : {}) };
}

async function activeStaff(ctx: ReadCtx): Promise<Staff[]> {
	const staff = await ctx.db.query('staff').withIndex('by_status', (q) => q.eq('status', 'active')).take(200);
	return staff.sort((a, b) => a.name.localeCompare(b.name) || a._id.localeCompare(b._id));
}

/** Overrides for every person on dates in [first, last], keyed by cell. */
async function overridesByCell(ctx: ReadCtx, first: string, last: string) {
	const rows = new Map<string, Doc<'staffDays'>>();
	for await (const row of ctx.db.query('staffDays').withIndex('by_date', (q) => q.gte('date', first).lte('date', last))) {
		rows.set(cellKey(row.staffId, row.date), row);
	}
	return rows;
}

/** Non-cancelled appointments touching each cell in [first, last]. */
async function appointmentsByCell(ctx: ReadCtx, first: string, last: string) {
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
async function timeOffByCell(ctx: ReadCtx, staffIds: Id<'staff'>[], first: string, last: string) {
	const cells = new Map<string, string[]>();
	const from = localDayRange(first)[0];
	const to = localDayRange(last)[1];
	for (const staffId of staffIds) {
		for await (const row of ctx.db.query('staffTimeOff').withIndex('by_staff_start', (q) =>
			q.eq('staffId', staffId).gte('start', from - TIME_OFF_LOOKBACK).lt('start', to)
		)) {
			if (row.end <= from) continue;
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
function uncovered(date: string, plan: DayPlan, appointments: Appointment[] | undefined, now: number): Appointment[] {
	return (appointments ?? []).filter((a) =>
		a.blockedUntil > now && planUncovers(date, plan, a.start, a.blockedUntil)
	);
}

async function describeConflicts(ctx: ReadCtx, items: Array<{ staff: Staff; date: string; appointments: Appointment[] }>) {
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

async function newBatch(ctx: MutationCtx, email: string, label: string, extra: Pick<Partial<Doc<'rosterBatches'>>, 'status' | 'patterns'> = {}) {
	const batchId = await ctx.db.insert('rosterBatches', { label, status: 'done', createdByAdminEmail: email, createdAt: Date.now(), ...extra });
	await ctx.scheduler.runAfter(0, internal.services.roster.pruneBatches, { keep: batchId });
	return batchId;
}

async function assertRosterIdle(ctx: MutationCtx) {
	const latest = await ctx.db.query('rosterBatches').order('desc').first();
	if (latest?.status === 'running' || latest?.status === 'undoing') {
		refuse('refused', 'A roster copy is still running — try again in a moment');
	}
}

/** Sets a cell to a plan (null = back to the weekly pattern), recording its previous state for undo. */
async function writeCell(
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
async function cellStaff(ctx: ReadCtx, cells: Array<{ staffId: Id<'staff'>; date: string }>) {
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

/**
 * Shared by applyCells and resetCells. `plan` null = back to the pattern.
 * A cell only keeps an override row when it differs from the pattern.
 */
async function setCells(
	ctx: MutationCtx,
	email: string,
	label: string,
	cells: Array<{ staffId: Id<'staff'>; date: string; expectedPlan?: DayPlan }>,
	plan: DayPlan | null,
	skipConflicts = false
) {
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
	if (conflicts.length && !skipConflicts) return { ok: false as const, conflicts };
	const timeOff = plan?.shifts.length ? await timeOffByCell(ctx, [...staff.keys()], first, last) : new Map<string, string[]>();
	const warnings = cells.flatMap((c) => (timeOff.get(cellKey(c.staffId, c.date)) ?? []).map((reason) => ({
		staffId: c.staffId, staffName: staff.get(c.staffId)!.name, date: c.date, label: reason
	})));
	if (!changes.length) return { ok: true as const, batchId: null, changed: 0, warnings, skipped: conflicts };
	const batchId = await newBatch(ctx, email, label);
	for (const change of changes) await writeCell(ctx, batchId, change.staff._id, change.date, change.existing, change.next, email);
	return { ok: true as const, batchId, changed: changes.length, warnings, skipped: conflicts };
}

export const getWeek = adminQuery({
	args: { weekStart: v.string() },
	handler: async (ctx, args) => {
		assertWeekStart(args.weekStart);
		const dates = Array.from({ length: 7 }, (_, i) => addDays(args.weekStart, i));
		const first = dates[0];
		const last = dates[6];
		const staff = await activeStaff(ctx);
		const patterns = await patternsForRange(ctx, staff, first, last);
		const overrides = await overridesByCell(ctx, first, last);
		const appointments = await appointmentsByCell(ctx, first, last);
		const timeOff = await timeOffByCell(ctx, staff.map((s) => s._id), first, last);
		const cells = staff.flatMap((person) => dates.map((date) => {
			const key = cellKey(person._id, date);
			const override = overrides.get(key);
			const evidence = patterns.get(person._id)!(date);
			const plan = effectivePlan(evidence.pattern, date, override);
			return {
				staffId: person._id,
				date,
				shifts: plan.shifts,
				breaks: plan.breaks,
				note: plan.note ?? null,
				override: !!override,
				patternHistoryKnown: !!override || evidence.historyKnown,
				patternKnownFrom: evidence.knownFrom,
				appointments: appointments.get(key)?.length ?? 0,
				timeOff: timeOff.get(key) ?? []
			};
		}));
		const latest = await ctx.db.query('rosterBatches').order('desc').first();
		return {
			dates,
			staff: staff.map(({ _id, name, role, color, avatarUrl }) => ({ _id, name, role, color, avatarUrl })),
			cells,
			lastBatch: latest && latest.status !== 'undone'
				? { batchId: latest._id, label: latest.label, createdAt: latest.createdAt, status: latest.status, running: latest.status === 'running', undoing: latest.status === 'undoing' }
				: null
		};
	}
});

/** Sets shifts and breaks on the selected cells. No shifts = off. Refused if it would orphan appointments. */
export const applyCells = adminMutation({
	args: { cells: v.array(cellValidator), shifts: v.array(shiftValidator), breaks: v.array(breakValidator), note: v.optional(v.string()), skipConflicts: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const plan = normalizePlan(args);
		const count = args.cells.length === 1 ? '1 cell' : `${args.cells.length} cells`;
		const label = plan.shifts.length ? `Set ${plan.shifts.map((s) => `${s.start}–${s.end}`).join(', ')} on ${count}` : `Set ${count} to off`;
		return await setCells(ctx, admin.email, label, args.cells, plan, args.skipConflicts);
	}
});

/** Removes overrides so the cells follow the weekly pattern again. */
export const resetCells = adminMutation({
	args: { cells: v.array(cellValidator), skipConflicts: v.optional(v.boolean()) },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const count = args.cells.length === 1 ? '1 cell' : `${args.cells.length} cells`;
		return await setCells(ctx, admin.email, `Reset ${count} to default`, args.cells, null, args.skipConflicts);
	}
});

type CopyAction = { staffId: Id<'staff'>; date: string; existing?: Doc<'staffDays'>; next: DayPlan | null };

type SkippedCell = { staffId: Id<'staff'>; staffName: string; date: string; reason: 'override' | 'appointments'; appointments: number };

/**
 * What copying the source week onto weeks [fromWeek, toWeek] (1 = the week after) would do.
 * Copies the actual source plan, resolving each date's version. A target override is needed only when it differs from that target's default.
 */
async function planCopy(ctx: ReadCtx, sourceWeekStart: string, fromWeek: number, toWeek: number, conflict: 'skip' | 'overwrite') {
	const staff = await activeStaff(ctx);
	const sourceOverrides = await overridesByCell(ctx, sourceWeekStart, addDays(sourceWeekStart, 6));
	const sourcePatterns = await patternsForRange(ctx, staff, sourceWeekStart, addDays(sourceWeekStart, 6));
	const first = addDays(sourceWeekStart, 7 * fromWeek);
	const last = addDays(sourceWeekStart, 7 * toWeek + 6);
	const patterns = await patternsForRange(ctx, staff, first, last);
	const targetOverrides = await overridesByCell(ctx, first, last);
	const appointments = await appointmentsByCell(ctx, first, last);
	const now = Date.now();
	const actions: CopyAction[] = [];
	const skipped: SkippedCell[] = [];
	let created = 0;
	let updated = 0;
	let unchanged = 0;
	for (let week = fromWeek; week <= toWeek; week++) {
		for (const person of staff) {
			for (let day = 0; day < 7; day++) {
				const sourceDate = addDays(sourceWeekStart, day);
				const source = effectivePlan(sourcePatterns.get(person._id)!(sourceDate).pattern, sourceDate, sourceOverrides.get(cellKey(person._id, sourceDate)));
				const date = addDays(sourceWeekStart, 7 * week + day);
				const key = cellKey(person._id, date);
				const existing = targetOverrides.get(key);
				const pattern = patternDay(patterns.get(person._id)!(date).pattern, date);
				const next = !samePlan(source, pattern) ? source : null;
				if (existing ? next && samePlan(next, snapshot(existing)!) : !next) {
					unchanged++;
					continue;
				}
				if (existing && conflict === 'skip') {
					skipped.push({ staffId: person._id, staffName: person.name, date, reason: 'override', appointments: 0 });
					continue;
				}
				const orphaned = uncovered(date, next ?? pattern, appointments.get(key), now);
				if (orphaned.length) {
					skipped.push({ staffId: person._id, staffName: person.name, date, reason: 'appointments', appointments: orphaned.length });
					continue;
				}
				if (existing) updated++;
				else created++;
				actions.push({ staffId: person._id, date, existing, next });
			}
		}
	}
	return { staffCount: staff.length, actions, skipped, created, updated, unchanged };
}

/** Copies a week's schedule onto the next 1–52 weeks. `dryRun` returns the preview only. */
export const copyWeek = adminMutation({
	args: {
		sourceWeekStart: v.string(),
		weeks: v.number(),
		conflict: v.union(v.literal('skip'), v.literal('overwrite')),
		dryRun: v.optional(v.boolean())
	},
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		await assertRosterIdle(ctx);
		assertWeekStart(args.sourceWeekStart);
		if (!Number.isInteger(args.weeks) || args.weeks < 1 || args.weeks > MAX_WEEKS) refuse('refused', `Weeks must be 1–${MAX_WEEKS}`);
		const plan = await planCopy(ctx, args.sourceWeekStart, 1, args.weeks, args.conflict);
		const summary = {
			created: plan.created,
			updated: plan.updated,
			unchanged: plan.unchanged,
			skippedCount: plan.skipped.length,
			skipped: plan.skipped.slice(0, MAX_SKIPPED_LISTED)
		};
		if (args.dryRun || !plan.actions.length) return { ...summary, batchId: null, running: false };
		const weeksPerTx = Math.max(1, Math.floor(CELLS_PER_TX / Math.max(1, plan.staffCount * 7)));
		const running = args.weeks > weeksPerTx;
		const batchId = await newBatch(ctx, admin.email, `Copy week of ${args.sourceWeekStart} to ${args.weeks === 1 ? '1 week' : `${args.weeks} weeks`}`, {
			status: running ? 'running' : 'done'
		});
		const lastInChunk = addDays(args.sourceWeekStart, 7 * Math.min(weeksPerTx, args.weeks) + 6);
		for (const action of plan.actions) {
			if (action.date > lastInChunk) break;
			await writeCell(ctx, batchId, action.staffId, action.date, action.existing, action.next, admin.email);
		}
		if (running) {
			await ctx.scheduler.runAfter(0, internal.services.roster.continueCopy, {
				batchId, sourceWeekStart: args.sourceWeekStart, fromWeek: weeksPerTx + 1, toWeek: args.weeks, weeksPerTx, conflict: args.conflict
			});
		}
		return { ...summary, batchId, running };
	}
});

/** The next chunk of a large copyWeek; re-checks conflicts at write time. */
export const continueCopy = internalMutation({
	args: {
		batchId: v.id('rosterBatches'),
		sourceWeekStart: v.string(),
		fromWeek: v.number(),
		toWeek: v.number(),
		weeksPerTx: v.number(),
		conflict: v.union(v.literal('skip'), v.literal('overwrite'))
	},
	handler: async (ctx, args) => {
		const batch = await ctx.db.get(args.batchId);
		if (!batch || batch.status !== 'running') return;
		const chunkEnd = Math.min(args.toWeek, args.fromWeek + args.weeksPerTx - 1);
		const plan = await planCopy(ctx, args.sourceWeekStart, args.fromWeek, chunkEnd, args.conflict);
		for (const action of plan.actions) await writeCell(ctx, args.batchId, action.staffId, action.date, action.existing, action.next, batch.createdByAdminEmail);
		if (chunkEnd < args.toWeek) {
			await ctx.scheduler.runAfter(0, internal.services.roster.continueCopy, { ...args, fromWeek: chunkEnd + 1 });
		} else {
			await ctx.db.patch(args.batchId, { status: 'done' });
		}
	}
});

/** Upcoming appointments on pattern days (no override) that a new weekly pattern would leave uncovered. */
async function patternConflicts(ctx: ReadCtx, person: Staff, pattern: Pattern, overrideDates: Set<string>) {
	const now = Date.now();
	const blocked = new Map<string, Appointment[]>();
	for await (const a of ctx.db.query('appointments').withIndex('by_staff_start', (q) =>
		q.eq('staffId', person._id).gte('start', now - APPOINTMENT_LOOKBACK)
	)) {
		if (!blocksTime(a) || a.blockedUntil <= now) continue;
		const lastTouched = resortLocalParts(a.blockedUntil - 1).date;
		for (let date = resortLocalParts(a.start).date; date <= lastTouched; date = addDays(date, 1)) {
			if (overrideDates.has(date)) continue;
			if (planUncovers(date, patternDay(pattern, date), a.start, a.blockedUntil)) {
				blocked.set(date, [...(blocked.get(date) ?? []), a]);
				break;
			}
		}
	}
	return [...blocked].map(([date, appointments]) => ({ staff: person, date, appointments }));
}

/** Dates with an override for this person from today on (the only ones a pattern change can't touch). */
async function upcomingOverrideDates(ctx: ReadCtx, staffId: Id<'staff'>) {
	const today = addDays(resortLocalParts(Date.now()).date, -1);
	const dates = new Set<string>();
	for await (const row of ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', staffId).gte('date', today))) {
		dates.add(row.date);
	}
	return dates;
}

/** Rewrites each person's weekly pattern from this week's schedule; the week's overrides become redundant and are removed. */
export const makeDefault = adminMutation({
	args: { weekStart: v.string() },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		await assertRosterIdle(ctx);
		assertWeekStart(args.weekStart);
		const dates = Array.from({ length: 7 }, (_, i) => addDays(args.weekStart, i));
		const staff = await activeStaff(ctx);
		const patterns = await patternsForRange(ctx, staff, dates[0], dates[6]);
		const weekOverrides = await overridesByCell(ctx, dates[0], dates[6]);
		const updates: Array<{ person: Staff; pattern: Pattern }> = [];
		const blocked: Array<{ staff: Staff; date: string; appointments: Appointment[] }> = [];
		for (const person of staff) {
			const pattern: Pattern = { workingHours: [], breaks: [] };
			for (const date of dates) {
				const weekday = weekdayOf(date);
				const plan = effectivePlan(patterns.get(person._id)!(date).pattern, date, weekOverrides.get(cellKey(person._id, date)));
				pattern.workingHours.push(...plan.shifts.map((s) => ({ weekday, ...s })));
				pattern.breaks.push(...plan.breaks.map((b) => ({ weekday, ...b })));
			}
			const changed = dates.some((date) => !samePlan(patternDay(pattern, date), patternDay(person, date)));
			if (!changed) continue;
			const overrideDates = await upcomingOverrideDates(ctx, person._id);
			for (const date of dates) if (date >= rosterDate()) overrideDates.delete(date); // this week's overrides are removed below
			blocked.push(...(await patternConflicts(ctx, person, pattern, overrideDates)));
			updates.push({ person, pattern });
		}
		if (blocked.length) return { ok: false as const, conflicts: await describeConflicts(ctx, blocked) };
		const weekRows = [...weekOverrides.values()].filter((row) => row.date >= rosterDate() && staff.some((s) => s._id === row.staffId));
		if (!updates.length && !weekRows.length) return { ok: true as const, batchId: null, staffUpdated: 0 };
		const batchId = await newBatch(ctx, admin.email, `Make week of ${args.weekStart} the default`, {
			patterns: updates.map(({ person }) => ({ staffId: person._id, workingHours: person.workingHours, breaks: person.breaks }))
		});
		const patternVersionIds = [];
		for (const { person, pattern } of updates) {
			const versionId = await writeWeeklyPattern(ctx, person, pattern, admin.email);
			patternVersionIds.push({ staffId: person._id, versionId });
		}
		await ctx.db.patch(batchId, { patternVersionIds });
		for (const row of weekRows) await writeCell(ctx, batchId, row.staffId, row.date, row, null, admin.email);
		return { ok: true as const, batchId, staffUpdated: updates.length };
	}
});

/** Reverts the latest bulk action, unless that would now orphan appointments booked since. */
export const undo = adminMutation({
	args: { batchId: v.id('rosterBatches') },
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		const batch = await ctx.db.get(args.batchId);
		if (!batch) refuse('refused', 'Nothing to undo');
		const latest = await ctx.db.query('rosterBatches').order('desc').first();
		if (latest?.status === 'running' || latest?.status === 'undoing') refuse('refused', 'A roster copy is still running — try again in a moment');
		if (latest?._id !== batch._id) refuse('refused', 'Only the most recent roster change can be undone');
		if (batch.status === 'undone') refuse('refused', 'Already undone');
		for (const saved of batch.patternVersionIds ?? []) {
		 const latestVersion = await ctx.db.query('staffPatternVersions').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', saved.staffId)).order('desc').first();
		 if (latestVersion?._id !== saved.versionId) refuse('refused', 'The weekly default changed after this action. Review the current pattern instead of undoing it.');
		}
		const items = await ctx.db.query('rosterBatchItems').withIndex('by_batch', (q) => q.eq('batchId', batch._id)).take(CELLS_PER_TX);
		const staff = new Map<Id<'staff'>, Staff>();
		for (const id of new Set([...items.map((i) => i.staffId), ...(batch.patterns ?? []).map((p) => p.staffId)])) {
			const person = await ctx.db.get(id);
			if (person) staff.set(id, person);
		}
		// Patterns first, so restored cells without an override are checked against the old pattern.
		const patterns = new Map((batch.patterns ?? []).map((p) => [p.staffId, p]));
		const patternOf = (person: Staff): Pattern => patterns.get(person._id) ?? person;
		const blocked: Array<{ staff: Staff; date: string; appointments: Appointment[] }> = [];
		if (items.length) {
			const dates = items.map((i) => i.date).sort();
			const appointments = await appointmentsByCell(ctx, dates[0], dates[dates.length - 1]);
			const historicalPatterns = await patternsForRange(ctx, [...staff.values()], dates[0], dates[dates.length - 1]);
			const now = Date.now();
			for (const item of items) {
				const person = staff.get(item.staffId);
				if (!person) continue;
				const plan = item.previous ?? patternDay(item.date >= rosterDate() ? patternOf(person) : historicalPatterns.get(person._id)!(item.date).pattern, item.date);
				const orphaned = uncovered(item.date, plan, appointments.get(cellKey(item.staffId, item.date)), now);
				if (orphaned.length) blocked.push({ staff: person, date: item.date, appointments: orphaned });
			}
		}
		for (const saved of batch.patterns ?? []) {
			const person = staff.get(saved.staffId);
			if (!person) continue;
			const overrideDates = await upcomingOverrideDates(ctx, person._id);
			for (const item of items) {
				if (item.staffId !== person._id) continue;
				if (item.previous) overrideDates.add(item.date);
				else overrideDates.delete(item.date);
			}
			blocked.push(...(await patternConflicts(ctx, person, saved, overrideDates)));
		}
		if (blocked.length) return { ok: false as const, conflicts: await describeConflicts(ctx, blocked) };
		for (const saved of batch.patterns ?? []) {
			const person = staff.get(saved.staffId);
			if (person) await writeWeeklyPattern(ctx, person, saved, admin.email, 'pattern_undone');
		}
		await ctx.db.patch(batch._id, { undoByAdminEmail: admin.email });
		await restoreBatchItems(ctx, items, admin.email);
		const more = await ctx.db.query('rosterBatchItems').withIndex('by_batch', (q) => q.eq('batchId', batch._id)).first();
		if (more) {
			await ctx.db.patch(batch._id, { status: 'undoing' });
			await ctx.scheduler.runAfter(0, internal.services.roster.continueUndo, { batchId: batch._id });
		} else await ctx.db.patch(batch._id, { status: 'undone' });
		return { ok: true as const, restored: items.length, running: Boolean(more) };
	}
});

async function restoreBatchItems(ctx: MutationCtx, items: Doc<'rosterBatchItems'>[], actor: string) {
	for (const item of items) {
		const existing = await ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', item.staffId).eq('date', item.date)).unique();
		await appendRecordHistory(ctx, { entityType: 'roster', entityId: item.staffId, actor, kind: 'day_undone', effectiveAt: localDayRange(item.date)[0],
		 before: { date: item.date, override: snapshot(existing) }, after: { date: item.date, override: item.previous } });
		if (!item.previous) {
			if (existing) await ctx.db.delete(existing._id);
		} else {
			const fields = { shifts: item.previous.shifts, breaks: item.previous.breaks, note: item.previous.note, updatedAt: Date.now() };
			if (existing) await ctx.db.patch(existing._id, fields);
			else await ctx.db.insert('staffDays', { staffId: item.staffId, date: item.date, ...fields });
		}
		await ctx.db.delete(item._id);
	}
}

/**
 * The next chunk of a large undo. A cell that would now orphan an appointment (booked while the
 * undo ran) keeps its current plan; the rest are restored.
 */
export const continueUndo = internalMutation({
	args: { batchId: v.id('rosterBatches') },
	handler: async (ctx, args) => {
		const batch = await ctx.db.get(args.batchId);
		if (!batch || batch.status !== 'undoing') return;
		const items = await ctx.db.query('rosterBatchItems').withIndex('by_batch', (q) => q.eq('batchId', args.batchId)).take(CELLS_PER_TX);
		const restorable: Doc<'rosterBatchItems'>[] = [];
		if (items.length) {
			const dates = items.map((item) => item.date).sort();
			const appointments = await appointmentsByCell(ctx, dates[0], dates[dates.length - 1]);
			const now = Date.now();
			const staffRows = await Promise.all([...new Set(items.map(item => item.staffId))].map(id => ctx.db.get(id)));
			const people = staffRows.filter((person): person is Staff => !!person);
			const staffById = new Map(people.map(person => [person._id, person]));
			const historicalPatterns = await patternsForRange(ctx, people, dates[0], dates[dates.length - 1]);
			for (const item of items) {
				const staff = staffById.get(item.staffId);
				const target = staff ? (item.previous ?? patternDay(historicalPatterns.get(staff._id)!(item.date).pattern, item.date)) : null;
				if (target && uncovered(item.date, target, appointments.get(cellKey(item.staffId, item.date)), now).length) {
					await ctx.db.delete(item._id);
				} else restorable.push(item);
			}
		}
		await restoreBatchItems(ctx, restorable, batch.undoByAdminEmail ?? batch.createdByAdminEmail);
		if (await ctx.db.query('rosterBatchItems').withIndex('by_batch', (q) => q.eq('batchId', args.batchId)).first()) {
			await ctx.scheduler.runAfter(0, internal.services.roster.continueUndo, args);
		} else await ctx.db.patch(args.batchId, { status: 'undone' });
	}
});

/** Only the latest batch can be undone, so older batches and their items are dropped in chunks. */
export const pruneBatches = internalMutation({
	args: { keep: v.id('rosterBatches') },
	handler: async (ctx, args) => {
		const keep = await ctx.db.get(args.keep);
		if (!keep) return;
		const older = await ctx.db.query('rosterBatches').withIndex('by_creation_time', (q) => q.lt('_creationTime', keep._creationTime)).take(50);
		let budget = 2000;
		for (const batch of older) {
			if (batch.status === 'running' || batch.status === 'undoing') continue;
			const items = await ctx.db.query('rosterBatchItems').withIndex('by_batch', (q) => q.eq('batchId', batch._id)).take(budget);
			for (const item of items) await ctx.db.delete(item._id);
			budget -= items.length;
			if (budget <= 0) {
				await ctx.scheduler.runAfter(0, internal.services.roster.pruneBatches, args);
				return;
			}
			await ctx.db.delete(batch._id);
		}
	}
});

const breakChangeArgs = {
	staffId: v.id('staff'),
	date: v.string(),
	/** "day" saves a date override; "weekly" changes the weekly pattern for that weekday. */
	scope: v.union(v.literal('day'), v.literal('weekly')),
	original: breakValidator,
	/** null removes the break. */
	next: v.union(v.null(), breakValidator),
	/** The day's whole plan as shown when the edit started. */
	expectedPlan: planValidator
};

type BreakChange = {
	staffId: Id<'staff'>;
	date: string;
	scope: 'day' | 'weekly';
	original: RosterBreak;
	next: RosterBreak | null;
	expectedPlan: DayPlan;
};

const sameBreak = (a: RosterBreak, b: RosterBreak) => a.start === b.start && a.end === b.end && a.label === b.label;

/**
 * One break moved, resized or removed, keeping every other shift, break and note of the day.
 * Refused when the day no longer matches what was shown; conflicts are returned, not thrown.
 */
async function planBreakChange(ctx: ReadCtx, input: BreakChange) {
	assertValidIsoDate(input.date, 'Date');
	const person = await ctx.db.get(input.staffId);
	if (!person) refuse('not_found', 'Staff member not found');
	if (person.status !== 'active') refuse('refused', `${person.name} is archived`);
	const override = await ctx.db.query('staffDays').withIndex('by_staff_date', (q) => q.eq('staffId', person._id).eq('date', input.date)).unique();
	const evidence = await patternForDate(ctx, person, input.date);
	const current = effectivePlan(evidence.pattern, input.date, override);
	if (!samePlan(current, input.expectedPlan)) refuse('refused', STALE_ROSTER);
	const index = current.breaks.findIndex((b) => sameBreak(b, input.original));
	if (index < 0) refuse('refused', STALE_ROSTER);
	if (input.next && sameBreak(input.next, input.original)) refuse('refused', 'Nothing to change: move, resize or rename the break');
	const breaks = current.breaks.flatMap((b, i) => (i !== index ? [b] : input.next ? [input.next] : []));
	// Checks the edited break against the day's shifts and its other breaks.
	const plan = normalizePlan({ ...current, breaks });
	if (input.scope === 'day') {
		const appointments = await appointmentsByCell(ctx, input.date, input.date);
		const orphaned = uncovered(input.date, plan, appointments.get(cellKey(person._id, input.date)), Date.now());
		const conflicts = await describeConflicts(ctx, orphaned.length ? [{ staff: person, date: input.date, appointments: orphaned }] : []);
		return { scope: 'day' as const, person, override, plan, conflicts, keptDates: [], affectedDates: [input.date], previewThrough: input.date };
	}
	if (input.date < rosterDate()) refuse('refused', 'Change this day only for a past date. Weekly defaults start today.');
	if (override) refuse("refused", "This date has its own roster plan, so the weekly default doesn't show here. Change this day only, or reset the day in Roster first");
	const weekday = weekdayOf(input.date);
	const pattern: Pattern = {
		workingHours: person.workingHours,
		breaks: [...person.breaks.filter((b) => b.weekday !== weekday), ...plan.breaks.map((b) => ({ weekday, ...b }))]
	};
	// Dates with their own plan keep it; only pattern days can conflict.
	const overrideDates = await upcomingOverrideDates(ctx, person._id);
	const conflicts = await describeConflicts(ctx, await patternConflicts(ctx, person, pattern, overrideDates));
	const today = resortLocalParts(Date.now()).date;
	// The weekly default continues indefinitely; show a bounded four-week date preview.
	const previewThrough = addDays(today, 27);
	const upcomingDates = Array.from({ length: 28 }, (_, i) => addDays(today, i)).filter((date) => weekdayOf(date) === weekday);
	const keptDates = upcomingDates.filter((date) => overrideDates.has(date));
	const affectedDates = upcomingDates.filter((date) => !overrideDates.has(date));
	return { scope: 'weekly' as const, person, pattern, conflicts, keptDates, affectedDates, previewThrough };
}

/** Conflicts are checked across upcoming bookings; affected and exempt dates are previewed for four weeks. Never throws for bad input. */
export const previewBreakChange = adminQuery({
	args: breakChangeArgs,
	handler: async (ctx, args) => {
		try {
			const change = await planBreakChange(ctx, args);
			return { problem: null, conflicts: change.conflicts, keptDates: change.keptDates, affectedDates: change.affectedDates, previewThrough: change.previewThrough };
		} catch (error) {
			return { problem: error instanceof Error ? error.message : 'Could not check this change', conflicts: [], keptDates: [], affectedDates: [], previewThrough: null };
		}
	}
});

/** Saves a confirmed break edit. Day edits are a roster override; weekly edits keep each date override in force. Both can be undone in Roster. */
export const editBreak = adminMutation({
	args: breakChangeArgs,
	handler: async (ctx, args) => {
		const admin = ctx.admin;
		await assertRosterIdle(ctx);
		const change = await planBreakChange(ctx, args);
		if (change.conflicts.length) return { ok: false as const, conflicts: change.conflicts };
		const what = args.next ? `Change ${args.original.label} to ${args.next.start}–${args.next.end}` : `Remove ${args.original.label}`;
		const { person } = change;
		if (change.scope === 'day') {
			const batchId = await newBatch(ctx, admin.email, `${what} for ${person.name} on ${args.date}`);
			const next = samePlan(change.plan, patternDay((await patternForDate(ctx, person, args.date)).pattern, args.date)) ? null : change.plan;
			await writeCell(ctx, batchId, person._id, args.date, change.override, next, admin.email);
			return { ok: true as const, batchId };
		}
		const batchId = await newBatch(ctx, admin.email, `${what} for ${person.name} every ${WEEKDAY_NAMES[weekdayOf(args.date)]}`, {
			patterns: [{ staffId: person._id, workingHours: person.workingHours, breaks: person.breaks }]
		});
		const versionId = await writeWeeklyPattern(ctx, person, change.pattern, admin.email);
		await ctx.db.patch(batchId, { patternVersionIds: [{ staffId: person._id, versionId }] });
		return { ok: true as const, batchId };
	}
});
