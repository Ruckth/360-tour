import { statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { testProjects } from "../../scripts/vitest-projects.mjs";

// Empirical per-byte cost multipliers across Vitest projects (guards run serially on 1 worker).
const PROJECT_WEIGHT = {
  guards: 4,
  dom: 1.6,
  convex: 1.2,
  unit: 0.5,
};

/**
 * Partition discovered Vitest files into balanced shards using weighted LPT bin-packing.
 * Serial guards go round-robin first, so no shard runs two of them back to back.
 * @param {Record<keyof typeof PROJECT_WEIGHT, string[]>} projects
 * @param {(file: string) => number} sizeOf
 * @param {number} total
 */
export function planUnitShards(projects, sizeOf, total) {
  const shards = Array.from({ length: total }, () => ({ files: /** @type {string[]} */ ([]), weight: 0 }));
  projects.guards.forEach((file, index) => {
    shards[index % total].files.push(file);
    shards[index % total].weight += Math.max(1, sizeOf(file)) * PROJECT_WEIGHT.guards;
  });
  const entries = [];
  for (const [project, files] of Object.entries(projects)) {
    if (project === "guards") continue;
    const multiplier = PROJECT_WEIGHT[/** @type {keyof typeof PROJECT_WEIGHT} */ (project)] ?? 1;
    for (const file of files) {
      entries.push({ file, weight: Math.max(1, sizeOf(file)) * multiplier });
    }
  }
  entries.sort((a, b) => (b.weight - a.weight) || a.file.localeCompare(b.file));

  for (const entry of entries) {
    const target = shards.reduce((a, b) => (a.weight <= b.weight ? a : b));
    target.files.push(entry.file);
    target.weight += entry.weight;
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
