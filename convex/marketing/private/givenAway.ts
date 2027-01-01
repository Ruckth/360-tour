import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { inGroups, ReadBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { reportRangeBounds } from '../../shared/marketingReport';
import { givenOnLine } from '../../shared/staffDiscount';
import { isExternalRefund } from '../../shared/tenderProjection';
import { resortTodayIso } from '../../shared/time';
import { titleOf } from './reportHealth';

/** Goodwill given or taken back. Bringing back an expired voucher gives its lost value as goodwill, in its `extend`. */
export const isGoodwill = (row: Doc<'commerceAdjustments'>): row is Doc<'commerceAdjustments'> & { targetType: 'grant' | 'voucher' } =>
  (row.targetType === 'grant' || row.targetType === 'voucher')
  && (row.kind === 'addGoodwill' || row.kind === 'removeGoodwill' || (row.kind === 'extend' && row.goodwillFaceValueDelta !== 0));

/** Rows one bar opens, newest first; its amount and count hold them all. */
const SHOWN = 50;
type SourceId = Doc<'reportSales'>['sourceId'];
type Found = { key: string; day: string; amount: number; source?: SourceId; title?: string; by?: string; units?: number; list?: number; agreed?: number; lines?: Id<'orderLines'>[] };

/** Who gave back money of this sale on this day, by their sign-in. */
async function refundedBy(ctx: QueryCtx, source: SourceId, day: string) {
  const orderId = ctx.db.normalizeId('orders', source), bookingId = ctx.db.normalizeId('bookings', source), visitId = ctx.db.normalizeId('appointments', source);
  const on = (row: { effectiveAt: number }) => resortTodayIso(row.effectiveAt) === day;
  const people: string[] = [];
  if (orderId) {
    const [refunds, payouts, visits] = await Promise.all([
      ctx.db.query('orderRefunds').withIndex('by_orderId_and_businessDate', q => q.eq('orderId', orderId).eq('businessDate', day)).take(SHOWN),
      ctx.db.query('returnPayouts').withIndex('by_orderId_and_businessDate', q => q.eq('orderId', orderId).eq('businessDate', day)).take(SHOWN),
      ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(SHOWN),
    ]);
    people.push(...refunds.filter(isExternalRefund).map(row => row.createdByEmail), ...payouts.map(row => row.operator), ...visits.filter(on).map(row => row.recordedBy));
  } else if (bookingId) {
    people.push(...(await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(SHOWN)).filter(on).map(row => row.recordedBy));
  } else if (visitId) {
    people.push(...(await ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visitId)).take(SHOWN)).filter(on).map(row => row.recordedBy));
  }
  return [...new Set(people)].join(', ') || undefined;
}

/** Changes of one bill looked through for who typed a discount. */
const CHANGES = 100;
/** Who typed the discounts that are on these rows of a bill, from its own history. Whoever took the money may be somebody else, so nobody when it doesn't say. */
async function discountedBy(ctx: QueryCtx, orderId: string, lines: readonly string[]) {
  const open = new Set(lines), people = new Set<string>();
  const discountOf = (side: unknown) => JSON.stringify((side as { discount?: unknown } | undefined)?.discount ?? null);
  const changes = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'order').eq('entityId', orderId)).order('desc').take(CHANGES);
  for (const { actor, before, after } of changes) {
    const lineId = (after as { lineId?: string } | undefined)?.lineId;
    if (!lineId || !open.has(lineId) || discountOf(before) === discountOf(after)) continue;
    open.delete(lineId);
    people.add(actor);
  }
  return [...people].join(', ') || undefined;
}

/**
 * What was given away in a range of days. Coupons and refunds come from the stored sale rows and count on the days
 * Finance counts them, so the two agree; staff discounts and custom prices from the lines of the bills paid then;
 * goodwill from its own log. A villa's custom price is not a discount until the owner says so: it stands apart with
 * the list price and the agreed one. Rows, with who and which sale, only with `personal`.
 */
