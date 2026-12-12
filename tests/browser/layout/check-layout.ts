import { expect, type Locator, type Page, type TestInfo } from "@playwright/test";
import { settle } from "../../qa/settle";
import { audit, type AuditInput, type Finding } from "./audit";
import { EXPECTED_FAILURES, type ExpectedFailure } from "./expected-failures";
import { LONG_VALUES } from "./long-data";

/** The suite's widths: phones and a tablet with touch, a desktop with a mouse. */
export const VIEWPORTS = [
  { name: "phone-360", viewport: { width: 360, height: 780 }, hasTouch: true },
  { name: "phone-390", viewport: { width: 390, height: 844 }, hasTouch: true },
  { name: "tablet-768", viewport: { width: 768, height: 1024 }, hasTouch: true },
  { name: "desktop-1280", viewport: { width: 1280, height: 800 }, hasTouch: false },
] as const;
export type ViewportName = (typeof VIEWPORTS)[number]["name"];
type Viewport = (typeof VIEWPORTS)[number];

type Failure = { state: string; check: string; locator: string; detail?: Record<string, unknown> };
type Checkpoint = { state: string; blocking: Finding[]; report: Finding[] };
type CheckOptions = Partial<AuditInput>;

const keyOf = (failure: { state: string; check: string; locator: string }) => `${failure.state} · ${failure.check} · ${failure.locator}`;

/**
 * One case at one viewport. Call `check` inside each state worth seeing (list full, sheet open,
 * menu open) and `expectExact` for a known case's own assertion. `finish` compares everything that
 * failed with expected-failures.ts: an unlisted failure fails the test, and so does a listed one
 * that no longer happens.
 */
export class LayoutRun {
  private failures: Failure[] = [];
  private checkpoints: Checkpoint[] = [];
  private exact: Array<{ state: string; check: string; locator: string; ok: boolean; detail?: Record<string, unknown> }> = [];
  constructor(private page: Page, private name: string, private vp: Viewport, private info: TestInfo) {}

  get coarse() { return this.vp.hasTouch; }

  /** The project must really be this width and pointer, or a misconfiguration could pass silently. */
  async assertEnvironment() {
    const actual = await this.page.evaluate(() => ({ width: innerWidth, coarse: matchMedia("(pointer: coarse)").matches }));
    expect(actual, "viewport width and pointer type").toEqual({ width: this.vp.viewport.width, coarse: this.vp.hasTouch });
  }

  /** The geometry check, in the current state. Blocking findings are recorded as failures. */
  async check(state: string, options: CheckOptions = {}) {
    await settle(this.page);
    const result = await this.page.evaluate(audit, { panes: options.panes ?? [], allow: options.allow ?? [] });
    this.checkpoints.push({ state, ...result });
    for (const finding of result.blocking) this.failures.push({ state, check: finding.check, locator: finding.locator, detail: { by: finding.by, rect: finding.rect } });
  }

  /** A known case's own assertion, recorded like a blocking finding when it fails. */
  expectExact(state: string, check: string, locator: string, ok: boolean, detail?: Record<string, unknown>) {
    this.exact.push({ state, check, locator, ok, detail });
    if (!ok) this.failures.push({ state, check, locator, detail });
  }

  async finish() {
    const body = JSON.stringify({ case: this.name, viewport: this.vp.name, checkpoints: this.checkpoints, exact: this.exact, failures: this.failures }, null, 1);
    // Reports carry locators, roles and rects. Long fixture text must never reach them.
    const leaked = LONG_VALUES.filter((value) => body.includes(value));
    expect(leaked, "layout report contains fixture text").toEqual([]);
    await this.info.attach(`layout-${this.name}-${this.vp.name}.json`, { body, contentType: "application/json" });

    const expected = EXPECTED_FAILURES.filter((entry) => entry.case === this.name && entry.viewports.includes(this.vp.name));
    const listed = new Map<string, ExpectedFailure>(expected.map((entry) => [keyOf(entry), entry]));
    const seen = new Set(this.failures.map(keyOf));
    const unexpected = this.failures.filter((failure) => !listed.has(keyOf(failure)));
    const stale = expected.filter((entry) => !seen.has(keyOf(entry)));
    const lines = [
      ...unexpected.map((failure) => `new failure: { case: "${this.name}", viewports: ["${this.vp.name}"], state: "${failure.state}", check: "${failure.check}", locator: ${JSON.stringify(failure.locator)} } ${JSON.stringify(failure.detail ?? {})}`),
      ...stale.map((entry) => `stale: delete this entry (${entry.id}, ${this.vp.name}): ${keyOf(entry)}`),
    ];
    expect(lines, `layout failures for ${this.name} at ${this.vp.name} (see tests/browser/layout/expected-failures.ts)`).toEqual([]);
  }
}

