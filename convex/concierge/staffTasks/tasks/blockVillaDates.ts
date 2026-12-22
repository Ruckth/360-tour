import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import {
  assertStayDates, assertStayFree, blockReason, blocksNewBookings, createDateBlock, dateBlockSnapshot, deleteDateBlock,
  findBlockingNight, findOverlappingBookings, scanOverlappingDateBlocks,
} from '../../../bookings/model';
import { addDays, isIsoDate, nightsBetween } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortTodayIso } from '../../../shared/time';
import { refuseChangedSince } from '../lifecycle';
import { defineStaffTask, readOnlyCtx, type StaffReadTool, type TaskReadCtx } from '../task';
import type { StaffTaskUndo, TaskExpect } from '../validators';
import { choice, count, date, storedId, text } from './marketingParts';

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
  assertStayDates(request.first_night, end, { allowPastCheckIn: true });
  return { propertyId: request.villa_id, start: request.first_night, end, reason: blockReason(request.reason) };
}

/** Refuses a range with a night already taken, naming what has it and which nights; never a guest. */
async function requireFreeNights(ctx: TaskReadCtx, { propertyId, start, end }: Block) {
  const taken = (code: string, what: string, from: string, checkout: string): never => {
    const to = addDays(checkout, -1);
    refuse(code, `Those dates overlap ${what} (nights ${from} to ${to}). Pick other nights.`, { from, to });
  };
  const stay = (await findOverlappingBookings(ctx, propertyId, start, end)).find(blocksNewBookings);
  if (stay) taken('dates_have_stay', 'a booked stay', stay.checkIn, stay.checkOut);
  const { blocks, complete } = await scanOverlappingDateBlocks(ctx, propertyId, start, end);
  if (blocks[0]) taken('dates_have_block', 'another date block', blocks[0].start, blocks[0].end);
  if (!complete) refuse('dates_unchecked', 'There are too many blocks to check these dates safely. Use the calendar.');
  const night = await findBlockingNight(ctx, propertyId, start, end);
  if (night) {
    if (night.bookingId) {
      const held = await ctx.db.get(night.bookingId);
      taken('dates_have_stay', 'a held stay', held?.checkIn ?? night.date, held?.checkOut ?? addDays(night.date, 1));
    }
    taken(night.icalSourceId ? 'dates_have_import' : 'dates_have_block', night.icalSourceId ? 'a night imported from a calendar feed' : 'a blocked night', night.date, addDays(night.date, 1));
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

const blockRows = (villa: Doc<'properties'> | null, block: Block): CardRow[] => [
  { label: 'blockVilla', value: villa ? text(villa.name) : choice('none') },
  { label: 'firstNight', value: date(block.start) },
  { label: 'lastNight', value: date(addDays(block.end, -1)) },
  { label: 'openAgain', value: date(block.end) },
  { label: 'nightsBlocked', value: count(nightsBetween(block.start, block.end)) },
  { label: 'reason', value: text(block.reason) },
];

const expectOf = (block: Block): TaskExpect => ({ villa: block.propertyId, start: block.start, end: block.end });

/** `remove` takes the named block off (the undo); `add` puts the same nights back (the redo). */
type Step = { action: 'remove' | 'add'; id: string; createdAt: number; block: Block };

const blockUndo = ({ action, id, createdAt, block }: Step): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'dateBlocks', id, revisionAfter: createdAt, before: { action, ...block } }] });

