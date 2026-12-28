import { describe, expect, it } from 'vitest';
import { percentageOf, roundMoney, roundRatio } from './money';
import {
  LINE_KINDS, MAX_ORDER, MAX_PRICE, MERGES_QTY, NOTE_MAX, assertDiscount, assertPrice, assertPriceOverride, assertTenders,
  bookingBalance, bookingChargeTotal, bookingPayable, catalogKey, includedVat, isExemptSaleContent, isLineVatExempt,
  orderTotals, lineBalance, lineDepositSurplus, lineExemptAmount, lineTaxableNet, lineVatBase,
} from './orderMath';

// Edges StrykerJS found unpinned (bun run test:mutation): rounding sign, discount caps, tenders, refunds.
describe('money rounding', () => {
  it('rounds ratios half away from zero on both signs', () => {
    expect([roundRatio(15, 10), roundRatio(14, 10), roundRatio(-15, 10), roundRatio(-14, 10)]).toEqual([2, 1, -2, -1]);
    expect(roundRatio(-15n, 10n)).toBe(-2);
    expect(() => roundRatio(1, 0)).toThrow('positive');
    expect(() => roundRatio(1, -10)).toThrow('positive');
  });

  it('rounds fractional satang half away from zero and rejects non-finite money', () => {
    expect([roundMoney(100.5), roundMoney(-100.5), roundMoney(0.1 + 0.2), roundMoney(-0)]).toEqual([101, -101, 0, -0]);
    expect(() => roundMoney(Number.NaN)).toThrow('finite');
    expect(() => roundMoney(Number.POSITIVE_INFINITY)).toThrow('finite');
  });

  it('takes a percentage only of integer satang and 0–100%', () => {
    expect([percentageOf(1005, 1000), percentageOf(1000, 0), percentageOf(1000, 10_000)]).toEqual([101, 0, 1000]);
    expect(() => percentageOf(10.5, 1000)).toThrow('safe integer');
    for (const basisPoints of [-1, 10_001, 0.5]) expect(() => percentageOf(1000, basisPoints)).toThrow('basis points');
  });
});

describe('till limits', () => {
  it('caps a staff discount at 100% or the largest bill', () => {
    for (const ok of [{ type: 'percent', value: 10_000 }, { type: 'amount', value: 10_001 }, { type: 'amount', value: MAX_ORDER }, { type: 'amount', value: 0 }] as const) {
      expect(() => assertDiscount(ok)).not.toThrow();
    }
    expect(() => assertDiscount({ type: 'percent', value: 10_001 })).toThrow('at most 100%');
    expect(() => assertDiscount({ type: 'amount', value: MAX_ORDER + 1 })).toThrow('at most');
    expect(() => assertDiscount({ type: 'amount', value: -1 })).toThrow('zero or more');
    expect(() => assertDiscount({ type: 'amount', value: 1.5 })).toThrow('zero or more');
  });

  it('accepts prices from zero to MAX_PRICE and a note up to NOTE_MAX', () => {
    expect(() => assertPrice(0)).not.toThrow();
    expect(() => assertPrice(MAX_PRICE)).not.toThrow();
    expect(() => assertPrice(MAX_PRICE + 1)).toThrow('at most');
    expect(assertPriceOverride(100, ` ${'n'.repeat(NOTE_MAX)} `)).toHaveLength(NOTE_MAX);
    expect(() => assertPriceOverride(100, 'n'.repeat(NOTE_MAX + 1))).toThrow(`at most ${NOTE_MAX}`);
  });

  it('needs one to three known payments that add up to what is due', () => {
    expect(() => assertTenders([], 0)).not.toThrow();
    expect(() => assertTenders([], 100)).toThrow('Choose how the guest pays');
    expect(() => assertTenders([{ method: 'cash', amount: 100 }], 0)).toThrow('Payments add up to 1, but 0 is due');
    const third = [{ method: 'cash', amount: 100 }, { method: 'card', amount: 100 }, { method: 'promptpay', amount: 100 }] as const;
    expect(() => assertTenders(third, 300)).not.toThrow();
    expect(() => assertTenders([...third, { method: 'transfer', amount: 100 }], 400)).toThrow('at most 3 payments');
    expect(() => assertTenders([{ method: 'cheque' as 'cash', amount: 100 }], 100)).toThrow('Unknown payment method');
    expect(() => assertTenders([{ method: 'cash', amount: 100, received: 100 }], 100)).not.toThrow();
    expect(() => assertTenders([{ method: 'cash', amount: 100, received: 99 }], 100)).toThrow('less than the amount');
    expect(() => assertTenders([{ method: 'card', amount: 100, received: 100 }], 100)).toThrow('Only cash');
  });
});

