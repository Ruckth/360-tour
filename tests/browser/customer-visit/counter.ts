import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";

/** Written at the top of flows.json. Changing it means recording every flow again. */
const COUNTING_RULE = [
  "Every flow starts signed in on the person's landing page (owner and manager: Today; cashier: Checkout), already loaded.",
  "tap: one click or touch on a control. Opening a menu or a choice list is one tap, choosing from it another. Tapping a text box to type in it is a tap. A keyboard shortcut is never used.",
  "typed: the characters typed into boxes, spaces included. Names are searched by first name. Nothing is pasted or filled in by the recorder.",
  "scroll: one swipe or wheel movement of at most 80% of the visible height of the area that scrolls, needed before the next tap or before the asked-for information is on screen.",
  "pageChange: the address path changes. A side panel, dialog or menu is not a page change.",
  "Waiting for the app to load is not counted. What happens outside the app (the phone's dialler, mail or share sheet) is not counted.",
].join("\n");

export type Size = "phone" | "desktop";
export const VIEWPORTS = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;
export type Counts = { taps: number; typed: number; scrolls: number; pageChanges: number };

/** Where recordings go: CV_RECORD_DIR, else the ignored test-results folder. */
export const OUT = path.resolve(process.env.CV_RECORD_DIR ?? "test-results/customer-visit-before");

const appPath = (page: Page) => new URL(new URL(page.url()).searchParams.get("path") ?? "/", "http://fixture").pathname;

export class Counter {
  readonly counts: Counts = { taps: 0, typed: 0, scrolls: 0, pageChanges: 0 };
  readonly steps: string[] = [];
  private at: string;
  private stills = 0;
  constructor(readonly page: Page, readonly size: Size, private readonly stem: string | null) {
    this.at = appPath(page);
  }

  async still(label: string) {
    if (!this.stem) return;
    mkdirSync(path.join(OUT, "stills"), { recursive: true });
    const name = `${this.stem}-${this.size}-${String(++this.stills).padStart(2, "0")}-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}.png`;
    await this.page.screenshot({ path: path.join(OUT, "stills", name) });
  }

  private followPage() {
    const next = appPath(this.page);
    if (next !== this.at) this.counts.pageChanges += 1;
    this.at = next;
  }

  /** Brings the target on screen, counting the swipes a person would need. */
  async see(target: Locator, label?: string) {
    await target.waitFor({ state: "visible", timeout: 10_000 });
    const swipes = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + Math.min(box.height / 2, 200));
      if (hit && (element === hit || element.contains(hit))) return 0;
      let scroller = element.parentElement;
      while (scroller && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) scroller = scroller.parentElement;
      const area = scroller?.getBoundingClientRect();
      const top = Math.max(0, area?.top ?? 0);
      const bottom = Math.min(innerHeight, area?.bottom ?? innerHeight);
      const distance = box.top + box.height / 2 > (top + bottom) / 2 ? box.bottom - bottom : top - box.top;
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      return Math.max(1, Math.ceil(distance / (0.8 * (bottom - top))));
    });
    if (swipes) {
      this.counts.scrolls += swipes;
      this.steps.push(`scroll ×${swipes}`);
      await this.page.waitForTimeout(700);
    }
    if (label) this.steps.push(`read: ${label}`);
  }

  async tap(target: Locator, label: string) {
    await this.see(target);
    if (this.size === "phone") await target.tap();
    else await target.click();
    this.counts.taps += 1;
    this.steps.push(`tap: ${label}`);
    await this.page.waitForTimeout(900);
    this.followPage();
    await this.still(label);
  }

  async type(target: Locator, text: string, label: string) {
    await this.tap(target, label);
    await target.pressSequentially(text, { delay: 70 });
    this.counts.typed += text.length;
    this.steps.push(`type: ${text}`);
    await this.page.waitForTimeout(900);
    this.followPage();
  }
}

/** A dot where each tap lands, so the video can be followed. It never takes the pointer. */
export const TAP_DOT = `addEventListener("pointerdown", (event) => {
  const dot = document.createElement("div");
  dot.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;width:36px;height:36px;margin:-18px;border-radius:50%;background:rgba(220,38,38,.45);border:2px solid #dc2626;left:" + event.clientX + "px;top:" + event.clientY + "px";
  document.documentElement.append(dot);
  setTimeout(() => dot.remove(), 700);
}, true);`;

export type Outcome = { can: "yes" | "partly" | "no"; how: string };
export type FlowRecord = {
  flow: number; key: string; title: string; goal: string;
  canDoToday: Outcome["can"]; limits: string;
  phone?: Counts & { steps: string[]; video: string };
  desktop?: Counts & { steps: string[]; video: string };
  who: { owner?: Outcome; manager?: Outcome; cashier?: Outcome };
};

/** Adds one measurement to flows.json, keeping the others (the recording runs one test at a time). */
export function save(base: Pick<FlowRecord, "flow" | "key" | "title" | "goal" | "canDoToday" | "limits">, patch: Partial<Pick<FlowRecord, "phone" | "desktop">> & { who?: FlowRecord["who"] }) {
  mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, "flows.json");
  let flows: FlowRecord[] = [];
  try {
    flows = (JSON.parse(readFileSync(file, "utf8")) as { flows: FlowRecord[] }).flows;
  } catch {
    // The first measurement of a new recording.
  }
  const old = flows.find((row) => row.key === base.key);
  const row: FlowRecord = { ...old, ...base, ...patch, who: { ...old?.who, ...patch.who } };
  const next = [...flows.filter((other) => other.key !== base.key), row].sort((a, b) => a.flow - b.flow);
  writeFileSync(file, `${JSON.stringify({ countingRule: COUNTING_RULE, recorded: "today's app, before the new customer page", fixedClock: "2026-12-23T09:30+07:00", flows: next }, null, 2)}\n`);
}
