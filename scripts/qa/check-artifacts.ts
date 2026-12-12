import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { TimelineEntry } from "../../tests/qa/capture";
import { videoDurationMs } from "./video";
import { captureDirectory, checkpointStem, personas, qaRunDirectory, type CaptureRun } from "../../tests/qa/personas";

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await readFile(file, "utf8")) as T;
}

async function main() {
  const id = process.argv[2] ?? process.env.QA_RUN_ID;
  if (!id) throw new Error("Usage: bun scripts/qa/check-artifacts.ts <QA_RUN_ID>");
  const root = qaRunDirectory(id);
  const runs = await readJson<CaptureRun[]>(path.join(root, "manifest.json"));
  if (!Array.isArray(runs) || runs.length === 0) throw new Error("No workflow runs in the manifest");
  const seen = new Set<string>();
  const validated = runs.map((run) => {
    const workflow = personas.find(({ id }) => id === run.persona)?.workflows.find(({ id }) => id === run.workflow);
    if (!workflow || !Number.isSafeInteger(run.repeat) || run.repeat < 1) throw new Error("Invalid workflow in the manifest");
    const dir = captureDirectory(root, run);
    const label = path.relative(root, dir);
    if (seen.has(dir)) throw new Error(`Duplicate manifest entry: ${label}`);
    seen.add(dir);
    return { workflow, dir, label };
  });

  const results = await Promise.all(validated.map(async ({ workflow, dir, label }) => {
    const errors: string[] = [];
    const missing = async (name: string) => {
      const file = await stat(path.join(dir, name)).catch(() => null);
      if (!file?.isFile() || file.size === 0) errors.push(`${label}/${name} is missing or empty`);
    };
    const [timeline, info, duration] = await Promise.all([
      readJson<TimelineEntry[]>(path.join(dir, "timeline.json")).catch(() => []),
      readJson<{ syncVideoMs?: number; error?: string }>(path.join(dir, "video.json")).catch(() => undefined),
      videoDurationMs(path.join(dir, "video.webm")).catch(() => undefined),
      ...["video.webm", "video.json", "console.json", "network.json", "convex.json", "axe.json"].map(missing),
      ...workflow.checkpoints.flatMap((name, index) => {
        const stem = checkpointStem(name, index);
        return [missing(`aria/${stem}.yml`), missing(`shots/${stem}.png`)];
      }),
    ]);
    if (!Array.isArray(timeline) || timeline.length !== workflow.checkpoints.length) {
      errors.push(`${label}/timeline.json has an unexpected checkpoint count`);
    }
    let previousEnd = 0;
    for (const [index, name] of workflow.checkpoints.entries()) {
      const entry = Array.isArray(timeline) ? timeline[index] : undefined;
      if (!entry || entry.name !== name || !Number.isFinite(entry.tStartMs) || !Number.isFinite(entry.tEndMs) ||
          entry.tStartMs < previousEnd || entry.tEndMs < entry.tStartMs || !entry.url) {
        errors.push(`${label}/timeline.json is missing a valid entry for ${name}`);
      } else previousEnd = entry.tEndMs;
    }
    if (!info || info.error || !Number.isFinite(info.syncVideoMs)) {
      errors.push(`${label}/video.json has no sync frame: ${info?.error ?? "unreadable"}`);
    }
    // Timeline times are video times: every marker must fall inside the encoded recording.
    if (duration === undefined) errors.push(`${label}/video.webm duration could not be read`);
    else if (Array.isArray(timeline) && timeline.some((entry) => entry.tStartMs < 0 || entry.tEndMs > duration + 100)) {
      errors.push(`${label}/timeline.json has markers outside the ${duration} ms video`);
    }
    return { checkpoints: workflow.checkpoints.length, errors };
  }));

  const errors = results.flatMap((result) => result.errors);
  const checkpoints = results.reduce((sum, result) => sum + result.checkpoints, 0);
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`Verified ${checkpoints} checkpoints across ${runs.length} workflow recordings in output/qa/${id}.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
