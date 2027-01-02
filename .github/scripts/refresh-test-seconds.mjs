#!/usr/bin/env node
// Rewrites test-seconds.json, which the unit and component shards are split by, from measured runs:
//   node .github/scripts/refresh-test-seconds.mjs [run id...]   (default: the last 3 nightly runs of Verify)
//
// Each shard of a nightly or manual run uploads its seconds (writeSeconds below), also when a test failed; this takes
// the median of the runs.
//
// The file is committed on purpose. Shards plan on their own, so they must all read the same numbers, also when one
// failed shard is run again days later: with numbers from a cache it would pick other tests and some would never run.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** @typedef {{ unit?: Record<string, number>, components?: Record<string, Record<string, number>> }} Measured */
/** @typedef {{ unit: Record<string, number>, components: Record<string, { case: number, slow?: Record<string, number> }> }} TestSeconds */

const FILE = new URL("./test-seconds.json", import.meta.url);
/** Seconds from which a unit file is listed; the others are estimated by size. */
const LISTED = 3;
/** A case this many seconds above its file's other cases is listed by its title. */
const APART = 5;

/** @returns {TestSeconds} */
export const testSeconds = () => JSON.parse(readFileSync(FILE, "utf8"));

/** Saves one shard's seconds for the workflow to upload. @param {string} name @param {Measured} measured */
export function writeSeconds(name, measured) {
  mkdirSync("test-results/seconds", { recursive: true });
  writeFileSync(`test-results/seconds/${name}.json`, JSON.stringify(measured));
}

/** @param {number[]} values */
function median(values) {
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
/** @param {number} value */
const round = value => Math.round(value * 10) / 10;
/** @template T @param {Record<string, T>} record @returns {[string, T][]} */
const byName = record => Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

/** One table from several measured shards, of one run or more. @param {Measured[]} measured @returns {TestSeconds} */
export function summarize(measured) {
  /** @type {Record<string, number[]>} */
  const files = {};
  /** @type {Record<string, Record<string, number[]>>} */
  const specs = {};
  for (const { unit = {}, components = {} } of measured) {
    for (const [file, seconds] of Object.entries(unit)) (files[file] ??= []).push(seconds);
    for (const [file, cases] of Object.entries(components)) {
      for (const [title, seconds] of Object.entries(cases)) ((specs[file] ??= {})[title] ??= []).push(seconds);
    }
  }
  return {
    unit: Object.fromEntries(byName(files).map(([file, seconds]) => /** @type {const} */ ([file, round(median(seconds))])).filter(([, seconds]) => seconds >= LISTED)),
    components: Object.fromEntries(byName(specs).map(([file, cases]) => {
      const each = byName(cases).map(([title, seconds]) => /** @type {const} */ ([title, median(seconds)]));
      const usual = median(each.map(([, seconds]) => seconds));
      const slow = each.filter(([, seconds]) => seconds >= usual + APART), rest = each.filter(([, seconds]) => seconds < usual + APART);
      const average = rest.reduce((sum, [, seconds]) => sum + seconds, 0) / rest.length;
      return [file, { case: round(average), ...(slow.length ? { slow: Object.fromEntries(slow.map(([title, seconds]) => [title, round(seconds)])) } : {}) }];
    })),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  /** @param {string[]} args */
  const gh = args => execFileSync("gh", args, { encoding: "utf8" });
  const runs = process.argv.length > 2 ? process.argv.slice(2)
    : JSON.parse(gh(["run", "list", "--workflow", "verify.yml", "--event", "schedule", "--status", "completed", "--limit", "3", "--json", "databaseId"])).map((/** @type {{ databaseId: number }} */ run) => String(run.databaseId));
  if (!runs.length) throw new Error("No run to read");
  /** @type {Measured[]} */
  const measured = [];
  /** @type {string[]} */
  const used = [];
  for (const run of runs) {
    const folder = mkdtempSync(path.join(tmpdir(), "test-seconds-"));
    try {
      try { gh(["run", "download", run, "--pattern", "seconds-*", "--dir", folder]); } catch {
        console.error(`Run ${run} has no seconds to read, skipped`);
        continue;
      }
      used.push(run);
      for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
        if (file.endsWith(".json")) measured.push(JSON.parse(readFileSync(path.join(folder, file), "utf8")));
      }
    } finally { rmSync(folder, { recursive: true, force: true }); }
  }
  const table = summarize(measured);
  if (!Object.keys(table.unit).length || !Object.keys(table.components).length) throw new Error(`Runs ${runs.join(", ")} hold no complete set of seconds`);
  writeFileSync(FILE, `${JSON.stringify(table, null, 2)}\n`);
  console.log(`${fileURLToPath(FILE)}: ${Object.keys(table.unit).length} unit files and ${Object.keys(table.components).length} component specs from run ${used.join(", ")}`);
}
