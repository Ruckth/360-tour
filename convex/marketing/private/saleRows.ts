import type { WithoutSystemFields } from 'convex/server';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { ReportSale, ReportTouch, StoredSale } from '../../shared/marketingReport';
import { includedVat, lineAppliedDeposit, lineNet, orderTitle } from '../../shared/orderMath';
import type { ReportDoc } from '../../shared/reportSources';
import { saleTypeOfLine } from '../../shared/staffPay/lines';
import { isExternalRefund, isSettledOrder, orderPaymentRecord, prepaidVatBase, projectOrderSale, projectTender, tenderDay as dayOf } from '../../shared/tenderProjection';
import { feeLines, walkInLines, type ProfitRow } from './profitRows';

/**
 * One sale as its `reportSales` rows, from its records. The rules of what a sale is, which day it counts on and
 * what came in are here and nowhere else; the reader only selects by date and adds up. Every record is read as
 * `ReportDoc`, which holds only the fields that make the rows again when they change (shared/reportSources).
 */
type Ctx = QueryCtx | MutationCtx;
export type SaleRow = WithoutSystemFields<Doc<'reportSales'>>;
type Projection = ReturnType<typeof projectTender>;

/** The records say money came in, and no payment row says when or how. Never left out in silence: the reports name it. */
export class SaleNotMade extends Error {
  constructor() { super('Money without a payment record'); this.name = 'SaleNotMade'; }
}

const MOST = 1000;
/** Every row of one sale. A sale beyond this can't be read whole, so it isn't made from a part. */
async function all<T>(query: { take(n: number): Promise<T[]> }): Promise<T[]> {
  const rows = await query.take(MOST + 1);
  if (rows.length > MOST) throw new Error('Too many records on one sale'); // invariant-only: far above any bill or stay
  return rows;
}

const touch = ({ linkId, campaignId, slug, campaignName, source, medium, entry }: ReportTouch): ReportTouch => ({ linkId, campaignId, slug, campaignName, source, medium, entry });
const couponOf = (promotion: { couponId: Id<'coupons'>; code: string } | undefined) => promotion ? { coupon: { couponId: promotion.couponId, code: promotion.code } } : {};
const known = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

/** One row for each day the sale is counted on: when it was made, settled, paid, refunded, or its VAT given back. */
function rowsOf(sourceId: SaleRow['sourceId'], createdDay: string, stored: StoredSale, { moneyIn, moneyOut }: Projection, visitDay?: string): SaleRow[] {
  const sale = known(stored), moves = [...moneyIn, ...moneyOut];
  const days = new Set([createdDay, ...sale.settlementDay ? [sale.settlementDay] : [], ...moves.map(move => move.day), ...sale.returnedVat?.days.map(item => item.day) ?? []]);
  return [...days].sort().map((day, index) => ({
    sourceId, day, createdDay, sale, moves: moves.filter(move => move.day === day).map(({ kind, method, amount }) => ({ kind, method, amount })),
    ...(visitDay && index === 0 ? { visitDay } : {}),
  }));
}
/** A sale in another currency is only counted as left out, on the days it moved money. Without `sale` nothing of it is ever added up. */
const leftOut = (rows: SaleRow[]): SaleRow[] => rows.map(({ sourceId, day, createdDay, moves }) => ({ sourceId, day, createdDay, moves }));

