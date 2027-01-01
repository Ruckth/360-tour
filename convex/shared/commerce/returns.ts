import { ConvexError } from 'convex/values';
import { assertMoney, roundRatio } from '../money';
import { MAX_TENDERS, TENDER_METHODS, type TenderMethod } from '../orderMath';
import type { ExternalTender, TenderCells } from './allocation';
import { assertCount, COMMERCE_LIMITS } from './caps';

/** A receipt row a package session paid for and that still holds the session: only Return items gives it back. */
export const sessionPaid = (line: { coverage?: { useId?: string }; saleSnapshot?: { returnedUnits: number } }) =>
  line.coverage?.useId !== undefined && !line.saleSnapshot?.returnedUnits;

export type UnitProgress = {
  unitsSold: number;
  /** Cumulative units before this action and at its requested target. */
  unitsBefore: number;
  unitsThrough: number;
};

/** Difference between two rounded cumulative amounts. Also works for paid VAT uses and voucher face satang. */
export function incrementalShare(paidShare: number, { unitsSold, unitsBefore, unitsThrough }: UnitProgress) {
  assertMoney(paidShare, 'Frozen share', { allowZero: true });
  assertCount('Original units', unitsSold, 1);
  assertCount('Previous units', unitsBefore, 0, unitsSold);
  assertCount('Target units', unitsThrough, unitsBefore, unitsSold);
  const cumulative = (units: number) => roundRatio(BigInt(paidShare) * BigInt(units), unitsSold);
  const total = cumulative(unitsThrough);
  return { amount: total - cumulative(unitsBefore), total };
}

export type SessionRefundMode = 'paid_share' | 'normal_price';

export type SessionReturn = UnitProgress & {
  paidShare: number;
  normalUnitPrice: number;
  /** Paid uses at the time of the return quote. Goodwill uses never enter this count. */
  paidUnitsUsed: number;
};

/**
 * The normal-price option leaves each retained unit at list price, whether used yet
 * or still available. This makes the cumulative refund monotone across intervening uses.
 */
export function quoteSessionReturn(input: SessionReturn, settings: { sessionRefundMode: SessionRefundMode }) {
  const { unitsSold, unitsThrough, unitsBefore, paidShare, normalUnitPrice, paidUnitsUsed } = input;
  assertCount('Original units', unitsSold, 1);
  assertCount('Used paid units', paidUnitsUsed, 0, unitsSold);
  const unused = unitsSold - paidUnitsUsed;
  assertCount('Previous units', unitsBefore, 0, unused);
  assertCount('Target units', unitsThrough, unitsBefore, unused);
  if (settings.sessionRefundMode === 'paid_share') return incrementalShare(paidShare, input);

  assertMoney(normalUnitPrice, 'Normal unit price', { allowZero: true });
  assertMoney(paidShare, 'Frozen share', { allowZero: true });
  const cumulative = (returned: number) => {
    if (returned === 0) return 0;
    const remaining = BigInt(paidShare) - BigInt(normalUnitPrice) * BigInt(unitsSold - returned);
    return remaining > 0n ? Number(remaining) : 0;
  };
  const total = cumulative(unitsThrough);
  return { amount: total - cumulative(unitsBefore), total };
}

/**
 * Which of a package's sessions the next one is, counted from 1. Refunds take theirs from the first on, so uses take
 * the last one that is free. Each session keeps its own share of the price: whatever the order, and when some come back
 * and are used again, what was used and what went back add up to the satang.
 */
export function nextSessionUnit({ total, returnedUnits, usedUnits = [] }: { total: number; returnedUnits: number; usedUnits?: readonly number[] }) {
  let unit = total;
  while (usedUnits.includes(unit)) unit--;
  assertCount('Session of the package', unit, returnedUnits + 1, total);
  return unit;
}
/** What session number `unit` of a package is worth. */
export const sessionShare = (paidShare: number, total: number, unit: number) =>
  incrementalShare(paidShare, { unitsSold: total, unitsBefore: unit - 1, unitsThrough: unit }).amount;

/**
 * Unused paid sessions whose money can still go back. A package sold under terms that end the money with its last day
 * gives nothing back once it ended, unless the days an unused one is refunded in full still run (`protectedUnused`).
 */
