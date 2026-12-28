import { apportionMoney } from './commerce/allocation';
import { sessionShare } from './commerce/returns';
import { receiptVat } from './commerce/vat';
import { roundRatio } from './money';

export const includedServiceVat = (base: number) => receiptVat({ vatVersion: 2, lines: [{ vatBase: base }] }).vat;

/** Allocate the VAT printed once on a receipt to its frozen taxable bases, in receipt line order. */
export function serviceReceiptShares(bases: readonly number[]) {
  return apportionMoney(includedServiceVat(bases.reduce((total, base) => total + base, 0)), bases);
}
/** Closing the final satang of a sale also reverses the final satang of its allocated tax. */
export function revenueRemaining(balance: number, gross: number, vat: number) {
  return gross ? balance - roundRatio(BigInt(balance) * BigInt(vat), gross) : 0;
}

/**
 * What session number `unit` of a package part is worth, and the VAT in it. `vat`: the part's VAT where it was counted at
 * the sale, taken as the refund papers take it: used and given back together they are that VAT. Null where it counts at
 * each use: every visit then has the VAT of its own share.
 */
export function sessionWorth(part: { paidShare: number; vatBase: number; units: number }, unit: number, vat: number | null) {
  const share = sessionShare(part.paidShare, part.units, unit);
  if (vat === null) return { share, vat: includedServiceVat(share) };
  const upTo = (units: number) => units === part.units ? vat : Math.min(vat, includedServiceVat(roundRatio(BigInt(part.vatBase) * BigInt(units), part.units)));
  return { share, vat: upTo(unit) - upTo(unit - 1) };
}
