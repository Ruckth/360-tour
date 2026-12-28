import { addDays, isCalendarDate } from '../dates';
import { resortDay, resortMidnight, resortTodayIso } from '../time';
import { COMMERCE_LIMITS } from './caps';
import { blocksVoucherSpend, type CommerceLine } from './eligibility';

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

/** Why a bill can't take a voucher, or null: it holds a stay, or it sells voucher value itself. */
export function voucherBlock(lines: readonly CommerceLine[], bookingId?: string | null): 'roomStay' | 'sellsVoucherValue' | null {
  const blocked = lines.filter(blocksVoucherSpend);
  if (bookingId || blocked.some(line => line.kind !== 'voucher' && !line.issuesVoucher)) return 'roomStay';
  return blocked.length ? 'sellsVoucherValue' : null;
}

/** The stored end for a last usable day (YYYY-MM-DD, until 23:59 Bangkok), or null when that isn't a day a voucher can end on. */
export function voucherEnd(lastDay: string, now: number): number | null {
  const today = resortTodayIso(now);
  return isCalendarDate(lastDay) && lastDay >= today && lastDay <= addDays(today, VOUCHER_SALE.maxDays) ? resortMidnight(addDays(lastDay, 1)) : null;
}

/** The end after a pause: moved by the days it was paused (Bangkok), so it stays at midnight. */
export const endAfterPause = (expiresAt: number, startedAt: number, now: number) =>
  expiresAt + Math.max(0, resortDay(now) - resortDay(startedAt));

/**
 * When a voucher or package ends as things stand today: while it is paused, the end Resume would give it now. A new last
 * day is later or earlier than this one, so a change to a paused one never takes a day away or adds one unseen.
 */
export const endToday = (expiresAt: number, pause: { startedAt: number } | null | undefined, now: number) =>
  pause ? endAfterPause(expiresAt, pause.startedAt, now) : expiresAt;

/** What a package may be: days as a voucher's, its name, sessions of one kind, and how many can be on sale at once. */
export const PACKAGE_SALE = { maxDays: VOUCHER_SALE.maxDays, nameMax: 80, onSale: 24, products: 100, maxUnits: 100 } as const;

/** Whether a package holds sessions only (`sessionPackages`) or also products or voucher value (`mixedPackages`): its sale switch. */
export const packageSwitch = (contents: readonly { kind: string }[]) =>
  contents.every(content => content.kind === 'session') ? 'sessionPackages' as const : 'mixedPackages' as const;
