import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { testSeconds, writeSeconds } from "./refresh-test-seconds.mjs";

// Measured seconds per case (./test-seconds.json; refresh-test-seconds.mjs rewrites it). Splitting by count alone left
// one shard 80% longer than another. A missing file or title only costs balance.
const SECONDS = testSeconds().components;
const SECONDS_PER_CASE = 3.1;

const command = ["run", "test:booking-ui"];
/**
 * @typedef {{ file: string, line: number, id: string, title?: string, tests?: { status: string, results: { duration: number }[] }[] }} DiscoveredSpec
 * @typedef {{ specs?: DiscoveredSpec[], suites?: DiscoveredSuite[] }} DiscoveredSuite
 */
/** @param {DiscoveredSuite} suite @returns {DiscoveredSpec[]} */
function specs(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
}
/** @param {string[]} [filters] @returns {DiscoveredSpec[]} */
function discover(filters = []) {
  const json = execFileSync("bun", [...command, "--list", "--reporter=json", ...filters], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(json).suites.flatMap(specs);
}

/**
 * Partition discovered Playwright component specs into balanced shards, keeping same-line parameterized
 * cases together because Playwright's public file:line selector runs all of them.
 * @param {{ file: string, line: number, id: string, title?: string }[]} discovered
 * @param {number} total
 * @param {import("./refresh-test-seconds.mjs").TestSeconds["components"]} [measured]
 */
export function planComponentShards(discovered, total, measured = SECONDS) {
  /** @type {Map<string, { ids: string[], seconds: number }>} */
  const groups = new Map();
  for (const spec of discovered) {
    const file = spec.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const location = `/${file}$:${spec.line}`;
    let group = groups.get(location);
    if (!group) {
      group = { ids: [], seconds: 0 };
      groups.set(location, group);
    }
    group.ids.push(spec.id);
    const known = measured[spec.file];
    group.seconds += known?.slow?.[spec.title ?? ""] ?? known?.case ?? SECONDS_PER_CASE;
  }

  // Place the longest groups first, then fill the least-loaded shard.
  // Equal groups retain discovery order, spreading adjacent cases in a file.
  const shards = Array.from({ length: total }, () => ({
    filters: /** @type {string[]} */ ([]),
    ids: /** @type {string[]} */ ([]),
    seconds: 0,
  }));
  for (const [location, { ids, seconds }] of [...groups].sort((a, b) => b[1].seconds - a[1].seconds)) {
    const target = shards.reduce((a, b) => a.seconds <= b.seconds ? a : b);
    target.filters.push(location);
    target.ids.push(...ids);
    target.seconds += seconds;
  }
  return shards;
}

/**
 * Lists the tests that passed only on their second try, and the seconds per spec file (folded in the log).
 * @param {string} report @param {number} shard
 */
function reportRun(report, shard) {
  try {
    /** @type {DiscoveredSpec[]} */
    const done = JSON.parse(readFileSync(report, "utf8")).suites.flatMap(specs);
    const retried = done.filter(spec => (spec.tests ?? []).some(test => test.status === "flaky")).map(spec => `${spec.file}:${spec.line} ${spec.title ?? ""}`);
    for (const name of retried) console.log(`::warning title=Passed only on a retry::${name}`);
    if (retried.length && process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Passed only on a retry: fix these\n\n${retried.map(name => `- \`${name}\``).join("\n")}\n`);
    }
    const files = new Map();
    /** @type {Record<string, Record<string, number>>} */
    const seconds = {};
    for (const { file, title = "", tests = [] } of done) {
      // The first try: a second one would count a flaky case twice.
      // Cases with the same title share one entry, the slowest.
      const first = tests.reduce((sum, test) => sum + (test.results[0]?.duration ?? 0), 0) / 1000;
      (seconds[file] ??= {})[title] = Math.max(seconds[file]?.[title] ?? 0, first);
      const row = files.get(file) ?? { cases: 0, ms: 0 };
      row.cases += tests.length;
      row.ms += tests.flatMap(test => test.results).reduce((sum, run) => sum + run.duration, 0);
      files.set(file, row);
    }
    writeSeconds(`components-${shard}`, { components: seconds });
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [shard, total] = process.argv.slice(2, 4).map(Number);
  if (!Number.isSafeInteger(shard) || !Number.isSafeInteger(total) || shard < 1 || shard > total) {
    throw new Error("Usage: node .github/scripts/booking-shard.mjs <shard> <total>");
  }
  const { filters, ids } = planComponentShards(discover(), total)[shard - 1];
  if (!ids.length) throw new Error(`Component shard ${shard} is empty`);
  const selected = discover(filters).map(spec => spec.id).sort();
  if (JSON.stringify(selected) !== JSON.stringify([...ids].sort())) {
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
  reportRun(report, shard);
  process.exitCode = result.status ?? 1;
}
