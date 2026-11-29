import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { test as base, type BrowserContext, type Page, type Request, type TestInfo } from "@playwright/test";
import { createPrivateOutput } from "../../scripts/local-integration-config.mjs";
import { settle } from "../../scripts/ui-loop/session";
import { captureDirectory, captureRun, checkpointStem, qaRunDirectory } from "./personas";
import { observeConvex } from "./convex-wire";

export type TimelineEntry = { name: string; tStartMs: number; tEndMs: number; url: string };
type Capture = { page: Page; step: (name: string, action: () => Promise<void>) => Promise<void> };

function redact(message: string) {
  let text = "";
  const output = createPrivateOutput((line) => { text += line; });
  output.write(message);
  output.end();
  return text;
}

function networkUrl(value: string) {
  const url = new URL(value);
  return url.protocol === "http:" || url.protocol === "https:" ? redact(url.origin + url.pathname) : url.protocol;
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
  const video = page.video();
  if (!video) throw new Error("Persona capture requires video recording");
  const clock = () => Math.round(performance.now() - started);
  const convex = observeConvex(page, NEXT_PUBLIC_CONVEX_URL, clock);
  const consoleEvents: Array<{ tMs: number; type: string; text: string }> = [];
  page.on("console", (msg) => consoleEvents.push({ tMs: clock(), type: msg.type(), text: redact(msg.text()) }));
  page.on("pageerror", (error) => consoleEvents.push({ tMs: clock(), type: "pageerror", text: redact(error.message) }));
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

  const timeline: TimelineEntry[] = [];
  const scans: Array<{ name: string; result: Awaited<ReturnType<AxeBuilder["analyze"]>> }> = [];
  async function checkpoint(name: string) {
    const tStartMs = clock();
    const stem = checkpointStem(name, timeline.length);
    const errors: unknown[] = [];
    const collect = (operation: () => Promise<unknown>) => operation().catch((error: unknown) => { errors.push(error); });
    await context.tracing.group(name);
    try {
      await collect(() => settle(page));
      await collect(async () => write(`aria/${stem}.yml`, await page.ariaSnapshot({ timeout: 10_000 })));
      await collect(() => page.screenshot({ path: path.join(dir, "shots", `${stem}.png`), fullPage: true, timeout: 10_000 }));
      await collect(async () => { scans.push({ name, result: await new AxeBuilder({ page }).analyze() }); });
      if (errors.length) throw errors[0];
    } finally {
      timeline.push({ name, tStartMs, tEndMs: clock(), url: redact(page.url()) });
      await context.tracing.groupEnd();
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

  return {
    capture: { page, step },
    save: () => Promise.all([
      writeJson("console.json", consoleEvents), writeJson("network.json", network),
      writeJson("convex.json", convex), writeJson("timeline.json", timeline), writeJson("axe.json", scans),
      // Axe opens temporary pages in this context. Keep the video from the workflow page itself.
      page.close().then(() => video.saveAs(path.join(dir, "video.webm"))),
    ]),
  };
}

export const test = base.extend<{ capture: () => Promise<Capture> }>({
  capture: async ({ context }, provide, testInfo) => {
    // Seed fixtures may open another tab. Create the recorded page when that work is finished.
    let recording: ReturnType<typeof startRecording> | undefined;
    try {
      await provide(async () => (await (recording ??= startRecording(context, testInfo))).capture);
    } finally {
      if (recording) await (await recording).save();
    }
  },
});

export { expect } from "@playwright/test";
