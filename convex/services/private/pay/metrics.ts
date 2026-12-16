import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { DAY_MS } from '../../../shared/time';
import {
  firstVisits, isRebook, monthValues, monthWindow, startedOn,
  type MetricAppointment, type MetricSettings, type MonthMetricValues,
} from '../../../shared/staffPay/metrics';

/**
 * Read bounds per person-month. Beyond any of them the result is `partial` and the UI says some
 * visits weren't counted. `lookbackRows` caps the rows one guest's look-back may scan.
 */
export const METRIC_BOUNDS = { appointments: 600, lookbacks: 300, lookbackRows: 20 };
type MetricBounds = typeof METRIC_BOUNDS;

export type MonthMetricsResult = { values: MonthMetricValues; partial: boolean };

/** The metric windows in force. */
export const metricSettings: (ctx: Pick<QueryCtx, 'db'>) => Promise<MetricSettings> = async () => {
  // Staff pay PR5 reads these from the pay programme (payProgrammeAt(...).metrics).
  return { rebookWindowDays: 60, lateCancelHours: 24 };
};

/** Up to `limit` of the person's appointments with this status that start in `[from, to)`; `cut` when more exist. */
async function appointmentsIn(ctx: Pick<QueryCtx, 'db'>, staffId: Id<'staff'>, status: 'completed' | 'cancelled', from: number, to: number, limit: number) {
  const rows = await ctx.db.query('appointments')
    .withIndex('by_staffId_and_status_and_start', q => q.eq('staffId', staffId).eq('status', status).gte('start', from).lt('start', to))
    .take(limit + 1);
  return { rows: rows.slice(0, limit), cut: rows.length > limit };
}

/**
 * The guest's latest completed visit with the same person in the window before `visit`, newest first.
 * `undefined` when the scan stopped at its row cap before finding one or proving there is none.
 */
async function previousVisit(ctx: Pick<QueryCtx, 'db'>, visit: MetricAppointment & { attendeeId: Id<'customers'> }, settings: MetricSettings, rowCap: number): Promise<MetricAppointment | null | undefined> {
  const rows = await ctx.db.query('appointments')
    .withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', visit.attendeeId).gte('start', visit.start - settings.rebookWindowDays * DAY_MS).lt('start', visit.start))
    .order('desc')
    .take(rowCap);
  const found = rows.find(row => isRebook(visit, row, settings.rebookWindowDays));
  if (found) return found;
  return rows.length < rowCap ? null : undefined;
}

/**
 * One person's values for a resort month (`YYYY-MM`), by appointment start. Reads are bounded
 * (`METRIC_BOUNDS`); `partial` says some rows weren't read. Staff pay PR5 adds the ledger-based values.
 */
export async function monthMetrics(
  ctx: Pick<QueryCtx, 'db'>,
  { staff, month, settings, bounds }: { staff: Doc<'staff'>; month: string; settings: MetricSettings; bounds?: Partial<MetricBounds> },
): Promise<MonthMetricsResult> {
  const limits = { ...METRIC_BOUNDS, ...bounds };
  const { from, to } = monthWindow(month);
  const completed = await appointmentsIn(ctx, staff._id, 'completed', from, to, limits.appointments);
  const cancelled = await appointmentsIn(ctx, staff._id, 'cancelled', from, to, limits.appointments);
  let partial = completed.cut || cancelled.cut;
  const guests = firstVisits(completed.rows);
  if (guests.length > limits.lookbacks) partial = true;
  const checked = guests.slice(0, limits.lookbacks);
  const previous: MetricAppointment[] = [];
  for (const guest of checked) {
    const found = await previousVisit(ctx, guest, settings, limits.lookbackRows);
    if (found === undefined) partial = true;
    else if (found) previous.push(found);
  }
  const values = monthValues({
    staffId: staff._id, month, firstDay: startedOn(staff), settings,
    appointments: [...completed.rows, ...cancelled.rows], previous, rebookGuests: checked.length,
  });
  return { values, partial };
}

/**
 * Writes the person's snapshot for the month, keyed by (month, staffId). A final row is only
 * rewritten to finalize it again, never by a daily (not final) run.
 */
export async function upsertSnapshot(ctx: MutationCtx, staffId: Id<'staff'>, month: string, result: MonthMetricsResult, final: boolean): Promise<'inserted' | 'updated' | 'kept'> {
  const row = await ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique();
  const fields = { values: result.values, partial: result.partial, final, computedAt: Date.now() };
  if (!row) {
    await ctx.db.insert('staffMonthMetrics', { staffId, month, ...fields });
    return 'inserted';
  }
  if (row.final && !final) return 'kept';
  await ctx.db.patch(row._id, fields);
  return 'updated';
}
