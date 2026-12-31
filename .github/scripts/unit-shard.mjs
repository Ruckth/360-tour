import { statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testProjects } from "../../scripts/vitest-projects.mjs";

// Seconds each slow file took on a CI runner (2026-12-26). About 3% of the files hold most of the time and
// their size doesn't show it, so guessing from size left one shard twice as long as another. When shards drift
// apart, read the "(n tests) …ms" lines in the unit logs and update this list; a missing file only costs balance.
/** @type {Record<string, number>} */
const SLOW_SECONDS = {
  "convex/customers.transactions.test.ts": 117,
  "tests/unit/customer-leaks.test.ts": 105,
  "convex/commerce/stockValuationLimits.test.ts": 84,
  "convex/visits/erasureThird.test.ts": 42,
  "convex/visits/erasureShops.test.ts": 37,
  "convex/pos/stockModeInvariants.test.ts": 36,
  "convex/commerce/stockValuationOracle.test.ts": 28,
  "convex/pos/papersRandom.test.ts": 28,
  "tests/unit/customer-permissions.test.ts": 27,
  "tests/unit/stock-read-budget.test.ts": 25,
  "convex/visits/erasureCases.test.ts": 23,
  "convex/customers.toPayShops.test.ts": 22,
  "tests/unit/architecture-guards.test.ts": 21,
  "tests/unit/stock-scan-matrix.test.ts": 21,
  "convex/commerce/stockValuation.test.ts": 20,
  "tests/unit/appointment-status-writes.test.ts": 18,
  "tests/unit/stock-count-ui.test.ts": 16,
  "tests/unit/start-guest-routes.test.ts": 14,
  "tests/unit/stock-page-reads.test.ts": 14,
  "tests/unit/marketing-dashboard-view.test.ts": 13,
  "convex/paymentAttempts.test.ts": 13,
  "tests/unit/stock-activity-paging.test.ts": 13,
  "convex/roster.test.ts": 13,
  "convex/visits/safety.test.ts": 11,
};
// Every other file: its import and environment setup, plus a rate per kilobyte.
const SECONDS_PER_FILE = 2.1;
const SECONDS_PER_KB = 0.072;

/** Estimated CI seconds; check:fast picks its tests with it too. @param {string} file @param {number} size in bytes */
export const secondsOf = (file, size) => SECONDS_PER_FILE + (SLOW_SECONDS[file] ?? (size / 1000) * SECONDS_PER_KB);

/**
 * Partition discovered Vitest files into balanced shards, longest first onto the least-loaded shard.
 * Serial guards go round-robin first, so no shard runs two of them back to back.
 * @param {Record<string, string[]>} projects
 * @param {(file: string) => number} sizeOf
 * @param {number} total
 */
export function planUnitShards(projects, sizeOf, total) {
  const shards = Array.from({ length: total }, () => ({ files: /** @type {string[]} */ ([]), seconds: 0 }));
  const { guards, ...rest } = projects;
  guards.forEach((file, index) => {
    shards[index % total].files.push(file);
    shards[index % total].seconds += secondsOf(file, sizeOf(file));
  });
  const entries = Object.values(rest).flat().map((file) => ({ file, seconds: secondsOf(file, sizeOf(file)) }));
  entries.sort((a, b) => (b.seconds - a.seconds) || a.file.localeCompare(b.file));

  for (const { file, seconds } of entries) {
    const target = shards.reduce((a, b) => (a.seconds <= b.seconds ? a : b));
    target.files.push(file);
    target.seconds += seconds;
  }
  return shards.map((bucket) => bucket.files.sort());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [shard, total] = process.argv.slice(2, 4).map(Number);
  if (!Number.isSafeInteger(shard) || !Number.isSafeInteger(total) || shard < 1 || shard > total) {
    throw new Error("Usage: node .github/scripts/unit-shard.mjs <shard> <total>");
  }
  const root = process.cwd();
  const plan = planUnitShards(
    testProjects(root),
    (file) => statSync(path.join(root, file)).size,
    total,
  );
  const files = plan[shard - 1];
  if (!files.length) throw new Error(`Unit shard ${shard} is empty`);
  console.error(`Unit shard ${shard}/${total}: ${files.length} files`);
  const result = spawnSync("bun", ["run", "test:unit", ...files, ...process.argv.slice(4)], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
