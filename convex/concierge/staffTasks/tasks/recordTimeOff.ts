import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import {
  assertTimeOffRange, createTimeOff, deleteTimeOff, required, timeOffConflicts, timeOffSnapshot,
} from '../../../services/model';
import { isIsoDate } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortLocalParts } from '../../../shared/time';
import { timeOffInput, timeOffRange } from '../../../shared/timeOff';
import { scrubValue } from '../../metrics';
import { refuseChangedSince } from '../lifecycle';
import { defineStaffTask, readOnlyCtx, type StaffReadTool, type TaskReadCtx } from '../task';
import type { StaffTaskUndo, TaskExpect } from '../validators';
import { choice, count, date, storedId, text } from './marketingParts';

/**
 * Ask AI task: record a staff member's time off, as the Staff screen does: whole days, or with a start and end time. Like
 * the screen it does not save time off over booked appointments; it says how many are in the way. Undo removes exactly
 * that time off while it is unchanged; redo records it again.
 */

const KIND = 'record_time_off';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const LISTED = 10;
const STAFF_SCAN = 200;
const UPCOMING_PER_PERSON = 10;
/** Time off is at most 366 days, so one still running started within this long. */
const LOOKBACK = 367 * 86_400_000;

const args = v.object({
  staff_id: v.id('staff'),
  first_day: v.string(),
  last_day: v.optional(v.string()),
  start_time: v.optional(v.string()),
  end_time: v.optional(v.string()),
  reason: v.string(),
});

type TimeOff = { staffId: Id<'staff'>; start: number; end: number; label: string };

function toTimeOff(request: typeof args.type): TimeOff {
  const to = request.last_day ?? request.first_day;
  if (!isIsoDate(request.first_day) || !isIsoDate(to)) refuse('invalid_args', 'Enter days as YYYY-MM-DD.');
  if ([request.start_time, request.end_time].some(time => time !== undefined && !TIME.test(time))) refuse('invalid_args', 'Enter times as HH:MM (24-hour).');
  const range = timeOffRange({ from: request.first_day, to, startTime: request.start_time ?? '', endTime: request.end_time ?? '' });
  if (range.end <= range.start) refuse('invalid_date_range', 'Time off must end after it starts.');
  assertTimeOffRange(range.start, range.end);
  return { staffId: request.staff_id, ...range, label: required(request.reason, 'Label') };
}

async function requirePerson(ctx: Pick<TaskReadCtx, 'db'>, id: Id<'staff'>) {
  const person = await ctx.db.get(id);
  if (!person) refuse('not_found', 'Staff member not found');
  return person;
}

/** The person, refusing as the Staff screen does when booked appointments are in the way. */
async function review(ctx: TaskReadCtx, { staffId, start, end }: TimeOff) {
  const person = await requirePerson(ctx, staffId);
  const inTheWay = (await timeOffConflicts(ctx, staffId, start, end)).length;
  if (inTheWay) {
    refuse('staff_has_appointments', `${person.name} has ${inTheWay} booked appointment(s) in that time. Reassign or cancel them first.`, { count: inTheWay });
  }
  return person;
}

/** The days, and the times when they are not whole days. */
function whenRows({ start, end }: TimeOff): CardRow[] {
  const { from, to, startTime, endTime } = timeOffInput({ start, end });
  return [
    { label: 'firstDay', value: date(from) },
    { label: 'lastDay', value: date(to) },
    { label: 'hours', value: startTime || endTime ? text(`${startTime || '00:00'}–${endTime || '24:00'}`) : choice('allDay') },
  ];
}

const timeOffRows = (person: Doc<'staff'> | null, timeOff: TimeOff): CardRow[] => [
  { label: 'staffMember', value: person ? text(person.name) : choice('none') },
  ...whenRows(timeOff),
  { label: 'reason', value: text(timeOff.label) },
];

const expectOf = ({ staffId, start, end }: TimeOff): TaskExpect => ({ staff: staffId, start, end });

/** `remove` takes the named time off away (the undo); `add` records it again (the redo). */
type Step = { action: 'remove' | 'add'; id: string; createdAt: number; timeOff: TimeOff };

const timeOffUndo = ({ action, id, createdAt, timeOff }: Step): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'staffTimeOff', id, revisionAfter: createdAt, before: { action, ...timeOff } }] });

function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
  const target = undo.type === 'fields' && undo.targets.length === 1 ? undo.targets[0] : undefined;
  const { action, staffId, start, end, label } = target?.before ?? {};
  if (target?.table !== 'staffTimeOff' || (action !== 'remove' && action !== 'add') || typeof staffId !== 'string'
    || typeof start !== 'number' || typeof end !== 'number' || typeof label !== 'string') {
    refuse('invalid_args', 'This undo does not match its change.');
  }
  return { action, id: target.id, createdAt: target.revisionAfter, timeOff: { staffId: storedId(ctx, 'staff', staffId), start, end, label } };
}