export const refundableSessions = ({ paid, ended, keepsValue, protectedUnused = false }: { paid: number; ended: boolean; keepsValue: boolean; protectedUnused?: boolean }) =>
  ended && !keepsValue && !protectedUnused ? 0 : paid;
/** What the next `sessions` of a package give back in money: refunds take theirs from the first on. */
export const sessionsRefund = ({ paidShare, total, returnedUnits }: { paidShare: number; total: number; returnedUnits: number }, sessions: number) =>
  incrementalShare(paidShare, { unitsSold: total, unitsBefore: returnedUnits, unitsThrough: returnedUnits + sessions }).amount;
/** Unused sessions after a later last day. Where the money ended with the package, they come back as a gift, never to be refunded. */
export const sessionsExtended = ({ paid, goodwill, ended, keepsValue }: BenefitBuckets & { ended: boolean; keepsValue: boolean }): BenefitBuckets =>
  ended && !keepsValue ? { paid: 0, goodwill: paid + goodwill } : { paid, goodwill };

/** A package voucher spends at face; revoking unused face returns its frozen paid value. */
export function quotePackageVoucherReturn(input: {
  paidShare: number;
  face: number;
  faceSpent: number;
  faceReturned: number;
  faceThrough: number;
}) {
  const { paidShare, face, faceSpent, faceReturned, faceThrough } = input;
  assertMoney(face, 'Voucher face value');
  assertCount('Voucher face spent', faceSpent, 0, face);
  assertCount('Voucher face to revoke', faceThrough, 0, face - faceSpent);
  return incrementalShare(paidShare, { unitsSold: face, unitsBefore: faceReturned, unitsThrough: faceThrough });
}

/** D8's exception for a mistaken standalone sale on the issuing receipt. */
export function quoteStandaloneVoucherReturn(input: {
  face: number;
  paidBalance: number;
  everSpent: boolean;
  onIssuingReceipt: boolean;
  mistakenSale: boolean;
}): number {
  assertMoney(input.face, 'Voucher face value');
  assertMoney(input.paidBalance, 'Voucher paid balance', { allowZero: true });
  return input.onIssuingReceipt && input.mistakenSale && !input.everSpent && input.paidBalance === input.face
    ? input.face
    : 0;
}

export type BenefitBuckets = { paid: number; goodwill: number };

/** Spend goodwill first. Store both amounts so undo can restore the original buckets. */
export function splitBenefitUse(balances: BenefitBuckets, requested: number): BenefitBuckets {
  assertCount('Paid balance', balances.paid, 0);
  assertCount('Goodwill balance', balances.goodwill, 0);
  assertCount('Benefit use', requested, 0);
  const goodwill = Math.min(requested, balances.goodwill);
  const paid = requested - goodwill;
  if (paid > balances.paid) throw new ConvexError('Benefit use exceeds the available balance');
  return { paid, goodwill };
}

export type VoucherRefundStatus = 'active' | 'paused' | 'expired' | 'disabled';
export type VoucherRefundBalance = {
  voucherId: string;
  /** Frozen paid contribution on the receipt. */
  paid: number;
  /** Includes earlier credits issued as replacement codes. */
  credited: number;
  status: VoucherRefundStatus;
};
type GoodwillRefund = { voucherId: string; amount: number; status: VoucherRefundStatus };

/** A correction can replace external methods on the receipt while keeping its frozen collection cells. */
export function assertExternalCorrection(
  frozenExternal: TenderCells['external'],
  effective: readonly ExternalTender[],
  paidVoucherCount: number,
): void {
  assertMoney(frozenExternal, 'Frozen external amount', { allowZero: true });
  assertCount('Paid voucher count', paidVoucherCount, 0, COMMERCE_LIMITS.sale.distinctFundingVouchers);
  if (effective.length + paidVoucherCount > MAX_TENDERS) throw new ConvexError('Split across at most three payments');
  let external = 0;
  for (const tender of effective) {
    if (!TENDER_METHODS.includes(tender.method)) throw new ConvexError('Unknown external payment method');
    assertMoney(tender.amount, 'External payment');
    external += tender.amount;
  }
  if (external !== frozenExternal) throw new ConvexError('Corrected external payments must match the frozen external amount');
}

