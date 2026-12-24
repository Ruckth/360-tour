import type { Doc, Id } from '../../../_generated/dataModel';
import type { QueryCtx } from '../../../_generated/server';
import { monthOf, shiftMonth } from '../../../shared/calendar';
import { SALE_TYPES, type PayProgramme, type SaleType } from '../../../shared/staffPay/programme';
import {
  amountThrough, byType, chartMonths, dailySeries, levelSince, ownRates, samePointLastMonth, typeSubtitle, type TypeTotals,
} from '../../../shared/staffPay/profile';
import { resortTodayIso } from '../../../shared/time';
import { progressFor } from './levels';
import { readCapped } from './metrics';
import { personMonthPay } from './months';
import { planAt, planRows } from './plans';
import { payProgrammeAt } from './programme';

/**
 * One person's pay as the profile and My pay show it: level and progress, this month's salary and commission by
 * type, bonuses, top-ups and adjustments, last month's total and status, the daily commission chart and their own
 * rates. Only this person's data. Month figures come from Pay › Month's own arithmetic (`personMonthPay`), so they
 * match the month report, and a closed or paid month is read as it was stored when it closed.
 */

/** Ledger rows read per person and month; more marks the result partial. */
const ENTRY_CAP = 2_000;

type Entry = Doc<'commissionEntries'>;

async function monthEntries(ctx: QueryCtx, staffId: Id<'staff'>, month: string) {
  return readCapped<Entry>(ctx, ctx.db.query('commissionEntries')
    .withIndex('by_staffId_and_month_and_saleType', q => q.eq('staffId', staffId).eq('month', month)), ENTRY_CAP);
}

/** The resort date someone started; without one, the day their staff record was created. */
export const hireDateOf = (person: Doc<'staff'>) => person.hireDate ?? resortTodayIso(person.createdAt);

const levelView = ({ id, name, metal }: PayProgramme['levels'][number]) => ({ id, name, metal });

/** Level card, ladder and this month's progress toward the next level. No rates or suggested salaries. */
export async function personLevel(ctx: QueryCtx, staff: Doc<'staff'>, rows: Doc<'staffPayPlans'>[], programme: PayProgramme, today: string) {
  const progress = await progressFor(ctx, staff._id);
  const current = progress?.level ?? null;
  const ladder = programme.levels.map(levelView);
  return {
    current: current ? levelView(current) : null,
    since: current ? levelSince(rows, today, current.id) ?? hireDateOf(staff) : null,
    ladder,
    heldIndex: current ? ladder.findIndex(level => level.id === current.id) : -1,
    next: progress?.next ? levelView(progress.next) : null,
    monthsMet: progress?.monthsMet ?? 0,
    monthsNeeded: progress?.monthsNeeded ?? 0,
    settling: progress?.settling ?? false,
    conditions: (progress?.conditions ?? []).map(({ id, label, op, target, now, unit, met, info }) =>
      ({ id, label, op, target, now, unit, met, ...(info ? { info } : {}) })),
    note: progress?.note ?? null,
    partial: progress?.partial ?? false,
  };
}

const amounts = (totals: TypeTotals) => Object.fromEntries(SALE_TYPES.map(type => [type, totals[type].amount])) as Record<SaleType, number>;

/**
 * This month's and last month's pay for one person, with the chart only when `chart` is set. `lastMonth.status`:
 * open = not closed yet, closed = owed, paid = paid. `payLines`: this month's active bonus and adjustment lines.
 */
export async function personPay(ctx: QueryCtx, staff: Doc<'staff'>, now: number, { chart }: { chart: boolean }) {
  const staffId = staff._id;
  const today = resortTodayIso(now);
  const month = monthOf(today);
  const lastMonth = shiftMonth(month, -1);
  const { programme } = await payProgrammeAt(ctx, now);
  const rows = await planRows(ctx, staffId);
  const plan = planAt(rows, today, programme);
  const group = programme.groups.find(item => item.id === plan.groupId);

  const months = chart ? chartMonths(today) : [month, lastMonth];
  const read = new Map<string, Entry[]>();
  let partial = false;
  for (const key of new Set([month, lastMonth, ...months])) {
    const { rows: entries, cut } = await monthEntries(ctx, staffId, key);
    read.set(key, entries);
    partial ||= cut;
  }
  const thisMonth = read.get(month) ?? [];
  const previous = read.get(lastMonth) ?? [];
  const totals = byType(thisMonth);
  const commission = amounts(totals);
  const commissionTotal = SALE_TYPES.reduce((sum, type) => sum + totals[type].amount, 0);
  const subtitles = Object.fromEntries(SALE_TYPES.map(type => [type, typeSubtitle(type, totals[type].units, totals[type].base)])) as Record<SaleType, string>;
  const counts = Object.fromEntries(SALE_TYPES.map(type => [type, totals[type].units])) as Record<SaleType, number>;

  const pay = await personMonthPay(ctx, staff, month, { now, rows, commission });
  const last = await personMonthPay(ctx, staff, lastMonth, { now, rows, commission: amounts(byType(previous)) });
  return {
    today, programme, rows, plan,
    month: {
      month,
      salary: pay.salary,
      commission,
      commissionTotal,
      counts,
      bonus: pay.bonus,
      topUp: pay.topUp,
      adjustments: pay.adjustments,
      /** Salary figure + commission + bonuses + top-ups + adjustments, as Pay › Month totals the person. */
      paySoFar: pay.total,
      lastMonthSamePoint: amountThrough(previous, samePointLastMonth(today)),
    },
    payLines: pay.lines,
    lastMonth: { month: lastMonth, total: last.total, status: last.state },
    subtitles,
    daily: chart ? dailySeries(months.flatMap(key => read.get(key) ?? []), today) : [],
    rates: ownRates(group),
    partial: partial || pay.partial || last.partial,
  };
}
