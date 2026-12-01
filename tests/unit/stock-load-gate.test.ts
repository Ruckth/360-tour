import { describe, expect, it } from 'vitest';
import { LIST_BUDGETS, LIST_PATHS, WRITE_PATHS, stockLoadGateFailures } from '../../scripts/lib/stock-load-gate.mjs';

const sample = { n: 250, median: 50, p95: 200, max: 400 };
const scale = () => ({
  elapsedSec: 305,
  hotSalesPerMinute: 5.8,
  latency: Object.fromEntries([...LIST_PATHS, ...WRITE_PATHS].map(key => [key, sample])),
  unrecoveredFailures: 0,
  competing: { races: 120, exactOneWinner: 120, unexpectedErrors: 0 },
  isolated: true,
  reconcile: { balanceDriftCount: 0, incomingDriftCount: 0, variantsChecked: 60 },
  listBudgets: Object.fromEntries(LIST_BUDGETS.map(name => [name, { documents: 77, ranges: 55, bytes: 22_000 }])),
  receiptBudget: { documents: 205, ranges: 211, writes: 257 },
});
const complete = () => ({
  preset: 'pilot',
  config: { orders1x: 10_000, linesPerOrder: 5, movements1x: 100_000, variants: 2_000, durationSeconds: 300, sessions: 10, hotSalesPerMinute: 6 },
  scales: { '1x': scale(), '2x': scale() },
  scaling: Object.fromEntries(LIST_BUDGETS.map(name => [name, { docGrowthPct: 0, rangeGrowthPct: 0 }])),
});

describe('stock-load-gate', () => {
  it('passes a complete report that meets every criterion', () => {
    expect(stockLoadGateFailures(complete())).toEqual([]);
  });

  it('fails a report with missing evidence instead of passing what is present', () => {
    const report = complete();
    for (const run of Object.values(report.scales)) {
      // Checkout sales and PO creation omitted, every list budget omitted, a one-second soak and nothing reconciled.
      delete (run.latency as Record<string, unknown>).pos_checkout_sale;
      delete (run.latency as Record<string, unknown>).order_create_and_issue;
      run.listBudgets = {};
      run.elapsedSec = 1;
      run.reconcile.variantsChecked = 0;
    }
    report.scaling = { balances_default: { docGrowthPct: 0, rangeGrowthPct: 0 } };
    const failures = stockLoadGateFailures(report);
    for (const text of [
      '1x pos_checkout_sale: no measurements', '2x order_create_and_issue: no measurements', '1x balances_default: no read budget',
      '2x retail_browse_search: no read budget', 'activity_all: no 1x to 2x read comparison', '1x: observed soak 1 s < 300 s',
      '2x: 0 items reconciled < 51',
    ]) expect(failures).toContain(text);
    expect(failures.length).toBeGreaterThan(LIST_BUDGETS.length * 3);
  });

  it('requires the approved busy-product rate and that the soak reached it', () => {
    const slower = complete();
    slower.config.hotSalesPerMinute = 1;
    expect(stockLoadGateFailures(slower)).toContain('busy-product Checkout rate is 1 per minute, not the approved 6');
    const unreached = complete();
    unreached.scales['2x'].hotSalesPerMinute = 2;
    expect(stockLoadGateFailures(unreached)).toContain('2x: 2 busy-product sales per minute < 4.8');
  });

  it('fails a missing scale, a missed target and an empty report', () => {
    const report = complete();
    delete (report.scales as Record<string, unknown>)['2x'];
    report.scales['1x'].latency.list_activity_all = { ...sample, p95: 1672 };
    const failures = stockLoadGateFailures(report);
    expect(failures).toContain('2x: no measurements');
    expect(failures).toContain('1x list_activity_all: p95 1672 ms > 500 ms');
    expect(stockLoadGateFailures({}).length).toBeGreaterThan(5);
  });
});
