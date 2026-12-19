import { describe, expect, it } from 'vitest';
import {
  entryChanges, isMonth, marginOf, monthsThrough, movementCost, resortMonth, resortMonthWindow, retailLineEntries, shareOfCost, type RetailLineFacts,
} from './stockMargins';

/*
 * Retail margin rules in satang. The line: 3 units for ฿321.00 paid, of which ฿21.00 is its share of the receipt's VAT,
 * so ฿300.00 of revenue; the sale cost ฿150.00 by the layers.
 */

const DEC = Date.parse('2026-12-10T05:00:00Z');
const JAN = Date.parse('2027-01-05T05:00:00Z');
const actual = (value: number) => ({ value, cost: 'actual' as const });
const sale = (extra: Partial<RetailLineFacts> = {}, returnedAmount = 0): RetailLineFacts => ({
  sale: { at: DEC, units: 3, paidShare: 32_100, vatShare: 2_100, returnedAmount }, saleCost: actual(15_000), returns: [], ...extra,
});
const entry = (month: string, units: number, revenue: number, cost: number, flags: { estimated?: number; missing?: number } = {}) =>
  ({ month, units, revenue, cost, estimated: flags.estimated ?? 0, missing: flags.missing ?? 0 });

describe('Bangkok months', () => {
  it('puts an instant in its Bangkok month and bounds the month at Bangkok midnights', () => {
    expect(resortMonth(Date.parse('2026-11-30T16:59:59Z'))).toBe('2026-11');
    expect(resortMonth(Date.parse('2026-11-30T17:00:00Z'))).toBe('2026-12');
    expect(resortMonthWindow('2026-12')).toEqual({ from: Date.parse('2026-11-30T17:00:00Z'), to: Date.parse('2026-12-31T17:00:00Z') });
    expect(resortMonthWindow('2027-01').from).toBe(resortMonthWindow('2026-12').to);
  });

  it('lists the months of a period across a year end, and stops one past the longest period so callers can refuse it', () => {
    expect(monthsThrough('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthsThrough('2026-01', '2026-12')).toHaveLength(12);
    expect(monthsThrough('2026-01', '2027-06')).toHaveLength(13);
    expect(monthsThrough('2026-05', '2026-04')).toEqual([]);
    expect([isMonth('2026-12'), isMonth('2026-13'), isMonth('2026-1'), isMonth('2026-12-01')]).toEqual([true, false, false, false]);
  });
});

describe('a retail line\'s entries', () => {
  it('records the sale at its revenue excluding VAT and the layers\' cost', () => {
    expect(retailLineEntries(sale())).toEqual([entry('2026-12', 3, 30_000, 15_000)]);
  });

  it('nets a sale and its full return to nothing in the same month, and to opposite entries across months', () => {
    const back = { at: DEC, units: 3, sellable: 3, cost: actual(15_000) };
    expect(retailLineEntries(sale({ returns: [back] }, 32_100))).toEqual([]);
    expect(retailLineEntries(sale({ returns: [{ ...back, at: JAN }] }, 32_100)))
      .toEqual([entry('2026-12', 3, 30_000, 15_000), entry('2027-01', -3, -30_000, -15_000)]);
  });

  it('takes back each return\'s paid share with the VAT it carried, the last one closing on what the line records', () => {
    const first = { at: DEC, units: 1, sellable: 1, cost: actual(5_000) };
    const second = { at: JAN, units: 1, sellable: 1, cost: actual(5_000) };
    // ฿107.00 back for the first unit: ฿100.00 of revenue.
    expect(retailLineEntries(sale({ returns: [first] }, 10_700))).toEqual([entry('2026-12', 2, 20_000, 10_000)]);
    expect(retailLineEntries(sale({ returns: [first, second] }, 21_400)))
      .toEqual([entry('2026-12', 2, 20_000, 10_000), entry('2027-01', -1, -10_000, -5_000)]);
    // A return priced another way (a goodwill amount) still ends on the recorded total.
    expect(retailLineEntries(sale({ returns: [first, second] }, 20_000)))
      .toEqual([entry('2026-12', 2, 20_000, 10_000), entry('2027-01', -1, -8_692, -5_000)]);
  });

  it('keeps the cost of units that came back damaged: their revenue goes, the goods are gone', () => {
    const damaged = { at: DEC, units: 1, sellable: 0, cost: null };
    expect(retailLineEntries(sale({ returns: [damaged] }, 10_700))).toEqual([entry('2026-12', 2, 20_000, 15_000)]);
  });

  it('reverses what is left of the line in the month of a void, at the sale\'s own cost', () => {
    const first = { at: DEC, units: 1, sellable: 1, cost: actual(5_000) };
    expect(retailLineEntries(sale({ voidedAt: JAN }))).toEqual([entry('2026-12', 3, 30_000, 15_000), entry('2027-01', -3, -30_000, -15_000)]);
    expect(retailLineEntries(sale({ returns: [first], voidedAt: JAN }, 10_700)))
      .toEqual([entry('2026-12', 2, 20_000, 10_000), entry('2027-01', -2, -20_000, -10_000)]);
  });

  it('counts an estimated or missing cost on every entry that rests on it, never as actual', () => {
    expect(retailLineEntries(sale({ saleCost: { value: 15_000, cost: 'estimated' } }))).toEqual([entry('2026-12', 3, 30_000, 15_000, { estimated: 1 })]);
    expect(retailLineEntries(sale({ saleCost: null }))).toEqual([entry('2026-12', 3, 30_000, 0, { missing: 1 })]);
    // A sellable return with no layer to value it is missing too, and a void carries the sale's own quality.
    const back = { at: JAN, units: 1, sellable: 1, cost: null };
    expect(retailLineEntries(sale({ returns: [back] }, 10_700))).toEqual([entry('2026-12', 3, 30_000, 15_000), entry('2027-01', -1, -10_000, 0, { missing: 1 })]);
    expect(retailLineEntries(sale({ saleCost: { value: 15_000, cost: 'estimated' }, voidedAt: JAN })))
      .toEqual([entry('2026-12', 3, 30_000, 15_000, { estimated: 1 }), entry('2027-01', -3, -30_000, -15_000, { estimated: 1 })]);
  });
});

describe('a movement\'s cost from its layers', () => {
  const row = (id: string, value: number, cost: 'actual' | 'estimated' | 'missing', source: string, linkedLayerId?: string) =>
    ({ _id: id, value, cost, source, ...(linkedLayerId ? { linkedLayerId } : {}) });

  it('sums the rows, corrections included, with the worst quality', () => {
    expect(movementCost([row('a', -10_000, 'actual', 'current'), row('b', -2_000, 'actual', 'correction')], -1)).toEqual(actual(12_000));
    expect(movementCost([row('a', -10_000, 'actual', 'current'), row('b', -5_000, 'estimated', 'deficit')], -1)).toEqual({ value: 15_000, cost: 'estimated' });
    expect(movementCost([row('a', 0, 'missing', 'deficit')], -1)).toEqual({ value: 0, cost: 'missing' });
    expect(movementCost([], 1)).toBeNull();
  });

  it('leaves revaluations out: a cost entered later re-prices the stock on hand, not what the movement moved', () => {
    expect(movementCost([row('a', 10_000, 'actual', 'entered'), row('r', 2_000, 'actual', 'revaluation', 'a')], 1)).toEqual({ value: 10_000, cost: 'estimated' });
    expect(movementCost([row('a', 0, 'actual', 'entered'), row('r', 2_000, 'actual', 'revaluation', 'a')], 1)).toEqual({ value: 0, cost: 'missing' });
  });

  it('shares a movement\'s cost by quantity, the whole exact', () => {
    expect(shareOfCost(actual(10_000), 1, 3)).toEqual(actual(3_333));
    expect(shareOfCost(actual(10_000), 2, 3)).toEqual(actual(6_667));
    expect(shareOfCost(actual(10_000), 3, 3)).toEqual(actual(10_000));
    expect(shareOfCost(null, 1, 3)).toBeNull();
  });
});

describe('monthly totals', () => {
  it('moves the totals by what changed per month, leaving unchanged months out', () => {
    expect(entryChanges([entry('2026-12', 3, 30_000, 15_000)], [entry('2026-12', 3, 30_000, 15_000), entry('2027-01', -1, -10_000, -5_000)]))
      .toEqual([entry('2027-01', -1, -10_000, -5_000)]);
    expect(entryChanges([entry('2026-12', 3, 30_000, 15_000, { estimated: 1 })], [entry('2026-12', 3, 30_000, 16_000)]))
      .toEqual([entry('2026-12', 0, 0, 1_000, { estimated: -1 })]);
    expect(entryChanges([entry('2026-12', 3, 30_000, 15_000)], [])).toEqual([entry('2026-12', -3, -30_000, -15_000)]);
  });

  it('gives the margin in satang and as basis points of revenue', () => {
    expect(marginOf(30_000, 15_000)).toEqual({ margin: 15_000, marginBp: 5_000 });
    expect(marginOf(10_000, 12_000)).toEqual({ margin: -2_000, marginBp: -2_000 });
    expect(marginOf(0, 500)).toEqual({ margin: -500, marginBp: null });
  });
});
