import type { WithoutSystemFields } from 'convex/server';
import { compareValues, type Infer } from 'convex/values';
import { omit } from 'convex-helpers';
import type { Doc, Id, TableNames } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { reportGapSource } from '../../shared/marketingReport';
import { REPORT_TABLE_NAMES, sourcesOf, type ReportSource } from '../../shared/reportSources';
import { billRows, SaleNotMade, stayRows, visitRows, type SaleRow } from './saleRows';

/** Makes the stored report rows (`reportSales`, `commissionGaps`) of a bill, stay or visit again. */
type GapSource = Infer<typeof reportGapSource>;
export type Difference = { sourceId: ReportSource; report: Doc<'reportFixes'>['report']; was: number; now: number };

const net = (rows: readonly SaleRow[]) => rows[0]?.sale ? rows[0].sale.collected - rows[0].sale.refunded : 0;
const amounts = (rows: readonly { amount: number }[]) => rows.reduce((sum, row) => sum + row.amount, 0);

/** Makes the stored rows equal to `next`, touching only those that differ. Returns whether any did. */
async function store<T extends 'reportSales' | 'commissionGaps'>(ctx: MutationCtx, table: T, stored: Doc<T>[], next: WithoutSystemFields<Doc<T>>[]): Promise<boolean> {
  let changed = false;
  for (const [index, row] of next.entries()) {
    const before = stored[index];
    if (!before) await ctx.db.insert(table, row);
    else {
      if (compareValues(omit(before, ['_id', '_creationTime']) as never, row as never) === 0) continue;
      await ctx.db.replace(before._id as Id<TableNames>, row as never);
    }
    changed = true;
  }
  for (const row of stored.slice(next.length)) { await ctx.db.delete(row._id as Id<TableNames>); changed = true; }
  return changed;
}

/** The reports name it until its rows are made. */
export async function listFailed(ctx: MutationCtx, id: ReportSource) {
  if (!await ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', id)).first()) await ctx.db.insert('reportGaps', { failed: id });
}

/**
 * Makes every stored row of one bill, stay or visit from its records. Safe to repeat: the rows depend on nothing but
 * the records. Answers what was different. Everything is read at once: this runs inside the payment.
 */
export async function remakeSource(ctx: MutationCtx, sourceId: ReportSource): Promise<Difference[]> {
  const bookingId = ctx.db.normalizeId('bookings', sourceId), orderId = ctx.db.normalizeId('orders', sourceId), visitId = ctx.db.normalizeId('appointments', sourceId);
  const [noted, sales, sellers, bill, other] = await Promise.all([
    ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', sourceId)).collect(),
    ctx.db.query('reportSales').withIndex('by_sourceId', q => q.eq('sourceId', sourceId)).collect(),
    orderId ? ctx.db.query('commissionGaps').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect() : [],
    orderId ? billRows(ctx, orderId) : null,
    bookingId ? stayRows(ctx, bookingId) : visitId ? visitRows(ctx, visitId) : [],
  ]);
  const found: Difference[] = [], next = bill?.sales ?? other, was = net(sales), wasSellers = amounts(sellers);
  for (const gap of noted) await ctx.db.delete(gap._id);
  if (await store(ctx, 'reportSales', sales.sort((a, b) => a.day < b.day ? -1 : 1), next)) found.push({ sourceId, report: 'marketing', was, now: net(next) });
  if (!bill) return found;
  if (await store(ctx, 'commissionGaps', sellers, bill.gaps)) found.push({ sourceId, report: 'missingSeller', was: wasSellers, now: amounts(bill.gaps) });
  // A refund on this bill counts on the visit instead when the bill itself counts nothing (recorded in error).
  for (const visit of bill.visits) {
    try { found.push(...await remakeSource(ctx, visit)); } catch (error) {
      // The visit is named by itself; this bill's own rows are right.
      if (!(error instanceof SaleNotMade)) throw error;
      await listFailed(ctx, visit);
    }
  }
  return found;
}

/** What a waiting name stands for: the bill of a changed row, or a stay whose villa changed with everything on it. */
export async function expand(ctx: QueryCtx, source: GapSource): Promise<ReportSource[]> {
  if ('id' in source) return [source.id];
  if ('row' in source) {
    const table = REPORT_TABLE_NAMES.find(name => ctx.db.normalizeId(name, source.row) !== null);
    const row = table && await ctx.db.get(source.row as Id<typeof table>);
    if (!table || !row) return [];
    const { sources, line } = sourcesOf(table, row);
    return line ? expand(ctx, { row: line }) : sources;
  }
  const { villa } = source;
  const [bills, payments, visits] = await Promise.all([
    ctx.db.query('orders').withIndex('by_bookingId_and_status', q => q.eq('bookingId', villa)).take(1000),
    ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', villa)).take(1000),
    ctx.db.query('appointments').withIndex('by_booking', q => q.eq('bookingId', villa)).take(1000),
  ]);
  return [...new Set<ReportSource>([villa, ...bills.map(row => row._id), ...payments.flatMap(row => row.orderId ? [row.orderId] : []), ...visits.map(row => row._id)])];
}
