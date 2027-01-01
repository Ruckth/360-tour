import { v, type Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { BASIS_POINTS, percentageOf, roundRatio } from '../money';
import { includedVat, lineBalance, lineNet, lineVatBase, type LineKind } from '../orderMath';
import { includedServiceVat } from '../serviceVat';
import { addOnsNet, visitNet } from './metrics';
import type { Rate, SaleType } from './programme';

export const commissionReason = v.union(
  v.literal('paid'), v.literal('refund'), v.literal('void'), v.literal('status'), v.literal('staff_change'),
  v.literal('seller_change'), v.literal('override'), v.literal('split'), v.literal('resync'),
);
export type CommissionReason = Infer<typeof commissionReason>;
export type Share = { staffId: Id<'staff'>; bps: number };
export function validShares(shares: readonly Share[]) {
  return shares.length >= 2 && shares.length <= 4 && new Set(shares.map(s => s.staffId)).size === shares.length &&
    shares.every(s => Number.isInteger(s.bps) && s.bps >= 500) && shares.reduce((sum, s) => sum + s.bps, 0) === BASIS_POINTS;
}

export function placeMonth(month: string, status: 'open' | 'closed' | 'paid' | undefined, current: string) {
  return status === 'closed' || status === 'paid' ? current : month;
}

type Visit = Parameters<typeof visitNet>[0] & Pick<Doc<'appointments'>, 'status' | 'staffId' | 'paidAt'> & { currency?: string };
export function appointmentTarget(visit: Visit, use?: Pick<Doc<'sessionUses'>, 'kind' | 'createdAt'> | null) {
  if (!visit.staffId || visit.paymentStatus === 'unpaid' || visit.status === 'cancelled' || visit.status === 'no_show') return null;
  if (visit.currency !== undefined && visit.currency !== 'THB') return null;
  if (visit.coverage) {
    if (use?.kind !== 'use') return null;
    const price = visit.coverage.priceBefore ?? 0;
    // Add-ons the session doesn't cover were sold and done with it.
    const session = price - includedServiceVat(price);
    return { saleType: 'session' as const, paidAt: use.createdAt, base: session + addOnsNet(visit), originalBase: session + addOnsNet({ ...visit, addOnsRefunded: 0 }), units: 1, qty: 1 };
  }
  if (visit.paidAt === undefined) return null;
  const base = visitNet(visit);
  if (!base) return null;
  return { saleType: 'service' as const, paidAt: visit.paidAt, base,
    originalBase: visitNet({ ...visit, amountRefunded: 0, addOnsRefunded: 0 }), units: 1, qty: 1 };
}

type SoldRow = { paidShare: number; vatBase?: number; contents?: readonly { vatProfile: 'standard' | 'exempt'; paidShare: number; vatBase: number }[] };
/**
 * What of a sold package has its VAT counted at each use. Commission is worked out without VAT, so the seller earns the
 * same as on a package that counts it at the sale.
 */
const laterVatBase = (sold: SoldRow | undefined) =>
  (sold?.contents ?? []).reduce((sum, part) => sum + (part.vatProfile === 'standard' && !part.vatBase ? part.paidShare : 0), 0);

export function lineTarget(
  line: Parameters<typeof lineNet>[0] & { kind?: LineKind; saleSnapshot?: SoldRow },
  refunded: number,
  options?: { exempt?: boolean; packageVatBase?: number },
) {
  const collected = line.saleSnapshot?.paidShare ?? (line.retailRange?.sourceLineId !== undefined ? lineBalance(line) : lineNet(line));
  const vatBase = (line.saleSnapshot?.vatBase ?? options?.packageVatBase ?? (options?.exempt || line.kind === 'voucher' ? 0 : lineVatBase(line))) + laterVatBase(line.saleSnapshot);
  const originalBase = Math.max(0, collected - includedVat(vatBase));
  const kept = Math.max(0, collected - refunded);
  return { originalBase, qty: line.qty, base: collected ? roundRatio(BigInt(originalBase) * BigInt(kept), collected) : 0,
    units: collected ? line.qty * kept / collected : 0 };
}

/** Use the original quantity for fixed rates. Prorating both units and base would deduct refunds twice. */
export function amountFor(rate: Rate, base: number, qty: number, shareBps: number, originalBase = base, allocated = percentageOf(base, shareBps)) {
  if (rate.kind === 'none') return 0;
  if (rate.kind === 'percent') return percentageOf(allocated, rate.bps);
  const fixed = BigInt(rate.amount) * BigInt(qty) * BigInt(shareBps);
  const earned = originalBase ? roundRatio(fixed * BigInt(base), BigInt(originalBase) * BigInt(BASIS_POINTS)) : roundRatio(fixed, BASIS_POINTS);
  return base ? Math.min(allocated, earned) : earned;
}

type Amounts = { staffId: Id<'staff'>; saleType?: SaleType; base: number; units: number; amount: number };
/** Normalize fractional item counts to keep repeated reconciliations stable. */
export const unitsRounded = (n: number) => Math.round(n * 1e9) / 1e9;
export function deltas<T extends Amounts>(existing: readonly T[], targets: readonly T[]) {
  const keyOf = (row: Pick<Amounts, 'staffId' | 'saleType'>) => row.saleType ? `${row.staffId}\0${row.saleType}` : row.staffId;
  const remaining = new Map(targets.map(row => [keyOf(row), {
    staffId: row.staffId, ...(row.saleType ? { saleType: row.saleType } : {}), base: row.base, units: unitsRounded(row.units), amount: row.amount,
  }]));
  for (const row of existing) {
    const key = keyOf(row);
    const next = remaining.get(key) ?? {
      staffId: row.staffId, ...(row.saleType ? { saleType: row.saleType } : {}), base: 0, units: 0, amount: 0,
    };
    next.base -= row.base;
    next.amount -= row.amount;
    next.units = unitsRounded(next.units - row.units);
    remaining.set(key, next);
  }
  return [...remaining.values()].filter(row => row.base || row.units || row.amount);
}
