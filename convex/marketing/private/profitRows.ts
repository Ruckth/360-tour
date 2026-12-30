import type { WithoutSystemFields } from 'convex/server';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { ReadBudgetExceeded, readBudget, readRangeWithinBudget } from '../../lib/readBudget';
import { lineNet, lineVatBase } from '../../shared/orderMath';
import { prepaidVatBase } from '../../shared/tenderProjection';
import type { StoredProfitLine } from '../../shared/profitability';
import { refuse } from '../../shared/refuse';
import type { ReportDoc } from '../../shared/reportSources';
import { visitCost } from '../../shared/serviceAddOns';
import { addOnsNet } from '../../shared/staffPay/metrics';
import { includedServiceVat, revenueRemaining, serviceReceiptShares } from '../../shared/serviceVat';
import { resortDateTime, resortTodayIso as dayOf } from '../../shared/time';
import { packageTimeline, type ProfitEvent } from './profitPackages';
import { profitReceiptReader } from './profitReceipt';

/**
 * One delivered visit, or the fees and walk-in massages on one bill, as their `profitLines` rows. What each earned before VAT, on which day,
 * for whom and at which recorded cost is decided here and nowhere else; the reader (profitFacts) selects by day, looks up
 * what can change for many visits at once (a back-dated cost, a merged customer) and adds up.
 */
export type ProfitRow = WithoutSystemFields<Doc<'profitLines'>>;
type Visit = ReportDoc<'appointments'>;

/**
 * What a visit earned when it was delivered, then every later change of it. Null: its final price isn't agreed yet.
 * `covered`: a package paid for it.
 */
async function visitEarnings(ctx: QueryCtx, visit: Visit) {
  const receipt = profitReceiptReader(ctx);
  const timeline = await packageTimeline(ctx, visit, receipt);
  if (!timeline && visit.rangeOffer && !visit.rangeFinal) return null;
  const charged = visitCost(visit) - (visit.addOnsBilled ?? 0);
  const tax = (await receipt.visitTax(visit)) ?? includedServiceVat(charged);
  return {
    covered: timeline !== null, earned: (timeline?.earned ?? charged - tax) + addOnsNet({ ...visit, addOnsRefunded: 0 }),
    paidAt: timeline ? timeline.paidAt : visit.amountPaid > 0 ? visit.paidAt : undefined,
    events: [...timeline?.events ?? [], ...(visit.amountRefunded > 0 ? await refundEvents(ctx, visit, charged, tax) : []), ...(visit.addOnsRefunded ? await addOnRefundEvents(ctx, visit) : [])],
  };
}

/**
 * One completed visit's recognized service revenue before VAT over its whole life: the package use or the paid price net
 * of its tax, later package events, and refunds as they reverse revenue and tax (a full refund leaves 0, while the
 * service was still delivered). Null for a visit never paid and with no package use: it recognizes
 * nothing. Reads count against the invocation's read budget.
 */
export async function visitRecognizedRevenue(ctx: QueryCtx, visit: Doc<'appointments'>) {
  const money = await visitEarnings(ctx, visit);
  if (!money || (!money.covered && (visit.amountPaid <= 0 || (visit.rangeOffer && visit.paymentStatus === 'unpaid')))) return null;
  return money.events.reduce((sum, event) => sum + event.revenue, money.earned);
}

/** Money given back on the bill rows of the visit's add-ons, each as it reverses their revenue and tax, on its business day as the bill's reports have it. */
async function addOnRefundEvents(ctx: QueryCtx, visit: Visit): Promise<ProfitEvent[]> {
  const rows: ReportDoc<'orderLines'>[] = await readRangeWithinBudget(ctx, ctx.db.query('orderLines').withIndex('by_addOnAppointmentId', q => q.eq('addOnAppointmentId', visit._id)));
  const refunds: ReportDoc<'orderRefunds'>[] = (await Promise.all(rows.map(row => readRangeWithinBudget(ctx, ctx.db.query('orderRefunds').withIndex('by_lineId', q => q.eq('lineId', row._id)))))).flat();
  let given = 0;
  return refunds.sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a._creationTime - b._creationTime).map(refund => {
    const before = addOnsNet({ ...visit, addOnsRefunded: given });
    given += refund.amount;
    return { id: refund._id, at: resortDateTime(refund.businessDate, '12:00'), revenue: addOnsNet({ ...visit, addOnsRefunded: given }) - before, kind: 'Refund' };
  });
}

