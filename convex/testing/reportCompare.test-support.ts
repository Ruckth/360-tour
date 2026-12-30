import { omit } from 'convex-helpers';
import type { TestConvex } from 'convex-test';
import { ConvexError } from 'convex/values';
import { expect } from 'vitest';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { readMarketingReport } from '../marketing/reportRead';
import { profitLinesOf } from '../marketing/private/profitFacts';
import { isPaidDelivery, visitLines } from '../marketing/private/profitRows';
import { billRows, SaleNotMade, stayRows, visitRows } from '../marketing/private/saleRows';
import { ReadBudget } from '../lib/readBudget';
import { monthWindow } from '../shared/staffPay/metrics';
import type schema from '../schema';
import { addDays } from '../shared/dates';
import { calculateProfit, type ProfitFacts } from '../shared/profitability';
import type { ReportSource } from '../shared/reportSources';
import { isExternalRefund, isSettledOrder, tenderDay } from '../shared/tenderProjection';
import { resortTodayIso } from '../shared/time';
import { oldMissingSellers } from './oldCommissionAlerts.test-support';
import { readMarketingReport as oldReport } from './oldMarketingReport.test-support';
import { oldPagedLines } from './oldProfitability.test-support';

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

/** Every customer's history as their lines and the merges make it, worked out for everybody at once. */
async function historiesOf(ctx: MutationCtx, lines: readonly Doc<'profitLines'>[]) {
  const made = new Map<Id<'customers'>, Omit<Doc<'customerSpaHistory'>, '_id' | '_creationTime'>>();
  const people = new Map((await ctx.db.query('customers').collect()).map(row => [row._id, row]));
  const of = (id: Id<'customers'>) => {
    const person = people.get(id), row = made.get(id) ?? { customerId: id, name: person?.name ?? 'Deleted customer', days: [], ...(person?.mergedInto ? { mergedInto: person.mergedInto, mergedAt: person.mergedAt ?? 0 } : {}) };
    made.set(id, row);
    return row;
  };
  for (const { customerId, day, line } of [...lines].sort((a, b) => a.day < b.day ? -1 : 1)) {
    if (!customerId || !line) continue;
    const row = of(customerId), last = row.days[row.days.length - 1], paid = isPaidDelivery(line) ? { paid: true } : {};
    if (last?.day === day) Object.assign(last, { amount: last.amount + line.revenue }, paid);
    else row.days.push({ day, amount: line.revenue, ...paid });
    row.lastDay = day;
  }
  // Merged on: a row leads from one to the next.
  for (const { customerId } of [...made.values()]) for (let next = people.get(customerId)?.mergedInto; next && people.get(next)?.mergedInto; next = people.get(next)?.mergedInto) of(next);
  return [...made.values()];
}

/**
 * Every stored row is what its records make now: nothing missing, nothing left over, nothing old. Answers the sources
 * whose rows can't be made; each of them must be on the list the reports name.
 */