describe('booking balance with refunds', () => {
  const booking = { status: 'confirmed', paymentStatus: 'paid', total: 10_000 };

  it('nets refunds out of what was paid, clamped to zero and to the gross', () => {
    expect(bookingBalance({ ...booking, amountPaid: 10_000, amountRefunded: 3000 })).toEqual({ paid: 7000, owed: 3000, gross: 10_000, refunded: 3000 });
    expect(bookingBalance({ ...booking, amountPaid: 10_000, amountRefunded: -500 })).toMatchObject({ paid: 10_000, owed: 0, refunded: 0 });
    expect(bookingBalance({ ...booking, amountPaid: 4000, amountRefunded: 9000 })).toMatchObject({ paid: 0, owed: 10_000, refunded: 4000 });
  });

  it('owes credit back when paid exceeds the total, and never charges a waived provider refund', () => {
    expect(bookingBalance({ ...booking, amountPaid: 12_000 })).toMatchObject({ paid: 12_000, owed: -2000 });
    expect(bookingBalance({ ...booking, amountPaid: 6000, providerRefundWaived: 4000 })).toMatchObject({ paid: 6000, owed: 0 });
    expect(bookingBalance({ ...booking, amountPaid: 5000, providerRefundWaived: 1000 })).toMatchObject({ owed: 4000 });
    expect(bookingChargeTotal({ total: 10_000, providerRefundWaived: 4000 })).toBe(6000);
    expect(bookingChargeTotal({ total: 10_000 })).toBe(10_000);
    expect(bookingChargeTotal({ total: 1000, providerRefundWaived: 4000 })).toBe(0);
  });

  it('collects only from live bookings that still owe', () => {
    expect(bookingPayable({ ...booking, amountPaid: 6000 })).toBe(true);
    expect(bookingPayable({ ...booking, amountPaid: 10_000 })).toBe(false);
    for (const change of [{ status: 'cancelled' }, { paymentStatus: 'refunded' }, { paymentStatus: 'failed' }]) {
      expect(bookingPayable({ ...booking, amountPaid: 6000, ...change })).toBe(false);
    }
  });
});


describe('line-specific deposits', () => {
  const pickup = { unitPrice: 10001, qty: 1, deposit: 9000, retailRange: { sourceLineId: 'advance' } };
  it('uses the existing receipt rounding only on the taxable balance', () => {
    expect(orderTotals([pickup])).toMatchObject({ due: 1001, vat: 65 });
    expect(orderTotals([{ ...pickup, retailRange: { ...pickup.retailRange, exempt: true } }])).toMatchObject({ due: 1001, vat: 0 });
  });

  it('preserves the original funding after a discount and charges unrelated lines in full', () => {
    const discounted = { ...pickup, discount: { type: 'amount' as const, value: 2001 } };
    expect(orderTotals([discounted, { unitPrice: 2500, qty: 1 }])).toMatchObject({ deposit: 8000, surplus: 1000, due: 2500 });
    expect(lineBalance(pickup, 1001)).toBe(0);
    expect(lineDepositSurplus(pickup, 1101)).toBe(100);
  });

  it('rejects a negative or fractional deposit', () => {
    for (const deposit of [-1, 0.1]) expect(() => orderTotals([{ ...pickup, deposit }])).toThrow('whole satang');
  });
});

