import { omit } from 'convex-helpers';
import type { TestConvex } from 'convex-test';
import { expect } from 'vitest';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { readMarketingReport } from '../marketing/reportRead';
import { billRows, SaleNotMade, stayRows, visitRows } from '../marketing/private/saleRows';
import { ReadBudget } from '../lib/readBudget';
import { monthWindow } from '../shared/staffPay/metrics';
import type schema from '../schema';
import { addDays } from '../shared/dates';
import type { ReportSource } from '../shared/reportSources';
import { isExternalRefund, isSettledOrder, tenderDay } from '../shared/tenderProjection';
import { oldMissingSellers } from './oldCommissionAlerts.test-support';
import { readMarketingReport as oldReport } from './oldMarketingReport.test-support';

type Test = Pick<TestConvex<typeof schema>, 'run'>;
type Rows = Record<string, unknown>[];

/** The same numbers on every computer and every run. */
export function random(seed: number) {
  let state = seed;
  const next = () => { state = state + 0x6D2B79F5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <const T>(items: readonly T[]): T => items[int(0, items.length - 1)]!;
  const chance = (of: number) => next() < of;
  /** `total` in one to `most` parts, none of them empty. */
  const parts = (total: number, most: number) => {
    const out: number[] = [];
    let left = total;
    for (let count = int(1, most); count > 1 && left > 1; count--) { const part = int(1, left - 1); out.push(part); left -= part; }
    return [...out, left];
  };
  return { int, pick, chance, parts };
}

const text = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).filter(([, inner]) => inner !== undefined).sort(([a], [b]) => a < b ? -1 : 1)) : item);
/** Rows in one order, whatever order they were read in, without fields that are there but empty. */
const sorted = (rows: readonly unknown[]): Rows => rows.map(text).sort().map(row => JSON.parse(row) as Record<string, unknown>);
const plain = (row: Record<string, unknown>) => omit(row, ['_id', '_creationTime']);

/**
 * Every stored row is what its records make now: nothing missing, nothing left over, nothing old. Answers the sources
 * whose rows can't be made; each of them must be on the list the reports name.
 */
export async function expectStoredRows(t: Test, where: string): Promise<ReportSource[]> {
  const { stored, made, late, named } = await t.run(async (ctx: MutationCtx) => {
    const sales = await ctx.db.query('reportSales').collect(), gaps = await ctx.db.query('commissionGaps').collect();
    const made: { sales: unknown[]; gaps: unknown[] } = { sales: [], gaps: [] }, late: ReportSource[] = [];
    const attempt = async (id: ReportSource, make: () => Promise<void>) => {
      try { await make(); } catch (error) { if (!(error instanceof SaleNotMade)) throw error; late.push(id); }
    };
    for (const { _id } of await ctx.db.query('bookings').collect()) await attempt(_id, async () => { made.sales.push(...await stayRows(ctx, _id)); });
    for (const { _id } of await ctx.db.query('appointments').collect()) await attempt(_id, async () => { made.sales.push(...await visitRows(ctx, _id)); });
    for (const { _id } of await ctx.db.query('orders').collect()) await attempt(_id, async () => { const bill = await billRows(ctx, _id); made.sales.push(...bill.sales); made.gaps.push(...bill.gaps); });
    const named = (await ctx.db.query('reportGaps').collect()).map(gap => gap.failed ?? 'waiting');
    // A source that can't be made keeps the rows it had, with its name beside the report.
    return { stored: { sales: sales.filter(row => !late.includes(row.sourceId)).map(plain), gaps: gaps.map(plain) }, made, late, named };
  });
  expect(sorted(stored.sales), `${where}: stored sales`).toEqual(sorted(made.sales));
  expect(sorted(stored.gaps), `${where}: stored missing sellers`).toEqual(sorted(made.gaps));
  expect([...named].sort(), `${where}: what the reports name`).toEqual([...late].sort());
  return late;
}

/**
 * Sales in another currency that the report leaves out, counted from the records. The old reader isn't the measure
 * here: it also counted a foreign stay it merely looked up, for its bill's villa or for the visit that led to it, and one
 * that nobody ever paid.
 */