function readStep(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Step {
  const target = undo.type === 'fields' && undo.targets.length === 1 ? undo.targets[0] : undefined;
  const { action, propertyId, start, end, reason } = target?.before ?? {};
  if (target?.table !== 'dateBlocks' || (action !== 'remove' && action !== 'add') || typeof propertyId !== 'string'
    || typeof start !== 'string' || typeof end !== 'string' || typeof reason !== 'string') {
    refuse('invalid_args', 'This undo does not match its change.');
  }
  return { action, id: target.id, createdAt: target.revisionAfter, block: { propertyId: storedId(ctx, 'properties', propertyId), start, end, reason } };
}

/** The block as it is now: for a removal it must be exactly what the change made. */
async function reviewReverse(ctx: TaskReadCtx, undo: StaffTaskUndo) {
  const step = readStep(ctx, undo);
  if (step.action === 'add') return { step, villa: await review(ctx, step.block), current: null };
  const current = await ctx.db.get(storedId(ctx, 'dateBlocks', step.id));
  const now = current && dateBlockSnapshot(current);
  if (!current || !now || Object.entries(step.block).some(([key, value]) => now[key as keyof Block] !== value)) refuseChangedSince();
  return { step, villa: await ctx.db.get(step.block.propertyId), current };
}

// ---------- Read tool ----------

const villaCalendar: StaffReadTool = {
  name: 'find_villa_calendar',
  description: `The villas with their villa_id, and what already takes nights in a date range: booked stays, date blocks and nights imported from other calendars. No guest names or contacts. Each entry has first_night and last_night (the villa is free for check-in the day after last_night). Without dates it covers ${DEFAULT_DAYS} days from today; at most ${MAX_DAYS} days.`,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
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
    const nights = (start: string, checkout: string) => ({ first_night: start, last_night: addDays(checkout, -1) });
    const listed = [];
    for (const villa of villas.slice(0, VILLAS_LISTED)) {
      const stays = (await findOverlappingBookings(ctx, villa._id, from, end)).filter(blocksNewBookings)
        .map(booking => nights(booking.checkIn, booking.checkOut)).sort((a, b) => a.first_night.localeCompare(b.first_night));
      const { blocks } = await scanOverlappingDateBlocks(ctx, villa._id, from, end);
      const imported = (await ctx.db.query('availability')
        .withIndex('by_property_date', q => q.eq('propertyId', villa._id).gte('date', from).lt('date', end)).take(MAX_DAYS * 3))
        .filter(row => row.icalSourceId && row.status !== 'available');
      listed.push({
        villa_id: villa._id, name: villa.name, stays,
        blocks: blocks.map(block => nights(block.start, block.end)).sort((a, b) => a.first_night.localeCompare(b.first_night)),
        imported_nights: [...new Set(imported.map(row => row.date))].sort(),
      });
    }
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
  async run(ctx, actor, request) {
    const block = toBlock(request);
    const villa = await review(readOnlyCtx(ctx), block);
    const blockId = await createDateBlock(ctx, actor.email, block);
    const created = (await ctx.db.get(blockId))!;
    return {
      result: { rows: [{ label: 'blockVilla', value: text(villa.name) }, { label: 'blockState', value: choice('blocked') }] },
      undo: blockUndo({ action: 'remove', id: blockId, createdAt: created.createdAt, block }),
    };
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const { step, villa } = await reviewReverse(ctx, undo);
      const state: CardRow = step.action === 'remove'
        ? { label: 'blockState', before: choice('blocked'), value: choice('removed') }
        : { label: 'blockState', value: choice('blocked') };
      return { rows: [...blockRows(villa, step.block), state], expect: { action: step.action, ...expectOf(step.block) } };
    },
    async run(ctx, actor, undo) {
      const { step, villa, current } = await reviewReverse(readOnlyCtx(ctx), undo);
      let next: Step;
      if (current) {
        await deleteDateBlock(ctx, actor.email, current);
        next = { ...step, action: 'add' };
      } else {
        const id = await createDateBlock(ctx, actor.email, step.block);
        next = { action: 'remove', id, createdAt: (await ctx.db.get(id))!.createdAt, block: step.block };
      }
      return {
        result: { rows: [{ label: 'blockVilla', value: villa ? text(villa.name) : choice('none') }, { label: 'blockState', value: choice(current ? 'removed' : 'blocked') }] },
        undo: blockUndo(next),
      };
    },
  },
});
