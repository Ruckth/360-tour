import { v } from 'convex/values';
import type { Id } from '../../../_generated/dataModel';
import { addDays, isIsoDate } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import { effectivePlan, patternDay } from '../../../shared/schedule';
import type { DayPlan } from '../../../shared/serviceScheduleTypes';
import type { CardRow } from '../../../shared/staffTasks';
import { resortLocalParts } from '../../../shared/time';
import {
  choice, date, defineStaffTask, READ_FLAGS, readOnlyCtx, refuseChangedSince, scrubValue, type StaffReadTool, type StaffTaskUndo, storedId, type TaskExpect, type TaskReadCtx, text,
} from '../../../concierge/aiTaskContract';
import { patternForDate } from '../rosterHistory';
import { activeStaff, appointmentsByCell, cellKey, normalizePlan, planCells, samePlan, setCells, snapshot, timeOffByCell } from '../rosterCells';

/**
 * Ask AI task: change one person's hours on one day, as the Roster screen does. Every rule is the roster's own
 * (rosterCells.ts): two shifts may not overlap, a shift ends on the day it starts, breaks sit inside a shift, hours that
 * would leave a booked appointment outside are refused, and hours over time off are saved with a warning. Undo puts that
 * day back while it is as this change left it.
 */

const KIND = 'change_shift';
const LISTED = 10;

const args = v.object({
  staff_id: v.id('staff'),
  date: v.string(),
  shifts: v.array(v.string()),
  breaks: v.optional(v.array(v.string())),
});

const RANGE = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/;

function ranges(values: readonly string[]) {
  return values.map(value => {
    const match = RANGE.exec(value.replace(/\s|–/g, part => part === '–' ? '-' : ''));
    if (!match) refuse('invalid_args', 'Write hours as HH:MM-HH:MM (24-hour).');
    return { start: match[1], end: match[2] };
  });
}

const hours = (rows: readonly { start: string; end: string }[]) => rows.map(row => `${row.start}–${row.end}`).join(', ');
const hoursValue = (plan: DayPlan) => plan.shifts.length ? text(hours(plan.shifts)) : choice('dayOff');
const breaksValue = (plan: DayPlan) => plan.breaks.length ? text(hours(plan.breaks)) : choice('none');

/** The person and their day as the Roster shows it, with the override row's plan (null = their usual hours). */
async function dayNow(ctx: TaskReadCtx, staffId: Id<'staff'>, day: string) {
  if (!isIsoDate(day)) refuse('invalid_args', 'Enter the day as YYYY-MM-DD.');
  const person = await ctx.db.get(staffId);
  if (!person) refuse('not_found', 'Staff member not found');
  const [row, evidence] = await Promise.all([
    ctx.db.query('staffDays').withIndex('by_staff_date', q => q.eq('staffId', staffId).eq('date', day)).unique(),
    patternForDate(ctx, person, day),
  ]);
  return { person, override: snapshot(row), plan: effectivePlan(evidence.pattern, day, row), usual: patternDay(evidence.pattern, day) };
}

/** Asks the roster what would happen, and refuses with its clash: booked appointments are never scheduled over. */
async function dryRun(ctx: TaskReadCtx, staffId: Id<'staff'>, day: string, current: DayPlan, target: DayPlan | null) {
  const dry = await planCells(ctx, [{ staffId, date: day, expectedPlan: current }], target);
  if (dry.conflicts.length) {
    const times = dry.conflicts.map(row => `${resortLocalParts(row.start).time}–${resortLocalParts(row.end).time}`).join(', ');
    refuse('shift_has_appointments', `${dry.conflicts.length} booked appointment(s) would be outside these hours (${times}). Move or cancel them on the calendar first.`, { count: dry.conflicts.length, times });
  }
  return dry;
}