/**
 * A refund goes back the way it was paid. What each method took, less what already went back that way, biggest
 * first; money that went back another way than it came comes off the biggest left. `returned` may be incomplete:
 * `refunded` is the whole sum.
 */
export function splitExternalRefund(amount: number, tenders: readonly ExternalTender[], returned: readonly { method: string; amount: number }[], refunded: number): ExternalTender[] {
  const left = new Map<TenderMethod, number>(), known = new Map<string, TenderMethod>(tenders.map(({ method }) => [method, method]));
  for (const { method, amount } of tenders) left.set(method, (left.get(method) ?? 0) + amount);
  const biggest = () => [...left].map(([method, amount]) => ({ method, amount })).sort((a, b) => b.amount - a.amount);
  let elsewhere = refunded;
  for (const { method: way, amount } of returned) {
    const method = known.get(way);
    if (!method) continue;
    const taken = Math.min(left.get(method)!, amount, elsewhere);
    left.set(method, left.get(method)! - taken);
    elsewhere -= taken;
  }
  for (const { method, amount } of biggest()) {
    const taken = Math.min(amount, elsewhere);
    left.set(method, amount - taken);
    elsewhere -= taken;
  }
  let remaining = amount;
  return biggest().flatMap(({ method, amount }) => {
    const back = Math.min(amount, remaining);
    remaining -= back;
    return back > 0 ? [{ method, amount: back }] : [];
  });
}

/** Apply the refund increment across receipt-level balances. Keep the frozen sale cells for reporting. */
export function routeReceiptRefund(input: {
  amount: number;
  vouchers: readonly VoucherRefundBalance[];
  /** Current effective methods, after any correction. */
  externalTenders: readonly ExternalTender[];
  externalRefunded: number;
  /** Returnable goodwill discount by voucher, computed separately from paid value. */
  goodwill?: readonly GoodwillRefund[];
}) {
  const { amount, vouchers, externalTenders, externalRefunded, goodwill = [] } = input;
  assertMoney(amount, 'Paid refund', { allowZero: true });
  assertMoney(externalRefunded, 'Prior external refunds', { allowZero: true });
  const externalPaid = externalTenders.reduce((sum, tender) => sum + tender.amount, 0);
  assertExternalCorrection(externalPaid, externalTenders, vouchers.length);
  if (externalRefunded > externalPaid) throw new ConvexError('Prior external refunds exceed collection');
  if (new Set(vouchers.map(({ voucherId }) => voucherId)).size !== vouchers.length) {
    throw new ConvexError('Each funding voucher can appear only once');
  }

  let remaining = amount;
  const credits = [];
  for (const { voucherId, paid, credited, status } of vouchers) {
    assertMoney(paid, 'Voucher contribution');
    assertMoney(credited, 'Prior voucher credit', { allowZero: true });
    if (credited > paid) throw new ConvexError('Prior voucher credits exceed its contribution');
    const credit = Math.min(remaining, paid - credited);
    if (credit === 0) continue;
    remaining -= credit;
    credits.push({
      voucherId,
      amount: credit,
      replacementValidityDays: status === 'expired' || status === 'disabled' ? 90 : null,
    });
  }
  if (remaining > externalPaid - externalRefunded) throw new ConvexError('Refund exceeds remaining receipt payments');

  const byMethod = new Map<TenderMethod, number>();
  for (const { method, amount } of externalTenders) {
    byMethod.set(method, (byMethod.get(method) ?? 0) + amount);
  }
  const primary = [...byMethod].reduce<[TenderMethod, number] | null>((best, tender) => {
    return !best || tender[1] > best[1] ? tender : best;
  }, null);

  const goodwillCredits = goodwill.flatMap(({ voucherId, amount, status }) => {
    assertMoney(amount, 'Goodwill restoration', { allowZero: true });
    return amount > 0 && (status === 'active' || status === 'paused') ? [{ voucherId, amount }] : [];
  });
  return {
    voucherCredits: credits,
    /** The whole sum, under the method that took most; splitExternalRefund says how it goes back. */
    external: remaining > 0 && primary ? { method: primary[0], amount: remaining } : null,
    goodwillCredits,
  };
}
