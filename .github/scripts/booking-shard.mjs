import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [shard, total] = process.argv.slice(2, 4).map(Number);
if (!Number.isSafeInteger(shard) || !Number.isSafeInteger(total) || shard < 1 || shard > total) {
  throw new Error("Usage: node .github/scripts/booking-shard.mjs <shard> <total>");
}

// Seconds per case on a CI runner (2026-12-26) for the files well above the rest. Splitting by count alone left one
// shard 80% longer than another. When shards drift apart, read "Component seconds per file" in their logs and
// update this list; a missing file only costs balance.
const SLOW_CASES = {
  "customer-visit-around.spec.ts": 16,
  "customer-visit-stay.spec.ts": 16,
  "health-cards.spec.ts": 16,
  "customer-compare.spec.ts": 13,
  "customer-visit-flows.spec.ts": 11,
  "customer-files.spec.ts": 11,
  "customer-visit-joined.spec.ts": 11,
  "customer-visit-profiles.spec.ts": 10,
  "customer-visit-day.spec.ts": 10,
  "customer-visit-massage.spec.ts": 9,
  "stock-count-focus.spec.ts": 9,
  "papers.spec.ts": 9,
  "customer-visit-money.spec.ts": 8,
  "customer-visit-late-parts.spec.ts": 7,
  "customer-visit-start.spec.ts": 7,
  "customer-visit-two-tabs.spec.ts": 7,
  "customer-visit-papers.spec.ts": 7,
  "stock-barcode.spec.ts": 7,
  "marketing-spend.spec.ts": 6,
  "customer-visit-phone-steps.spec.ts": 6,
  "customer-visit-list.spec.ts": 6,
  "customer-visit-permissions.spec.ts": 6,
  "stock-activity-products.spec.ts": 6,
  "stock-count-sheet.spec.ts": 6,
  "pay-desk.spec.ts": 6,
  "stock-balances.spec.ts": 6,
};
const SECONDS_PER_CASE = 3.1;

const command = ["run", "test:booking-ui"];
function specs(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
}
function discover(filters = []) {
  const json = execFileSync("bun", [...command, "--list", "--reporter=json", ...filters], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(json).suites.flatMap(specs);
}

// A source line can declare multiple parameterized cases. Keep them together
// because Playwright's public file:line selector runs all of them.
const groups = new Map();
for (const spec of discover()) {
  const file = spec.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const location = `/${file}$:${spec.line}`;
  if (!groups.has(location)) groups.set(location, { ids: [], seconds: 0 });
  const group = groups.get(location);
  group.ids.push(spec.id);
  group.seconds += SLOW_CASES[spec.file] ?? SECONDS_PER_CASE;
}

// Place the longest groups first, then fill the least-loaded shard.
// Equal groups retain discovery order, spreading adjacent cases in a file.
const shards = Array.from({ length: total }, () => ({ filters: [], ids: [], seconds: 0 }));
for (const [location, { ids, seconds }] of [...groups].sort((a, b) => b[1].seconds - a[1].seconds)) {
  const target = shards.reduce((a, b) => a.seconds <= b.seconds ? a : b);
  target.filters.push(location);
  target.ids.push(...ids);
  target.seconds += seconds;
}

const { filters, ids } = shards[shard - 1];
if (!ids.length) throw new Error(`Component shard ${shard} is empty`);
const selected = discover(filters).map(spec => spec.id).sort();
if (JSON.stringify(selected) !== JSON.stringify(ids.sort())) {
  throw new Error(`Playwright's selected cases do not match the plan for shard ${shard}`);
}
console.error(`Component shard ${shard}/${total}: ${ids.length} tests`);
const report = join(tmpdir(), `component-shard-${shard}.json`);
rmSync(report, { force: true });
const result = spawnSync("bun", [...command, "--reporter=dot,json", ...filters, ...process.argv.slice(4)], {
  stdio: "inherit",
  env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
});
if (result.error) throw result.error;
reportRun();
process.exitCode = result.status ?? 1;

/** Lists the tests that passed only on their second try, and the seconds per spec file (folded in the log). */
function reportRun() {
  try {
    const done = JSON.parse(readFileSync(report, "utf8")).suites.flatMap(specs);
    const retried = done.filter(spec => spec.tests.some(test => test.status === "flaky")).map(spec => `${spec.file}:${spec.line} ${spec.title}`);
    for (const name of retried) console.log(`::warning title=Passed only on a retry::${name}`);
    if (retried.length && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Passed only on a retry: fix these\n\n${retried.map(name => `- \`${name}\``).join("\n")}\n`);
    }
    const files = new Map();
    for (const { file, tests } of done) {
      const row = files.get(file) ?? { cases: 0, ms: 0 };
      row.cases += tests.length;
      row.ms += tests.flatMap(test => test.results).reduce((sum, run) => sum + run.duration, 0);
      files.set(file, row);
    }
    console.log("::group::Component seconds per file");
    for (const [file, { cases, ms }] of [...files].sort((a, b) => b[1].ms - a[1].ms)) console.log(`${(ms / 1000).toFixed(1)}s ${cases} cases ${file}`);
    console.log("::endgroup::");
  } catch (error) {
    // The exit code below decides whether the tests passed; this list never does.
    console.error(`No component report: ${error instanceof Error ? error.message : error}`);
  } finally {
    rmSync(report, { force: true });
  }
}
