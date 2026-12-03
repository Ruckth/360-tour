import { describe, expect, it } from 'vitest';
import { addMonths, checkPlanTerms, membershipBenefit, membershipEndsOn, memberShares, memberSharesMatch } from './membership';
import { lineCouponBase, lineDiscount, lineMemberDiscount, lineNet, orderTotals } from './orderMath';
import { manualReduction } from './staffDiscount';

describe('membership dates', () => {
  it('adds calendar months, clamped to the month end, and ends the day before', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-12-01', 12)).toBe('2027-12-01');
    expect(membershipEndsOn('2026-12-01', 12)).toBe('2027-11-30');
    expect(membershipEndsOn('2026-03-31', 1)).toBe('2026-04-29');
  });
});

describe('plan terms', () => {
  it('normalizes and describes a plan', () => {
    const plan = checkPlanTerms({ name: ' Gold ', price: 100, durationMonths: 6, discountPercent: 1500, categories: ['extras', 'services'] });
    expect(plan).toEqual({ name: 'Gold', price: 100, durationMonths: 6, discountPercent: 1500, categories: ['services', 'extras'] });
    expect(membershipBenefit(plan)).toBe('15% off services and extras');
    expect(() => checkPlanTerms({ ...plan, categories: ['extras', 'extras'] })).toThrow();
    expect(() => checkPlanTerms({ ...plan, discountPercent: 9100 })).toThrow();
  });
});

describe('member shares', () => {
  const gold = { _id: 'gold', discountPercent: 1000, categories: ['services', 'extras'] as const };
  const silver = { _id: 'silver', discountPercent: 2000, categories: ['products'] as const };
  const rows = [
    { _id: 'spa', kind: 'service' as const },
    { _id: 'oil', kind: 'extra' as const },
    { _id: 'soap', kind: 'product' as const },
    { _id: 'recollection', kind: 'product' as const, saleSnapshot: {} },
    { _id: 'fee', kind: 'extra' as const, fee: {} },
    { _id: 'stay', kind: 'booking' as const, bookingId: 'b' },
    { _id: 'sold', kind: 'extra' as const, membershipPlanId: 'p' },
    { _id: 'covered', kind: 'service' as const, coverage: {} },
    { _id: 'voucher', kind: 'voucher' as const },
  ];
  it('discounts the final retail price and leaves the deposit collection intact', () => {
    const deposit = { _id: 'deposit', kind: 'extra' as const, unitPrice: 30000, qty: 1, retailRange: {} };
    const pickup = {
      _id: 'pickup', kind: 'product' as const, unitPrice: 35000, qty: 1, deposit: 30000,
      retailRange: { sourceLineId: deposit._id },
    };
    const shares = memberShares([deposit, pickup], [gold, silver]);
    expect(shares.has(deposit._id)).toBe(false);
    const priced = { ...pickup, memberDiscount: shares.get(pickup._id) };
    expect(lineNet(deposit)).toBe(30000);
    expect(lineNet(priced)).toBe(28000);
    expect(orderTotals([priced])).toMatchObject({ due: 0, member: 7000 });
  });
  it('gives each covered row the best active percent and nothing else', () => {
    const shares = memberShares(rows, [gold, silver]);
    expect(Object.fromEntries(shares)).toEqual({
      spa: { membershipId: 'gold', percent: 1000 }, oil: { membershipId: 'gold', percent: 1000 }, soap: { membershipId: 'silver', percent: 2000 },
    });
    expect(memberSharesMatch(rows, shares)).toBe(false);
    const priced = rows.map(row => shares.has(row._id) ? { ...row, memberDiscount: shares.get(row._id)! } : row);
    expect(memberSharesMatch(priced, shares)).toBe(true);
    expect(memberSharesMatch(priced, memberShares(rows, []))).toBe(false);
  });
});

describe('order math with a member discount', () => {
  it('applies after the staff discount and before the coupon; the staff limit ignores it', () => {
    const line = { unitPrice: 10000, catalogUnitPrice: 10000, qty: 2, discount: { type: 'amount' as const, value: 2000 }, memberDiscount: { percent: 1000 }, couponDiscount: 500 };
    expect(lineMemberDiscount(line)).toBe(1800);
    expect(lineCouponBase(line)).toBe(16200);
    expect(lineDiscount(line)).toBe(4300);
    expect(lineNet(line)).toBe(15700);
    expect(manualReduction(line)).toMatchObject({ reductionSatang: 2000 });
    expect(orderTotals([line, { unitPrice: 5000, qty: 1 }])).toMatchObject({ subtotal: 25000, member: 1800, coupon: 500, discount: 4300, total: 20700 });
    // Without one, nothing changes.
    expect(orderTotals([{ unitPrice: 5000, qty: 1 }])).toEqual(expect.not.objectContaining({ member: expect.anything() }));
  });
});
