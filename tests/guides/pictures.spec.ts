import { expect, test, type Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Guide } from "convex/shared/guides/types";
import { allGuides, ask, guides, openGuide, SIZE } from "./frame";

// One picture per step for cards, print and the wall: the real screen, just before the press, with the control framed.
// `bun run guides:pictures` takes them again and keeps every file that still looks the same; CI only tells which ones do not.
const DIR = "src/guides/pictures", INDEX = join(DIR, "index.json"), mode = process.env.GUIDE_PICTURES;
/**
 * Part of the picture that may differ before it counts as changed. On the Mac that took it, next to nothing: a new price
 * is a few hundred pixels. CI draws every letter a little differently, so there both are shrunk until only the shapes
 * are left (`SHRINK`), and a small change of words goes unseen.
 */
const SAME = mode === "check" ? 0.02 : 0.0001, SHRINK = mode === "check" ? 8 : 1;
type Shot = { file: string; w: number; h: number; at: number; step: string };
type Taken = { made: string; shots: Shot[] };

test.use({ deviceScaleFactor: 2, colorScheme: "light" });
test.skip(!mode, "Runs with GUIDE_PICTURES=write or check");

test("step pictures", async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const old = JSON.parse(readFileSync(INDEX, "utf8")) as Record<string, Taken>, now: Record<string, Taken> = {}, changed: string[] = [], off: string[] = [];
  const context = await browser.newContext({ deviceScaleFactor: 2, colorScheme: "light", baseURL }), desk = await context.newPage();
  await desk.goto("/");
  // New pictures are written for every guide at once; a check looks at the ones played.
  const taking = mode === "write" ? allGuides : guides, queue = [...taking];
  await Promise.all([1, 2].map(async () => {
    const page = await context.newPage();
    for (let guide = queue.shift(); guide; guide = queue.shift()) {
      const taken = await take(page, desk, guide), before = old[guide.id], shots: Shot[] = [];
      let made = before?.made ?? "";
      for (const { shot, picture } of taken) {
        const was = before?.shots.find(({ step }) => step === shot.step), file = join(DIR, shot.file), kept = was && join(DIR, was.file);
        const part = was && kept && was.w === shot.w && was.h === shot.h && existsSync(kept) ? await differs(desk, readFileSync(kept), picture) : 1;
        off.push(`${guide.id}-${shot.step} ${(part * 100).toFixed(3)}%`);
        if (was && part <= SAME) { shots.push({ ...shot, file: was.file }); continue; }
        changed.push(`${guide.id}, step "${shot.step}"`);
        made = new Date().toISOString().slice(0, 10);
        if (mode === "write") writeFileSync(file, picture);
        shots.push(shot);
      }
      now[guide.id] = { made, shots };
    }
    await page.close();
  }));
  await context.close();
  console.log(`Different: ${off.join(", ")}`);
  if (mode === "check") {
    // A warning, not a failure: the guides themselves follow the screen by themselves, only what is printed gets old.
    if (changed.length) console.log(`::warning title=Guide pictures are out of date::Run "bun run guides:pictures". ${changed.join("; ")}`);
    return;
  }
  const kept = new Set(Object.values(now).flatMap(({ shots }) => shots.map(({ file }) => file)));
  for (const file of readdirSync(DIR)) if (file.endsWith(".webp") && !kept.has(file)) rmSync(join(DIR, file));
  writeFileSync(INDEX, `${JSON.stringify(Object.fromEntries(taking.map(({ id }) => [id, now[id]])), null, 1)}\n`);
  console.log(changed.length ? `New pictures: ${changed.join("; ")}` : "No picture changed");
  expect(Object.keys(now)).toHaveLength(taking.length);
});

async function take(page: Page, desk: Page, guide: Guide) {
  const screen = guide.screens[0], { width, height } = SIZE[screen], taken: { shot: Shot; picture: Buffer }[] = [];
  await openGuide(page, guide, screen);
  for (const [index, step] of guide.steps.entries()) {
    const { box } = await ask(page, { type: "pose", run: 1, path: "steps", index, fresh: true }, "done");
    if (!box) throw new Error(`${guide.id}: step ${step.id} framed nothing`);
    await page.waitForTimeout(900);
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
const differs = (desk: Page, one: Buffer, other: Buffer) => desk.evaluate(async ({ sources, shrink }) => {
  const [a, b] = await Promise.all(sources.map(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width / shrink);
    canvas.height = Math.round(image.height / shrink);
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  }));
  if (!a || !b || a.length !== b.length) return 1;
  let off = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!) > 90) off++;
  return off / (a.length / 4);
}, { sources: [one, other].map((file) => `data:image/webp;base64,${file.toString("base64")}`), shrink: SHRINK });
