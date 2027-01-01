import type { Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { PRIMARY_BRANCH, readBranchByKey } from '../../branches/model';
import type { storedPaymentMethod } from '../../shared/financeValidators';
import { inGroups, ReadBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { orderSellingBranch } from '../../shared/branchTypes';
import { moneyByMethod } from '../../shared/moneyByMethod';
import { addTenderDay, type TenderDay } from '../../shared/tenderProjection';
import { resortTodayIso } from '../../shared/time';
import { filled, readState, reportHealth } from './reportHealth';

/** Sales with money on one day: far above a full day at this resort. Past it the line says it is partial. */
const DAY_SALES = 1000;
/** Payments read on one stay or bill. */
const STAY_PAYMENTS = 100;

export type Method = Infer<typeof storedPaymentMethod>;
type Row = Doc<'reportSales'>;
export type Sale = { row: Row; sale: NonNullable<Row['sale']>; paid: number; back: number; extra: Method[] };

/**
 * A bill that only paid a stay sells nothing itself, so it has no row and its money is only on the stay, as `order`.
 * The methods come from that bill's own payments, as movements to add to the stay's. No total is touched: only which
 * method it is under. `found`: every sale row of the day. `budget`: throws `ReadBudgetExceeded` past it.
 */
async function stayBillMoves(ctx: QueryCtx, day: string, found: readonly Row[], budget?: ReadBudget) {
  const read = async <T>(query: Promise<T[]>) => {
    if (budget && !budget.range()) throw new ReadBudgetExceeded();
    const rows = await query;
    for (const row of rows) if (budget && !budget.document(row)) throw new ReadBudgetExceeded();
    return rows;
  };
  const counted = new Set<string>(found.map(row => row.sourceId));
  const extra = new Map<string, Row['moves']>();
  for (const row of found) {
    if (!row.sale || !row.moves.some(move => move.kind === 'payment' && move.method === 'order')) continue;
    const stayId = ctx.db.normalizeId('bookings', row.sourceId);
    if (!stayId) continue;
    const payments = await read(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stayId)).order('desc').take(STAY_PAYMENTS));
    for (const { orderId, method, status, effectiveAt } of payments) {
      if (method !== 'order' || status !== 'recorded' || !orderId || counted.has(orderId) || resortTodayIso(effectiveAt) !== day) continue;
      counted.add(orderId);
      const [bill] = await read(ctx.db.get(orderId).then(order => order ? [order] : []));
      const tenders = bill?.amendedTenders ?? await read(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(STAY_PAYMENTS));
      const moves = extra.get(row.sourceId) ?? [];
      for (const { method: under, amount } of tenders) {
        if (under !== 'voucher') moves.push({ kind: 'payment', method: under, amount }, { kind: 'payment', method: 'order', amount: -amount });
      }
      extra.set(row.sourceId, moves);
    }
  }
  return extra;
}

/**
 * Finance only: puts what paid a stay on a bill under its own method in the report's days, as Today does. Read again
 * only for days where a bill paid nothing but a stay. Past its budget those days keep it under `order`.
 */
export async function splitStayBills(ctx: QueryCtx, tenderByDay: TenderDay[], budget = new ReadBudget(2_000, 800, 1.5 * 1024 * 1024)) {
  const days = new Map(tenderByDay.map(row => [`${row.day}:${row.method}`, row]));
  try {
    for (const { day } of tenderByDay.filter(row => row.method === 'order' && row.moneyIn)) {
      const found: Row[] = [];
      if (!budget.range()) return [...days.values()];
      for await (const row of ctx.db.query('reportSales').withIndex('by_day', q => q.eq('day', day))) {
        if (!budget.document(row)) return [...days.values()];
        found.push(row);
      }
      for (const moves of (await stayBillMoves(ctx, day, found, budget)).values()) for (const move of moves) addTenderDay(days, { day, ...move });
    }
  } catch (error) {
    if (!(error instanceof ReadBudgetExceeded)) throw error;
  }
  return [...days.values()].filter(row => row.moneyIn || row.moneyOut);
}

/**
 * The money of one day from the stored sale rows. A bill that paid a stay takes that part off itself under the method
 * `order` and the stay counts it under the same, so the two cancel and every method stays what was handed over.
 * In and out are integer satang. `keep`: the rows that count, when not all do.
 */
export async function daySums(ctx: QueryCtx, day: string, keep?: (rows: Row[]) => Promise<Row[]>) {
  const found = await ctx.db.query('reportSales').withIndex('by_day', q => q.eq('day', day)).take(DAY_SALES + 1);
  let inSum = 0, outSum = 0, otherCurrency = 0;
  // Which bills have a row of their own is asked of every row, also of those that don't count here.
  const all = found.slice(0, DAY_SALES), extra = await stayBillMoves(ctx, day, all), listed = keep ? await keep(all) : all;
  const sales: Sale[] = [];
  for (const row of listed) {
    if (!row.moves.length) continue;
    if (!row.sale) { otherCurrency++; continue; }
    let paid = 0, back = 0;
    for (const { kind, amount } of row.moves) if (kind === 'payment') paid += amount; else back += amount;
    inSum += paid;
    outSum += back;
    // A bill that only paid a stay is nothing by itself: the stay is listed with its money.
    if (paid || back) sales.push({ row, sale: row.sale, paid, back, extra: extra.get(row.sourceId)?.map(move => move.method) ?? [] });
  }
  return {
    sales, leftOut: all.length - listed.length,
    sums: {
      day, in: inSum, out: outSum, otherCurrency, partial: found.length > DAY_SALES,
      methods: moneyByMethod(listed.flatMap(row => row.sale ? [...row.moves, ...extra.get(row.sourceId) ?? []] : [])),
    },
  };
}

/** The rows that are not a bill another branch sold. Stays and visits belong to the resort. */
async function atResort(ctx: QueryCtx, rows: Row[]) {
  if ((await ctx.db.query('branches').take(2)).length < 2) return rows;
  const resort = await readBranchByKey(ctx, PRIMARY_BRANCH.key);
  const own = await inGroups(rows.map(row => async () => {
    const billId = row.moves.length ? ctx.db.normalizeId('orders', row.sourceId) : null, bill = billId && await ctx.db.get(billId);
    const branchId = bill && (orderSellingBranch(bill) ?? bill.paidAtBranchId);
    return !branchId || branchId === resort?._id;
  }), 20);
  return rows.filter((_, index) => own[index]);
}

/**
 * What the resort's own drawer, bank account and card machine should have of a day. Null while the reports are being made.
 * `stillAdding`: a sale is not in it yet; `updating`: one that will be in a moment.
 */
export async function resortDay(ctx: QueryCtx, day: string) {
  if (!filled(await readState(ctx), 'marketing')) return null;
  const { sums, leftOut } = await daySums(ctx, day, rows => atResort(ctx, rows));
  const health = await reportHealth(ctx, 'marketing', false);
  return { methods: sums.methods, partial: sums.partial, otherCurrency: sums.otherCurrency > 0, otherBranches: leftOut > 0, stillAdding: health.updating + health.late.length > 0, updating: health.updating > 0 };
}
