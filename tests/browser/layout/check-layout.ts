import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { settle } from "../../qa/settle";
import { audit, type AuditInput, type Finding } from "./audit";
import { CASES, VIEWPORTS, type CaseName, type Viewport, type ViewportName } from "./cases";
import { EXPECTED_FAILURES } from "./expected-failures";
import { LONG_VALUES } from "./long-data";

export { VIEWPORTS, test };

/**
 * Fixture data is synthetic. The suite's own layout reports and count lines carry no page text
 * (`finish` counts long fixture values in its report and fails on any, without printing them).
 * Playwright's own failure context (locator and action errors, error-context.md) may include
 * fixture text. `test.use(QUIET)` keeps screenshots and traces off.
 */
export const QUIET = { screenshot: "off", trace: "off" } as const;

type Key = { state: string; check: string; locator: string };
type Failure = Key & { detail?: Record<string, unknown> };
type Entry = Key & { id: string; case: string; viewports: readonly string[] };
type Checkpoint = { state: string; blocking: Finding[]; report: Finding[]; elements: number; modal: boolean };
type CheckOptions = Partial<AuditInput>;

const keyOf = (key: Key) => `${key.state} · ${key.check} · ${key.locator}`;

/** What `finish` reports for one case at one viewport: failures nobody listed, and listed entries that no longer fail. */
export function compareExpected(name: CaseName, vp: ViewportName, failures: readonly Failure[], entries: readonly Entry[] = EXPECTED_FAILURES) {
  const expected = entries.filter((entry) => entry.case === name && entry.viewports.includes(vp));
  const listed = new Set(expected.map(keyOf));
  const seen = new Set(failures.map(keyOf));
  return [
    ...failures.filter((failure) => !listed.has(keyOf(failure))).map((failure) =>
      `new failure: { case: "${name}", viewports: ["${vp}"], state: "${failure.state}", check: "${failure.check}", locator: ${JSON.stringify(failure.locator)} } ${JSON.stringify(failure.detail ?? {})}`),
    ...expected.filter((entry) => !seen.has(keyOf(entry))).map((entry) => `stale: delete this entry (${entry.id}, ${vp}): ${keyOf(entry)}`),
  ];
}

/** Problems in the case list and expected-failures.ts as a whole, the same on every shard. */
export function manifestProblems(entries: readonly Entry[] = EXPECTED_FAILURES, cases: Readonly<Record<string, readonly string[]>> = CASES) {
  const problems: string[] = [];
  for (const [name, viewports] of Object.entries(cases)) if (!viewports.length) problems.push(`case "${name}" runs at no viewport`);
  const keys = new Set<string>();
  for (const entry of entries) {
    const viewports = cases[entry.case];
    if (!viewports) { problems.push(`${entry.id}: no case "${entry.case}"`); continue; }
    if (!entry.viewports.length) problems.push(`${entry.id}: no viewports: ${keyOf(entry)}`);
    for (const vp of entry.viewports) {
      if (!viewports.includes(vp)) problems.push(`${entry.id}: case "${entry.case}" doesn't run at ${vp}`);
      const key = `${entry.case} ${vp} ${keyOf(entry)}`;
      if (keys.has(key)) problems.push(`${entry.id}: duplicate entry: ${key}`);
      keys.add(key);
    }
  }
  return problems;
}

/** Per check name, how many findings: the calibration line each test prints. */
const counts = (findings: readonly { check: string }[]) => {
  const byCheck = new Map<string, number>();
  for (const { check } of findings) byCheck.set(check, (byCheck.get(check) ?? 0) + 1);
  return [...byCheck].sort(([a], [b]) => a.localeCompare(b)).map(([check, n]) => `${check}=${n}`).join(" ") || "none";
};

/**
 * One case at one viewport. Call `check` inside each state worth seeing (list full, sheet open,
 * menu open) and `expectExact` once per observed thing (one option, one chip, one label). `finish`
 * compares everything that failed with expected-failures.ts: an unlisted failure fails the test,
 * and so does a listed one that no longer happens.
 */
export class LayoutRun {
  private failures: Failure[] = [];
  private checkpoints: Checkpoint[] = [];
  private exact: Array<Key & { ok: boolean; detail?: Record<string, unknown> }> = [];
  private keys = new Set<string>();
  constructor(private page: Page, private name: CaseName, private vp: Viewport, private info: TestInfo) {}

  get coarse() { return this.vp.hasTouch; }

