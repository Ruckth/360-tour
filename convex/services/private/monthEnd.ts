import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { monthWindow } from '../../shared/staffPay/metrics';
import { onPayTeam } from '../../shared/staffPay/month';
import { MONTH_PEOPLE_LIMIT, payMonthRow } from './pay/months';

/* What services answers for the list of what is left of a month (marketing/monthEnd). */

const STILL_OPEN = ['booked', 'arrived', 'in_service'] as const;

/** Visits of the month nobody closed, the oldest first; `most` + 1 of each kind at most. */
export async function openVisitsOf(ctx: QueryCtx, month: string, most: number): Promise<Doc<'appointments'>[]> {
  const { from, to } = monthWindow(month);
  const rows = await Promise.all(STILL_OPEN.map(status => ctx.db.query('appointments')
    .withIndex('by_status_and_end', q => q.eq('status', status).gte('end', from).lt('end', to)).take(most + 1)));
  return rows.flat().sort((a, b) => a.start - b.start);
}

/** Paid lines of the month nobody earns on (Pay › Month), `most` + 1 of each kind at most. */
export async function linesWithoutSeller(ctx: QueryCtx, month: string, most: number) {
  const { from, to } = monthWindow(month);
  const rows = await Promise.all((['seller', 'therapist'] as const).map(kind => ctx.db.query('commissionGaps')
    .withIndex('by_kind_and_paidAt', q => q.eq('kind', kind).gte('paidAt', from).lt('paidAt', to)).take(most + 1)));
  return rows.flat().length;
}

/** How far the month's pay is; null when nobody was on the pay team in it. */
export async function payOf(ctx: QueryCtx, month: string): Promise<Doc<'payMonths'>['status'] | null> {
  const row = await payMonthRow(ctx, month);
  if (row) return row.status;
  const [active, left] = await Promise.all([
    ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(MONTH_PEOPLE_LIMIT),
    ctx.db.query('staff').withIndex('by_status_and_archivedAt', q => q.eq('status', 'archived').gte('archivedAt', monthWindow(month).from)).take(MONTH_PEOPLE_LIMIT),
  ]);
  return [...active, ...left].some(person => onPayTeam(person, month)) ? 'open' : null;
}
