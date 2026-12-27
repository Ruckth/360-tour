import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Guide } from "convex/shared/guides/types";
import { allGuides, ask, openGuide, SIZE } from "./frame";

// One picture per step for cards, print and the wall: the real screen, just before the press, with the control framed.
// `bun run guides:pictures` takes them again and keeps every file that still looks the same. Not for CI: its letters are
// drawn differently, by more than a changed price makes.
const DIR = "src/guides/pictures", INDEX = join(DIR, "index.json");
/** Part of the pixels that may differ before a picture counts as changed: a new price is a few hundred of them. */
const SAME = 0.0001;
type Shot = { file: string; w: number; h: number; at: number; step: string };
type Taken = { made: string; shots: Shot[] };

test.use({ deviceScaleFactor: 2, colorScheme: "light" });
test.skip(!process.env.GUIDE_PICTURES, "Runs with bun run guides:pictures");

test("step pictures", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const old = JSON.parse(readFileSync(INDEX, "utf8")) as Record<string, Taken>, now: Record<string, Taken> = {}, changed: string[] = [];
  const context = await browser.newContext({ deviceScaleFactor: 2, colorScheme: "light", baseURL }), desk = await context.newPage();
  await desk.goto("/");
  const queue = [...allGuides];
  await Promise.all([1, 2].map(async () => {
    const page = await context.newPage();
    for (let guide = queue.shift(); guide; guide = queue.shift()) {
      const taken = await take(page, desk, guide), before = old[guide.id], shots: Shot[] = [];
      let made = before?.made ?? "";
      for (const { shot, picture } of taken) {
        const was = before?.shots.find(({ step }) => step === shot.step), file = join(DIR, shot.file), kept = was && join(DIR, was.file);
        const same = was && kept && was.w === shot.w && was.h === shot.h && existsSync(kept) && await differs(desk, readFileSync(kept), picture) <= SAME;
        if (same) { shots.push({ ...shot, file: was.file }); continue; }
        changed.push(`${guide.id}, step "${shot.step}"`);
        made = new Date().toISOString().slice(0, 10);
        writeFileSync(file, picture);
        shots.push(shot);
      }
      now[guide.id] = { made, shots };
    }
    await page.close();
  }));
  await context.close();
  const kept = new Set(Object.values(now).flatMap(({ shots }) => shots.map(({ file }) => file)));
  for (const file of readdirSync(DIR)) if (file.endsWith(".webp") && !kept.has(file)) rmSync(join(DIR, file));
  writeFileSync(INDEX, `${JSON.stringify(Object.fromEntries(allGuides.map(({ id }) => [id, now[id]])), null, 1)}\n`);
  console.log(changed.length ? `New pictures: ${changed.join("; ")}` : "No picture changed");
  expect(Object.keys(now)).toHaveLength(allGuides.length);
});

async function take(page: Page, desk: Page, guide: Guide) {
  const screen = guide.screens[0], { width, height } = SIZE[screen], taken: { shot: Shot; picture: Buffer }[] = [];
  const frame = await openGuide(page, guide, screen);
  for (const [index, step] of guide.steps.entries()) {
    const { box } = await ask(page, { type: "pose", run: 1, path: "steps", index, fresh: true }, "done");
    if (!box) throw new Error(`${guide.id}: step ${step.id} framed nothing`);
    await page.waitForTimeout(900);
    // On a busy machine the frame around the control fades in late.
    await expect(frame.locator(".g-ring")).toHaveCSS("opacity", "1");
    const clip = screen === "phone" ? { x: 0, y: 0, width, height } : around(box, width, height), wide = screen === "phone" ? 640 : 1100;
    const png = await page.screenshot({ clip });
    taken.push({
      picture: await webp(desk, png, wide),
      shot: { file: `${guide.id}-${step.id}.webp`, w: wide, h: Math.round((wide * clip.height) / clip.width), at: Number(((box.y + box.h / 2 - clip.y) / clip.height).toFixed(3)), step: step.id },
    });
  }
  return taken;
}

/** The part of a computer screen worth showing on paper: the row or panel the control belongs to. */
function around(box: { x: number; y: number; w: number; h: number; around: { x: number; w: number; h: number } }, width: number, height: number) {
  const part = box.around, row = part.w > width * 0.85 && part.h < 120, w = row ? Math.min(width, Math.max(780, Math.round(box.x + box.w + 64 - part.x))) : 780, h = Math.min(height, Math.round((w * 2) / 3));
  // From the left edge of that part, and only as far right as the control needs.
  const left = Math.max(part.w <= w ? part.x + part.w / 2 - w / 2 : part.x - 24, box.x + box.w + 40 - w), within = (at: number, most: number) => Math.round(Math.max(0, Math.min(most, at)));
  return { x: within(left, width - w), y: within(box.y + box.h / 2 - h / 2, height - h), width: w, height: h };
}

const webp = async (desk: Page, png: Buffer, wide: number) => Buffer.from(await desk.evaluate(async ({ source, wide }) => {
  const image = new Image();
  image.src = source;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = wide;
  canvas.height = Math.round((wide * image.height) / image.width);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/webp", 0.8).split(",")[1]!;
}, { source: `data:image/png;base64,${png.toString("base64")}`, wide }), "base64");

/** The part of the pixels that clearly differ, from 0 to 1. */
const differs = (desk: Page, one: Buffer, other: Buffer) => desk.evaluate(async (sources) => {
  const [a, b] = await Promise.all(sources.map(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, image.width, image.height).data;
  }));
  if (!a || !b || a.length !== b.length) return 1;
  let off = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > 90) off++;
  return off / (a.length / 4);
}, [one, other].map((file) => `data:image/webp;base64,${file.toString("base64")}`));
