import { percentageOf, roundRatio } from './money';
import { lineAfterStaffDiscount, lineGross, lineStaffDiscount, roundMoney, type PricedLine, type LineDiscount } from './orderMath';
import type { CashierRules } from './staffTypes';
type BaselineLine = PricedLine & { catalogUnitPrice?: number };


/** Baseline (at least the line price) × current quantity; the coupon and member discount are deliberately excluded. Whole satang throughout. */
export function manualReduction(line: PricedLine & { catalogUnitPrice?: number }) {
  const subtotalSatang = roundMoney(Math.max(line.catalogUnitPrice ?? line.unitPrice, line.unitPrice) * line.qty);
  const reductionSatang = Math.max(0, subtotalSatang - lineAfterStaffDiscount(line));
  return { subtotalSatang, reductionSatang, percent: subtotalSatang ? roundRatio(BigInt(reductionSatang) * 10000n, subtotalSatang) : 0 };
}
/** The same reduction in its two parts: a custom price below the list price, then the staff discount. A package session that pays for the row is neither. */
export function givenOnLine(line: BaselineLine & { coverage?: unknown }) {
  if (line.coverage) return { customPrice: 0, discount: 0 };
  const list = roundMoney(Math.max(line.catalogUnitPrice ?? line.unitPrice, line.unitPrice) * line.qty);
  return { customPrice: line.priceOverride ? Math.max(0, list - lineGross(line)) : 0, discount: lineStaffDiscount(line) };
}
export function discountOverLimit(line: BaselineLine, discount: LineDiscount, rules: Pick<CashierRules, "discountLimitPercent">) {
  if (!Number.isFinite(discount.value) || discount.value < 0) return null;
  const { subtotalSatang, reductionSatang } = manualReduction({ ...line, discount });
  if (reductionSatang <= percentageOf(subtotalSatang, rules.discountLimitPercent)) return null;
  return { amount: reductionSatang, limitPercent: rules.discountLimitPercent };
}
