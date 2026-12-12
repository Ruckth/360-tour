import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, type BrowserContext, type Page, type Request, type TestInfo } from "@playwright/test";
import { redactPrivate } from "../../scripts/local-integration-config.mjs";
import { SYNC_COLOR, syncFrameMs, videoDurationMs } from "../../scripts/qa/video";
import { settle } from "./settle";
import { captureDirectory, captureRun, checkpointStem, errorKind, qaRunDirectory } from "./personas";
import { observeConvex } from "./convex-wire";

export type TimelineEntry = { name: string; tStartMs: number; tEndMs: number; url: string };
type SetupRecord = { tStartMs: number; tEndMs: number; ok: boolean; error?: string };
type Capture = {
  page: Page;
  /** Run seed work while recording, so a failed seed still leaves video and logs. */
  setup: <T>(action: () => Promise<T>) => Promise<T>;
  step: (name: string, action: () => Promise<void>) => Promise<void>;
};

const redact = (message: string) => redactPrivate(message);

/**
 * Free text that leaves the private directory: known credential shapes redacted, query strings
 * and fragments dropped from URLs, bearer values removed, and length capped.
 */
function publishText(message: string) {
  return redact(message)
    // Any URL or path, absolute or relative: keep the path, drop the query string and fragment.
    .replace(/([^\s?#"'<>]*)[?#][^\s"'<>]*/g, "$1")
    .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 [redacted]")
    // name=value pairs whose name looks secret (cookies, tickets, tokens, keys).
    .replace(/\b([\w-]*(?:session|token|ticket|cookie|secret|key|auth|jwt|code)[\w-]*)=[^\s;,&"']+/gi, "$1=[redacted]")
    .slice(0, 300);
}


function networkUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") return url.protocol;
  // Clerk avatar paths are base64 JSON carrying the instance and user ids.
  return redact(url.origin + url.pathname.replace(/\/eyJ[\w-]+/g, "/[redacted]"));
}

async function startRecording(context: BrowserContext, testInfo: TestInfo) {
  const { QA_RUN_ID, NEXT_PUBLIC_CONVEX_URL } = process.env;
  if (!QA_RUN_ID || !NEXT_PUBLIC_CONVEX_URL) throw new Error("Run persona QA through bun run qa:personas");
  const run = captureRun(testInfo.project.name, testInfo.tags, testInfo.repeatEachIndex + 1);
  const dir = captureDirectory(qaRunDirectory(QA_RUN_ID), run);
  await Promise.all(["aria", "shots"].map((child) => mkdir(path.join(dir, child), { recursive: true, mode: 0o700 })));
  const write = (file: string, contents: string) => writeFile(path.join(dir, file), contents, { mode: 0o600 });
  const writeJson = (file: string, value: unknown) => write(file, JSON.stringify(value, null, 2));
  const page = await context.newPage();
  const started = performance.now();
  const pageVideo = page.video();
  if (!pageVideo) throw new Error("Persona capture requires video recording");
  const video = pageVideo;
  const clock = () => Math.round(performance.now() - started);
  const convex = observeConvex(page, NEXT_PUBLIC_CONVEX_URL, clock);
  const consoleEvents: Array<{ tMs: number; type: string; text: string }> = [];
  page.on("console", (msg) => consoleEvents.push({ tMs: clock(), type: msg.type(), text: publishText(msg.text()) }));
  page.on("pageerror", (error) => consoleEvents.push({ tMs: clock(), type: "pageerror", text: publishText(error.message) }));
  const network: Array<{ tMs: number; id: number; method: string; url: string; status?: number; failure?: string }> = [];
  const requests = new Map<Request, number>();
  page.on("request", (request) => {
    const id = network.length + 1;
    requests.set(request, id);
    network.push({ tMs: clock(), id, method: request.method(), url: networkUrl(request.url()) });
  });
  page.on("response", (response) => {
    const request = response.request();
    const id = requests.get(request);
    if (id !== undefined) network[id - 1].status = response.status();
    requests.delete(request);
  });
  page.on("requestfailed", (request) => {
    const id = requests.get(request);
    if (id !== undefined) network[id - 1].failure = request.failure()?.errorText;
    requests.delete(request);
  });

  // Sync marker. The video only gets frames when the screen changes, so a corner tick animates
  // every frame; after a 600 ms pre-roll (screencast running) the page turns SYNC_COLOR at a known
  // clock time. That colour's first frame in the video converts clock time to video time.
  await page.setContent('<body style="margin:0;height:100vh;background:#fff"><i id="tick" style="position:fixed;inset:0 auto auto 0;width:8px;height:8px;background:#000"></i></body>');
  await page.evaluate(() => {
    const tick = document.getElementById("tick")!;
    const loop = () => { tick.style.opacity = tick.style.opacity === "0" ? "1" : "0"; requestAnimationFrame(loop); };
    loop();
  });
  await new Promise((resolve) => setTimeout(resolve, 600));
  const beforeSync = clock();
  await page.evaluate((color) => new Promise((resolve) => {
    document.body.style.background = color;
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  }), SYNC_COLOR);
  const syncClockMs = Math.round((beforeSync + clock()) / 2);

  let setupRecord: SetupRecord | undefined;
  const setup: Capture["setup"] = async (action) => {
    const tStartMs = clock();
    try {
      const value = await action();
      setupRecord = { tStartMs, tEndMs: clock(), ok: true };
      return value;
    } catch (error) {
      setupRecord = { tStartMs, tEndMs: clock(), ok: false, error: errorKind(error instanceof Error ? error.message : String(error)) };
      throw error;
    }
  };

  const timeline: TimelineEntry[] = [];
  // Only rule ids, impact and selectors are published: axe's node HTML can carry staff emails.
  type Finding = { id: string; impact?: string | null; help: string; targets: string[] };
  const scans: Array<{ name: string; violations: Finding[]; incomplete: Finding[] }> = [];
  const findings = (results: Awaited<ReturnType<AxeBuilder["analyze"]>>["violations"]) =>
    results.map(({ id, impact, help, nodes }) => ({ id, impact, help, targets: nodes.map(({ target }) => publishText(target.join(" "))) }));
  async function checkpoint(name: string) {
    const tStartMs = clock();
    const stem = checkpointStem(name, timeline.length);
    const errors: unknown[] = [];
    const collect = (operation: () => Promise<unknown>) => operation().catch((error: unknown) => { errors.push(error); });
    try {
      await collect(() => settle(page));
      // Capture the full-page screenshot before axe runs: fullPage screenshots temporarily adjust
      // viewport scrolling, which can skew axe's color-contrast element sampling if run concurrently.
      await collect(() => page.screenshot({ path: path.join(dir, "shots", `${stem}.png`), fullPage: true, timeout: 10_000 }));
      await Promise.all([
        collect(async () => write(`aria/${stem}.yml`, redact(await page.ariaSnapshot({ timeout: 10_000 })))),
        collect(async () => {
          // Run axe in-page without opening throwaway video-recorded pages.
          const result = await new AxeBuilder({ page })
            .setLegacyMode(true)
            .options({ resultTypes: ["violations", "incomplete"] })
            .analyze();
          scans.push({ name, violations: findings(result.violations), incomplete: findings(result.incomplete) });
        }),
      ]);
      if (errors.length) throw errors[0];
    } finally {
      timeline.push({ name, tStartMs, tEndMs: clock(), url: redact(new URL(page.url()).pathname) });
    }
  }
  const step: Capture["step"] = (name, action) => test.step(name, async () => {
    try {
      await action();
    } catch (error) {
      // Preserve the original workflow failure while collecting whatever evidence is still available.
      await checkpoint(name).catch(() => undefined);
      throw error;
    }
    await checkpoint(name);
  });

  async function save() {
    const videoFile = path.join(dir, "video.webm");
    const videoInfo: { durationMs?: number; syncVideoMs?: number; offsetMs: number; error?: string } = { offsetMs: 0 };
    try {
      await page.close();
      await video.saveAs(videoFile);
      // Shift every time so 0 ms = the first video frame (negative = before the video began).
      const [durationMs, syncVideoMs] = await Promise.all([videoDurationMs(videoFile), syncFrameMs(videoFile)]);
      videoInfo.durationMs = durationMs;
      videoInfo.syncVideoMs = syncVideoMs;
      videoInfo.offsetMs = syncClockMs - syncVideoMs;
      const { offsetMs } = videoInfo;
      // Fail here rather than later in check-artifacts if a marker falls outside the recording.
      if (timeline.some(({ tStartMs, tEndMs }) => tStartMs - offsetMs < 0 || tEndMs - offsetMs > durationMs + 100))
        throw new Error("Timeline markers fall outside the video");
    } catch (error) {
      videoInfo.error = publishText(error instanceof Error ? error.message : String(error));
    } finally {
      const shift = (t: number) => t - videoInfo.offsetMs;
      for (const event of [...consoleEvents, ...network, ...convex]) event.tMs = shift(event.tMs);
      for (const entry of timeline) Object.assign(entry, { tStartMs: shift(entry.tStartMs), tEndMs: shift(entry.tEndMs) });
      if (setupRecord) Object.assign(setupRecord, { tStartMs: shift(setupRecord.tStartMs), tEndMs: shift(setupRecord.tEndMs) });
      await Promise.all([
        writeJson("console.json", consoleEvents), writeJson("network.json", network),
        writeJson("convex.json", convex), writeJson("timeline.json", timeline), writeJson("axe.json", scans),
        writeJson("video.json", videoInfo), ...(setupRecord ? [writeJson("setup.json", setupRecord)] : []),
      ]);
    }
    // Diagnostics are on disk; now fail the test so the run can't pass with unusable recordings.
    if (videoInfo.error) throw new Error(`Recording unusable: ${videoInfo.error}`);
  }

  return { capture: { page, setup, step }, save };
}

export const test = base.extend<{ capture: () => Promise<Capture> }>({
  capture: async ({ context }, provide, testInfo) => {
    // Specs call capture() before seeding; seed work uses its own browser context, never this page.
    let recording: ReturnType<typeof startRecording> | undefined;
    try {
      await provide(async () => (await (recording ??= startRecording(context, testInfo))).capture);
    } finally {
      if (recording) await (await recording).save();
    }
  },
});

export { expect } from "@playwright/test";