async function review(ctx: TaskReadCtx, request: typeof args.type) {
  const current = await dayNow(ctx, request.staff_id, request.date);
  const shifts = ranges(request.shifts);
  const { note } = current.plan;
  const breaks = request.breaks ? ranges(request.breaks).map(row => ({ ...row, label: current.plan.breaks[0]?.label ?? 'Break' })) : current.plan.breaks;
  const next = normalizePlan({ shifts, breaks, ...(note ? { note } : {}) });
  if (samePlan(next, current.plan)) refuse('shift_unchanged', 'Those are already the hours that day.');
  const dry = await dryRun(ctx, request.staff_id, request.date, current.plan, next);
  return { ...current, next, warnings: dry.warnings };
}

/** The person, the day, the hours and breaks (with what they were), and any time off the hours would sit over. */
function shiftRows(name: string, day: string, from: DayPlan, to: DayPlan, timeOff: readonly string[] = []): [CardRow, ...CardRow[]] {
  return [
    { label: 'staffMember', value: text(name) },
    { label: 'shiftDay', value: date(day) },
    { label: 'shiftHours', value: hoursValue(to), before: hoursValue(from) },
    { label: 'shiftBreaks', value: breaksValue(to), ...(samePlan(from, to) || hours(from.breaks) === hours(to.breaks) ? {} : { before: breaksValue(from) }) },
    ...(timeOff.length ? [{ label: 'shiftOverTimeOff', value: text(timeOff.join(', ')) } satisfies CardRow] : []),
  ];
}

const expectOf = (staffId: string, day: string, from: DayPlan, to: DayPlan): TaskExpect =>
  ({ staff: staffId, date: day, from: JSON.stringify(from), to: JSON.stringify(to) });

// ---------- Undo ----------

/** `back` is what to put back (null = their usual hours); `made` is the day as the change left it. */
type Step = { staffId: Id<'staff'>; date: string; back: DayPlan | null; made: DayPlan };

const undoOf = ({ staffId, date: day, back, made }: Step): StaffTaskUndo => ({
  type: 'fields',
  // The roster keeps no revision for a day: an undo compares the hours instead.
  targets: [{ table: 'staffDays', id: `${staffId}|${day}`, revisionAfter: 0, before: { back: JSON.stringify(back), made: JSON.stringify(made) } }],
});

function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
  const target = undo.type === 'fields' && undo.targets.length === 1 && undo.targets[0].table === 'staffDays' ? undo.targets[0] : undefined;
  const [staffId, day] = target?.id.split('|') ?? [];
  const { back, made } = target?.before ?? {};
  if (!staffId || !day || typeof back !== 'string' || typeof made !== 'string') refuse('invalid_args', 'This undo does not match its change.');
  return { staffId: storedId(ctx, 'staff', staffId), date: day, back: JSON.parse(back) as DayPlan | null, made: JSON.parse(made) as DayPlan };
}

async function reviewStep(ctx: TaskReadCtx, undo: StaffTaskUndo) {
  const step = readStep(ctx, undo);
  const current = await dayNow(ctx, step.staffId, step.date);
  if (!samePlan(current.plan, step.made)) refuseChangedSince();
  const to = step.back ?? current.usual;
  const dry = await dryRun(ctx, step.staffId, step.date, current.plan, step.back);
  return { step, ...current, to, warnings: dry.warnings };
}

/** Saves through the roster, which checks the day again in this same transaction. */
async function save(ctx: Parameters<typeof setCells>[0], email: string, staffId: Id<'staff'>, day: string, expectedPlan: DayPlan, plan: DayPlan | null) {
  const label = plan === null ? 'Reset 1 cell to default' : plan.shifts.length ? `Set ${hours(plan.shifts)} on 1 cell` : 'Set 1 cell to off';
  const saved = await setCells(ctx, email, label, [{ staffId, date: day, expectedPlan }], plan);
  if (!saved.ok) refuse('shift_has_appointments', 'Booked appointments would be outside these hours.', { count: saved.conflicts.length });
}

// ---------- Read tool ----------

