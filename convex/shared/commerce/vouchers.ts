import { COMMERCE_LIMITS } from './caps';

/** What a gift voucher may be: its amount in satang, its days, its name, and how many products can be on sale at once. */
export const VOUCHER_SALE = { min: 100_00, max: 20_000_00, maxDays: 3650, nameMax: 80, onSale: 24, products: 100 } as const;

/** A voucher's amount: whole baht, ฿100–฿20,000. */
export const isVoucherAmount = (amount: number) =>
  Number.isSafeInteger(amount) && amount % 100 === 0 && amount >= VOUCHER_SALE.min && amount <= VOUCHER_SALE.max;

export const isVoucherDays = (days: number) => Number.isSafeInteger(days) && days >= 1 && days <= VOUCHER_SALE.maxDays;

/** Wrong codes one staff member may enter in a minute. */
export const WRONG_CODES = { limit: 10, windowMs: 60_000 } as const;

export type EnteredVoucher<Id extends string = string> = { voucherId: Id; paid: number; goodwill: number };

/**
 * How much of each entered voucher a bill uses, in the order they were entered: as much as the bill
 * needs, goodwill first. Goodwill is a discount, so it stops at `goodwillDue` (shared/membership eligibleGoodwill).
 * A voucher the bill doesn't need is left out.
 */
export function voucherUse<Id extends string>(entered: readonly EnteredVoucher<Id>[], due: number, goodwillDue: number): EnteredVoucher<Id>[] {
  let left = Math.max(0, due);
  let discount = Math.max(0, goodwillDue);
  return entered.slice(0, COMMERCE_LIMITS.sale.distinctFundingVouchers).flatMap(({ voucherId, ...balance }) => {
    const goodwill = Math.min(balance.goodwill, discount, left);
    const paid = Math.min(balance.paid, left - goodwill);
    left -= goodwill + paid;
    discount -= goodwill;
    return goodwill + paid ? [{ voucherId, paid, goodwill }] : [];
  });
}
