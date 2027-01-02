import { statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testProjects } from "../../scripts/vitest-projects.mjs";
import { testSeconds } from "./refresh-test-seconds.mjs";

// Measured seconds of the slow files (./test-seconds.json; refresh-test-seconds.mjs rewrites it). A few files hold most
// of the time and their size doesn't show it. A missing file only costs balance.
const { unit: SECONDS } = testSeconds();
// Every other file: its import and environment setup, plus a rate per kilobyte.
const SECONDS_PER_FILE = 2.1;
const SECONDS_PER_KB = 0.072;

/** Estimated CI seconds; check:fast picks its tests with it too. @param {string} file @param {number} size in bytes */
export const secondsOf = (file, size) => SECONDS_PER_FILE + (SECONDS[file] ?? (size / 1000) * SECONDS_PER_KB);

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
  const reporters = ["default", ".github/scripts/unit-seconds-reporter.mjs", ...(process.env.GITHUB_ACTIONS ? ["github-actions"] : [])].map((name) => `--reporter=${name}`);
  const result = spawnSync("bun", ["run", "test:unit", ...files, ...reporters, ...process.argv.slice(4)], {
    stdio: "inherit",
    env: { ...process.env, UNIT_SHARD: String(shard) },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