const findShifts: StaffReadTool = {
  name: 'find_shifts',
  description: "One day's hours on the roster. Finds active staff by name (part of it is enough), or lists them with no query. Each: staff_id, name, shifts and breaks as HH:MM-HH:MM (no shifts means off), how many appointments are booked and any time off. Up to 10 people; more true means there are others. No contact details.",
  annotations: READ_FLAGS,
  args: v.object({ query: v.optional(v.string()), date: v.optional(v.string()) }),
  toolParameters: {
    type: 'object',
    properties: { query: { type: 'string', description: 'Part of a name.' }, date: { type: 'string', description: 'The day (YYYY-MM-DD). Leave it out for today.' } },
    required: [], additionalProperties: false,
  },
  async read(ctx, _actor, input) {
    const today = resortLocalParts(Date.now()).date;
    const day = typeof input.date === 'string' && isIsoDate(input.date) ? input.date : today;
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const found = (await activeStaff(ctx)).filter(person => person.name.toLowerCase().includes(query));
    const listed = found.slice(0, LISTED);
    const [booked, away] = await Promise.all([appointmentsByCell(ctx, day, day), timeOffByCell(ctx, listed.map(person => person._id), day, day)]);
    const people = await Promise.all(listed.map(async person => {
      const { plan } = await dayNow(ctx, person._id, day);
      const written = (rows: DayPlan['shifts']) => rows.map(row => `${row.start}-${row.end}`);
      return {
        staff_id: person._id, name: person.name, shifts: written(plan.shifts), breaks: written(plan.breaks),
        appointments: booked.get(cellKey(person._id, day))?.length ?? 0,
        time_off: (away.get(cellKey(person._id, day)) ?? []).map(label => scrubValue(label)),
      };
    }));
    return { today, date: day, next_day: addDays(day, 1), staff: people, more: found.length > LISTED };
  },
};

export const changeShift = defineStaffTask({
  kind: KIND,
  op: 'update',
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: "Change one person's working hours on one day of the roster, or make it a day off. Find them and that day's hours with find_shifts. shifts holds the whole day's hours after the change (an empty list is a day off). Leave breaks out to keep the day's breaks. It refuses while a booked appointment would be outside the new hours; a shift cannot run past midnight.",
  notFor: 'Never for leave or sick days (record time off), the weekly default hours, or moving appointments.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      staff_id: { type: 'string', description: 'The person (from find_shifts).' },
      date: { type: 'string', description: 'The day (YYYY-MM-DD, resort time).' },
      shifts: { type: 'array', items: { type: 'string' }, description: "All of that day's shifts as HH:MM-HH:MM (24-hour), at most 4. Empty for a day off." },
      breaks: { type: 'array', items: { type: 'string' }, description: 'Breaks as HH:MM-HH:MM, inside a shift. Leave it out to keep them; empty for none.' },
    },
    required: ['staff_id', 'date', 'shifts'],
    additionalProperties: false,
  },
  readTools: [findShifts],
  async preview(ctx, _actor, request) {
    const { person, plan, next, warnings } = await review(ctx, request);
    return { rows: shiftRows(person.name, request.date, plan, next, warnings.map(row => row.label)), expect: expectOf(person._id, request.date, plan, next) };
  },
  async run(ctx, actor, request) {
    const { person, override, plan, next } = await review(readOnlyCtx(ctx), request);
    await save(ctx, actor.email, person._id, request.date, plan, next);
    return {
      result: { rows: shiftRows(person.name, request.date, plan, next).slice(0, 3) as [CardRow, ...CardRow[]] },
      undo: undoOf({ staffId: person._id, date: request.date, back: override, made: next }),
    };
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const { step, person, plan, to, warnings } = await reviewStep(ctx, undo);
      return { rows: shiftRows(person.name, step.date, plan, to, warnings.map(row => row.label)), expect: expectOf(step.staffId, step.date, plan, to) };
    },
    async run(ctx, actor, undo) {
      const { step, person, override, plan, to } = await reviewStep(readOnlyCtx(ctx), undo);
      await save(ctx, actor.email, step.staffId, step.date, plan, step.back);
      return {
        result: { rows: shiftRows(person.name, step.date, plan, to).slice(0, 3) as [CardRow, ...CardRow[]] },
        undo: undoOf({ staffId: step.staffId, date: step.date, back: override, made: to }),
      };
    },
  },
});
