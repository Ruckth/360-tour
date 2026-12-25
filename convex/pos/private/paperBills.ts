import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { PRIMARY_BRANCH, readBranch, readBranchByKey } from '../../branches/model';
import { appointmentMoney } from '../../services/model';
import { orderSellingBranch } from '../../shared/branchTypes';
import { includedVat, lineBalance, lineVatBase, stillToCollect } from '../../shared/orderMath';
import { paperTotalsOf, partVat, thaiName, type BillState, type PaperLine, type PaperTotals } from '../../shared/papers';
import { stayMoney } from '../../shared/stayMoney';
import { resortLocalParts } from '../../shared/time';
import type { paperSource } from '../paperTables';
import { fundedAmounts } from './creditSpend';
import { customerIdSet } from './customerIds';
import { openOrderCharging } from './orderLinks';
import { draftExemptVariants } from './orderLifecycle';
import { orderLines } from './orderLines';
import { billVat, earlierOf, orderPaperLines } from './paperSnapshots';
import type { TaxDocument } from './taxPapers';

/**
 * What an invoice asks for: the money still to pay on one open bill, visit or stay, as it is now. Used by the
 * paper endpoints only (it reads services, whose model already uses pos).
 */
export type PaperSource = Infer<typeof paperSource>;
export type Bill = {
  customerId: Id<'customers'> | undefined; branch: Doc<'branches'> | null; revision: number; currency: string; lines: PaperLine[]; totals: PaperTotals;
  /** Why no invoice can be made of it now. */
  problem: string | null;
};
type ReadCtx = QueryCtx | MutationCtx;

/** The same person, also when one of the two profiles was merged into the other. */
export async function samePerson(ctx: ReadCtx, a: Id<'customers'> | undefined, b: Id<'customers'> | undefined): Promise<boolean> {
  return a === b || Boolean(a && b && (await customerIdSet(ctx, a)).includes(b));
}

export const sourceId = (source: PaperSource): string => 'orderId' in source ? source.orderId : 'appointmentId' in source ? source.appointmentId : source.bookingId;

/** The customer a bill, visit or stay is for now. */
export async function sourceCustomer(ctx: ReadCtx, source: Partial<{ orderId: Id<'orders'>; appointmentId: Id<'appointments'>; bookingId: Id<'bookings'> }>): Promise<Id<'customers'> | undefined> {
  if (source.orderId) return (await ctx.db.get(source.orderId))?.customerId;
  if (source.appointmentId) return (await ctx.db.get(source.appointmentId))?.attendeeId;
  return source.bookingId ? (await ctx.db.get(source.bookingId))?.customerId : undefined;
}

const PAID = 'Nothing is left to pay.', ON_BILL = 'This is on an open bill. Make the invoice from that bill.', PAYING = 'A payment of this bill has started. Finish or cancel it first.';

export async function readBill(ctx: ReadCtx, source: PaperSource): Promise<Bill | null> {
  if ('orderId' in source) {
    const order = await ctx.db.get(source.orderId);
    if (!order) return null;
    const rows = order.status === 'draft' ? await orderLines(ctx, order._id) : [];
    const paper = orderPaperLines(order, rows, undefined, await draftExemptVariants(ctx, rows)), lines = paper.lines.filter(line => (line.covered ?? line.amount) > 0);
    const totals = paperTotalsOf(lines, await billVat(ctx, paper)), branchId = orderSellingBranch(order);
    return {
      customerId: order.customerId, branch: (branchId ? await readBranch(ctx, branchId) : null) ?? await readBranchByKey(ctx, PRIMARY_BRANCH.key), revision: order.revision ?? 0, currency: order.currency, lines, totals,
      problem: order.status === 'paid' ? PAID : order.status !== 'draft' ? 'This bill is closed.' : order.activeAttemptId || order.activeOnlineAttemptId ? PAYING : totals.total ? null : PAID,
    };
  }
  const branch = await readBranchByKey(ctx, PRIMARY_BRANCH.key);
  if ('appointmentId' in source) {
    const visit = await ctx.db.get(source.appointmentId);
    if (!visit) return null;
    const { owed, net, pendingFinalPrice } = appointmentMoney(visit), { date, time } = resortLocalParts(visit.start);
    return {
      customerId: visit.attendeeId, branch, revision: visit.revision ?? 0, currency: visit.currency,
      ...await due(ctx, source, { key: visit._id, name: visit.serviceNameSnapshot, nameTh: thaiName('service', visit.serviceNameSnapshot), detail: `${date} ${time}` }, visit.price, owed, net),
      problem: visit.status === 'cancelled' || visit.status === 'no_show' ? 'This visit is cancelled.' : pendingFinalPrice ? 'Set the final price first.' : !owed ? PAID : await openOrderCharging(ctx, source) ? ON_BILL : null,
    };
  }
  const stay = await ctx.db.get(source.bookingId);
  if (!stay) return null;
  const { owed, net } = stayMoney(stay), name = (await ctx.db.get(stay.propertyId))?.name ?? 'Stay';
  return {
    customerId: stay.customerId, branch, revision: stay.revision ?? 0, currency: stay.currency,
    ...await due(ctx, source, { key: stay._id, name, nameTh: thaiName('booking', name), detail: `${stay.checkIn} → ${stay.checkOut}` }, stay.total, owed, net),
    problem: stay.status === 'cancelled' ? 'This stay is cancelled.' : stay.rangeOffer && !stay.rangeFinal ? 'Set the final price first.' : !owed ? PAID : await openOrderCharging(ctx, source) ? ON_BILL : null,
  };
}

