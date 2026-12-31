import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { storedPaymentMethod } from '../../shared/financeValidators';
import { inGroups } from '../../lib/readBudget';
import { erasingProfiles } from '../../pos/model';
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

type Sum = { method: Method; in: number; out: number };
type Sold = { row: Doc<'reportSales'>; extra: Method[] };
type Sale = Sold & { sale: NonNullable<Doc<'reportSales'>['sale']>; paid: number; back: number };

/**
 * A bill that only paid a stay sells nothing itself, so it has no row and its money is only on the stay, as `order`.
 * The methods come from that bill's own payments. The day's total is not touched: only which method it is under.
 */
async function unfoldStayBills(ctx: QueryCtx, day: string, sales: Sold[], found: Doc<'reportSales'>[], methods: Map<Method, Sum>) {
  const counted = new Set<string>(found.map(row => row.sourceId));
  for (const { row, extra } of sales) {
    if (!row.moves.some(move => move.kind === 'payment' && move.method === 'order')) continue;
    const stayId = ctx.db.normalizeId('bookings', row.sourceId);
    if (!stayId) continue;
    const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', stayId)).order('desc').take(STAY_PAYMENTS);
    for (const { orderId, method, status, effectiveAt } of payments) {
      if (method !== 'order' || status !== 'recorded' || !orderId || counted.has(orderId) || resortTodayIso(effectiveAt) !== day) continue;
      counted.add(orderId);
      const bill = await ctx.db.get(orderId);
      const tenders = bill?.amendedTenders ?? await ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(STAY_PAYMENTS);
      for (const tender of tenders) {
        if (tender.method === 'voucher') continue;
        for (const [under, amount] of [[tender.method, tender.amount], ['order', -tender.amount]] as const) {
          const sum = methods.get(under) ?? { method: under, in: 0, out: 0 };
          sum.in += amount;
          methods.set(under, sum);
        }
        extra.push(tender.method);
      }
    }
  }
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
  const methods = new Map<Method, Sum>();
  let inSum = 0, outSum = 0, otherCurrency = 0;
  const sales: Sale[] = [];
  for (const row of found.slice(0, DAY_SALES)) {
    if (!row.moves.length) continue;
    if (!row.sale) { otherCurrency++; continue; }
    let paid = 0, back = 0;
    for (const { kind, method, amount } of row.moves) {
      const sum = methods.get(method) ?? { method, in: 0, out: 0 };
      if (kind === 'payment') { sum.in += amount; paid += amount; } else { sum.out += amount; back += amount; }
      methods.set(method, sum);
    }
    inSum += paid;
    outSum += back;
    // A bill that only paid a stay is nothing by itself: the stay is listed with its money.
    if (paid || back) sales.push({ row, sale: row.sale, paid, back, extra: [] });
  }
  await unfoldStayBills(ctx, day, sales, found, methods);
  return {
    day, in: inSum, out: outSum, otherCurrency, partial: found.length > DAY_SALES,
    methods: [...methods.values()].filter(sum => sum.in || sum.out),
    ...(receipts ? {
      receipts: await receiptsOf(ctx, sales, receipts.personal),
    } : {}),
  };
}
