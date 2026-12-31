import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { storedPaymentMethod } from '../../shared/financeValidators';
import { inGroups, ReadBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { erasingProfiles } from '../../pos/model';
import { moneyByMethod } from '../../shared/moneyByMethod';
import { addTenderDay, type TenderDay } from '../../shared/tenderProjection';
import { resortTodayIso } from '../../shared/time';

/** Sales with money on one day: far above a full day at this resort. Past it the line says it is partial. */
export const DAY_SALES = 1000;
/** Payments read on one stay or bill. */
const STAY_PAYMENTS = 100;

type Method = Infer<typeof storedPaymentMethod>;
export type DayReceipt = {
  id: Id<'orders'> | Id<'bookings'> | Id<'appointments'>;
  kind: 'stay' | 'order' | 'appointment';
  label: string;
  ref?: string;
  in: number;
  out: number;
  methods: Method[];
  /** Visits only: when it is, to open it on the calendar. */
  start?: number;
};

type Row = Doc<'reportSales'>;
type Sale = { row: Row; sale: NonNullable<Row['sale']>; paid: number; back: number; extra: Method[] };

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

/** The sales behind a day's money. Names only with `personal`, and never of somebody being erased. */
async function receiptsOf(ctx: QueryCtx, sales: Sale[], personal: boolean) {
  const found = await inGroups(sales.map(sale => async () => {
    const { row } = sale;
    const visitId = ctx.db.normalizeId('appointments', row.sourceId), stayId = ctx.db.normalizeId('bookings', row.sourceId), billId = ctx.db.normalizeId('orders', row.sourceId);
    const visit = visitId ? await ctx.db.get(visitId) : null;
    const stay = stayId ? await ctx.db.get(stayId) : null;
    const bill = billId ? await ctx.db.get(billId) : null;
    return { ...sale, start: visit?.start, customerId: visit?.attendeeId ?? stay?.customerId ?? bill?.customerId };
  }), 20);
  const erasing = await erasingProfiles(ctx, found.map(sale => sale.customerId));
  return found.map(({ row, sale, paid, back, extra, start, customerId }): DayReceipt => {
    const named = personal && !(customerId && erasing.has(customerId));
    return {
      id: row.sourceId, kind: sale.kind, in: paid, out: back, methods: [...new Set([...row.moves.map(move => move.method), ...extra].filter(method => method !== 'order'))],
      label: named ? sale.label : 'Guest', ...(named && sale.ref ? { ref: sale.ref } : {}), ...(start === undefined ? {} : { start }),
    };
  });
}

/**
 * The money of one day from the stored sale rows. A bill that paid a stay takes that part off itself under the method
 * `order` and the stay counts it under the same, so the two cancel and every method stays what was handed over.
 * In and out are integer satang. `receipts`: the sales behind them, names only with `personal`.
 */
export async function dayMoneyOf(ctx: QueryCtx, day: string, receipts?: { personal: boolean }) {
  const found = await ctx.db.query('reportSales').withIndex('by_day', q => q.eq('day', day)).take(DAY_SALES + 1);
  let inSum = 0, outSum = 0, otherCurrency = 0;
  const sales: Sale[] = [], listed = found.slice(0, DAY_SALES), extra = await stayBillMoves(ctx, day, listed);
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
    day, in: inSum, out: outSum, otherCurrency, partial: found.length > DAY_SALES,
    methods: moneyByMethod(listed.flatMap(row => row.sale ? [...row.moves, ...extra.get(row.sourceId) ?? []] : [])),
    ...(receipts ? {
      receipts: await receiptsOf(ctx, sales, receipts.personal),
    } : {}),
  };
}