export async function stayRows(ctx: Ctx, id: Id<'bookings'>): Promise<SaleRow[]> {
  const booking: ReportDoc<'bookings'> | null = await ctx.db.get(id);
  // Nothing was ever received: an unpaid hold, or every payment cancelled.
  if (!booking || booking.amountPaid <= 0) return [];
  const [payments, refunds]: [ReportDoc<'bookingPayments'>[], ReportDoc<'bookingRefunds'>[]] = await Promise.all([
    all(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id))),
    all(ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id))),
  ]);
  const recorded = payments.filter(payment => payment.status === 'recorded');
  if (!recorded.length) throw new SaleNotMade();
  const paid = !booking.rangeOffer || Boolean(booking.rangeFinal && booking.paidAt);
  const paidDay = booking.rangeOffer
    ? paid && booking.paidAt !== undefined ? dayOf(booking.paidAt) : undefined
    : dayOf(Math.min(...recorded.map(payment => payment.effectiveAt)));
  const channel: ReportSale['channel'] = booking.source === 'admin' ? 'admin' : booking.source && booking.source !== 'web' ? 'messaging' : booking.chatSessionId ? 'web_chat' : 'web';
  const web = channel === 'web' || channel === 'web_chat';
  const attribution = booking.marketingAttribution;
  const tracked = web && attribution?.last;
  // A tracked link always wins; a staff-recorded answer only files an untracked stay apart.
  const told = tracked ? undefined : booking.heardFrom;
  // The visit is frozen on the booking with its id (shared/marketingAttribution buildAttribution); the raw one is deleted after a while.
  const visit = web && attribution?.evidence === 'tracked' && attribution.sessionId && attribution.session
    ? known({ id: attribution.sessionId, day: dayOf(attribution.session.startedAt), linkId: attribution.session.linkId, campaignId: attribution.session.campaignId }) : undefined;
  const projection = projectTender({
    payments: recorded.map(payment => ({ ...payment, date: payment.effectiveAt })),
    refunds: refunds.map(refund => ({ ...refund, date: refund.effectiveAt })),
  });
  const rows = rowsOf(id, dayOf(booking.createdAt), {
    kind: 'stay', label: booking.guestName, ref: booking.confirmationCode || undefined, propertyId: booking.propertyId,
    channel, bucket: told ? 'told' : channel === 'admin' ? 'staff' : channel === 'messaging' ? 'messaging' : tracked ? 'tracked' : 'unknown',
    ...(told ? { heardFrom: told } : {}),
    ...(tracked ? { evidence: attribution.evidence, last: touch(tracked), ...(attribution.evidence === 'tracked' && attribution.first ? { first: touch(attribution.first) } : {}) } : {}),
    session: visit, customPrice: !!booking.priceOverride, ...couponOf(booking.promotion), paidDay, paid,
    ...(booking.rangeOffer && paidDay ? { settlementDay: paidDay } : {}),
    collected: projection.collected, refunded: projection.refunded, discount: booking.priceOverride || !paid ? 0 : booking.promotion?.discount ?? 0,
  }, projection, visit && recorded.some(payment => payment.amount > 0) ? visit.day : undefined);
  return booking.currency === 'THB' ? rows : leftOut(rows);
}

type Bill = { sales: SaleRow[]; gaps: WithoutSystemFields<Doc<'commissionGaps'>>[]; /** Fees and walk-in massages on it, for Profitability. */ fees: ProfitRow[]; /** Visits with a refund on this bill: it counts on the visit when the bill itself doesn't. */ visits: Id<'appointments'>[] };

const visitsOf = (refunds: readonly ReportDoc<'appointmentRefunds'>[]) => [...new Set(refunds.map(refund => refund.appointmentId))];