  /**
   * The page must really be this width, with a fine hovering pointer on desktop and a coarse one on
   * touch, or a misconfiguration could pass silently. Once settled, the app's web fonts in use must
   * have loaded (Thai has no web font and falls back to system fonts, so no check may depend on
   * Thai widths).
   */
  async assertEnvironment(fonts = false) {
    const env = await this.page.evaluate((withFonts) => {
      const fine = matchMedia("(pointer: fine)").matches && matchMedia("(hover: hover)").matches;
      const pointer = matchMedia("(pointer: coarse)").matches ? "coarse" : fine ? "fine+hover" : "other";
      if (!withFonts) return { width: innerWidth, pointer };
      const family = (value: string) => value.split(",")[0]!.trim().replace(/["']/g, "");
      // Only rendered text loads a face: a display:none heading, or a serif wrapper round an icon,
      // loads nothing.
      const drawsText = (el: Element) =>
        Array.from(el.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "") ||
        ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && (el.value || el.placeholder) !== "");
      const rendered = Array.from(document.querySelectorAll("body, body *")).filter((el) => drawsText(el) && el.checkVisibility());
      const used = new Set(rendered.map((el) => family(getComputedStyle(el).fontFamily)));
      const faces = Array.from(document.fonts);
      const missing = ["Manrope", "Cormorant Garamond"].filter((name) => !faces.some((face) => family(face.family) === name));
      const unloaded = ["Manrope", "Cormorant Garamond"].filter((name) => used.has(name) && !faces.some((face) => family(face.family) === name && face.status === "loaded"));
      return { width: innerWidth, pointer, fonts: { missing, unloaded, failed: faces.filter((face) => face.status === "error").length } };
    }, fonts);
    const want = { width: this.vp.viewport.width, pointer: this.vp.hasTouch ? "coarse" : "fine+hover" };
    expect(env, "viewport width, pointer and web fonts").toEqual(fonts ? { ...want, fonts: { missing: [], unloaded: [], failed: 0 } } : want);
  }

  /** The geometry check, in the current state. Blocking findings are recorded as failures. */
  async check(state: string, options: CheckOptions = {}) {
    if (this.checkpoints.some((checkpoint) => checkpoint.state === state)) throw new Error(`duplicate state: ${state}`);
    await settle(this.page);
    await this.assertEnvironment(true);
    const result = await this.page.evaluate(audit, { panes: options.panes ?? [], allow: options.allow ?? [] });
    this.checkpoints.push({ state, ...result });
    for (const finding of result.blocking) this.record({ state, check: finding.check, locator: finding.locator, detail: { by: finding.by, rect: finding.rect } });
  }

  /** One observation of a known case's own assertion, recorded like a blocking finding when it fails. */
  expectExact(state: string, check: string, locator: string, ok: boolean, detail?: Record<string, unknown>) {
    this.exact.push({ state, check, locator, ok, detail });
    if (ok) this.claim({ state, check, locator });
    else this.record({ state, check, locator, detail });
  }

  private claim(key: Key) {
    if (this.keys.has(keyOf(key))) throw new Error(`duplicate observation: ${keyOf(key)}`);
    this.keys.add(keyOf(key));
  }

  private record(failure: Failure) {
    this.claim(failure);
    this.failures.push(failure);
  }

  async finish() {
    const body = JSON.stringify({ case: this.name, viewport: this.vp.name, checkpoints: this.checkpoints, exact: this.exact, failures: this.failures }, null, 1);
    // Reports carry locators, roles and rects. Long fixture text must never reach them (counted, never printed).
    expect(LONG_VALUES.filter((value) => body.includes(value)).length, "long fixture values found in the layout report").toBe(0);
    await this.info.attach(`layout-${this.name}-${this.vp.name}.json`, { body, contentType: "application/json" });
    const blocking = this.checkpoints.flatMap((checkpoint) => checkpoint.blocking);
    const report = this.checkpoints.flatMap((checkpoint) => checkpoint.report);
    const scope = this.checkpoints.map((checkpoint) => `${checkpoint.elements}${checkpoint.modal ? "m" : ""}`).join("/");
    console.log(`[layout] ${this.name} ${this.vp.name} · elements ${scope} · blocking ${counts(blocking)} · report ${counts(report)} · exact ${this.exact.filter((row) => row.ok).length}/${this.exact.length} ok`);
    expect(compareExpected(this.name, this.vp.name, this.failures), `layout failures for ${this.name} at ${this.vp.name} (see tests/browser/layout/expected-failures.ts)`).toEqual([]);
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

/** Waits (bounded) for running CSS transitions and animations to end, so styles are sampled at rest. */
async function settleMotion(page: Page) {
  await page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    const finite = document.getAnimations().filter((animation) => animation.playState === "running" && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
    await Promise.race([Promise.all(finite.map((animation) => animation.finished.catch(() => null))), new Promise((resolve) => setTimeout(resolve, 1500))]);
    await frame();
  });
}

/**
 * Whether hover or keyboard focus on `trigger` visibly changes one surface of the row (its
 * background, outline or shadow) whose box holds every part of the row: each visible direct child
 * (the toggle, a stepper, an opened editor) and every control inside it, wherever it is placed.
 * Two separate highlights, or none, fail. So does a hole: when the surface lights by its
 * background, nothing unlit over a control (the trigger, a wrapper, a group, a strip laid on top)
 * may paint an opaque background of its own. Leaf controls may, and so may a badge or avatar.
 */
export async function rowSurface(row: Locator, trigger: Locator, mode: "hover" | "focus") {
  const page = row.page();
  const target = await trigger.elementHandle();
  const sample = (el: Element, { before, from }: { before: string[][] | null; from: Element | null }) => {
    const paint = (node: Element) => {
      const cs = getComputedStyle(node);
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 ? `${cs.outlineStyle} ${cs.outlineWidth} ${cs.outlineColor}` : "none";
      return [cs.backgroundColor, outline, cs.boxShadow];
    };
    const nodes = [el, ...Array.from(el.querySelectorAll("*"))];
    const paints = nodes.map(paint);
    if (!before) return { paints, result: null };
    // Alpha of a computed colour: rgb(), rgba() and the "/ a" form of oklch() and color().
    const alpha = (color: string) => {
      if (color === "transparent") return 0;
      const m = /\/\s*([\d.]+)(%?)\s*\)$/.exec(color) ?? /^rgba\([^)]*,\s*([\d.]+)()\)$/.exec(color);
      return m ? parseFloat(m[1]!) / (m[2] ? 100 : 1) : 1;
    };
    const lit = nodes.filter((_, i) => {
      const [bg, outline, shadow] = paints[i]!, [bg0, outline0, shadow0] = before[i] ?? [];
      return (bg !== bg0 && alpha(bg!) > 0) || (outline !== outline0 && outline !== "none") || (shadow !== shadow0 && shadow !== "none");
    });
    const LEAF = "a[href],button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=combobox]";
    const CONTROL = `${LEAF},[role=group]`;
    const parts = [...new Set([...Array.from(el.children), ...Array.from(el.querySelectorAll(CONTROL))])].filter((part) => {
      const r = part.getBoundingClientRect();
      return r.width > 1 && r.height > 1 && part.checkVisibility();
    });
    const holds = (outer: DOMRect, inner: DOMRect) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
    const scored = lit.map((node) => {
      const r = node.getBoundingClientRect();
      return { node, r, outside: parts.filter((part) => !holds(r, part.getBoundingClientRect())) };
    }).sort((a, b) => a.outside.length - b.outside.length || b.r.width * b.r.height - a.r.width * a.r.height);
    const best = scored[0];
    let holes: Element[] = [];
    const litBg = best ? getComputedStyle(best.node).backgroundColor : "";
    if (best && alpha(litBg) > 0 && litBg !== before[nodes.indexOf(best.node)]?.[0]) {
      // A hole is an opaque, unlit box over a control: the trigger or a wrapper round it, a group,
      // a strip laid over it. Leaf controls may paint their own background; a badge or an avatar
      // beside the controls is no hole.
      const controls = parts.filter((part) => part.matches(CONTROL)).map((part) => part.getBoundingClientRect());
      const covers = (r: DOMRect) => controls.some((c) => Math.min(r.right, c.right) - Math.max(r.left, c.left) > 1 && Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) > 1);
      const chain: Element[] = [];
      for (let node = from; node && node !== best.node && best.node.contains(node); node = node.parentElement) chain.push(node);
      const over = Array.from(best.node.querySelectorAll("*")).filter((node) => {
        const leaf = node.closest(LEAF);
        return !(leaf && best.node.contains(leaf)) && node.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && covers(node.getBoundingClientRect());
      });
      holes = [...new Set([...chain, ...over])].filter((node) => {
        const bg = getComputedStyle(node).backgroundColor;
        return alpha(bg) >= 0.95 && bg !== litBg && !lit.includes(node);
      });
    }
    // A part's path from the row, by tag, role and position: no page text, and no two parts alike.
    const name = (node: Element) => {
      const steps: string[] = [];
      for (let step: Element | null = node; step && step !== el; step = step.parentElement) {
        const role = step.getAttribute("role");
        steps.unshift(`${step.tagName.toLowerCase()}${role ? `[role=${role}]` : ""}:nth-child(${Array.from(step.parentElement?.children ?? []).indexOf(step) + 1})`);
      }
      return steps.join(" > ");
    };
    const round = (n: number) => Math.round(n);
    return {
      paints,
      result: {
        ok: Boolean(best && best.outside.length === 0 && holes.length === 0),
        lit: lit.length,
        parts: parts.length,
        surface: best ? { x: round(best.r.x), y: round(best.r.y), w: round(best.r.width), h: round(best.r.height) } : null,
        outside: (best ? best.outside : parts).map(name),
        holes: holes.map(name),
      },
    };
  };
  // Start from rest: no pointer over the row and nothing focused.
  await page.mouse.move(0, 0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await settleMotion(page);
  const { paints } = await row.evaluate(sample, { before: null, from: target });
  if (mode === "hover") await trigger.hover();
  else {
    // Keyboard focus, so :focus-visible styles apply.
    await trigger.focus();
    await page.keyboard.press("Shift");
  }
  await settleMotion(page);
  const { result } = await row.evaluate(sample, { before: paints, from: target });
  await page.mouse.move(0, 0);
  await trigger.evaluate((el) => (el as HTMLElement).blur());
  await target?.dispose();
  return result!;
}
