import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { monthBounds } from '../../../shared/calendar';
import { addDays } from '../../../shared/dates';
import { refuse } from '../../../shared/refuse';
import { effectivePlan, localDateTimeUtc, localDayRange, planWorking, type Range } from '../../../shared/schedule';
import { dayPayAmount, dayPayLimit, dayPayStretches, quantityText, quantityWords, ratedSegments, type DayPayStretch, type RosterDay } from '../../../shared/staffPay/dayPay';
import { closable, onPayTeam, paidThrough, salarySegments } from '../../../shared/staffPay/month';
import { bahtText } from '../../../shared/referralProgram';
import { resortTodayIso } from '../../../shared/time';
import { patternsForRange } from '../rosterHistory';
import { overlappingTimeOff } from '../serviceSlots';
import { insertAdjustment, requireOpenMonth } from './adjustments';
import { checkMonth, monthName, monthPayLines, payMonthRow } from './months';
import { planRows } from './plans';

/**
 * Day and hour pay from the roster, for someone paid by the day or hour in a month that has ended and is still open. It is
 * only a suggestion: the owner sees the sum, may change the number, and confirming makes one pay line. Pay by the day is
 * never added by itself.
 */

/** Their days of the month as the roster has them, with time off: from the hire date they were given, to the day they left. */
async function rosterDays(ctx: QueryCtx, staff: Doc<'staff'>, month: string) {
  const bounds = monthBounds(month), hired = staff.hireDate, through = paidThrough(staff);
  const first = hired !== undefined && hired > bounds.startDate ? hired : bounds.startDate;
  const last = through !== null && through < bounds.endDate ? through : bounds.endDate;
  if (first > last) return [];
  const pattern = (await patternsForRange(ctx, [staff], first, last)).get(staff._id)!;
  const overrides = new Map((await ctx.db.query('staffDays').withIndex('by_staff_date', q => q.eq('staffId', staff._id).gte('date', first).lte('date', last)).take(31)).map(row => [row.date, row]));
  const off: Range[] = [];
  for await (const row of overlappingTimeOff(ctx, staff._id, localDayRange(first)[0], localDayRange(last)[1])) off.push([row.start, row.end]);
  const days: RosterDay[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    const override = overrides.get(date), evidence = pattern(date), plan = effectivePlan(evidence.pattern, date, override);
    days.push({ date, working: planWorking(date, plan), off, known: !!override || evidence.historyKnown,
      breaks: plan.breaks.map((row): Range => [localDateTimeUtc(date, row.start), localDateTimeUtc(date, row.end)]) });
  }
  return days;
}

const addedLine = (lines: readonly Doc<'payLines'>[]) => lines.find(line => line.origin === 'roster');

/** What the roster suggests for one person, or null when there is nothing to suggest: no day or hour rate, or a month still running or closed. */
export async function suggestDayPay(ctx: QueryCtx, { staffId, month, now }: { staffId: Id<'staff'>; month: string; now: number }) {
  checkMonth(month);
  const staff = await ctx.db.get(staffId);
  const row = await payMonthRow(ctx, month);
  if (!staff || !closable(month, resortTodayIso(now)) || (row && row.status !== 'open') || !onPayTeam(staff, month)) return null;
  const segments = salarySegments(await planRows(ctx, staffId), month, paidThrough(staff));
  if (!ratedSegments(segments).length) return null;
  const days = await rosterDays(ctx, staff, month);
  const stretches = dayPayStretches(segments, days);
  const rated = days.filter(day => stretches.some(({ from, to }) => day.date >= from && day.date <= to));
  return {
    stretches,
    /** Days the roster has no record for: the shift shown for them is today's weekly pattern. */
    unknown: rated.filter(day => !day.known).length,
    added: !!addedLine((await monthPayLines(ctx, staffId, month)).rows),
  };
}

const sumText = (row: Pick<DayPayStretch, 'rate' | 'quantity'>) => `${quantityText(row.quantity)} × ${bahtText(row.rate)} = ${bahtText(dayPayAmount(row))}`;

/** The confirmed days or hours as one pay line. The rates are read again, so an old screen never pays an old rate. */
export async function addDayPay(ctx: MutationCtx, args: {
  staffId: Id<'staff'>; month: string; stretches: Pick<DayPayStretch, 'from' | 'unit' | 'rate' | 'quantity'>[]; actor: string;
}) {
  const { staffId, month, actor } = args;
  await requireOpenMonth(ctx, month);
  const found = await suggestDayPay(ctx, { staffId, month, now: Date.now() });
  if (!found) refuse('NO_DAY_PAY', `Day pay can be added once ${monthName(month)} has ended, for someone paid by the day or hour.`);
  if (found.added) refuse('DAY_PAY_ADDED', `Day pay for ${monthName(month)} is already added. Remove that line first.`);
  if (args.stretches.length !== found.stretches.length || found.stretches.some((row, i) => {
    const given = args.stretches[i]!;
    return given.from !== row.from || given.unit !== row.unit || given.rate !== row.rate;
  })) refuse('STALE_DAY_PAY', 'Their day or hour rate changed. Check the numbers again.');
  const rows = found.stretches.map((row, i) => ({ ...row, quantity: args.stretches[i]!.quantity }));
  for (const row of rows) {
    if (!Number.isInteger(row.quantity) || row.quantity < 0 || row.quantity > dayPayLimit(row)) refuse('INVALID_QUANTITY', `Enter 0–${quantityText(dayPayLimit(row))} ${row.unit}s.`);
  }
  const paid = rows.filter(row => row.quantity);
  return insertAdjustment(ctx, {
    staffId, month, actor, origin: 'roster', amount: rows.reduce((sum, row) => sum + dayPayAmount(row), 0),
    label: `${rows.every(row => row.unit === 'hour') ? 'Hour' : 'Day'} pay · ${paid.map(row => quantityWords(row.quantity, row.unit)).join(' + ')}`.slice(0, 60),
    reason: paid.map(sumText).join('; ').slice(0, 300) || 'Nothing to pay',
  });
}
