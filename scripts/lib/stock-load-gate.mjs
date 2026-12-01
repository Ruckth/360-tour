// The Phase 5 Stock mixed-load gate: docs/plans/stock-workflows.html "Performance pass criteria", with the
// user-approved realistic busy-product Checkout rate. Targets are fixed here, never read from the report, and every
// required path, budget and comparison must be present: missing evidence fails like a missed target.

export const STOCK_LOAD_REPORT = 'docs/plans/benchmarks/stock-load-gate.json';

export const LIST_PATHS = ['list_balances', 'list_balances_search', 'list_balances_recount', 'list_balances_20branch', 'list_activity_all',
  'list_activity_hot_variant', 'list_activity_rare_write_off', 'list_orders_open', 'list_orders_on_order_hot', 'list_requests_hot_item', 'retail_browse'];
export const WRITE_PATHS = ['pos_checkout_sale', 'order_create_and_issue', 'receipt_50_lines', 'live_refresh_ms'];
export const LIST_BUDGETS = ['balances_default', 'balances_search_name', 'balances_search_sku', 'balances_search_new_nobal', 'balances_needs_recount',
  'balances_20branch_buyer', 'activity_all', 'activity_hot_variant', 'activity_rare_write_off', 'orders_open', 'orders_open_20branch_buyer',
  'orders_hot_variant_on_order', 'orders_hot_variant_all', 'requests_all', 'requests_hot_variant', 'retail_browse_default', 'retail_browse_search'];

export const STOCK_LOAD_TARGETS = {
  listP95Ms: 500, receiptP95Ms: 1_000, liveP95Ms: 2_000, minSamples: 200, soakSeconds: 300, sessions: 10,
  listDocs: 150, listRanges: 60, listBytes: 256 * 1024, receiptDocs: 350, receiptRanges: 225, receiptWrites: 350, growthPct: 10,
  // The hot item plus the 49 other items on every 50-line receipt and the newly cataloged item with no balance.
  minVariantsReconciled: 51,
  // User-approved realistic busy-product Checkout rate (docs/plans/stock-workflows.html): one sale every 10 s of the
  // hot item at the pilot branch, across all tills; the soak must actually reach 80% of it.
  hotSalesPerMinute: 6,
  minHotSalesPerMinute: 4.8,
};

/**
 * Every unmet criterion as a sentence; [] when the report proves the gate.
 * @param {any} report the parsed stock-load-gate.json
 * @returns {string[]}
 */
export function stockLoadGateFailures(report) {
  const T = STOCK_LOAD_TARGETS;
  /** @type {string[]} */
  const failures = [];
  /** @param {unknown} ok @param {string} message */
  const need = (ok, message) => { if (!ok) failures.push(message); };
  const c = report?.config ?? {};
  need(report?.preset === 'pilot', `preset is ${report?.preset}, not pilot`);
  need(c.orders1x >= 10_000 && c.orders1x * c.linesPerOrder >= 50_000 && c.movements1x >= 100_000 && c.variants >= 2_000, 'data scale is below the pilot minimum');
  need(c.durationSeconds >= T.soakSeconds && c.sessions >= T.sessions, 'configured soak is under five minutes or has fewer than ten sessions');
  need(c.hotSalesPerMinute === T.hotSalesPerMinute,
    `busy-product Checkout rate is ${c.hotSalesPerMinute} per minute, not the approved ${T.hotSalesPerMinute}`);
  for (const scale of ['1x', '2x']) {
    const run = report?.scales?.[scale];
    if (!run) { failures.push(`${scale}: no measurements`); continue; }
    need(run.elapsedSec >= T.soakSeconds, `${scale}: observed soak ${run.elapsedSec ?? 0} s < ${T.soakSeconds} s`);
    need(run.hotSalesPerMinute >= T.minHotSalesPerMinute,
      `${scale}: ${run.hotSalesPerMinute ?? 0} busy-product sales per minute < ${T.minHotSalesPerMinute}`);
    for (const key of [...LIST_PATHS, ...WRITE_PATHS]) {
      const sample = run.latency?.[key];
      if (!sample) { failures.push(`${scale} ${key}: no measurements`); continue; }
      need(sample.n >= T.minSamples, `${scale} ${key}: ${sample.n} samples < ${T.minSamples}`);
      const limit = key === 'receipt_50_lines' ? T.receiptP95Ms : key === 'live_refresh_ms' ? T.liveP95Ms : LIST_PATHS.includes(key) ? T.listP95Ms : null;
      if (limit !== null) need(Number.isFinite(sample.p95) && sample.p95 <= limit, `${scale} ${key}: p95 ${sample.p95} ms > ${limit.toLocaleString('en-US')} ms`);
    }
    need(run.unrecoveredFailures === 0, `${scale}: ${run.unrecoveredFailures ?? 'unknown'} unrecovered failures for valid work`);
    need(run.competing?.races > 0 && run.competing.exactOneWinner === run.competing.races && run.competing.unexpectedErrors === 0,
      `${scale}: competing receipts did not all end with one winner and a clear refusal`);
    need(run.reconcile?.balanceDriftCount === 0 && run.reconcile?.incomingDriftCount === 0, `${scale}: balance or incoming drift`);
    need(run.reconcile?.variantsChecked >= T.minVariantsReconciled,
      `${scale}: ${run.reconcile?.variantsChecked ?? 0} items reconciled < ${T.minVariantsReconciled}`);
    need(run.isolated === true, `${scale}: an unrelated branch's live view changed or was not checked`);
    for (const name of LIST_BUDGETS) {
      const budget = run.listBudgets?.[name];
      if (!budget) { failures.push(`${scale} ${name}: no read budget`); continue; }
      need(budget.documents <= T.listDocs && budget.ranges <= T.listRanges && budget.bytes <= T.listBytes,
        `${scale} ${name}: ${budget.documents} docs / ${budget.ranges} ranges / ${budget.bytes} B over 150 / 60 / 256 KiB`);
    }
    const receipt = run.receiptBudget;
    need(receipt && receipt.documents <= T.receiptDocs && receipt.ranges <= T.receiptRanges && receipt.writes <= T.receiptWrites,
      `${scale} 50-line receipt: ${receipt ? `${receipt.documents} docs / ${receipt.ranges} ranges / ${receipt.writes} writes` : 'no budget'} over 350 / 225 / 350`);
  }
  for (const name of LIST_BUDGETS) {
    const row = report?.scaling?.[name];
    if (!row) { failures.push(`${name}: no 1x to 2x read comparison`); continue; }
    need(row.docGrowthPct <= T.growthPct && row.rangeGrowthPct <= T.growthPct,
      `${name}: reads grew ${row.docGrowthPct}% docs / ${row.rangeGrowthPct}% ranges from 1x to 2x`);
  }
  return failures;
}