export async function billRows(ctx: Ctx, id: Id<'orders'>): Promise<Bill> {
  const bill: ReportDoc<'orders'> | null = await ctx.db.get(id);
  const none: Bill = { sales: [], gaps: [], fees: [], visits: [] };
  const refundedVisits = () => all<ReportDoc<'appointmentRefunds'>>(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', id)));
  // Gone, so what it gave back for a visit counts on the visit.
  if (!bill) return { ...none, visits: visitsOf(await refundedVisits()) };
  const at = bill.paymentEffectiveAt ?? bill.paidAt;
  if (!isSettledOrder(bill) || at === undefined) return none;
  const [tenders, stayPayments, visitRefunds, refunds, payouts, lines]: [
    ReportDoc<'orderPayments'>[], ReportDoc<'bookingPayments'>[], ReportDoc<'appointmentRefunds'>[], ReportDoc<'orderRefunds'>[], ReportDoc<'returnPayouts'>[], ReportDoc<'orderLines'>[],
  ] = await Promise.all([
    all(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', id))),
    all(ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', id))),
    refundedVisits(),
    all(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', id))),
    all(ctx.db.query('returnPayouts').withIndex('by_orderId_and_businessDate', q => q.eq('orderId', id))),
    all(ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', id))),
  ]);
  const visits = visitsOf(visitRefunds);
  const gaps = await missingSellers(ctx, bill, lines, refunds);
  if (bill.voidUnreceived) return { ...none, gaps, visits };

  const day = dayOf(at), fees = [...feeLines(bill, day, lines, refunds), ...await walkInLines(ctx, bill, at, lines, refunds)];
  const projection = projectTender({
    payments: (bill.amendedTenders ?? tenders).map(tender => ({ ...tender, date: day })),
    stayPayments: stayPayments.filter(payment => payment.status === 'recorded' && payment.origin === 'pos').map(payment => ({ ...payment, date: day })),
    refunds: [
      ...visitRefunds.filter(refund => refund.status !== 'pending').map(refund => ({ ...refund, date: refund.effectiveAt })),
      ...refunds.map(refund => ({ ...refund, date: refund.businessDate })),
    ],
    // All of them are read, so their sum is the bill's own `returnedTotal`; that is written while nothing is given back yet, too.
    payouts,
  });
  const { collected, refunded } = projection;
  const itemised = bill.vatVersion === 2;
  const amounts = itemised ? projectOrderSale(lines) : undefined;
  const depositOnly = itemised && lines.length > 0 && lines.every(line => line.retailRange && !line.retailRange.sourceLineId);
  const pickupSettled = itemised && lines.some(line => line.retailRange?.sourceLineId && lineAppliedDeposit(line) > 0);
  const discount = bill.promotion?.discount ?? 0;
  if (collected === 0 && refunded === 0 && discount === 0 && !amounts?.saleValue && !amounts?.vatBase) return { ...none, gaps, fees, visits };

  // VAT given back on ranged products: the refund rows keep the line and the day each part was credited. VAT counted
  // when a package session was used goes back with the session, on the day its row names.
  const taxed = new Set(itemised ? lines.filter(line => line.retailRange && (line.saleSnapshot?.vatBase ?? 0) > 0).map(line => line._id) : []);
  const back = new Map<string, number>();
  for (const refund of refunds) if (taxed.has(refund.lineId)) back.set(refund.businessDate, (back.get(refund.businessDate) ?? 0) + refund.amount);
  const sessionsBack = lines.flatMap(line => {
    const day = line.saleSnapshot?.vatBackOn, amount = prepaidVatBase(line);
    return day ? [{ day, amount, vat: includedVat(amount) }] : [];
  });
  // The bill's own stay, or the stay it charged when that stay already had another open bill.
  const bookingId = bill.bookingId ?? stayPayments[0]?.bookingId;
  const booking: ReportDoc<'bookings'> | null = bookingId ? await ctx.db.get(bookingId) : null;
  const sales = rowsOf(id, day, {
    kind: 'order', label: orderPaymentRecord(bill, []).customer?.name ?? 'Walk-in', ref: orderTitle(bill.orderNumber), propertyId: booking?.propertyId,
    // Read with the scanned link and its campaign as they are then: tracked while both exist.
    channel: 'pos', bucket: 'staff', viaLinkId: bill.promotion?.viaLinkId, ...couponOf(bill.promotion),
    ...(!depositOnly && (collected > 0 || pickupSettled) ? { paidDay: day } : {}), ...(!depositOnly ? { settlementDay: day } : {}),
    paid: !depositOnly, collected, refunded, discount, ...amounts,
    ...(back.size || sessionsBack.length ? { returnedVat: { base: lines.reduce((sum, line) => sum + (line.saleSnapshot?.vatBase ?? 0) - prepaidVatBase(line), 0), days: [...[...back].map(([on, amount]) => ({ day: on, amount })), ...sessionsBack] } } : {}),
  }, projection);
  return { sales: bill.currency === 'THB' ? sales : leftOut(sales), gaps, fees, visits };
}

/**
 * The lines of a paid bill that nobody earns commission on: something sold without a seller, or a walk-in service
 * without a therapist, with money left on it. Kept as `commissionGaps` rows for Staff pay > Month.
 */
async function missingSellers(ctx: Ctx, bill: ReportDoc<'orders'>, lines: readonly ReportDoc<'orderLines'>[], refunds: readonly ReportDoc<'orderRefunds'>[]) {
  const gaps: WithoutSystemFields<Doc<'commissionGaps'>>[] = [];
  if (bill.status !== 'paid' || bill.paymentEffectiveAt === undefined) return gaps;
  for (const line of lines) {
    const type = saleTypeOfLine(line);
    if (!type || (type === 'service' ? line.staffId : line.sellerId)) continue;
    const refunded = refunds.filter(refund => refund.lineId === line._id).reduce((sum, refund) => sum + refund.amount, 0);
    const amount = (line.saleSnapshot?.paidShare ?? lineNet(line)) - refunded;
    if (amount <= 0) continue;
    if (type === 'service') {
      // Linked to a visit later, its therapist earns there; or it was split between people by hand.
      const link: ReportDoc<'orderLineLinks'> | null = await ctx.db.query('orderLineLinks').withIndex('by_lineId_and_status', q => q.eq('lineId', line._id).eq('status', 'active')).first();
      const rule: ReportDoc<'commissionSourceRules'> | null = await ctx.db.query('commissionSourceRules').withIndex('by_sourceKey', q => q.eq('sourceKey', 'line:' + line._id)).unique();
      if (link?.appointmentId || rule?.shares?.length) continue;
    }
    gaps.push({ kind: type === 'service' ? 'therapist' : 'seller', orderId: bill._id, lineId: line._id, name: line.name, amount, paidAt: bill.paymentEffectiveAt,
      ...(bill.receiptNumber !== undefined ? { receiptNumber: bill.receiptNumber } : {}) });
  }
  return gaps;
}

/** Money taken at the desk for a visit. Paid on a bill, or covered by a package, it is that bill's sale. */
export async function visitRows(ctx: Ctx, id: Id<'appointments'>): Promise<SaleRow[]> {
  const visit: ReportDoc<'appointments'> | null = await ctx.db.get(id);
  if (!visit) return [];
  const payments: ReportDoc<'appointmentPayments'>[] = (await all(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', id))))
    .filter(payment => payment.status === 'recorded');
  if (!payments.length) {
    if (visit.amountPaid > 0 && !await onBill(ctx, id)) throw new SaleNotMade();
    return [];
  }
  const refunds: ReportDoc<'appointmentRefunds'>[] = [];
  for (const refund of await all(ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', id)))) {
    if (refund.status === 'pending' || !isExternalRefund(refund)) continue;
    if (!refund.orderId || !(await billRows(ctx, refund.orderId)).sales.some(row => row.sale)) refunds.push(refund);
  }
  // A stay's visit paid at the desk is never part of the stay's money, so it is its own sale.
  const booking: ReportDoc<'bookings'> | null = visit.bookingId ? await ctx.db.get(visit.bookingId) : null;
  const day = dayOf(Math.min(...payments.map(payment => payment.effectiveAt)));
  const settlementDay = visit.rangeFinal && visit.paidAt !== undefined ? dayOf(visit.paidAt) : undefined;
  const paidDay = visit.rangeOffer ? settlementDay : day;
  const projection = projectTender({
    payments: payments.map(payment => ({ ...payment, date: payment.effectiveAt })),
    refunds: refunds.map(refund => ({ ...refund, date: refund.effectiveAt })),
  });
  const rows = rowsOf(id, day, {
    kind: 'appointment', label: visit.guestName, ref: visit.serviceNameSnapshot, propertyId: booking?.propertyId, channel: 'desk', bucket: 'staff',
    paidDay, paid: paidDay !== undefined, ...(visit.rangeOffer && settlementDay ? { settlementDay } : {}),
    collected: projection.collected, refunded: projection.refunded, discount: 0,
  }, projection);
  return visit.currency === 'THB' ? rows : leftOut(rows);
}
const onBill = async (ctx: Ctx, id: Id<'appointments'>) => Boolean(
  await ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', id)).first()
  ?? await ctx.db.query('orderLineLinks').withIndex('by_appointmentId_and_status', q => q.eq('appointmentId', id).eq('status', 'active')).first());
