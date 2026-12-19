import { describe, expect, it } from 'vitest';
import { purchaseValue } from './stock';
import {
  averageIssue, averageQuality, costInput, drainPlan, enteredValue, fillDeficits, ledgerValue, methodAt, originalCostShare, proportionalValue,
  receiptValue, takeFrom, valueAt, worstQuality,
} from './stockCost';

describe('stock cost math', () => {
  it('rounds a share half up like purchaseValue, and the last take is exact', () => {
    expect(proportionalValue(71_000, 1000, 1500)).toBe(47_333);
    expect(proportionalValue(23_667, 500, 500)).toBe(23_667);
    expect(proportionalValue(10_000, 1, 3)).toBe(3_333);
    expect(proportionalValue(10_000, 2, 3)).toBe(6_667);
    expect(proportionalValue(5, 1, 2)).toBe(3);
    expect(proportionalValue(-5, 1, 2)).toBe(-2);
    expect(proportionalValue(14_200, 250, 300)).toBe(11_833);
    expect(proportionalValue(0, 3, 7)).toBe(0);
    expect(() => proportionalValue(10, 4, 3)).toThrow();
    // The same rounding as a pack price over its size.
    for (const [units, cost] of [[1, 10_000], [2, 10_000], [333, 45_000], [1, 1]]) {
      expect(valueAt({ value: cost, quantity: 3 }, units)).toBe(purchaseValue(units, { unitCost: cost, pack: { label: 'Box', size: 3 } }).value);
    }
  });

  it('values any quantity at a unit cost ratio without rounding the unit cost first', () => {
    expect(valueAt({ value: 5_000, quantity: 100 }, 200)).toBe(10_000);
    expect(valueAt({ value: 45_000, quantity: 1000 }, 1000)).toBe(45_000);
    expect(valueAt({ value: 1, quantity: 3 }, 1)).toBe(0);
    expect(valueAt({ value: 2, quantity: 3 }, 1)).toBe(1);
    expect(valueAt({ value: 100_000_000_00, quantity: 1 }, 50_000)).toBe(500_000_000_000_000);
  });

  it('drains FIFO rows oldest first and never takes more than they hold', () => {
    const rows = [{ remainingQty: 2000, remainingValue: 90_000 }, { remainingQty: 1000, remainingValue: 52_000 }];
    expect(drainPlan(rows, 1500)).toEqual({ takes: [{ index: 0, quantity: 1500, value: 67_500 }], quantity: 1500, value: 67_500 });
    expect(drainPlan([{ remainingQty: 500, remainingValue: 22_500 }, rows[1]], 1000)).toEqual({
      takes: [{ index: 0, quantity: 500, value: 22_500 }, { index: 1, quantity: 500, value: 26_000 }], quantity: 1000, value: 48_500,
    });
    expect(drainPlan([{ remainingQty: 3, remainingValue: 10 }, { remainingQty: -2, remainingValue: -6 }], 5)).toEqual({
      takes: [{ index: 0, quantity: 3, value: 10 }], quantity: 3, value: 10,
    });
  });

  it('issues at the moving average and empties it exactly', () => {
    expect(averageIssue({ quantity: 3000, value: 142_000 }, 1500)).toBe(71_000);
    expect(averageIssue({ quantity: 1500, value: 71_000 }, 1000)).toBe(47_333);
    expect(averageIssue({ quantity: 500, value: 23_667 }, 500)).toBe(23_667);
    expect(takeFrom({ remainingQty: 300, remainingValue: 13_500 }, 250)).toBe(11_250);
  });

  it('fills deficits with the inbound cost and returns the correction for each issue', () => {
    expect(fillDeficits([{ remainingQty: -200, remainingValue: -10_000 }], { quantity: 1000, value: 60_000 })).toEqual({
      fills: [{ index: 0, quantity: 200, actual: 12_000, estimate: -10_000, correction: -2_000 }], rest: { quantity: 800, value: 48_000 },
    });
    // A missing deficit (no cost known) is corrected by the whole actual value; a partial fill leaves the rest open.
    expect(fillDeficits([{ remainingQty: -3, remainingValue: 0 }, { remainingQty: -4, remainingValue: -400 }], { quantity: 5, value: 500 })).toEqual({
      fills: [
        { index: 0, quantity: 3, actual: 300, estimate: 0, correction: -300 },
        { index: 1, quantity: 2, actual: 200, estimate: -200, correction: 0 },
      ],
      rest: { quantity: 0, value: 0 },
    });
    expect(Object.is(fillDeficits([{ remainingQty: -1, remainingValue: 0 }], { quantity: 1, value: 0 }).fills[0].correction, 0)).toBe(true);
  });

  it('brings reversals back at the original cost, the last one exactly', () => {
    const sale = { quantity: 6, value: 64_000 };
    expect(originalCostShare(sale, { quantity: 0, value: 0 }, 3)).toBe(32_000);
    expect(originalCostShare(sale, { quantity: 3, value: 32_000 }, 3)).toBe(32_000);
    const odd = { quantity: 3, value: 100 };
    const first = originalCostShare(odd, { quantity: 0, value: 0 }, 1);
    const second = originalCostShare(odd, { quantity: 1, value: first }, 1);
    expect([first, second]).toEqual([33, 34]);
    expect(first + second + originalCostShare(odd, { quantity: 2, value: first + second }, 1)).toBe(100);
    expect(originalCostShare({ quantity: 0, value: 0 }, { quantity: 0, value: 0 }, 1)).toBe(0);
    // Each takes its share of what is left: units that came back dearer leave less for the rest, never below zero.
    expect(originalCostShare({ quantity: 5, value: 2_385 }, { quantity: 3, value: 2_385 }, 1)).toBe(0);
    expect(originalCostShare({ quantity: 3, value: 1_690 }, { quantity: 2, value: 1_590 }, 1)).toBe(100);
  });

  it('orders cost quality from actual to missing', () => {
    expect(worstQuality('actual', 'estimated')).toBe('estimated');
    expect(worstQuality('missing', 'estimated')).toBe('missing');
    expect(worstQuality('actual', 'actual')).toBe('actual');
    // An average is as good as the worst cost still in it.
    expect(averageQuality({ estimated: 0, missing: 0 })).toBe('actual');
    expect(averageQuality({ estimated: 3, missing: 0 })).toBe('estimated');
    expect(averageQuality({ estimated: 3, missing: 1 })).toBe('missing');
  });
});

