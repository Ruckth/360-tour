import { ConvexError } from 'convex/values';
import { addDays } from './dates';
import { assertMoney } from './money';
import { lineNet, type LineKind, type PricedLine } from './orderMath';

export const MEMBERSHIP_FIXED = 'A membership is sold at its plan price, one per bill.';
export const MEMBERSHIP_PAYER_FIXED = 'To change the guest on a membership sale, refund the membership and sell it to the correct guest.';

/** Goodwill is a discount. The paid balance remains available as tender for the whole bill. */
export function goodwillCapacity(line: PricedLine & { membershipPlanId?: unknown; retailRange?: { sourceLineId?: unknown } }) {
  return line.membershipPlanId || (line.retailRange && !line.retailRange.sourceLineId) ? 0 : Math.max(0, lineNet(line) - (line.deposit ?? 0));
}

export function eligibleGoodwill(lines: readonly (PricedLine & { membershipPlanId?: unknown })[]) {
  return lines.reduce((total, line) => total + goodwillCapacity(line), 0);
}

/**
 * Paid memberships (Customers Phase 4d). Pure, no I/O: Convex and the Checkout UI share it.
 *
 * A plan has a name, a price, a duration in whole months and one benefit: a percent discount on the
 * chosen Checkout categories. It is sold at Checkout to the order's payer, one active membership per
 * customer, with no auto-renew. While active, each eligible row of the payer's open orders carries
 * the membership's percent (`orderLines.memberDiscount`); it is recomputed while the order is unpaid
 * and frozen once paid, so receipts keep the price they were paid at. It is separate from the earned
 * value tier.
 */

export const MEMBERSHIP_CATEGORIES = ['services', 'products', 'extras'] as const;
export type MembershipCategory = (typeof MEMBERSHIP_CATEGORIES)[number];
export const MEMBERSHIP_CATEGORY_LABELS: Record<MembershipCategory, string> = { services: 'Services', products: 'Products', extras: 'Extras' };

export const PLAN_NAME_MAX = 60;
export const PLAN_PRICE_MAX = 1_000_000_00;
export const PLAN_MONTHS_MAX = 36;
/** Basis points: 1%–90%. */
export const PLAN_PERCENT_MIN = 100;
export const PLAN_PERCENT_MAX = 9000;

export type PlanTerms = { name: string; price: number; durationMonths: number; discountPercent: number; categories: MembershipCategory[] };

/** Checks and normalizes a plan: trimmed name, whole months, whole-percent discount, sorted distinct categories. */
export function checkPlanTerms(input: PlanTerms): PlanTerms {
  const name = input.name.trim();
  if (!name || name.length > PLAN_NAME_MAX) throw new ConvexError({ code: 'INVALID_PLAN', message: `Enter a plan name of 1–${PLAN_NAME_MAX} characters.` });
  assertMoney(input.price, 'Price');
  if (input.price > PLAN_PRICE_MAX) throw new ConvexError({ code: 'INVALID_PLAN', message: 'A plan costs at most ฿1,000,000.' });
  if (!Number.isSafeInteger(input.durationMonths) || input.durationMonths < 1 || input.durationMonths > PLAN_MONTHS_MAX) {
    throw new ConvexError({ code: 'INVALID_PLAN', message: `Choose a duration of 1–${PLAN_MONTHS_MAX} months.` });
  }
  if (!Number.isSafeInteger(input.discountPercent) || input.discountPercent % 100 !== 0 || input.discountPercent < PLAN_PERCENT_MIN || input.discountPercent > PLAN_PERCENT_MAX) {
    throw new ConvexError({ code: 'INVALID_PLAN', message: 'Choose a whole-number discount of 1–90%.' });
  }
  const categories = MEMBERSHIP_CATEGORIES.filter(category => input.categories.includes(category));
  if (!categories.length || categories.length !== input.categories.length) {
    throw new ConvexError({ code: 'INVALID_PLAN', message: 'Choose at least one category the discount covers.' });
  }
  return { name, price: input.price, durationMonths: input.durationMonths, discountPercent: input.discountPercent, categories };
}

/** Calendar months, clamped to the month's last day (31 Jan + 1 month = 28 or 29 Feb). */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = index % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${String(y).padStart(4, '0')}-${String(m + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/** The last day a membership bought on `startsOn` is active (inclusive): 1 Dec + 12 months ends 30 Nov. */
export function membershipEndsOn(startsOn: string, months: number): string {
  return addDays(addMonths(startsOn, months), -1);
}

/** Member prices apply while the `memberships` switch is on (for anyone). */
export function membershipsOn(settings: { saleSwitches: { memberships?: string } }) {
  return (settings.saleSwitches.memberships ?? 'off') !== 'off';
}

/** The Checkout category a row belongs to, if any. Stays, rooms, packages and vouchers never get a member price. */
export function membershipCategory(line: MemberLine): MembershipCategory | null {
  if (line.retailRange) return line.retailRange.sourceLineId ? 'products' : null;
  if (line.saleSnapshot || line.coverage || line.fee || line.membershipPlanId || line.topUp || line.bookingId) return null;
  if (line.kind === 'service' || line.kind === 'appointment') return 'services';
  if (line.kind === 'product') return 'products';
  if (line.kind === 'extra') return 'extras';
  return null;
}

export type MemberLine = {
  _id: string;
  kind: LineKind;
  retailRange?: { sourceLineId?: unknown };
  /** Draft rows with a sale snapshot are fixed charges for previously handed-over stock. */
  saleSnapshot?: unknown;
  coverage?: unknown;
  fee?: unknown;
  topUp?: boolean;
  bookingId?: unknown;
  membershipPlanId?: unknown;
  memberDiscount?: { membershipId: string; percent: number };
};
export type ActiveMembership<MId extends string = string> = { _id: MId; discountPercent: number; categories: readonly MembershipCategory[] };

/**
 * The member percent each row should carry: the best one among the payer's active memberships whose
 * categories cover it (two can be active only after a merge). Rows not listed carry none.
 */
export function memberShares<MId extends string>(lines: readonly MemberLine[], memberships: readonly ActiveMembership<MId>[]) {
  const shares = new Map<string, { membershipId: MId; percent: number }>();
  for (const line of lines) {
    const category = membershipCategory(line);
    if (!category) continue;
    let best: ActiveMembership<MId> | undefined;
    for (const membership of memberships) {
      if (membership.categories.includes(category) && (!best || membership.discountPercent > best.discountPercent)) best = membership;
    }
    if (best) shares.set(line._id, { membershipId: best._id, percent: best.discountPercent });
  }
  return shares;
}

/** Whether every row carries exactly the member percent it should. */
export function memberSharesMatch(lines: readonly MemberLine[], shares: ReadonlyMap<string, { membershipId: string; percent: number }>) {
  return lines.every(line => {
    const want = shares.get(line._id);
    const have = line.memberDiscount;
    return want ? have?.membershipId === want.membershipId && have.percent === want.percent : !have;
  });
}

export const formatPercent = (basisPoints: number) => `${basisPoints / 100}%`;

/** "10% off services and products". */
export function membershipBenefit(terms: Pick<PlanTerms, 'discountPercent' | 'categories'>) {
  const names = terms.categories.map(category => MEMBERSHIP_CATEGORY_LABELS[category].toLowerCase());
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '';
  return `${formatPercent(terms.discountPercent)} off ${list}`;
}
