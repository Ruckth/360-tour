import { describe, expect, it } from 'vitest';
import { MAX_ORDER, MAX_PRICE } from './orderMath';
import { assertFinalRangePrice, assertRangedPrice, defaultRangeCancellation, rangeAmounts, sameRangedPrice } from './rangedPrice';

const range = { minimum: 35000, maximum: 50000, deposit: 10000, conditions: 'The finish determines the final price.' };

describe('ranged prices in integer minor units', () => {
  it.each([
    { minimum: 0 }, { maximum: 35000 }, { maximum: 30000 }, { maximum: MAX_PRICE + 1 },
    { deposit: 0 }, { deposit: 35001 }, { minimum: NaN }, { deposit: 0.5 }, { conditions: '   ' },
  ])('rejects invalid terms %o', change => {
    expect(() => assertRangedPrice({ ...range, ...change })).toThrow();
  });

  it('checks the maximum possible total before accepting a reservation', () => {
    expect(rangeAmounts(range, 2)).toEqual({ minimum: 70000, maximum: 100000, deposit: 20000 });
    expect(() => rangeAmounts(range, 0)).toThrow();
    expect(() => rangeAmounts(range, Math.floor(MAX_ORDER / range.maximum) + 1)).toThrow();
  });

  it('accepts both endpoints only with a pricing reason', () => {
    expect(() => assertFinalRangePrice(range, range.minimum, 'Standard finish')).not.toThrow();
    expect(() => assertFinalRangePrice(range, range.maximum, 'Premium finish')).not.toThrow();
    expect(() => assertFinalRangePrice(range, range.minimum, ' ')).toThrow();
    expect(() => assertFinalRangePrice(range, range.maximum + 1, 'Premium finish')).toThrow();
  });

  it('treats a change in the disclosed pricing or cancellation text as a new offer', () => {
    expect(sameRangedPrice(range, { ...range })).toBe(true);
    expect(sameRangedPrice(undefined, range)).toBe(false);
    expect(sameRangedPrice(range, { ...range, conditions: 'New finish' })).toBe(false);
    expect(sameRangedPrice(range, { ...range, cancellationPolicy: 'Seven days notice' })).toBe(false);
    expect(defaultRangeCancellation('th')).toContain('มัดจำ');
  });
});
