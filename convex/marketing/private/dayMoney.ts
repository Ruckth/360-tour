import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups } from '../../lib/readBudget';
import { erasingProfiles } from '../../pos/model';
import { daySums, type Method, type Sale } from './daySums';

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

/** One day's money, with the sales behind it when asked (`receipts`): names only with `personal`. */
export async function dayMoneyOf(ctx: QueryCtx, day: string, receipts?: { personal: boolean }) {
  const { sums, sales } = await daySums(ctx, day);
  return { ...sums, ...(receipts ? { receipts: await receiptsOf(ctx, sales, receipts.personal) } : {}) };
}
