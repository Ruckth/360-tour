import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import { isIsoDate } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import { isScheduleTime } from '../../../shared/serviceSchedule';
import type { CardRow } from '../../../shared/staffTasks';
import { resortLocalParts } from '../../../shared/time';
import { assertTimeOffRange, MAX_TIME_OFF_DAYS, timeOffInput, timeOffRange } from '../../../shared/timeOff';
import {
  choice, count, createdRecord, date, defineStaffTask, READ_FLAGS, scrubValue, type StaffReadTool, storedId, type TaskExpect, type TaskReadCtx, text,
} from '../../../concierge/aiTaskContract';
import { createTimeOff, deleteTimeOff, required, timeOffSnapshot } from '../administration';
import { bookingsWhileAway } from '../cover';
import { TIME_OFF_LOOKBACK } from '../serviceSlots';

/**
 * Ask AI task: record a staff member's time off, as the Staff screen does: whole days, or with a start and end time. Like
 * the screen it saves it also over booked appointments, and says how many then need somebody else (private/cover). Undo
 * removes exactly that time off while it is unchanged; redo records it again.
 */

const KIND = 'record_time_off';
const LISTED = 10;
const STAFF_SCAN = 200;
const UPCOMING_PER_PERSON = 10;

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
  if ([request.start_time, request.end_time].some(time => time !== undefined && !isScheduleTime(time))) refuse('invalid_args', 'Enter times as HH:MM (24-hour).');
  const range = timeOffRange({ from: request.first_day, to, startTime: request.start_time ?? '', endTime: request.end_time ?? '' });
  if (range.end <= range.start) refuse('invalid_date_range', 'Time off must end after it starts.');
  if (range.end - range.start > TIME_OFF_LOOKBACK) refuse('range_too_long', `Record at most ${MAX_TIME_OFF_DAYS} days at a time.`);
  assertTimeOffRange(range.start, range.end);
  return { staffId: request.staff_id, ...range, label: required(request.reason, 'Label') };
}

async function requirePerson(ctx: Pick<TaskReadCtx, 'db'>, id: Id<'staff'>) {
  const person = await ctx.db.get(id);
  if (!person) refuse('not_found', 'Staff member not found');
  return person;
}

/** The person, and how many bookings need cover while the time off is there. */
async function review(ctx: TaskReadCtx, { staffId, start, end }: TimeOff) {
  const person = await requirePerson(ctx, staffId);
  return { person, needCover: (await bookingsWhileAway(ctx, staffId, [{ start, end }], Date.now())).length };
}
type Reviewed = { person: Doc<'staff'> | null; needCover?: number };

/** The days, and the times when they are not whole days. */
function whenRows({ start, end }: TimeOff): CardRow[] {
  const { from, to, startTime, endTime } = timeOffInput({ start, end });
  return [
    { label: 'firstDay', value: date(from) },
    { label: 'lastDay', value: date(to) },
    { label: 'hours', value: startTime || endTime ? text(`${startTime || '00:00'}–${endTime || '24:00'}`) : choice('allDay') },
  ];
}

const timeOffRows = (of: Reviewed | null, timeOff: TimeOff): [CardRow, ...CardRow[]] => [
  { label: 'staffMember', value: of?.person ? text(of.person.name) : choice('none') },
  ...whenRows(timeOff),
  { label: 'reason', value: text(timeOff.label) },
  ...(of?.needCover === undefined ? [] : [{ label: 'appointmentsInWay' as const, value: count(of.needCover) }]),
];

/** With how many need cover: another number since the card was made is another card. */
const expectOf = ({ staffId, start, end }: TimeOff, of: Reviewed | null): TaskExpect => ({ staff: staffId, start, end, ...(of?.needCover === undefined ? {} : { needCover: of.needCover }) });

const timeOffRecord = createdRecord<'staffTimeOff', TimeOff, Reviewed>({
  table: 'staffTimeOff',
  parse: (ctx, { staffId, start, end, label }): TimeOff | null =>
    typeof staffId === 'string' && typeof start === 'number' && typeof end === 'number' && typeof label === 'string'
      ? { staffId: storedId(ctx, 'staff', staffId), start, end, label } : null,
  snapshot: timeOffSnapshot,
  review,
  subject: async (ctx, timeOff) => ({ person: await ctx.db.get(timeOff.staffId) }),
  create: async (ctx, email, _of, timeOff) => createTimeOff(ctx, email, await requirePerson(ctx, timeOff.staffId), timeOff),
  remove: deleteTimeOff,
  rows: timeOffRows,
  state: { label: 'timeOffState', made: 'recorded' },
  expect: expectOf,
});

// ---------- Read tool ----------

const findStaffTimeOff: StaffReadTool = {
  name: 'find_staff_time_off',
  description: 'Finds staff by name (part of it is enough), or lists them with no query. Each: staff_id, name and their time off that has not ended (first_day, last_day, times when not whole days, reason). Up to 10 people; more true means there are others. No contact details.',
  annotations: READ_FLAGS,
  args: v.object({ query: v.optional(v.string()) }),
  toolParameters: { type: 'object', properties: { query: { type: 'string', description: 'Part of a name.' } }, required: [], additionalProperties: false },
  async read(ctx, _actor, input) {
    const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : '';
    const staff = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(STAFF_SCAN + 1);
    const found = staff.filter(person => person.name.toLowerCase().includes(query));
    const now = Date.now();
    const people = await Promise.all(found.slice(0, LISTED).map(async person => {
      // As in the booking checks: time off still running started within the longest time off allowed.
      const rows = await ctx.db.query('staffTimeOff')
        .withIndex('by_staff_start', q => q.eq('staffId', person._id).gt('start', now - TIME_OFF_LOOKBACK)).take(100);
      const upcoming = rows.filter(row => row.end > now).slice(0, UPCOMING_PER_PERSON).map(row => {
        const { from, to, startTime, endTime } = timeOffInput(row);
        return { first_day: from, last_day: to, ...(startTime ? { start_time: startTime } : {}), ...(endTime ? { end_time: endTime } : {}), reason: scrubValue(row.label) };
      });
      return { staff_id: person._id, name: person.name, time_off: upcoming };
    }));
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
  description: "Record a staff member's time off (leave, sick day, a few hours away) so they can't be booked then. Find them and their upcoming time off with find_staff_time_off; if it already covers those days, say so instead. Leave the times out for whole days. It saves also over booked appointments; the card says how many then need another therapist, on the calendar.",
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
    const reviewed = await review(ctx, timeOff);
    return { rows: timeOffRows(reviewed, timeOff), expect: expectOf(timeOff, reviewed) };
  },
  run: (ctx, actor, request) => timeOffRecord.make(ctx, actor.email, toTimeOff(request)),
  reverse: timeOffRecord.reverse,
});
