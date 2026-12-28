import { execFileSync } from "node:child_process";
import type { FrameLocator, Page } from "@playwright/test";
import { GUIDES } from "convex/shared/guides";
import type { Guide, GuideLanguage, GuidePath, GuideScreen } from "convex/shared/guides/types";
import type { AbstractIntlMessages } from "use-intl/core";
import en from "../../messages/commerce/en.json" with { type: "json" };
import th from "../../messages/commerce/th.json" with { type: "json" };
import type { Box, CheckLine, FromStage, ToStage } from "../../src/guides/engine/protocol";
import { plain, wordsFrom } from "../../src/guides/words";
import { guidesToPlay } from "./changed";

export const SIZE: Record<GuideScreen, { width: number; height: number }> = { phone: { width: 390, height: 680 }, computer: { width: 1280, height: 760 } };
export const allGuides: Guide[] = Object.values(GUIDES);
/** With GUIDES_BASE (a pull request's base commit) only what the change can break (./changed); else every guide. */
export const guides = process.env.GUIDES_BASE
  ? guidesToPlay(execFileSync("git", ["diff", "--name-only", "--no-renames", `${process.env.GUIDES_BASE}...HEAD`], { encoding: "utf8" }).split("\n").filter(Boolean), allGuides)
  : allGuides;
export const pathsOf = (guide: Guide): GuidePath[] => ["way", "steps", ...(guide.whatIf ? ["whatIf" as const] : [])];
const words = { en: wordsFrom("en", en as unknown as AbstractIntlMessages), th: wordsFrom("th", th as unknown as AbstractIntlMessages) };

type Asked = { lines: CheckLine[]; box: (Box & { around: Box }) | null; ms: number };
declare global { interface Window { askGuide: (message: ToStage | null, until: FromStage["type"]) => Promise<Asked> } }

const missing: string[] = [];
/** A text the build left out, or a key that is gone, would show its name to the reader. */
export const watchTexts = (page: Page) => page.on("console", (message) => { if (/MISSING_MESSAGE|INVALID_KEY/.test(message.text())) missing.push(message.text()); });
/** Texts the frame asked for and did not have, since the last look. */
export const missingTexts = () => missing.splice(0);

/**
 * Safari's engine on Linux has no graphics chip to use: with blur, shadows and round corners it draws one frame a second,
 * and a guide's clock, which counts drawn frames, plays a step of 5 s in over a minute. The tests ask what a guide does,
 * not how it looks, so there it goes without. Call it before the page opens; it holds for the frames inside too.
 */
export async function drawPlainly(page: Page) {
  if (process.platform !== "linux" || page.context().browser()?.browserType().name() !== "webkit") return;
  await page.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*,*::before,*::after{-webkit-backdrop-filter:none!important;backdrop-filter:none!important;box-shadow:none!important;border-radius:0!important}";
    document.head.append(style);
  }));
}

/** The locked frame, alone on a page, with one guide loaded. */
export async function openGuide(page: Page, guide: Guide, screen: GuideScreen, language: GuideLanguage = "en", size = SIZE[screen]) {
  watchTexts(page);
  await drawPlainly(page);
  await page.setViewportSize(size);
  await page.goto("/");
  await page.evaluate(async ({ width, height }) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    Object.assign(frame, { width: String(width), height: String(height), src: "/guide-stage/index.html" });
    frame.style.cssText = "display:block;border:0";
    window.askGuide = (message, until) => new Promise((resolve, reject) => {
      const lines: CheckLine[] = [];
      let box: Asked["box"] = null;
      const end = (finish: () => void) => { removeEventListener("message", hear); finish(); };
      const hear = ({ source, data }: MessageEvent<FromStage>) => {
        if (source !== frame.contentWindow || !data?.guideStage) return;
        if (data.type === "line") lines.push(data.line);
        if (data.type === "aim") box = { ...data.box, around: data.around };
        if (data.type === "broken") end(() => reject(new Error(data.problem)));
        if (data.type === until) end(() => resolve({ lines, box, ms: "ms" in data ? data.ms : 0 }));
      };
      addEventListener("message", hear);
      if (message) frame.contentWindow!.postMessage(message, "*");
    });
    const booted = window.askGuide(null, "boot");
    document.body.append(frame);
    await booted;
  }, size);
  await ask(page, { type: "load", run: 1, guide, words: language, dark: false, screen }, "ready");
  return page.frameLocator("iframe");
}
export const ask = (page: Page, message: ToStage, until: FromStage["type"]) =>
  page.evaluate(({ message, until }) => window.askGuide(message, until), { message, until });

/** Does one step with a real mouse and keyboard, finding everything by its name as a screen reader would. */
export async function doByHand(frame: FrameLocator, step: Guide["steps"][number], language: GuideLanguage = "en") {
  const say = words[language];
  const named = ({ role, name, starts }: { role: string; name: Parameters<typeof say>[0]; starts?: true }) => {
    const text = say(name, starts);
    return { role: role as "button", options: starts ? { name: new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) } : { name: text, exact: true }, text, starts };
  };
  const find = (target: Guide["steps"][number]["expect"]["on"]) => {
    const part = target.within ? named(target.within) : null;
    // As the player does: a question the app asks ("Publish SUMMER15?") is an alertdialog, and a dialog to a guide.
    const around = part && (part.role === ("dialog" as string) ? frame.getByRole("dialog", part.options).or(frame.getByRole("alertdialog", part.options)) : frame.getByRole(part.role, part.options));
    const root = around ?? frame.locator("body");
    const { role, options, text, starts } = named(target);
    return target.role === "text" ? root.getByText(starts ? new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`) : text, { exact: true }).locator("visible=true").first() : root.getByRole(role, options);
  };
  for (const move of step.moves) {
    const control = find(move.on);
    // The app ignores a press in the first 0.7 s of a new sheet, counted from its second frame (use-opening-guard).
    const early = await control.evaluate(async (element) => {
      const sheet = element.closest<HTMLElement>("[role=dialog]");
      if (!sheet) return 0;
      if (!sheet.dataset.used) for (let frame = 0; frame < 3; frame++) await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      return Math.max(0, 800 - (now - Number(sheet.dataset.used ??= String(now))));
    });
    if (move.act === "tap") {
      if (early) await new Promise((resolve) => setTimeout(resolve, early));
      // A choice drawn as a chip hides its own little circle: people press the words around it.
      const chip = control.locator("xpath=self::input[@type='radio' or @type='checkbox']/ancestor::label[1]");
      await (await chip.count() ? chip : control).click();
    } else if (move.act === "type") await control.fill(move.text);
    else await control.waitFor();
  }
}
/** A step's sentence in English, as somebody reads it. */
export const plainStep = (step: Guide["steps"][number]) => plain(step.do.en, step, words.en);
