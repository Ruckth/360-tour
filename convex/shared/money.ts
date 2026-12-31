// invariant-only: plain Errors here are money-math invariants. User-facing refusals use shared/refuse.
import { ConvexError } from 'convex/values';

/** All persisted amounts are integer satang; all percentages are integer basis points. */
export const BASIS_POINTS = 10_000;
/** Largest bill, discount, payment or cash received, in satang. */
export const MAX_MONEY = 1_000_000_000;
/** The largest amount a Thai QR (PromptPay) carries: ฿999,999.99. */
export const MAX_THAI_QR = 99_999_999;

/** Validate stored integer satang; error copy describes the baht amount staff enter. */
export function assertMoney(amount: number, label = 'Amount', { allowZero = false } = {}) {
  if (!Number.isFinite(amount) || (allowZero ? amount < 0 : amount <= 0)) {
    throw new ConvexError(`${label} must be ${allowZero ? 'zero or more' : 'more than zero'}`);
  }
  if (!Number.isInteger(amount)) throw new ConvexError(`${label} must be a baht amount with at most 2 decimal places`);
  if (amount > MAX_MONEY) throw new ConvexError(`${label} is at most ${(MAX_MONEY / 100).toLocaleString('en-US')}`);
}

export function assertSatang(amount: number): number {
  if (!Number.isSafeInteger(amount)) throw new Error('Money must be safe integer satang');
  return amount;
}
/** One rounding rule: nearest integer, ties away from zero. */
export function roundRatio(numerator: number | bigint, denominator: number | bigint): number {
  const n = typeof numerator === 'bigint' ? numerator : BigInt(assertSatang(numerator));
  const d = typeof denominator === 'bigint' ? denominator : BigInt(assertSatang(denominator));
  if (d <= 0n) throw new Error('A money divisor must be positive');
  const magnitude = n < 0n ? -n : n;
  const result = Number((magnitude * 2n + d) / (d * 2n)) * (n < 0n ? -1 : 1);
  return assertSatang(result);
}
export function roundMoney(amount: number): number {
  if (Number.isSafeInteger(amount)) return amount;
  if (!Number.isFinite(amount)) throw new Error('Money must be finite');
  return assertSatang(Math.sign(amount) * Math.round(Number(Math.abs(amount).toPrecision(15))));
}
export function percentageOf(amount: number, basisPoints: number): number {
  assertSatang(amount);
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > BASIS_POINTS) throw new Error('Percentage must be 0–10000 basis points');
  return roundRatio(BigInt(amount) * BigInt(basisPoints), BASIS_POINTS);
}
/** Only human input, display, and external providers using major currency units use these adapters. */
export const bahtToSatang = (baht: number) => roundMoney(Number((baht * 100).toPrecision(15)));
export const satangToBaht = (satang: number) => assertSatang(satang) / 100;
export const percentToBasisPoints = bahtToSatang;
export const basisPointsToPercent = satangToBaht;