async function refundEvents(ctx: QueryCtx, visit: Visit, charged: number, tax: number): Promise<ProfitEvent[]> {
  const refunds: ReportDoc<'appointmentRefunds'>[] = await readRangeWithinBudget(ctx, ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', visit._id)));
  const events = refunds.filter(row => row.status !== 'pending').map(row => ({ id: String(row._id), at: row.effectiveAt, amount: row.amount }));
  // Pending provider refunds already reserve money in the appointment rollup.
  const unitemized = visit.amountRefunded - refunds.reduce((sum, row) => sum + row.amount, 0);
  if (unitemized > 0) events.push({ id: 'unitemized-refund-' + visit._id, at: visit.refundedAt ?? visit.end, amount: unitemized });
  events.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  // Money collected above the final price is refundable surplus, outside earned revenue and VAT.
  let balance = visit.rangeFinal ? Math.max(charged, visit.amountPaid) : charged;
  const remaining = (value: number) => revenueRemaining(visit.rangeFinal ? Math.max(0, Math.min(charged, value)) : value, charged, tax);
  return events.map(event => {
    const revenue = remaining(balance - event.amount) - remaining(balance);
    balance -= event.amount;
    return { id: event.id, at: event.at, revenue, kind: 'Refund' };
  });
}

/** The cost finance entered for this visit, or the version its service had on delivery. Without one, a later back-dated cost counts: the reader looks it up. */
async function recordedCosts(ctx: QueryCtx, visit: Visit): Promise<Pick<NonNullable<StoredProfitLine['visit']>, 'basis' | 'costs' | 'version'>> {
  if (visit.actualCosts) {
    const { version, ...costs } = visit.actualCosts;
    return { basis: 'Actual', costs, version };
  }
  if (!visit.costScheduleId) return { basis: 'Historical estimate' };
  if (!readBudget(ctx).range()) throw new ReadBudgetExceeded();
  const rule = await ctx.db.get(visit.costScheduleId);
  if (!rule) refuse('refused', 'A recorded service cost version is missing.');
  return { basis: 'Scheduled', costs: { staff: rule.staff, materials: rule.materials, tools: rule.tools } };
}

/** What therapists earned on it, when anything was entered. Counts only while staff pay is on, so the reader decides. */
async function commissionOf(ctx: QueryCtx, sourceKey: string) {
  const entries: ReportDoc<'commissionEntries'>[] = await readRangeWithinBudget(ctx, ctx.db.query('commissionEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)));
  return entries.length ? { commission: entries.reduce((sum, entry) => sum + entry.amount, 0) } : {};
}

export async function visitLines(ctx: QueryCtx, id: Id<'appointments'>): Promise<ProfitRow[]> {
  const visit: Visit | null = await ctx.db.get(id);
  if (visit?.status !== 'completed') return [];
  const day = dayOf(visit.end);
  // In another currency: only counted as left out.
  if (visit.currency !== 'THB') return [{ sourceId: id, day }];
  const [money, recorded, commission] = await Promise.all([visitEarnings(ctx, visit), recordedCosts(ctx, visit), visit.actualCosts ? {} : commissionOf(ctx, 'appointment:' + id)]);
  if (!money) return [];
  const { earned, paidAt, events } = money, { costs, version, basis } = recorded;
  // Only the attendee identifies a service customer. A payer or a matching name can belong to someone else.
  const customerId = visit.attendeeId ?? visit.reportCustomerId;
  const paidDay = paidAt === undefined || earned <= 0 ? undefined : dayOf(Math.max(visit.end, paidAt));
  const row = (on: string, line: Pick<StoredProfitLine, 'id' | 'kind' | 'revenue'>, own: Partial<NonNullable<StoredProfitLine['visit']>> = {}): ProfitRow => ({
    sourceId: id, day: on, ...(customerId ? { customerId } : {}),
    line: { ...line, ref: visit.confirmationCode, service: visit.serviceNameSnapshot, serviceId: visit.serviceId, source: visit.source,
      visit: { end: visit.end, basis, ...commission, ...own } },
  });
  return [
    row(day, { id, kind: 'Service', revenue: earned }, { linkable: !visit.attendeeId, ...(costs ? { costs } : {}), ...(version === undefined ? {} : { version }), ...(paidDay === day ? { paid: true } : {}) }),
    // Paid on a later day: the money counts on delivery, and the customer is new on the day they paid.
    ...(paidDay !== undefined && paidDay > day ? [row(paidDay, { id: 'settlement-' + id, kind: 'Settlement', revenue: 0 })] : []),
    ...events.filter(event => event.revenue).map(event => row(dayOf(Math.max(visit.end, event.at)), { id: event.id, kind: event.kind, revenue: event.revenue })),
  ];
}

/** Whether this row is a paid delivery: the first of a customer's makes them new. */
export const isPaidDelivery = ({ kind, visit }: StoredProfitLine) => kind === 'Settlement' || Boolean(visit?.paid);

const billTaxes = (lines: readonly ReportDoc<'orderLines'>[]) => serviceReceiptShares(lines.map(line => prepaidVatBase(line) ? 0 : line.saleSnapshot?.vatBase ?? lineVatBase(line)));
const lineGrossPaid = (line: ReportDoc<'orderLines'>) => line.saleSnapshot?.paidShare ?? lineNet(line);

/** What was given back of one row, as it reverses revenue and its share of the tax. */
function givenBack(line: ReportDoc<'orderLines'>, gross: number, tax: number, refunds: readonly ReportDoc<'orderRefunds'>[]) {
  const net = (value: number) => revenueRemaining(value, gross, tax);
  let balance = gross;
  return refunds.filter(refund => refund.lineId === line._id)
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate) || a._creationTime - b._creationTime)
    .map(refund => {
      const revenue = net(balance - refund.amount) - net(balance);
      balance -= refund.amount;
      return { day: refund.businessDate, id: refund._id as string, revenue };
    });
}

/** Cancellation and no-show fees on a bill, and what was given back of them. Separate from delivered visits, also when both are on one bill. */
export function feeLines(bill: ReportDoc<'orders'>, paidOn: string, lines: readonly ReportDoc<'orderLines'>[], refunds: readonly ReportDoc<'orderRefunds'>[]): ProfitRow[] {
  if (bill.currency !== 'THB' || !lines.some(line => line.fee)) return [];
  const taxes = billTaxes(lines);
  return lines.flatMap((line, index) => {
    if (!line.fee) return [];
    const gross = lineGrossPaid(line), tax = taxes[index]!;
    const row = (day: string, id: string, kind: 'Fee' | 'Refund', revenue: number): ProfitRow =>
      ({ sourceId: bill._id, day, line: { id, kind, revenue, ref: 'Order #' + bill.orderNumber, service: 'Cancellation and no-show fees', serviceId: 'fees', source: 'pos' } });
    return [row(paidOn, line._id, 'Fee', gross - tax), ...givenBack(line, gross, tax, refunds).map(({ day, id, revenue }) => row(day, id, 'Refund', revenue))];
  });
}

/** `total` in `parts` whole-satang parts, the first ones taking what is left over. */
const split = (total: number, parts: number) => Array.from({ length: parts }, (_, index) => Math.trunc(total / parts) + (index < Math.abs(total % parts) ? Math.sign(total) : 0));

/**
 * Walk-in massages on a paid bill: service rows with no visit behind them, so each was delivered when it was sold,
 * one delivery for each. A row linked to a visit after payment is that visit's; one paid by a package or given free
 * was not paid for here.
 */
export async function walkInLines(ctx: QueryCtx, bill: ReportDoc<'orders'>, paidAt: number, lines: readonly ReportDoc<'orderLines'>[], refunds: readonly ReportDoc<'orderRefunds'>[]): Promise<ProfitRow[]> {
  if (bill.status !== 'paid' || bill.currency !== 'THB') return [];
  const walkIn = (line: ReportDoc<'orderLines'>) => line.kind === 'service' && !line.appointmentId && !line.fee;
  if (!lines.some(walkIn)) return [];
  const taxes = billTaxes(lines);
  return (await Promise.all(lines.map(async (line, index): Promise<ProfitRow[]> => {
    const gross = lineGrossPaid(line), tax = taxes[index]!;
    if (!walkIn(line) || gross <= 0) return [];
    const link: ReportDoc<'orderLineLinks'> | null = await ctx.db.query('orderLineLinks').withIndex('by_lineId_and_status', q => q.eq('lineId', line._id).eq('status', 'active')).first();
    if (link?.appointmentId) return [];
    const { commission } = await commissionOf(ctx, 'line:' + line._id);
    const units = Math.max(1, Math.floor(line.qty)), shares = commission === undefined ? undefined : split(commission, units);
    const row = (day: string, id: string, kind: 'Service' | 'Refund', revenue: number, unit = 0): ProfitRow => ({
      sourceId: bill._id, day,
      line: { id, kind, revenue, ref: 'Order #' + bill.orderNumber, service: line.name, serviceId: line.serviceId ?? 'till', source: 'pos',
        visit: { end: paidAt, basis: 'Historical estimate', till: true, ...(shares ? { commission: shares[unit]! } : {}) } },
    });
    return [
      ...split(gross - tax, units).map((revenue, unit) => row(dayOf(paidAt), unit ? line._id + '-' + unit : line._id, 'Service', revenue, unit)),
      ...givenBack(line, gross, tax, refunds).map(({ day, id, revenue }) => row(day, id, 'Refund', revenue)),
    ];
  }))).flat();
}