async function reviewReverse(ctx: TaskReadCtx, undo: StaffTaskUndo) {
  const step = readStep(ctx, undo);
  if (step.action === 'add') return { step, person: await review(ctx, step.timeOff), current: null };
  const current = await ctx.db.get(storedId(ctx, 'staffTimeOff', step.id));
  const now = current && timeOffSnapshot(current);
  if (!current || !now || Object.entries(step.timeOff).some(([key, value]) => now[key as keyof TimeOff] !== value)) refuseChangedSince();
  return { step, person: await ctx.db.get(step.timeOff.staffId), current };
}

// ---------- Read tool ----------

const findStaffTimeOff: StaffReadTool = {
  name: 'find_staff_time_off',
  description: 'Finds staff by name (part of it is enough), or lists them with no query. Each: staff_id, name and their time off that has not ended (first_day, last_day, times when not whole days, reason). Up to 10 people; more true means there are others. No contact details.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  args: v.object({ query: v.optional(v.string()) }),
  toolParameters: { type: 'object', properties: { query: { type: 'string', description: 'Part of a name.' } }, required: [], additionalProperties: false },
  async read(ctx, _actor, input) {
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const staff = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(STAFF_SCAN + 1);
    const found = staff.filter(person => person.name.toLowerCase().includes(query));
    const now = Date.now();
    const people = [];
    for (const person of found.slice(0, LISTED)) {
      const rows = await ctx.db.query('staffTimeOff')
        .withIndex('by_staff_start', q => q.eq('staffId', person._id).gte('start', now - LOOKBACK)).take(100);
      const upcoming = rows.filter(row => row.end > now).slice(0, UPCOMING_PER_PERSON).map(row => {
        const { from, to, startTime, endTime } = timeOffInput(row);
        return { first_day: from, last_day: to, ...(startTime ? { start_time: startTime } : {}), ...(endTime ? { end_time: endTime } : {}), reason: scrubValue(row.label) };
      });
      people.push({ staff_id: person._id, name: person.name, time_off: upcoming });
    }
    return { today: resortLocalParts(now).date, staff: people, more: found.length > LISTED || staff.length > STAFF_SCAN };
  },
};

export const recordTimeOff = defineStaffTask({
  kind: KIND,
  op: 'create',
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: "Record a staff member's time off (leave, sick day, a few hours away) so they can't be booked then. Find them and their upcoming time off with find_staff_time_off; if it already covers those days, say so instead. Leave the times out for whole days. It refuses while booked appointments are in the way.",
  notFor: 'Never cancels or moves appointments, and never changes weekly working hours or pay.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      staff_id: { type: 'string', description: 'The person (from find_staff_time_off).' },
      first_day: { type: 'string', description: 'The first day off (YYYY-MM-DD, resort time).' },
      last_day: { type: 'string', description: 'The last day off (YYYY-MM-DD). Leave it out for one day.' },
      start_time: { type: 'string', description: 'When it starts on the first day (HH:MM, 24-hour). Leave it out for the whole day.' },
      end_time: { type: 'string', description: 'When it ends on the last day (HH:MM, 24-hour). Leave it out for the whole day.' },
      reason: { type: 'string', description: "Why, in the owner's words, e.g. Annual leave." },
    },
    required: ['staff_id', 'first_day', 'reason'],
    additionalProperties: false,
  },
  readTools: [findStaffTimeOff],
  async preview(ctx, _actor, request) {
    const timeOff = toTimeOff(request);
    const person = await review(ctx, timeOff);
    // Always none here: like the Staff screen, a clash refuses before there is a card.
    return { rows: [...timeOffRows(person, timeOff), { label: 'appointmentsInWay', value: count(0) }], expect: expectOf(timeOff) };
  },
  async run(ctx, actor, request) {
    const timeOff = toTimeOff(request);
    const person = await review(readOnlyCtx(ctx), timeOff);
    const id = await createTimeOff(ctx, actor.email, person, timeOff);
    const created = (await ctx.db.get(id))!;
    return {
      result: { rows: [{ label: 'staffMember', value: text(person.name) }, { label: 'timeOffState', value: choice('recorded') }] },
      undo: timeOffUndo({ action: 'remove', id, createdAt: created._creationTime, timeOff }),
    };
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const { step, person } = await reviewReverse(ctx, undo);
      const state: CardRow = step.action === 'remove'
        ? { label: 'timeOffState', before: choice('recorded'), value: choice('removed') }
        : { label: 'timeOffState', value: choice('recorded') };
      return { rows: [...timeOffRows(person, step.timeOff), state], expect: { action: step.action, ...expectOf(step.timeOff) } };
    },
    async run(ctx, actor, undo) {
      const { step, person, current } = await reviewReverse(readOnlyCtx(ctx), undo);
      let next: Step;
      if (current) {
        await deleteTimeOff(ctx, actor.email, current);
        next = { ...step, action: 'add' };
      } else {
        const id = await createTimeOff(ctx, actor.email, person!, step.timeOff);
        next = { action: 'remove', id, createdAt: (await ctx.db.get(id))!._creationTime, timeOff: step.timeOff };
      }
      return {
        result: { rows: [{ label: 'staffMember', value: person ? text(person.name) : choice('none') }, { label: 'timeOffState', value: choice(current ? 'removed' : 'recorded') }] },
        undo: timeOffUndo(next),
      };
    },
  },
});