export async function expectStoredRows(t: Test, where: string): Promise<ReportSource[]> {
  const { stored, made, late, named } = await t.run(async (ctx: MutationCtx) => {
    const [sales, gaps, profit, histories] = await Promise.all([ctx.db.query('reportSales').collect(), ctx.db.query('commissionGaps').collect(), ctx.db.query('profitLines').collect(), ctx.db.query('customerSpaHistory').collect()]);
    const made: Record<'sales' | 'gaps' | 'profit' | 'histories', unknown[]> = { sales: [], gaps: [], profit: [], histories: [] }, late: { id: ReportSource; part: 'sales' | 'profit' }[] = [];
    const attempt = async (id: ReportSource, part: 'sales' | 'profit', make: () => Promise<void>) => {
      try { await make(); } catch (error) { if (!(error instanceof SaleNotMade || error instanceof ConvexError)) throw error; late.push({ id, part }); }
    };
    for (const { _id } of await ctx.db.query('bookings').collect()) await attempt(_id, 'sales', async () => { made.sales.push(...await stayRows(ctx, _id)); });
    for (const { _id } of await ctx.db.query('appointments').collect()) {
      await attempt(_id, 'sales', async () => { made.sales.push(...await visitRows(ctx, _id)); });
      await attempt(_id, 'profit', async () => { made.profit.push(...await visitLines({ ...ctx }, _id)); });
    }
    for (const { _id } of await ctx.db.query('orders').collect()) { const bill = await billRows(ctx, _id); made.sales.push(...bill.sales); made.gaps.push(...bill.gaps); made.profit.push(...bill.fees); }
    const named = (await ctx.db.query('reportGaps').collect()).map(gap => gap.failed ? `${gap.failed} ${gap.part ?? 'all'}` : 'waiting');
    // A source that can't be made keeps the rows it had, with its name beside the report.
    const is = (part: 'sales' | 'profit') => { const ids = new Set(late.flatMap(row => row.part === part ? [row.id] : [])); return (row: { sourceId: ReportSource }) => !ids.has(row.sourceId); };
    made.histories = await historiesOf(ctx, profit);
    return { stored: { sales: sales.filter(is('sales')).map(plain), gaps: gaps.map(plain), profit: profit.filter(is('profit')).map(plain), histories: histories.map(plain) }, made, late, named };
  });
  expect(sorted(stored.sales), `${where}: stored sales`).toEqual(sorted(made.sales));
  expect(sorted(stored.gaps), `${where}: stored missing sellers`).toEqual(sorted(made.gaps));
  expect(sorted(stored.profit), `${where}: stored profit lines`).toEqual(sorted(made.profit));
  expect(sorted(stored.histories), `${where}: stored visits of customers`).toEqual(sorted(made.histories));
  expect([...named].sort(), `${where}: what the reports name`).toEqual(late.map(({ id, part }) => `${id} ${part}`).sort());
  return [...new Set(late.map(row => row.id))];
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
    // The old reader did not say what was given back after the period (marketingReport.test).
    const shape = (data: typeof now) => Object.fromEntries(LISTS.map(list => [list, sorted(list === 'sales' ? data.sales.map(sale => omit(sale, ['refundedLater'])) : data[list]!)]));
    const at = `${where}: ${basis} ${range.from} to ${range.to}`;
    expect(shape(now), at).toEqual(shape(was));
    expect([now.excluded.nonThb, now.truncated], at).toEqual([await t.run(ctx => foreign(ctx, range, basis)), false]);
    sales += now.sales.length;
  }
  return sales;
}

/**
 * The one fault of the old reader that the stored rows don't have: a visit whose package session was given back and
 * that was paid in money before its day. That money, and its guest as a new one, were dated on the day of payment, so a
 * period without both days lost them. These visits; read as paid on their own day, as any other visit paid in advance
 * counts, they must be equal too.
 */
async function paidEarlyInstead(t: Test) {
  const visits = (await t.run(ctx => ctx.db.query('appointments').collect())).filter(row => row.status === 'completed' && !row.coverage && row.paidAt && resortTodayIso(row.paidAt) < resortTodayIso(row.end));
  return (await Promise.all(visits.map(async ({ _id, paidAt, end }) => {
    const from = resortTodayIso(paidAt!), { lines } = await t.run(ctx => oldPagedLines(ctx, from, resortTodayIso(end)));
    return lines.some(({ id, day }) => id === `recollection-${_id}` && day === from) ? [{ _id, paidAt, end }] : [];
  }))).flat();
}

/**
 * The other one: a visit paid in money after its package session was given back, when that payment carries a date before
 * the giving back (written down later, with the day the money came). The old reader showed the service and the session going back, and never the
 * money. These visits; told to count it on the visit's day or later, the old reader must say the same as the stored rows.
 */