describe('stay_addon line kind and VAT-exempt math', () => {
  it('registers stay_addon without automatic quantity merging', () => {
    expect(LINE_KINDS).toContain('stay_addon');
    expect(MERGES_QTY.stay_addon).toBe(false);
  });

  it('taxes nothing on voucher value being sold, and only the rest of a mixed bill', () => {
    const voucher = { kind: 'voucher' as const, unitPrice: 200_000, qty: 1 };
    expect(orderTotals([voucher])).toMatchObject({ total: 200_000, due: 200_000, vat: 0 });
    // Not an exempt supply either: the VAT comes later, on what the voucher buys.
    expect(orderTotals([voucher])).not.toHaveProperty('vatExempt');
    expect(orderTotals([voucher, { kind: 'service', unitPrice: 107_000, qty: 1 }])).toMatchObject({ total: 307_000, vat: 7_000 });
  });

  it('excludes exempt rows from the 7% VAT base and reports vatExempt only when present', () => {
    const bbq = { unitPrice: 150_000, qty: 1, vatProfile: 'standard' as const };
    const celebration = { unitPrice: 250_000, qty: 1, vatProfile: 'exempt' as const };

    expect(isLineVatExempt(bbq)).toBe(false);
    expect(isLineVatExempt(celebration)).toBe(true);
    expect(lineVatBase(bbq)).toBe(150_000);
    expect(lineVatBase(celebration)).toBe(0);
    expect(lineExemptAmount(bbq)).toBe(0);
    expect(lineExemptAmount(celebration)).toBe(250_000);

    // Pure standard sale omits vatExempt to keep existing totals shape.
    expect(orderTotals([bbq])).not.toHaveProperty('vatExempt');
    expect(orderTotals([bbq]).vat).toBe(includedVat(150_000));

    // Pure exempt sale carries ฿0 VAT and reports the exempt total.
    expect(orderTotals([celebration])).toMatchObject({ total: 250_000, vat: 0, vatExempt: 250_000, due: 250_000 });

    // Mixed taxable + exempt sale computes 7% VAT only on the taxable base (฿1,500 → ฿98.13).
    expect(orderTotals([bbq, celebration])).toMatchObject({
      subtotal: 400_000,
      total: 400_000,
      vat: 9813,
      vatExempt: 250_000,
      due: 400_000,
    });

    // Discounted exempt line reduces vatExempt to its net after discount.
    const discountedExempt = { unitPrice: 250_000, qty: 1, vatProfile: 'exempt' as const, discount: { type: 'amount' as const, value: 50_000 } };
    expect(orderTotals([discountedExempt])).toMatchObject({ total: 200_000, vat: 0, vatExempt: 200_000, due: 200_000 });
  });

  it('computes mixed standard + exempt rows with percent staff discount, member discount, coupon share, goodwill, and 1-satang rounding edges', () => {
    const standard = {
      unitPrice: 100_001,
      qty: 1,
      vatProfile: 'standard' as const,
      discount: { type: 'percent' as const, value: 1000 }, // 10% of 100_001 = 10_000.1 → 10_000
      memberDiscount: { percent: 500 }, // 5% of 90_001 = 4_500.05 → 4_500
      couponDiscount: 1_000, // leaves 84_501
    };
    const exempt = {
      unitPrice: 50_005,
      qty: 1,
      vatProfile: 'exempt' as const,
      discount: { type: 'percent' as const, value: 1000 }, // 10% of 50_005 = 5_000.5 → 5_001 (half away from zero)
      memberDiscount: { percent: 500 }, // 5% of 45_004 = 2_250.2 → 2_250
      couponDiscount: 2_000, // leaves 40_754
    };

    expect(lineTaxableNet(standard)).toBe(84_501);
    expect(lineVatBase(standard)).toBe(84_501);
    expect(lineExemptAmount(standard)).toBe(0);

    expect(lineTaxableNet(exempt)).toBe(40_754);
    expect(lineVatBase(exempt)).toBe(0);
    expect(lineExemptAmount(exempt)).toBe(40_754);

    // Goodwill discount (`otherDiscount`) reduces exempt supply amount and clamps at 0.
    expect(lineExemptAmount(exempt, 754)).toBe(40_000);
    expect(lineExemptAmount(exempt, 50_000)).toBe(0);
    expect(lineVatBase(standard, 501)).toBe(84_000);

    // 7% included VAT on 84_501 satang: 84501 * 7 / 107 = 5528.1028... → 5528
    expect(orderTotals([standard, exempt])).toMatchObject({
      subtotal: 150_006,
      discount: 10_000 + 4_500 + 1_000 + 5_001 + 2_250 + 2_000,
      member: 6_750,
      coupon: 3_000,
      total: 84_501 + 40_754,
      vat: 5_528,
      vatExempt: 40_754,
      due: 84_501 + 40_754,
    });

    // 1-satang VAT rounding boundary: 8 * 7 / 107 = 0.5233 → 1; 7 * 7 / 107 = 0.4579 → 0.
    expect(orderTotals([{ unitPrice: 8, qty: 1 }, { unitPrice: 1, qty: 1, vatProfile: 'exempt' }])).toMatchObject({
      total: 9,
      vat: 1,
      vatExempt: 1,
    });
    expect(orderTotals([{ unitPrice: 7, qty: 1 }, { unitPrice: 1, qty: 1, vatProfile: 'exempt' }])).toMatchObject({
      total: 8,
      vat: 0,
      vatExempt: 1,
    });
  });

  it('recognizes frozen exempt product rows while excluding voucher and credit contents, and builds stable catalog keys', () => {
    expect(isExemptSaleContent({ vatProfile: 'exempt', contentKey: 'product' })).toBe(true);
    expect(isExemptSaleContent({ vatProfile: 'exempt', contentKey: 'voucher' })).toBe(false);
    expect(isExemptSaleContent({ vatProfile: 'exempt', contentKey: 'credit' })).toBe(false);
    expect(isExemptSaleContent({ vatProfile: 'exempt', contentKey: 'product', voucherId: 'v1' })).toBe(false);
    expect(isLineVatExempt({ kind: 'product', saleSnapshot: { contents: [{ vatProfile: 'exempt', contentKey: 'product' }] } })).toBe(true);
    expect(isLineVatExempt({ kind: 'product', saleSnapshot: { contents: [{ vatProfile: 'exempt', contentKey: 'voucher' }] } })).toBe(false);
    expect(isLineVatExempt({ kind: 'voucher', saleSnapshot: { contents: [{ vatProfile: 'exempt', contentKey: 'voucher' }] } })).toBe(false);

    expect(catalogKey({ kind: 'service', serviceId: 'svc1', durationMin: 60 })).toBe('service:svc1:60');
    expect(catalogKey({ kind: 'service', serviceId: 'svc1', durationMin: 60 }, { includeDuration: false })).toBe('service:svc1');
    expect(catalogKey({ kind: 'room', propertyId: 'p1' })).toBe('room:p1');
    expect(catalogKey({ kind: 'stay_addon', stayAddOnId: 'a1' })).toBe('stay_addon:a1');
    expect(catalogKey({ kind: 'extra', name: 'Towel' })).toBe('extra:Towel');
    expect(catalogKey({ kind: 'booking' })).toBeNull();
  });
});
