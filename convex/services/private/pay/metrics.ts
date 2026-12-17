import { flags } from '../../../lib/env';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { readBudget } from '../../../lib/readBudget';
import { DAY_MS } from '../../../shared/time';
import { unitsRounded } from '../../../shared/staffPay/commission';
import {
  firstVisits, monthValues, monthWindow, onTeam, rebookOf, startedOn,
  type MetricSettings, type MonthMetricValues,
} from '../../../shared/staffPay/metrics';
import type { MetricId } from '../../../shared/staffPay/programme';
import { payProgrammeAt } from './programme';

/**
 * Read caps per person-month: appointments per status in the month, and the person's completed
 * visits in the rebook window before it. Beyond a cap (or once the invocation's read budget is
 * spent) the result is `partial` and the UI says some visits weren't counted.
 */
export const METRIC_BOUNDS = { appointments: 600, lookbackVisits: 1200 };
type MetricBounds = typeof METRIC_BOUNDS;
/** People (and snapshot rows per month) one team scan reads. */
const TEAM_SCAN = 1000;

export type MonthMetricsResult = { values: MonthMetricValues; partial: boolean };

/** All pages of a snapshot run use the programme in force when it started. */
export async function metricSettings(ctx: QueryCtx, at = Date.now()): Promise<MetricSettings> {
  return (await payProgrammeAt(ctx, at)).programme.metrics;
}

/** Up to `cap` rows, counted against the invocation's read budget. `cut`: more rows exist, or the budget ran out first. */
export async function readCapped<T>(ctx: object, range: AsyncIterable<T>, cap: number): Promise<{ rows: T[]; cut: boolean }> {
  const budget = readBudget(ctx);
  const rows: T[] = [];
  if (!budget.range()) return { rows, cut: true };
  for await (const row of range) {
    if (!budget.document(row) || rows.length === cap) return { rows, cut: true };
    rows.push(row);
  }
  return { rows, cut: false };
}

/**
 * One person's values for a resort month (`YYYY-MM`), by appointment start. Reads are capped
 * (`METRIC_BOUNDS`) and counted against the invocation's read budget; `partial` says some rows
 * weren't read. Rebooks come from one read of the person's completed visits in the window before
 * the month; guests it can't decide count in neither part of the rate.
 */
export async function monthMetrics(
  ctx: Pick<QueryCtx, 'db'>,
  { staff, month, settings, bounds, metrics }: { staff: Doc<'staff'>; month: string; settings: MetricSettings; bounds?: Partial<MetricBounds>; metrics?: readonly MetricId[] },
): Promise<MonthMetricsResult> {
  const limits = { ...METRIC_BOUNDS, ...bounds };
  const { from, to } = monthWindow(month);
  const want = metrics ? new Set<MetricId>(metrics) : null;
  const needCompleted = !want || want.has('serviceSales') || want.has('servicesDone') || want.has('addOnRate') || want.has('rebookRate');
  const needCancelled = !want || want.has('lateCancels');
  const needRebook = !want || want.has('rebookRate');
  const needEntries = !want || want.has('retailSales') || want.has('packagesSold') || want.has('serviceSales') || want.has('servicesDone');
  const inMonth = (status: 'completed' | 'cancelled') => readCapped(ctx, ctx.db.query('appointments')
    .withIndex('by_staffId_and_status_and_start', q => q.eq('staffId', staff._id).eq('status', status).gte('start', from).lt('start', to)), limits.appointments);
  const completed = needCompleted ? await inMonth('completed') : { rows: [], cut: false };
  const cancelled = needCancelled ? await inMonth('cancelled') : { rows: [], cut: false };
  const guests = needRebook ? firstVisits(completed.rows) : [];
  // Newest first, so a cut keeps the visits closest to the month.
  const earlier = !needRebook || guests.length === 0 ? { rows: [], cut: false } : await readCapped(ctx, ctx.db.query('appointments')
    .withIndex('by_staffId_and_status_and_start', q => q.eq('staffId', staff._id).eq('status', 'completed').gte('start', from - settings.rebookWindowDays * DAY_MS).lt('start', from))
    .order('desc'), limits.lookbackVisits);
  const knownAfter = earlier.cut ? (earlier.rows[earlier.rows.length - 1]?.start ?? from) : undefined;
  const undecided = needRebook && guests.some(guest => rebookOf(guest, earlier.rows, settings.rebookWindowDays, knownAfter) === null);
  const values = monthValues({
    staffId: staff._id, month, firstDay: startedOn(staff), settings,
    appointments: [...completed.rows, ...cancelled.rows], previous: earlier.rows, previousKnownAfter: knownAfter,
  });
  let partial = completed.cut || cancelled.cut || undecided;
  if (flags.staffPay() && needEntries) {
    const entries = await readCapped(ctx, ctx.db.query('commissionEntries').withIndex('by_staffId_and_month_and_saleType',
      q => q.eq('staffId', staff._id).eq('month', month)), 4000);
    partial ||= entries.cut;
    values.retailSales = 0;
    values.packagesSold = 0;
    for (const entry of entries.rows) {
      if (entry.saleType === 'product') values.retailSales += entry.base;
      if (entry.saleType === 'package') values.packagesSold += entry.units;
      if (entry.saleType === 'service' && entry.lineId) {
        values.serviceSales += entry.base;
        values.servicesDone += entry.units;
      }
    }
    values.packagesSold = unitsRounded(values.packagesSold);
    values.servicesDone = unitsRounded(values.servicesDone);
  }
  return { values, partial };
}