/** The rest of one price: its VAT is the VAT of all of it, less what the papers of the earlier payments hold. */
async function due(ctx: ReadCtx, source: Exclude<PaperSource, { orderId: unknown }>, line: Pick<PaperLine, 'key' | 'name' | 'nameTh' | 'detail'>, price: number, owed: number, net: number): Promise<Pick<Bill, 'lines' | 'totals'>> {
  if (!owed) return { lines: [], totals: paperTotalsOf([]) };
  const amount = Math.max(price, owed), before = Math.max(0, Math.min(amount - owed, net)), earlier = net > 0 ? await earlierOf(ctx, source) : null;
  const lines: PaperLine[] = [{ ...line, ...(net > 0 ? { part: 'balance' as const } : {}), qty: 1, unitPrice: amount, amount, covered: owed, ...(before ? { before } : {}), vatProfile: 'standard', vatBase: owed }];
  const paid = Math.max(0, net);
  return { lines, totals: paperTotalsOf(lines, partVat(paid, owed, earlier?.money === paid ? earlier.vat : includedVat(paid))) };
}

const CLOSED = { state: 'closed', left: null } as const;
/**
 * How the bill of an invoice stands, for the buyer it was made out to. `closed`: the bill was cancelled, its money
 * changed, or it is someone else's now, so this invoice asks for something that is no longer so.
 */
export async function invoiceState(ctx: ReadCtx, invoice: TaxDocument): Promise<{ state: BillState; left: number | null }> {
  const { source, totals: { total }, lines: [asked] } = invoice;
  const settled = (owed: number) => owed <= 0 ? { state: 'paid' as const, left: 0 } : owed < total ? { state: 'partPaid' as const, left: owed } : { state: 'open' as const, left: total };
  if ('orderId' in source) {
    const order = await ctx.db.get(source.orderId);
    if (!order || order.status !== 'draft' && order.status !== 'paid' || !await samePerson(ctx, order.customerId, invoice.customerId)) return CLOSED;
    const paid = order.status === 'paid';
    if ((paid ? order.settledRevision : order.revision) !== invoice.sourceRevision && !await sameMoney(ctx, order, invoice)) return CLOSED;
    if (paid) return settled(0);
    const attempt = order.activeAttemptId ? await ctx.db.get(order.activeAttemptId) : null;
    return settled(attempt?.orderId === order._id ? stillToCollect(attempt.reviewedRequest.due, fundedAmounts(attempt.reviewedRequest), attempt.legs) : total);
  }
  if ('appointmentId' in source) {
    const visit = await ctx.db.get(source.appointmentId);
    if (!visit || visit.status === 'cancelled' || visit.status === 'no_show' || !await samePerson(ctx, visit.attendeeId, invoice.customerId)) return CLOSED;
    const { owed, pendingFinalPrice } = appointmentMoney(visit);
    return pendingFinalPrice || Math.max(visit.price, total) !== asked?.amount ? CLOSED : settled(owed);
  }
  const stay = await ctx.db.get(source.bookingId);
  if (!stay || stay.status === 'cancelled' || !await samePerson(ctx, stay.customerId, invoice.customerId)) return CLOSED;
  if (stay.rangeOffer && !stay.rangeFinal || Math.max(stay.total, total) !== asked?.amount || asked.detail !== `${stay.checkIn} → ${stay.checkOut}`) return CLOSED;
  return settled(stayMoney(stay).owed);
}
/** The bill was touched since: whether it still asks for the same money for the same rows, as before anything was paid at the desk. */
async function sameMoney(ctx: ReadCtx, order: Doc<'orders'>, invoice: TaxDocument): Promise<boolean> {
  const rows = await orderLines(ctx, order._id), unpaid = rows.map(row => ({ ...row, saleSnapshot: undefined }));
  const now = order.status === 'draft' ? orderPaperLines(order, rows, undefined, await draftExemptVariants(ctx, rows)) : orderPaperLines(order, unpaid, { paidShares: unpaid.map(row => lineBalance(row)), vatBases: unpaid.map(row => lineVatBase(row)) });
  const said = (lines: readonly PaperLine[]) => JSON.stringify(lines.filter(line => line.covered !== 0).map(line => [line.key, line.amount, line.covered, ...(order.status === 'draft' ? [line.vatBase] : [])]));
  return said(now.lines) === said(invoice.lines);
}
