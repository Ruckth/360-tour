import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../auth/model';
import { readBudget, readRangeWithinBudget, ReadBudgetExceeded } from '../../lib/readBudget';
import { apportionMoney } from '../../shared/commerce/allocation';
import { includedServiceVat, sessionWorth } from '../../shared/serviceVat';
import { refuse } from '../../shared/refuse';
import type { ReportDoc } from '../../shared/reportSources';
import type { profitReceiptReader } from './profitReceipt';

type UseId = Id<'sessionUses'>;
/** When the money moved. The report counts it on that day or on the visit's, whichever is later (profitRows visitLines). */
export type ProfitEvent = { id: string; at: number; revenue: number; kind: 'Refund' | 'Settlement' };
export async function packageTimeline(
  ctx: QueryCtx,
  visit: ReportDoc<'appointments'>,
  receipts: ReturnType<typeof profitReceiptReader>,
) {
  if (!visit.coverage && !visit.restoredCoverageAt && !(visit.attendeeId && visit.financialRevision)) return null;
  const uses = new Map<UseId, number | null>();
  if (visit.coverage) uses.set(visit.coverage.useId, null);
  if (visit.restoredCoverageAt || (visit.attendeeId && visit.financialRevision)) {
    // The return quotes are immutable and retain every restored use, even when the same visit
    // is redeemed and restored repeatedly. The appointment only stores its currently active use.
    const lines = await readRangeWithinBudget(
      ctx,
      ctx.db.query('orderLines').withIndex('by_appointmentId', (q) => q.eq('appointmentId', visit._id)),
    );
    for (const orderId of new Set(lines.map((l) => l.orderId))) {
      const returns = await readRangeWithinBudget(
        ctx,
        ctx.db
          .query('orderReturns')
          .withIndex('by_orderId_and_status', (q) => q.eq('orderId', orderId).eq('status', 'completed')),
      );
      for (const item of returns)
        for (const quote of item.visitReturns ?? []) {
          if (quote.appointmentId === visit._id && quote.restore && item.completedAt !== undefined)
            uses.set(quote.restore.useId, item.completedAt);
        }
    }
  }
  if (!uses.size) return null;
  const budget = readBudget(ctx);
  async function get<T extends 'sessionUses' | 'sessionGrants' | 'orderLines'>(id: Id<T>) {
    if (!budget.range()) throw new ReadBudgetExceeded();
    const row = await ctx.db.get(id);
    if (!row) refuse('refused', 'Review the package sale for ' + visit.confirmationCode);
    if (!budget.document(row)) throw new ReadBudgetExceeded();
    return row;
  }
  const entries = [];
  for (const [id, restoredAt] of uses) {
    const use = await get(id);
    if (use.kind !== 'use' || !use.bucket) refuse('refused', 'Review the package use for ' + visit.confirmationCode);
    const grant = await get(use.grantId),
      original = await get(grant.lineId);
    const contents = original.saleSnapshot?.contents ?? [],
      index = contents.findIndex((p) => p.contentKey === grant.contentKey);
    const part = contents[index];
    if (!part) refuse('refused', 'Missing package sale allocation for ' + visit.confirmationCode);
    if (use.bucket === 'paid' && !use.unit) refuse('refused', 'Review the package use for ' + visit.confirmationCode);
    // Counted with each visit when nothing of the sessions was taxed at the sale.
    const atUse = part.vatProfile === 'standard' && !part.vatBase;
    const tax = atUse ? null : part.vatBase ? apportionMoney(await receipts.tax(original), contents.map((p) => p.vatBase))[index] : 0;
    const worth = use.unit ? sessionWorth(part, use.unit, tax) : { share: 0, vat: 0 };
    const revenue = worth.share - worth.vat;
    entries.push({ id, createdAt: use.createdAt, creation: use._creationTime, revenue, restoredAt });
  }
  entries.sort((a, b) => a.createdAt - b.createdAt || a.creation - b.creation || a.id.localeCompare(b.id));
  const events: ProfitEvent[] = [];
  for (const [i, item] of entries.entries()) {
    if (i > 0)
      events.push({
        id: 'redeem-' + item.id,
        at: item.createdAt,
        revenue: item.revenue,
        kind: 'Settlement',
      });
    if (item.restoredAt !== null)
      events.push({
        id: 'restore-' + item.id,
        at: item.restoredAt,
        revenue: -item.revenue,
        kind: 'Refund',
      });
  }
  const last = entries[entries.length - 1],
    first = entries[0];
  // Giving a session back empties the visit's payment, so money on it now was taken instead, whatever day it carries.
  if (last.restoredAt !== null && !visit.coverage && visit.paidAt !== undefined && visit.amountPaid > 0) {
    const tax = (await receipts.visitTax(visit)) ?? includedServiceVat(visit.amountPaid);
    events.push({
      id: 'recollection-' + visit._id,
      at: visit.paidAt,
      revenue: visit.amountPaid - tax,
      kind: 'Settlement',
    });
  }
  return { earned: first.revenue, paidAt: first.revenue > 0 ? first.createdAt : undefined, events };
}
