import { describe, expect, it } from 'vitest';
import type { Id } from '../../_generated/dataModel';
import { LINE_KINDS } from '../orderMath';
import { amountFor, appointmentTarget, deltas, lineTarget, placeMonth, validShares } from './commission';
import { saleTypeOfLine } from './lines';

const a = 'a' as Id<'staff'>, b = 'b' as Id<'staff'>;
const fixed = { kind: 'fixed' as const, amount: 4000 };
describe('commission targets', () => {
  it('credits sold items and walk-ins, excluding linked and non-earning lines', () => {
    expect(LINE_KINDS.map(kind => saleTypeOfLine({ kind }))).toEqual(['service', null, null, 'stayAddon', null, null, 'product', 'package', 'package']);
    expect(saleTypeOfLine({ kind: 'extra', membershipPlanId: 'id' })).toBe('package');
    expect(saleTypeOfLine({ kind: 'service', appointmentId: 'id' })).toBeNull();
  });
  it('deducts discounts, coupon and included VAT and respects exempt and frozen bases', () => {
    const line = { unitPrice: 60000, qty: 2, discount: { type: 'amount' as const, value: 10000 }, couponDiscount: 3000 };
    expect(lineTarget(line, 0)).toMatchObject({ base: 100000, units: 2 });
    expect(lineTarget({ ...line, vatProfile: 'exempt' }, 0).base).toBe(107000);
    expect(lineTarget({ ...line, saleSnapshot: { paidShare: 53500, vatBase: 0 } }, 26750)).toMatchObject({ base: 26750, units: 1 });
    expect(lineTarget(line, 107000)).toMatchObject({ base: 0, units: 0 });
  });
  it('prorates fixed commission once, caps it at the earned share and pays fixed sessions without a price', () => {
    expect(amountFor(fixed, 50000, 2, 10000, 100000)).toBe(4000);
    expect(amountFor(fixed, 1000, 2, 6000)).toBe(600);
    expect(amountFor(fixed, 0, 1, 10000)).toBe(4000);
    expect(amountFor({ kind: 'percent', bps: 500 }, 10, 1, 10000)).toBe(1);
    expect(amountFor({ kind: 'none' }, 10700, 1, 10000)).toBe(0);
  });
  it('keeps a zero VAT share and reverses a fully refunded appointment', () => {
    const v = { status: 'completed', staffId: a, paidAt: 10, amountPaid: 10700, amountRefunded: 0,
      paymentStatus: 'paid', price: 10700, receiptVatShare: 0 } as const;
    expect(appointmentTarget(v)?.base).toBe(10700);
    expect(appointmentTarget({ ...v, receiptVatShare: 700, amountRefunded: 5350 })?.base).toBe(5000);
    expect(appointmentTarget({ ...v, amountRefunded: 10700 })).toBeNull();
    expect(appointmentTarget({ ...v, status: 'no_show' })).toBeNull();
  });
  it('validates unique shares, pays each rate and reverses removed people exactly once', () => {
    const shares = (x: number, y: number) => [{ staffId: a, bps: x }, { staffId: b, bps: y }];
    expect(validShares(shares(6000, 4000))).toBe(true);
    for (const pair of [shares(499, 9501), shares(7000, 4000), shares(5000.5, 4999.5), shares(5000, 5000).map(s => ({ ...s, staffId: a }))])
      expect(validShares(pair)).toBe(false);
    expect(amountFor({ kind: 'percent', bps: 1000 }, 100000, 1, 6000)).toBe(6000);
    expect(amountFor(fixed, 100000, 1, 4000)).toBe(1600);
    const first = { staffId: a, base: 60000, units: 0.6, amount: 6000 };
    const next = { staffId: b, base: 100000, units: 1, amount: 4000 };
    const rows = deltas([first], [next]);
    expect(rows).toContainEqual({ staffId: a, base: -60000, units: -0.6, amount: -6000 });
    expect(deltas([first, ...rows], [next])).toEqual([]);
  });
  it('moves corrections out of locked periods', () => {
    for (const status of ['closed', 'paid'] as const) expect(placeMonth('2026-12', status, '2027-02')).toBe('2027-02');
    for (const status of ['open', undefined] as const) expect(placeMonth('2026-12', status, '2027-02')).toBe('2026-12');
  });
});