async function snapshotRow(ctx: Pick<QueryCtx, 'db'>, staffId: Id<'staff'>, month: string) {
  const budget = readBudget(ctx);
  budget.range();
  const row = await ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique();
  if (row) budget.document(row);
  return row;
}

/** Writes the person's snapshot for the month, keyed by (month, staffId). A final row is never rewritten. */
export async function upsertSnapshot(ctx: MutationCtx, staffId: Id<'staff'>, month: string, result: MonthMetricsResult, final: boolean): Promise<'inserted' | 'updated' | 'kept'> {
  return writeSnapshot(ctx, staffId, month, result, final, await snapshotRow(ctx, staffId, month));
}

async function writeSnapshot(ctx: MutationCtx, staffId: Id<'staff'>, month: string, result: MonthMetricsResult, final: boolean, row: Doc<'staffMonthMetrics'> | null) {
  const fields = { values: result.values, partial: result.partial, final, computedAt: Date.now() };
  if (!row) {
    await ctx.db.insert('staffMonthMetrics', { staffId, month, ...fields });
    return 'inserted';
  }
  if (row.final) return 'kept';
  await ctx.db.patch(row._id, fields);
  return 'updated';
}

/**
 * Snapshots one month for the people on the team then (`onTeam`), in creation order after `cursor`
 * (the last handled person's `_creationTime`), skipping people whose row is already final. Every read
 * counts against the invocation's read budget. Once it is spent the call stops: a person whose reads
 * ran out after someone else was handled in this call is left for the next call, while the call's
 * first person is written (as partial and provisional) so each call makes progress. A person whose numbers can't be
 * computed is logged and skipped. Returns where to continue, or null when the month is done.
 */
export async function snapshotMonthPage(ctx: MutationCtx, { month, final, cursor, runAt }: { month: string; final: boolean; cursor: string | null; runAt?: number }): Promise<string | null> {
  const budget = readBudget(ctx);
  const settings = await metricSettings(ctx, runAt);
  const after = cursor === null ? null : Number(cursor);
  let last = cursor;
  budget.range();
  for await (const staff of ctx.db.query('staff').withIndex('by_creation_time', q => after === null ? q : q.gt('_creationTime', after))) {
    if (budget.exhausted && last !== cursor) return last;
    budget.document(staff);
    const handled = String(staff._creationTime);
    if (!onTeam(staff, month)) {
      last = handled;
      continue;
    }
    const existing = await snapshotRow(ctx, staff._id, month);
    if (budget.exhausted && last !== cursor) return last;
    if (existing?.final) {
      last = handled;
      continue;
    }
    let result: MonthMetricsResult;
    try {
      result = await monthMetrics(ctx, { staff, month, settings });
    } catch (error) {
      console.error(`Staff pay metrics: skipped ${staff._id} for ${month}`, error);
      last = handled;
      continue;
    }
    if (budget.exhausted && last !== cursor) return last;
    await writeSnapshot(ctx, staff._id, month, result, final && !budget.exhausted, existing);
    last = handled;
  }
  return null;
}

/** The months where someone on the team then has no final snapshot yet. All of them when the scan is cut. */
export async function monthsMissingFinal(ctx: Pick<QueryCtx, 'db'>, months: readonly string[]): Promise<string[]> {
  if (months.length === 0) return [];
  const team = await readCapped(ctx, ctx.db.query('staff'), TEAM_SCAN);
  if (team.cut) return [...months];
  const missing: string[] = [];
  for (const month of months) {
    const expected = team.rows.filter(staff => onTeam(staff, month));
    if (expected.length === 0) continue;
    const rows = await readCapped(ctx, ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', month)), TEAM_SCAN);
    const final = new Set(rows.rows.filter(row => row.final).map(row => row.staffId));
    if (rows.cut || expected.some(staff => !final.has(staff._id))) missing.push(month);
  }
  return missing;
}
