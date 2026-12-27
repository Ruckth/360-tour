import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import { addDays, isIsoDate, MAX_STAY_NIGHTS, nightsBetween } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortTodayIso } from '../../../shared/time';
import {
  choice, count, createdRecord, date, defineStaffTask, READ_FLAGS, type StaffReadTool, storedId, type TaskExpect, type TaskReadCtx, text,
} from '../../../concierge/aiTaskContract';
import { assertStayDates, assertStayFree } from '../bookingWrites';
import { createDateBlock, deleteDateBlock } from '../dateBlockWrites';
import { blockReason, dateBlockSnapshot } from '../stays';
import { firstTakenNights, takenNights } from '../takenNights';

/**
 * Ask AI task: block one villa's dates, as the calendar's "Block dates" does. The owner gives the first and the last
 * night; the villa is free again for check-in the day after the last night. It refuses when a night is already taken and
 * says by what. Undo removes exactly that block while it is unchanged; redo blocks the same nights again.
 */

const KIND = 'block_villa_dates';
/** The read tool's default window, and the most days it covers. */
const DEFAULT_DAYS = 60;
const MAX_DAYS = 366;
const VILLAS_LISTED = 30;

const args = v.object({
  villa_id: v.id('properties'),
  first_night: v.string(),
  last_night: v.string(),
  reason: v.string(),
});

/** A block's nights as stored: [start, end), `end` being the day the villa is free for check-in again. */
type Block = { propertyId: Id<'properties'>; start: string; end: string; reason: string };

function toBlock(request: typeof args.type): Block {
  if (!isIsoDate(request.first_night) || !isIsoDate(request.last_night)) refuse('invalid_args', 'Enter the first and last night as YYYY-MM-DD.');
  if (request.last_night < request.first_night) refuse('invalid_date_range', 'The last night must be on or after the first night.');
  const end = addDays(request.last_night, 1);
  if (nightsBetween(request.first_night, end) > MAX_STAY_NIGHTS) refuse('range_too_long', `Block at most ${MAX_STAY_NIGHTS} nights at a time.`);
  assertStayDates(request.first_night, end, { allowPastCheckIn: true });
  return { propertyId: request.villa_id, start: request.first_night, end, reason: blockReason(request.reason) };
}

const TAKEN = {
  stay: ['dates_have_stay', 'a booked stay'],
  hold: ['dates_have_stay', 'a held stay'],
  block: ['dates_have_block', 'another date block'],
  night: ['dates_have_block', 'a blocked night'],
  import: ['dates_have_import', 'a night imported from a calendar feed'],
} as const;

/** Refuses a range with a night already taken, naming what has it and which nights; never a guest. */
async function requireFreeNights(ctx: TaskReadCtx, { propertyId, start, end }: Block) {
  const taken = await firstTakenNights(ctx, propertyId, start, end);
  if (taken === 'unchecked') refuse('dates_unchecked', 'There are too many blocks to check these dates safely. Use the calendar.');
  if (taken) {
    const [code, what] = TAKEN[taken.kind];
    const nights = { from: taken.from, to: addDays(taken.checkout, -1) };
    refuse(code, `Those dates overlap ${what} (nights ${nights.from} to ${nights.to}). Pick other nights.`, nights);
  }
  // The calendar's own rule has the last word.
  await assertStayFree(ctx, propertyId, start, end);
}

async function requireVilla(ctx: Pick<TaskReadCtx, 'db'>, id: Id<'properties'>) {
  const villa = await ctx.db.get(id);
  if (!villa) refuse('not_found', 'Villa not found.');
  return villa;
}

async function review(ctx: TaskReadCtx, block: Block) {
  const villa = await requireVilla(ctx, block.propertyId);
  await requireFreeNights(ctx, block);
  return villa;
}

const blockRows = (villa: Doc<'properties'> | null, block: Block): [CardRow, ...CardRow[]] => [
  { label: 'blockVilla', value: villa ? text(villa.name) : choice('none') },
  { label: 'firstNight', value: date(block.start) },
  { label: 'lastNight', value: date(addDays(block.end, -1)) },
  { label: 'openAgain', value: date(block.end) },
  { label: 'nightsBlocked', value: count(nightsBetween(block.start, block.end)) },
  { label: 'reason', value: text(block.reason) },
];

const expectOf = (block: Block): TaskExpect => ({ villa: block.propertyId, start: block.start, end: block.end });