describe('stock cost rules', () => {
  it('takes the method in effect at a time: the started one, then each approved change from its date', () => {
    const costing = { method: 'fifo' as const, changes: [{ to: 'fifo' as const, effectiveAt: 300 }, { to: 'average' as const, effectiveAt: 100 }] };
    expect(methodAt({ method: 'average' }, 0)).toBe('average');
    expect(methodAt(costing, 99)).toBe('fifo');
    expect(methodAt(costing, 100)).toBe('average');
    expect(methodAt(costing, 299)).toBe('average');
    expect(methodAt(costing, 300)).toBe('fifo');
  });

  it('carries only whole satang of zero or more into the ledger', () => {
    expect(ledgerValue(0)).toEqual({ value: 0 });
    expect(ledgerValue(12_345)).toEqual({ value: 12_345 });
    for (const value of [undefined, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) expect(ledgerValue(value)).toBeUndefined();
    expect(costInput(ledgerValue(5))).toEqual({ cost: { value: 5 } });
    expect(costInput(undefined)).toEqual({});
  });

  it('values an entered unit cost and a receipt line like purchasing does', () => {
    expect(enteredValue(1_234, 10)).toEqual({ value: 12_340 });
    expect(enteredValue(undefined, 10)).toBeUndefined();
    expect(enteredValue(1_234, -10)).toBeUndefined();
    const line = { unitCost: 10_000, pack: { label: 'Box of 3', size: 3 } };
    expect(receiptValue(1, line)).toEqual({ value: 3_333 });
    expect(receiptValue(2, { ...line, valueRemainder: purchaseValue(1, line).remainder })).toEqual({ value: 6_667 });
    expect(receiptValue(5, { pack: line.pack })).toBeUndefined();
    expect(receiptValue(0, line)).toBeUndefined();
  });
});
