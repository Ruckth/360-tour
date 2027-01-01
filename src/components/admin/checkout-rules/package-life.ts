import { nextSessionUnit, quoteSessionReturn, sessionShare } from "convex/shared/commerce/returns";
import { benefitExpiresAt, benefitState, isProtectedUnusedRefund } from "convex/shared/commerce/settings";
import { addDays } from "convex/shared/dates";
import { resortDateTime } from "convex/shared/time";
import type { Terms } from "./use-checkout-rules";

/** An example package: five sessions of which the guest uses two. */
export const EXAMPLE = { price: 540_000, sessions: 5, used: 2 } as const;

const SOLD_ON = "2026-01-05", SOLD_AT = resortDateTime(SOLD_ON, "10:00");

/** What the guest can get back up to `day` (or from it on, for the last one), and what became of each session. */
export type LifePoint = { id: "sold" | "unused" | "used" | "ended"; day: number; back: number; sessions: ("left" | "used" | "lost")[] };

const sessions = (used: number, rest: "left" | "lost") => Array.from({ length: EXAMPLE.sessions }, (_, index) => index < used ? "used" as const : rest);

/** The example's life under these rules, by the rules the till itself uses. A day that isn't a number yet leaves its point out. */
export function packageLife(terms: Pick<Terms, "preserveExpiredPackageValue" | "unusedFullRefundDays" | "packageValidityDays" | "voucherValidityDays">): LifePoint[] {
  const { price, sessions: all, used } = EXAMPLE, window = terms.unusedFullRefundDays, days = terms.packageValidityDays;
  const unusedShare = quoteSessionReturn({ unitsSold: all, unitsBefore: 0, unitsThrough: all - used, paidShare: price, normalUnitPrice: price / all, paidUnitsUsed: used }, { sessionRefundMode: "paid_share" }).amount;
  const points: LifePoint[] = [{ id: "sold", day: 0, back: 0, sessions: sessions(0, "left") }];
  if (window !== null && Number.isSafeInteger(window) && window >= 0 && isProtectedUnusedRefund({ soldOn: SOLD_ON, cancelOn: addDays(SOLD_ON, window), unused: true }, { unusedRefundDays: window })) {
    points.push({ id: "unused", day: window, back: price, sessions: sessions(0, "left") });
  }
  if (!Number.isSafeInteger(days) || days < 1) return points;
  const expiresAt = benefitExpiresAt(SOLD_AT, "sessions", { packageValidityDays: days, voucherValidityDays: terms.voucherValidityDays })!;
  const kept = benefitState({ kind: "sessions", expiresAt, paused: false }, expiresAt, { retainExpiredPackageValue: terms.preserveExpiredPackageValue }) === "expired_retained";
  return [...points, { id: "used", day: days, back: unusedShare, sessions: sessions(used, "left") }, { id: "ended", day: days, back: kept ? unusedShare : 0, sessions: sessions(used, kept ? "left" : "lost") }];
}

/** What the used sessions were worth, each by its own share: with the money back it makes the price. */
export function usedWorth() {
  const used: number[] = [];
  while (used.length < EXAMPLE.used) used.push(nextSessionUnit({ total: EXAMPLE.sessions, returnedUnits: 0, usedUnits: used }));
  return used.reduce((sum, unit) => sum + sessionShare(EXAMPLE.price, EXAMPLE.sessions, unit), 0);
}
