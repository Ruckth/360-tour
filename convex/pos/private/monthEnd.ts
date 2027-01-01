import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { flags } from '../../lib/env';
import { addDays } from '../../shared/dates';
import { openGaps } from './paperGaps';
import { taxPapersOn } from './taxPapers';

/* What the till answers for the list of what is left of a month (marketing/monthEnd). */

type Window = { from: number; to: number };

/** Bills with something on them, begun in the month and still not paid: how many, and the oldest. Reads `most` + 1 at most. */
export async function unpaidBills(ctx: QueryCtx, { from, to }: Window, most: number) {
  const read = await ctx.db.query('orders')
    .withIndex('by_hasItems_and_status_and_updatedAt', q => q.eq('hasItems', true).eq('status', 'draft').gte('updatedAt', from)).take(most + 1);
  const bills = read.filter(order => order.createdAt >= from && order.createdAt < to).sort((a, b) => a.createdAt - b.createdAt);
  return { count: bills.length, more: read.length > most, oldest: bills[0]?._id ?? null } satisfies { count: number; more: boolean; oldest: Id<'orders'> | null };
}

/** Papers of the month or before that are missing or wait for someone (Customer settings › Receipts); null while that page is off. */
export async function papersMissing(ctx: QueryCtx, { to }: Window): Promise<number | null> {
  if (!flags.customerVisit()) return null;
  const taxOn = taxPapersOn();
  return (await openGaps(ctx)).filter(gap => gap.at < to && (taxOn || gap.kind === 'copy')).length;
}

/**
 * Days of the month nobody counted the drawer on, from the first day it was ever counted. Null while the count is not in
 * use: nobody counted on any day of the month.
 */
export async function daysWithoutCount(ctx: QueryCtx, month: string, last: string): Promise<string[] | null> {
  const first = await ctx.db.query('cashCounts').withIndex('by_day_and_sequence').first();
  const start = `${month}-01`;
  if (!first || first.day > last) return null;
  const days: string[] = [];
  for (let day = first.day > start ? first.day : start; day <= last; day = addDays(day, 1)) days.push(day);
  const counted = await Promise.all(days.map(day => ctx.db.query('cashCounts').withIndex('by_day_and_sequence', q => q.eq('day', day)).first()));
  return counted.some(Boolean) ? days.filter((_, index) => !counted[index]) : null;
}