async function foreign(ctx: MutationCtx, { from, to }: { from: string; to: string }, basis: 'cash' | 'cohort') {
  const inRange = (at: number | string) => { const day = tenderDay(at); return day >= from && day <= to; };
  const counts = (made: number, moved: readonly (number | string)[]) => basis === 'cohort' ? inRange(made) : moved.some(inRange);
  const all = <T extends 'bookingPayments' | 'bookingRefunds' | 'appointmentPayments' | 'appointmentRefunds' | 'orderRefunds' | 'returnPayouts'>(table: T) => ctx.db.query(table).collect() as Promise<Doc<T>[]>;
  const [stayPayments, stayRefunds, visitPayments, visitRefunds, billRefunds, payouts] = await Promise.all([all('bookingPayments'), all('bookingRefunds'), all('appointmentPayments'), all('appointmentRefunds'), all('orderRefunds'), all('returnPayouts')]);
  const back = visitRefunds.filter(row => row.status !== 'pending' && isExternalRefund(row));
  let found = 0;
  for (const row of await ctx.db.query('bookings').collect()) {
    const paid = stayPayments.filter(item => item.bookingId === row._id && item.status === 'recorded');
    if (row.currency !== 'THB' && paid.length && row.amountPaid > 0 && counts(row.createdAt, [...paid, ...stayRefunds.filter(item => item.bookingId === row._id)].map(item => item.effectiveAt).concat(row.rangeOffer && row.rangeFinal && row.paidAt ? [row.paidAt] : []))) found++;
  }
  for (const row of await ctx.db.query('orders').collect()) {
    const at = row.paymentEffectiveAt ?? row.paidAt;
    if (row.currency !== 'THB' && isSettledOrder(row) && !row.voidUnreceived && at !== undefined && counts(at, [at, ...back.filter(item => item.orderId === row._id).map(item => item.effectiveAt), ...billRefunds.filter(item => item.orderId === row._id && isExternalRefund(item)).map(item => item.businessDate), ...payouts.filter(item => item.orderId === row._id).map(item => item.businessDate)])) found++;
  }
  for (const row of await ctx.db.query('appointments').collect()) {
    const paid = visitPayments.filter(item => item.appointmentId === row._id && item.status === 'recorded').map(item => item.effectiveAt);
    if (row.currency !== 'THB' && paid.length && counts(Math.min(...paid), [...paid, ...back.filter(item => item.appointmentId === row._id).map(item => item.effectiveAt), ...(row.rangeOffer && row.rangeFinal && row.paidAt ? [row.paidAt] : [])])) found++;
  }
  return found;
}

const LISTS = ['sales', 'events', 'sessions', 'convertedSessions', 'campaigns', 'links', 'coupons', 'properties', 'spend', 'tenderByDay', 'voucherByDay', 'goodwillByDay'] as const;
/** The old reader, which works everything out again from the ledgers, and the new one say the same to the satang. */
export async function expectSameReports(t: Test, where: string, ranges: readonly { from: string; to: string }[]): Promise<number> {
  let sales = 0;
  for (const range of ranges) for (const basis of ['cash', 'cohort'] as const) {
    const [was, now] = await t.run(async ctx => {
      const budget = () => new ReadBudget(1e6, 1e6, 1e9);
      return [await oldReport(ctx, { ...range, basis }, budget()), await readMarketingReport(ctx, { ...range, basis }, budget())];
    });
    const shape = (data: typeof now) => Object.fromEntries(LISTS.map(list => [list, sorted(data[list]!)]));
    const at = `${where}: ${basis} ${range.from} to ${range.to}`;
    expect(shape(now), at).toEqual(shape(was));
    expect([now.excluded.nonThb, now.truncated], at).toEqual([await t.run(ctx => foreign(ctx, range, basis)), false]);
    sales += now.sales.length;
  }
  return sales;
}

/** Missing sellers and therapists of a month: the old way, bill by bill, and the stored rows. */
export async function expectSameMissing(t: Test, where: string, months: readonly string[]): Promise<number> {
  let found = 0;
  for (const month of months) {
    const { from, to } = monthWindow(month);
    const [was, now] = await t.run(async ctx => [
      await oldMissingSellers(ctx, from, to),
      (await ctx.db.query('commissionGaps').collect()).filter(row => row.paidAt >= from && row.paidAt < to).map(row => omit(plain(row), ['paidAt'])),
    ]);
    expect(sorted(now), `${where}: missing in ${month}`).toEqual(sorted(was));
    found += now.length;
  }
  return found;
}

/** All of `first` to `last`, then some shorter ranges in it: a day, a week, and one that cuts sales from their refunds. */
export function rangesOf({ int }: ReturnType<typeof random>, first: string, last: number) {
  const day = int(0, last), week = int(0, Math.max(0, last - 7)), cut = int(1, Math.max(1, last));
  return [
    { from: first, to: addDays(first, last) }, { from: addDays(first, day), to: addDays(first, day) },
    { from: addDays(first, week), to: addDays(first, week + 6) }, { from: addDays(first, cut), to: addDays(first, last) }, { from: first, to: addDays(first, cut - 1) },
  ];
}