async function paidBeforeInstead(t: Test) {
  return new Set(await t.run(async ctx => {
    const back = new Map<Id<'appointments'>, number>();
    for (const row of await ctx.db.query('orderReturns').collect()) for (const quote of row.visitReturns ?? []) {
      if (row.status === 'completed' && row.completedAt !== undefined && quote.restore) back.set(quote.appointmentId, Math.max(back.get(quote.appointmentId) ?? 0, row.completedAt));
    }
    return (await ctx.db.query('appointments').collect()).flatMap(row => !row.coverage && row.amountPaid > 0 && row.paidAt !== undefined && row.paidAt < (back.get(row._id) ?? 0) ? [row._id] : []);
  }));
}

/** Massages sold at the till with no visit, and what was given back of them: the old reader never counted them (profitTill.test). */
async function walkInIds(t: Test) {
  return await t.run(async ctx => {
    const lines = new Set((await ctx.db.query('orderLines').collect()).filter(line => line.kind === 'service' && !line.appointmentId && !line.fee).map(line => String(line._id)));
    const refunds = (await ctx.db.query('orderRefunds').collect()).filter(refund => lines.has(refund.lineId)).map(refund => String(refund._id));
    return [...lines, ...refunds];
  });
}

/**
 * Profitability from the stored rows and from the old reader, which went through every visit up to the last day: the
 * same lines at the same cost for the same people, and with them the same totals, new customers and lifetime values.
 */
export async function expectSameProfit(t: Test, where: string, ranges: readonly { from: string; to: string }[]): Promise<Record<'lines' | 'new' | 'refunds' | 'packages' | 'commissions' | 'early' | 'late' | 'months' | 'before', number>> {
  const early = await paidEarlyInstead(t), before = await paidBeforeInstead(t), seen = { before: before.size, lines: 0, new: 0, refunds: 0, packages: 0, commissions: 0, early: early.length, late: 0, months: early.filter(row => resortTodayIso(row.paidAt!).slice(0, 7) !== resortTodayIso(row.end).slice(0, 7)).length };
  const walkIns = new Set(await walkInIds(t));
  for (const { from, to } of ranges) {
    // A read budget belongs to a context, so the new reader's is its own.
    const [was, now] = await t.run(async ctx => {
      const read = await profitLinesOf({ ...ctx }, from, to);
      // Each delivery of a row sold twice over is `<row>-<n>`.
      const now = { ...read, lines: read.lines.filter(line => !walkIns.has(line.id.replace(/-\d+$/, ''))) };
      for (const { _id, end } of early) await ctx.db.patch(_id, { paidAt: end });
      const was = await oldPagedLines(ctx, from, to, before);
      for (const { _id, paidAt } of early) await ctx.db.patch(_id, { paidAt });
      return [was, now];
    });
    const shape = ({ lines, customers, excludedCurrency }: typeof now) => {
      const facts: ProfitFacts = { lines, customers, expenses: [], missingMonths: [] };
      return {
        // The page asks for the present customer only where one can be chosen.
        lines: sorted(lines.map(line => line.linkable ? line : { ...line, currentCustomer: undefined })), customers: sorted(customers), excludedCurrency,
        totals: omit(calculateProfit(facts, lines, from, to, true), ['customers', 'acquired']),
        // The page calls a service as its last line does.
        services: sorted([...new Map(lines.map(line => [line.serviceId, line.service]))]),
      };
    };
    expect(shape(now), `${where}: profit ${from} to ${to}`).toEqual(shape(was));
    seen.lines += now.lines.length; seen.new += shape(now).totals.newCount; seen.refunds += now.lines.filter(line => line.kind === 'Refund').length;
    // Paid again on a later day than the visit's, and in another month.
    for (const { id, day } of now.lines) {
      const visit = id.startsWith('recollection-') && now.lines.find(other => id === `recollection-${other.id}`);
      if (visit && visit.day < day) { seen.late++; if (visit.day.slice(0, 7) !== day.slice(0, 7)) seen.months++; }
    }
    seen.packages += now.lines.filter(line => /^(redeem|restore|recollection)-/.test(line.id)).length; seen.commissions += now.lines.filter(line => line.costBasis === 'Commission').length;
  }
  return seen;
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