/** How far (px, horizontally) any of `items`' boxes runs under `target` where they share rows. */
export async function boxOverlap(items: Locator, target: Locator) {
  const t = await target.boundingBox();
  if (!t) return null;
  const boxes = await items.evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }).filter((r) => r.w > 1 && r.h > 1));
  let by = 0;
  for (const r of boxes) {
    const ix = Math.min(r.x + r.w, t.x + t.width) - Math.max(r.x, t.x);
    const iy = Math.min(r.y + r.h, t.y + t.height) - Math.max(r.y, t.y);
    if (ix > 1 && iy > 1) by = Math.max(by, ix);
  }
  return { by: Math.round(by), boxes: boxes.length, target: { x: Math.round(t.x), y: Math.round(t.y), w: Math.round(t.width), h: Math.round(t.height) } };
}

/**
 * Whether the row's highlight (its hover background, or its focus outline or ring) covers every
 * control and the opened editor inside the row. Returns the missing parts' locator names.
 */
export async function surfaceCovers(row: Locator, trigger: Locator, mode: "hover" | "focus") {
  const page = row.page();
  // Start from rest: no pointer over the row and nothing focused.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const before = await row.evaluate((el) => Array.from(el.querySelectorAll("*")).concat(el).map((node) => {
    const cs = getComputedStyle(node);
    return `${cs.backgroundColor}|${cs.outlineStyle}|${cs.boxShadow}`;
  }));
  if (mode === "hover") await trigger.hover();
  else {
    // Keyboard focus, so :focus-visible styles apply.
    await trigger.focus();
    await page.keyboard.press("Shift");
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const result = await row.evaluate((el, styles) => {
    const nodes = Array.from(el.querySelectorAll("*")).concat(el);
    const lit = nodes.filter((node, i) => {
      const cs = getComputedStyle(node);
      return `${cs.backgroundColor}|${cs.outlineStyle}|${cs.boxShadow}` !== styles[i];
    });
    const surface = lit.map((node) => node.getBoundingClientRect()).reduce<{ l: number; t: number; r: number; b: number } | null>(
      (acc, r) => (acc ? { l: Math.min(acc.l, r.left), t: Math.min(acc.t, r.top), r: Math.max(acc.r, r.right), b: Math.max(acc.b, r.bottom) } : { l: r.left, t: r.top, r: r.right, b: r.bottom }),
      null,
    );
    const parts = Array.from(el.querySelectorAll('button,input,select,textarea,a[href],[role=group],[role=region],[role=button]')).filter((node) => {
      const r = node.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    });
    const outside = parts.filter((node) => {
      const r = node.getBoundingClientRect();
      return !surface || r.left < surface.l - 1 || r.right > surface.r + 1 || r.top < surface.t - 1 || r.bottom > surface.b + 1;
    });
    const name = (node: Element) => `${node.tagName.toLowerCase()}${node.getAttribute("role") ? `[role=${node.getAttribute("role")}]` : ""}`;
    const round = (n: number) => Math.round(n);
    return { lit: lit.length, surface: surface && { x: round(surface.l), y: round(surface.t), w: round(surface.r - surface.l), h: round(surface.b - surface.t) }, outside: [...new Set(outside.map(name))] };
  }, before);
  await page.mouse.move(0, 0);
  await trigger.evaluate((el) => (el as HTMLElement).blur());
  return result;
}
