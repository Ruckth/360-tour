import type { WithoutSystemFields } from 'convex/server';
import { compareValues, ConvexError, type Infer } from 'convex/values';
import { omit } from 'convex-helpers';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { reportGapSource } from '../../shared/marketingReport';
import { costTotal } from '../../shared/profitability';
import { REPORT_TABLE_NAMES, sourcesOf, type ReportDoc, type ReportSource } from '../../shared/reportSources';
import { isPaidDelivery, visitLines, type ProfitRow } from './profitRows';
import { billRows, SaleNotMade, stayRows, visitRows, type SaleRow } from './saleRows';

/** Makes the stored report rows (`reportSales`, `commissionGaps`, `profitLines`, `customerSpaHistory`) of a bill, stay, visit or customer again. */
type GapSource = Infer<typeof reportGapSource>;
export type Difference = { sourceId: ReportSource; report: Doc<'reportFixes'>['report']; was: number; now: number };

const net = (rows: readonly SaleRow[]) => rows[0]?.sale ? rows[0].sale.collected - rows[0].sale.refunded : 0;
const amounts = (rows: readonly { amount: number }[]) => rows.reduce((sum, row) => sum + row.amount, 0);

/** After the costs recorded on the visits themselves; one that is looked up when read isn't in it. */
const earnings = (rows: readonly ProfitRow[]) => rows.reduce((sum, { line }) => sum + (line ? line.revenue - (line.visit?.costs ? costTotal(line.visit.costs) : 0) : 0), 0);

type StoredTable = 'reportSales' | 'commissionGaps' | 'profitLines';
type Part = NonNullable<Doc<'reportGaps'>['part']>;
/** Makes the stored rows equal to `next`, touching only those that differ. Returns whether any did. */
async function store(ctx: MutationCtx, table: StoredTable, stored: Doc<StoredTable>[], next: WithoutSystemFields<Doc<StoredTable>>[]): Promise<boolean> {
  let changed = false;
  for (const [index, row] of next.entries()) {
    const before = stored[index];
    if (!before) await ctx.db.insert(table, row);
    else {
      if (compareValues(omit(before, ['_id', '_creationTime']) as never, row as never) === 0) continue;
      await ctx.db.replace(before._id, row);
    }
    changed = true;
  }
  for (const row of stored.slice(next.length)) { await ctx.db.delete(row._id); changed = true; }
  return changed;
}

/** The reports name it until its rows are made. `part`: only those rows, so that the other reports don't. */
export async function listFailed(ctx: MutationCtx, id: ReportSource, part?: Part) {
  const listed = await ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', id)).collect();
  if (!listed.some(gap => gap.part === undefined || gap.part === part)) await ctx.db.insert('reportGaps', { failed: id, ...(part ? { part } : {}) });
}

/** The records contradict each other or lack something, and say so. Nothing is written yet then: the rows stay as they were, and the source is listed. */
async function made<T>(id: ReportSource, rows: Promise<T>): Promise<T | null> {
  try { return await rows; } catch (error) {
    if (!(error instanceof SaleNotMade) && !(error instanceof ConvexError)) throw error;
    console.error('Reports: rows not made', id, error.name);
    return null;
  }
}

/**
 * A customer's history again for these days: each day is summed from their stored lines, the others stay. So a visit
 * costs the same whether its guest came once or a thousand times.
 */