export async function givenAwayOf(ctx: QueryCtx, { from, to }: { from: string; to: string }, personal: boolean, budget = new ReadBudget(12_000, 1_700, 6 * 1024 * 1024)) {
  const found = { coupons: [] as Found[], discounts: [] as Found[], customPrices: [] as Found[], refunds: [] as Found[], goodwill: [] as Found[], villas: [] as Found[] };
  const range = () => { if (!budget.range()) throw new ReadBudgetExceeded(); };
  const read = <T>(row: T) => { if (row && !budget.document(row)) throw new ReadBudgetExceeded(); return row; };
  let partial = false;
  try {
    range();
    for await (const row of ctx.db.query('commerceAdjustments').withIndex('by_businessDate_and_kind', q => q.gte('businessDate', from).lte('businessDate', to))) {
      if (!isGoodwill(read(row))) continue;
      found.goodwill.push({ key: row._id, day: row.businessDate, amount: row.goodwillFaceValueDelta, title: row.targetType === 'grant' ? 'Package' : 'Voucher or credit', by: row.actorLabel,
        ...(row.targetType === 'grant' && row.quantityDelta ? { units: row.quantityDelta } : {}) });
    }
    range();
    for await (const { sourceId: source, day, sale, moves } of ctx.db.query('reportSales').withIndex('by_day', q => q.gte('day', from).lte('day', to))) {
      read(sale);
      if (!sale) continue;
      const back = moves.reduce((sum, move) => sum + (move.kind === 'refund' ? move.amount : 0), 0);
      if (back) found.refunds.push({ key: `${source}:${day}`, day, amount: back, source });
      if (day !== (sale.settlementDay ?? sale.paidDay)) continue;
      if (sale.discount) found.coupons.push({ key: source, day, amount: sale.discount, source, title: sale.coupon?.code });
      const stayId = sale.customPrice ? ctx.db.normalizeId('bookings', source) : null;
      if (!stayId) continue;
      range();
      const price = read(await ctx.db.get(stayId))?.priceOverride;
      if (price) found.villas.push({ key: source, day, amount: price.quotedTotal - price.total, source, by: price.by, list: price.quotedTotal, agreed: price.total });
    }
    const { start, end } = reportRangeBounds(from, to);
    const bills: Doc<'orders'>[] = [];
    range();
    for await (const bill of ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', start).lt('paymentEffectiveAt', end))) {
      if (read(bill).status === 'paid' && bill.currency === 'THB') bills.push(bill);
    }
    await inGroups(bills.map(bill => async () => {
      range();
      const lines = await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', bill._id)).take(500);
      const day = resortTodayIso(bill.paymentEffectiveAt!), at = { key: bill._id, day, source: bill._id };
      let discount = 0, custom = 0;
      const by = new Set<string>(), discounted: Id<'orderLines'>[] = [];
      for (const line of lines) {
        const given = givenOnLine(read(line));
        discount += given.discount;
        if (given.discount) discounted.push(line._id);
        custom += given.customPrice;
        if (given.customPrice && line.priceOverride) by.add(line.priceOverride.by);
      }
      if (discount) found.discounts.push({ ...at, amount: discount, lines: discounted });
      if (custom) found.customPrices.push({ ...at, amount: custom, by: [...by].join(', ') });
    }), 20);
  } catch (error) {
    if (!(error instanceof ReadBudgetExceeded)) throw error;
    partial = true;
  }

  const rowsOf = async (list: Found[], who?: (row: Found) => Promise<string | undefined>) => personal ? await Promise.all(
    list.sort((a, b) => a.day < b.day ? 1 : a.day > b.day ? -1 : b.amount - a.amount).slice(0, SHOWN).map(async ({ source, title, by, lines, ...row }) => {
      const visitId = source ? ctx.db.normalizeId('appointments', source) : null, visit = visitId ? await ctx.db.get(visitId) : null;
      const kind = !source ? null : visitId ? 'visit' as const : ctx.db.normalizeId('orders', source) ? 'order' as const : 'stay' as const;
      const person = who ? await who({ source, lines, ...row }) : by, sale = source ? await titleOf(ctx, source) : '';
      return {
        ...row, title: [sale, title].filter(Boolean).join(' · '), ...(person ? { by: person } : {}),
        ...(source && kind ? { open: { kind, id: source as string, ...(visit ? { start: visit.start } : {}) } } : {}),
      };
    })) : [];
  const total = (list: Found[]) => ({ amount: list.reduce((sum, row) => sum + row.amount, 0), count: list.length });
  const couponBy = async ({ source }: Found) => {
    const orderId = source && ctx.db.normalizeId('orders', source);
    return orderId ? (await ctx.db.get(orderId as Id<'orders'>))?.promotion?.appliedBy : undefined;
  };
  const [coupons, discounts, customPrices, refunds, goodwill, villas] = await Promise.all([
    rowsOf(found.coupons, couponBy), rowsOf(found.discounts, ({ source, lines }) => discountedBy(ctx, source!, lines!)), rowsOf(found.customPrices),
    rowsOf(found.refunds, row => refundedBy(ctx, row.source!, row.day)), rowsOf(found.goodwill), rowsOf(found.villas),
  ]);
  const both = (key: 'list' | 'agreed') => found.villas.reduce((sum, row) => sum + row[key]!, 0);
  return {
    coupons: { ...total(found.coupons), rows: coupons }, discounts: { ...total(found.discounts), rows: discounts },
    customPrices: { ...total(found.customPrices), rows: customPrices }, refunds: { ...total(found.refunds), rows: refunds },
    goodwill: { ...total(found.goodwill), units: found.goodwill.reduce((sum, row) => sum + (row.units ?? 0), 0), rows: goodwill },
    villas: { list: both('list'), agreed: both('agreed'), count: found.villas.length, rows: villas }, partial,
  };
}