const dateBlock = createdRecord({
  table: 'dateBlocks',
  parse: (ctx, { propertyId, start, end, reason }): Block | null =>
    typeof propertyId === 'string' && typeof start === 'string' && typeof end === 'string' && typeof reason === 'string'
      ? { propertyId: storedId(ctx, 'properties', propertyId), start, end, reason } : null,
  snapshot: dateBlockSnapshot,
  review,
  subject: (ctx, block) => ctx.db.get(block.propertyId),
  create: (ctx, email, _villa, block) => createDateBlock(ctx, email, block),
  remove: deleteDateBlock,
  rows: blockRows,
  state: { label: 'blockState', made: 'blocked' },
  expect: expectOf,
});

// ---------- Read tool ----------

const villaCalendar: StaffReadTool = {
  name: 'find_villa_calendar',
  description: `The villas with their villa_id, and what already takes nights in a date range: booked stays, date blocks, nights imported from other calendars and other_taken_nights (held for a booking that is not paid yet, or blocked another way). No guest names or contacts. Each entry has first_night and last_night (the villa is free for check-in the day after last_night). Without dates it covers ${DEFAULT_DAYS} days from today; at most ${MAX_DAYS} days.`,
  annotations: READ_FLAGS,
  args: v.object({ from: v.optional(v.string()), to: v.optional(v.string()), villa_id: v.optional(v.string()) }),
  toolParameters: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'First night to look at (YYYY-MM-DD). Today when left out.' },
      to: { type: 'string', description: 'Last night to look at (YYYY-MM-DD).' },
      villa_id: { type: 'string', description: 'Only this villa. Leave it out for all villas.' },
    },
    required: [],
    additionalProperties: false,
  },
  async read(ctx, _actor, input) {
    const from = typeof input.from === 'string' ? input.from : resortTodayIso();
    if (!isIsoDate(from)) refuse('invalid_args', 'Enter dates as YYYY-MM-DD.');
    const last = typeof input.to === 'string' ? input.to : addDays(from, DEFAULT_DAYS - 1);
    if (!isIsoDate(last) || last < from) refuse('invalid_args', 'Enter a last night on or after the first.');
    const end = addDays(last, 1) < addDays(from, MAX_DAYS) ? addDays(last, 1) : addDays(from, MAX_DAYS);
    let villas: Doc<'properties'>[];
    if (typeof input.villa_id === 'string') {
      const id = ctx.db.normalizeId('properties', input.villa_id);
      if (!id) refuse('not_found', 'Villa not found.');
      villas = [await requireVilla(ctx, id)];
    } else {
      villas = (await ctx.db.query('properties').take(100)).filter(villa => villa.status !== 'archived');
    }
    const nights = ({ start, end: checkout }: { start: string; end: string }) => ({ first_night: start, last_night: addDays(checkout, -1) });
    const listed = await Promise.all(villas.slice(0, VILLAS_LISTED).map(async villa => {
      const { stays, blocks, importedNights, otherNights } = await takenNights(ctx, villa._id, from, end);
      return { villa_id: villa._id, name: villa.name, stays: stays.map(nights), blocks: blocks.map(nights), imported_nights: importedNights, other_taken_nights: otherNights };
    }));
    return { from, to: addDays(end, -1), villas: listed, more_villas: villas.length > VILLAS_LISTED };
  },
};

export const blockVillaDates = defineStaffTask({
  kind: KIND,
  op: 'create',
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Block the dates of one villa so nobody can book them (owner stay, repairs). Give the first and the last night blocked: "block the 3rd to the 5th" means nights of the 3rd, 4th and 5th, free again for check-in on the 6th; if the owner may have meant the 5th as the checkout day, ask. Find the villa and what already takes its dates with find_villa_calendar.',
  notFor: 'Never books a guest, moves or cancels a stay, or changes prices.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      villa_id: { type: 'string', description: 'The villa (from find_villa_calendar).' },
      first_night: { type: 'string', description: 'The first night blocked (YYYY-MM-DD).' },
      last_night: { type: 'string', description: 'The last night blocked (YYYY-MM-DD). The same as first_night for one night.' },
      reason: { type: 'string', description: "Why, in the owner's words. Up to 200 characters." },
    },
    required: ['villa_id', 'first_night', 'last_night', 'reason'],
    additionalProperties: false,
  },
  readTools: [villaCalendar],
  async preview(ctx, _actor, request) {
    const block = toBlock(request);
    const villa = await review(ctx, block);
    return { rows: blockRows(villa, block), expect: expectOf(block) };
  },
  run: (ctx, actor, request) => dateBlock.make(ctx, actor.email, toBlock(request)),
  reverse: dateBlock.reverse,
});