async function remakeHistory(ctx: MutationCtx, customerId: Id<'customers'>, touched: ReadonlySet<string>) {
  const on = [...touched];
  const customer: ReportDoc<'customers'> | null = await ctx.db.get(customerId);
  const [stored, joined, ...lines] = await Promise.all([
    ctx.db.query('customerSpaHistory').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique(),
    customer?.mergedInto ? ctx.db.query('customerSpaHistory').withIndex('by_mergedInto', q => q.eq('mergedInto', customerId)).first() : null,
    ...on.map(day => ctx.db.query('profitLines').withIndex('by_customerId_and_day', q => q.eq('customerId', customerId).eq('day', day)).collect()),
  ]);
  const days = [...stored?.days.filter(({ day }) => !touched.has(day)) ?? [], ...on.flatMap((day, index) => {
    const found = lines[index]!.flatMap(({ line }) => line ?? []);
    return found.length ? [{ day, amount: found.reduce((sum, line) => sum + line.revenue, 0), ...(found.some(isPaidDelivery) ? { paid: true } : {}) }] : [];
  })].sort((a, b) => a.day < b.day ? -1 : 1);
  const next: WithoutSystemFields<Doc<'customerSpaHistory'>> | null = !days.length && !joined ? null : {
    customerId, name: customer?.name ?? 'Deleted customer', days, ...(days.length ? { lastDay: days[days.length - 1]!.day } : {}),
    // Every merge writes both.
    ...(customer?.mergedInto ? { mergedInto: customer.mergedInto, mergedAt: customer.mergedAt ?? 0 } : {}),
  };
  if (!next) { if (stored) await ctx.db.delete(stored._id); } else if (!stored) await ctx.db.insert('customerSpaHistory', next);
  else if (compareValues(omit(stored, ['_id', '_creationTime']) as never, next as never) !== 0) await ctx.db.replace(stored._id, next);
  // The one they were merged into may be merged on, and then needs a row to lead further.
  if (customer?.mergedInto) await remakeHistory(ctx, customer.mergedInto, new Set());
}

/** The stored lines of a visit or bill, and with them the days of everyone they are or were for. */
async function storeLines(ctx: MutationCtx, sourceId: Id<'orders'> | Id<'appointments'>, stored: Doc<'profitLines'>[], next: ProfitRow[]): Promise<Difference[]> {
  const was = earnings(stored), days = new Map<Id<'customers'>, Set<string>>();
  for (const { customerId, day } of [...stored, ...next]) if (customerId) days.set(customerId, (days.get(customerId) ?? new Set()).add(day));
  const changed = await store(ctx, 'profitLines', stored, next);
  for (const [customerId, on] of days) await remakeHistory(ctx, customerId, on);
  return changed ? [{ sourceId, report: 'profit', was, now: earnings(next) }] : [];
}

/**
 * Makes every stored row of one bill, stay, visit or customer from its records. Safe to repeat: the rows depend on nothing
 * but the records. Answers what was different. Everything is read at once: this runs inside the payment.
 */
export async function remakeSource(ctx: MutationCtx, sourceId: ReportSource): Promise<Difference[]> {
  const customerId = ctx.db.normalizeId('customers', sourceId);
  const bookingId = ctx.db.normalizeId('bookings', sourceId), orderId = ctx.db.normalizeId('orders', sourceId), visitId = ctx.db.normalizeId('appointments', sourceId);
  const earningId = orderId ?? visitId;
  const [noted, sales, sellers, lines, bill, other, visit] = await Promise.all([
    ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', sourceId)).collect(),
    customerId ? [] : ctx.db.query('reportSales').withIndex('by_sourceId', q => q.eq('sourceId', sourceId as Exclude<ReportSource, Id<'customers'>>)).collect(),
    orderId ? ctx.db.query('commissionGaps').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect() : [],
    earningId ? ctx.db.query('profitLines').withIndex('by_sourceId', q => q.eq('sourceId', earningId)).collect() : [],
    orderId ? billRows(ctx, orderId) : null,
    bookingId ? made(bookingId, stayRows(ctx, bookingId)) : visitId ? made(visitId, visitRows(ctx, visitId)) : [],
    visitId ? made(visitId, visitLines(ctx, visitId)) : [],
  ]);
  for (const gap of noted) await ctx.db.delete(gap._id);
  if (customerId) { await remakeHistory(ctx, customerId, new Set()); return []; }
  const found: Difference[] = [], next = bill?.sales ?? other, was = net(sales), wasSellers = amounts(sellers), earned = bill?.fees ?? visit;
  if (!next) await listFailed(ctx, sourceId, 'sales');
  else if (await store(ctx, 'reportSales', sales.sort((a, b) => a.day < b.day ? -1 : 1), next)) found.push({ sourceId, report: 'marketing', was, now: net(next) });
  if (!earned) await listFailed(ctx, sourceId, 'profit');
  else if (earningId) found.push(...await storeLines(ctx, earningId, lines, earned));
  if (!bill) return found;
  if (await store(ctx, 'commissionGaps', sellers, bill.gaps)) found.push({ sourceId, report: 'missingSeller', was: wasSellers, now: amounts(bill.gaps) });
  // A refund on this bill counts on the visit instead when the bill itself counts nothing (recorded in error).
  for (const id of bill.visits) found.push(...await remakeSource(ctx, id));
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
