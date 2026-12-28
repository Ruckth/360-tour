import { Cancelled, easeInOut, easeOut, PlayerClock } from "./clock";
import { Overlay } from "./overlay";
import type { Expect, GuideStep as Step, Move, Name, Target } from "convex/shared/guides/types";
import type { Box } from "./protocol";
import { describe, find, isCovered, Lost, type Named } from "./resolve";
import { hold, skipAhead } from "./stage-window";

export type Hooks = {
  words: (name: Name, starts?: true) => string;
  /** Where the camera should go: the control, and the part of the screen it belongs to. */
  aim: (box: Box, around: Box, move: number) => void;
};
/** A check runs many screens at once on a busy machine: slow is not broken. */
const FIND_MS = 4000, CHECK_MS = 10_000;
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Where a control is seen: a choice drawn as a chip hides its own circle, and people see the words around it. */
const boxOf = (element: Element): Box => {
  const own = element.getBoundingClientRect(), chip = own.width < 4 && element.matches("input") ? element.closest("label") : null;
  const { x, y, width, height } = chip?.getBoundingClientRect() ?? own;
  return { x, y, w: width, h: height };
};

/** The largest part around a control that still fits the view: its card, its dialog or its row of fields. */
function partOf(element: Element): Box {
  // A cell means nothing without the name at the start of its row.
  const line = element.closest("li"), at = line?.getBoundingClientRect();
  const row = element.closest("tr,[role=row]") ?? (at && at.height < 200 && element.getBoundingClientRect().right - at.left > innerWidth * 0.6 ? line : null);
  if (row) { const { x, y, w, h } = boxOf(row), left = Math.max(0, x); return { x: left, y, w: Math.min(innerWidth, x + w) - left, h }; }
  let part = element;
  for (let next = element.parentElement; next && next !== document.body; next = next.parentElement) {
    const { width, height } = next.getBoundingClientRect();
    if (width > innerWidth * 0.9 || height > innerHeight * 0.92) break;
    part = next;
  }
  return boxOf(part);
}
/** A button that is only waiting for its press is framed, not ticked. */
const done = (proof: Element) => proof.tagName !== "BUTTON" || ["aria-pressed", "aria-checked", "aria-selected"].some((name) => proof.getAttribute(name) === "true");
/** Real time, whatever the stage's own clock and timers do. */
async function seconds(count: number) {
  for (const started = performance.now(); performance.now() - started < count * 1000;) await new Promise((resolve) => requestAnimationFrame(resolve));
}
const frames = async (count: number) => { for (let i = 0; i < count; i++) await new Promise((resolve) => requestAnimationFrame(resolve)); };
/**
 * A press as a browser makes it, at the place the pointer shows. The pointer arrives first and the button goes up a
 * moment later: a menu that opens on the way down tells its own opening press from the next one by that.
 */
async function press(element: Element, x: number, y: number) {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y };
  element.dispatchEvent(new PointerEvent("pointermove", { ...init, buttons: 0 }));
  element.dispatchEvent(new PointerEvent("pointerdown", init));
  element.dispatchEvent(new MouseEvent("mousedown", init));
  await seconds(0.03);
  element.dispatchEvent(new PointerEvent("pointerup", { ...init, buttons: 0 }));
  element.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
  element.dispatchEvent(new MouseEvent("click", { ...init, buttons: 0 }));
}
/** Types into a React field as the browser would report it (same file). */
function setValue(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
/** Letter by letter without splitting Thai marks from their letter (from track & trace's helper.ts). */
const letters = (text: string) => [...new Intl.Segmenter("th").segment(text)].map((item) => item.segment);

export class Driver {
  readonly clock = new PlayerClock();
  constructor(readonly overlay: Overlay, private readonly hooks: Hooks) {}

  named({ role, name, starts, within }: Target): Named {
    return { role, name: this.hooks.words(name, starts), ...(starts ? { starts } : {}), ...(within ? { within: { ...within, name: this.hooks.words(within.name, within.starts) } } : {}) };
  }
  private met({ on, value, checked }: Expect): HTMLElement {
    const element = find(this.named(on));
    if (value !== undefined && (element as HTMLInputElement).value !== value) throw new Lost(`${describe(this.named(on))} should hold “${value}” but holds “${(element as HTMLInputElement).value}”.`);
    if (checked && !(element.getAttribute("aria-checked") === "true" || element.getAttribute("aria-pressed") === "true" || (element as HTMLInputElement).checked)) throw new Lost(`${describe(this.named(on))} should be ticked.`);
    return element;
  }
  /** Tries every frame until it works or `ms` is over; the last problem is the one reported. */
  private async until<T>(turn: number, look: () => T, ms = this.clock.instant ? CHECK_MS : FIND_MS): Promise<T> {
    const started = performance.now();
    for (;;) {
      this.clock.check(turn);
      try { return look(); } catch (problem) {
        if (!(problem instanceof Lost) || (performance.now() - started > ms && !this.clock.isPaused)) throw problem;
      }
      await new Promise((resolve) => setTimeout(resolve, 24));
    }
  }
  private ready(target: Target) {
    const element = find(this.named(target));
    if ((element as HTMLButtonElement).disabled) throw new Lost(`${describe(this.named(target))} is off at this point.`);
    return element;
  }
  /** Brings it into view on the player's clock. */
  private async reach(turn: number, element: HTMLElement) {
    for (let area = element.parentElement; area; area = area.parentElement) {
      const page = area === document.body || area === document.documentElement;
      const scroller = page ? document.scrollingElement as HTMLElement : area;
      if (scroller.scrollHeight <= scroller.clientHeight + 1 || (!page && !/auto|scroll/.test(getComputedStyle(area).overflowY))) { if (page) break; continue; }
      const view = page ? { top: 0, bottom: innerHeight, height: innerHeight } : area.getBoundingClientRect(), box = element.getBoundingClientRect();
      const margin = Math.min(96, view.height * 0.18);
      if (box.top < view.top + margin || box.bottom > view.bottom - margin) {
        const from = scroller.scrollTop, room = scroller.scrollHeight - scroller.clientHeight;
        const by = Math.max(-from, Math.min(room - from, box.top - view.top - (view.height - box.height) * 0.45));
        if (Math.abs(by) > 2) await this.clock.tween(turn, calm() ? 0 : 520, (part) => {
          scroller.scrollTo({ top: from + by * easeInOut(part), behavior: "instant" });
          if (this.overlay.box) this.overlay.frame(boxOf(element));
        });
      }
      if (page) break;
    }
  }
  /** Waits until it stands still (a sheet sliding in), so the pointer never aims at a moving thing. */
  private async still(turn: number, element: HTMLElement) {
    for (let tries = 0, last = "", same = 0; tries < 40 && same < 3; tries++) {
      const { left, top, width } = element.getBoundingClientRect(), now = `${Math.round(left)},${Math.round(top)},${Math.round(width)}`;
      same = now === last ? same + 1 : 0;
      last = now;
      await this.clock.wait(turn, 24);
    }
  }
  private async glideFrame(turn: number, to: Box, ms: number) {
    const from = this.overlay.box;
    if (!from || calm()) { this.overlay.frame(to); return; }
    await this.clock.tween(turn, ms, (part) => {
      const p = easeInOut(part), mix = (a: number, b: number) => a + (b - a) * p;
      this.overlay.frame({ x: mix(from.x, to.x), y: mix(from.y, to.y), w: mix(from.w, to.w), h: mix(from.h, to.h) });
    });
  }

  private async move(turn: number, move: Move, index: number) {
    const { instant } = this.clock;
    const element = await this.until(turn, () => this.ready(move.on));
    if (!instant) {
      this.overlay.good(false);
      await this.still(turn, element);
      await this.reach(turn, element);
      this.hooks.aim(boxOf(element), partOf(element), index);
      await Promise.all([this.glideFrame(turn, boxOf(element), 460), this.clock.wait(turn, 420)]);
    }
    // Done at once, nothing has scrolled yet: a bar at the bottom of a short screen may lie over it.
    if (instant && isCovered(element)) await this.reach(turn, element);
    if (isCovered(element)) await this.until(turn, () => { if (isCovered(element)) throw new Lost(`${describe(this.named(move.on))} is covered by something else.`); }, 1500);
    if (move.act === "look") { await this.clock.wait(turn, 700); return; }

    const box = boxOf(element), wide = box.w > 190;
    const x = box.x + box.w * (move.act === "type" ? 0.5 : wide ? 0.8 : 0.5), y = box.y + box.h * 0.55;
    if (!instant && !calm()) {
      const fromX = this.overlay.x, fromY = this.overlay.y, bend = Math.min(40, Math.hypot(x - fromX, y - fromY) * 0.12);
      this.overlay.show(true);
      await this.clock.tween(turn, 380 + Math.min(420, Math.hypot(x - fromX, y - fromY) * 0.6), (part) => {
        const p = easeInOut(part);
        this.overlay.place(fromX + (x - fromX) * p + Math.sin(p * Math.PI) * bend, fromY + (y - fromY) * p);
      });
      await this.clock.wait(turn, 140);
      this.overlay.down(true);
      await this.clock.wait(turn, 130);
      this.overlay.down(false);
    }
    this.clock.check(turn);
    if (move.act === "tap") {
      // The app ignores a press in the first 0.7 s of a new sheet, counted from its second frame (use-opening-guard: a double tap must not send).
      if (instant && element.closest("[role=dialog]")) { await frames(3); skipAhead(800); }
      await press(element, x, y);
      await this.clock.wait(turn, 200);
      if (!element.isConnected || !element.getClientRects().length || isCovered(element)) this.overlay.fade();
      await this.clock.wait(turn, 60);
      return;
    }
    const field = element as HTMLInputElement;
    if (instant || calm()) { setValue(field, move.text); await this.clock.wait(turn, 300); return; }
    // The pointer steps aside so the letters can be read.
    void this.clock.tween(turn, 260, (part) => this.overlay.place(x + (box.w / 2 + 18) * easeOut(part), y + (box.h / 2 + 12) * easeOut(part))).catch(() => undefined);
    if (field.value) setValue(field, "");
    let text = "";
    for (const letter of letters(move.text)) {
      text += letter;
      setValue(field, text);
      await this.clock.wait(turn, 120);
    }
    await this.clock.wait(turn, 260);
  }

  /** Plays one step: its moves, then the thing that proves it worked. */
  async play(step: Step, pace = 1) {
    const turn = this.clock.begin();
    this.clock.pace = pace * (window.guideHurry ?? 1);
    hold.focus = true;
    hold.fast = false;
    this.overlay.ask(false);
    for (const [index, move] of step.moves.entries()) await this.move(turn, move, index);
    const proof = await this.until(turn, () => this.met(step.expect));
    await this.still(turn, proof);
    await this.reach(turn, proof);
    this.overlay.show(false);
    this.hooks.aim(boxOf(proof), partOf(proof), step.moves.length);
    await this.glideFrame(turn, boxOf(proof), 380);
    this.overlay.good(done(proof));
    await this.clock.wait(turn, 350);
  }

  /** Does the steps at once, so any step can start from the state the earlier ones leave behind. */
  async skip(steps: readonly Step[]) {
    const turn = this.clock.begin(true);
    hold.focus = hold.fast = true;
    try {
      for (const step of steps) {
        for (const [index, move] of step.moves.entries()) await this.move(turn, move, index);
        await this.until(turn, () => this.met(step.expect));
      }
    } finally { if (this.clock.isCurrent(turn)) hold.fast = false; }
  }

  /** Stops where a picture is worth taking: text already typed, or the button framed but not pressed yet. */
  async pose(step: Step) {
    const turn = this.clock.begin(true), { moves } = step, last = moves.length - 1, move = moves[last];
    hold.focus = true;
    hold.fast = false;
    for (const [index, earlier] of moves.slice(0, last).entries()) await this.move(turn, earlier, index);
    if (move.act === "type") await this.move(turn, move, last);
    await seconds(0.7);
    const element = await this.until(turn, () => this.ready(move.on));
    await this.reach(turn, element);
    await seconds(0.1);
    this.overlay.good(false);
    this.overlay.frame(boxOf(element));
    this.hooks.aim(boxOf(element), partOf(element), last);
  }

  /** The reader does the step. The frame asks for the next control; the step is done when its proof is on the screen. */
  async practise(step: Step, asked: (move: number) => void) {
    const turn = this.clock.begin();
    this.clock.pace = window.guideHurry ?? 1;
    hold.focus = hold.fast = false;
    this.overlay.show(false);
    // Somebody who knows the way presses faster than the frame moves: whatever comes later is already on the screen.
    const can = (look: () => unknown) => { try { look(); return true; } catch { return false; } };
    const finished = () => can(() => this.met(step.expect)), already = finished();
    const ahead = (index: number) => step.moves.slice(index + 1).some((later) => can(() => { if (isCovered(this.ready(later.on))) throw new Lost(""); })) || finished();
    let presses: Node[] = [], held = false;
    const press_ = (event: Event) => { if (event.isTrusted) presses.push(event.target as Node); };
    const hold_ = (event: Event) => { if (event.isTrusted) held = event.type === "pointerdown"; };
    const HOLDS = ["pointerdown", "pointerup", "pointercancel"];
    for (const name of HOLDS) addEventListener(name, hold_, true);
    addEventListener("click", press_, true);
    addEventListener("pointerdown", press_, true);
    try { for (const [index, move] of step.moves.entries()) {
      const now = () => { try { return this.ready(move.on); } catch (problem) { if (ahead(index)) return null; throw problem; } };
      let element = await this.until(turn, now, 8000), hidden = 0;
      if (!element) continue;
      await this.still(turn, element);
      // Never scroll under a finger: let go over something else, the press would count for nothing.
      for (const since = performance.now(); held && performance.now() - since < 1500;) await this.clock.wait(turn, 24);
      await this.reach(turn, element);
      this.overlay.good(false);
      this.hooks.aim(boxOf(element), partOf(element), index);
      await this.glideFrame(turn, boxOf(element), 300);
      if (move.act === "look") { await this.clock.wait(turn, calm() ? 0 : 1200); continue; }
      this.overlay.ask(true);
      asked(index);
      for (;;) {
        await this.clock.wait(turn, 60);
        if (move.act === "type" ? (element as HTMLInputElement).value === move.text : presses.some((target) => element?.contains(target))) break;
        // The whole step is done, by presses the frame never caught up with.
        if (!already && finished()) break;
        // A press somewhere else took the control away, or put something over it: say so soon, not after a long wait.
        if (!element.isConnected) element = await this.until(turn, now, 2500);
        if (!element) break;
        hidden = isCovered(element) ? hidden + 1 : 0;
        if (hidden > 2 && ahead(index)) break;
        if (hidden > 50) throw new Lost(`${describe(this.named(move.on))} is covered by something else.`);
        this.overlay.frame(boxOf(element));
      }
      // Presses made before the frame got here count for the controls they were on, once.
      presses = presses.slice(presses.findLastIndex((target) => element?.contains(target)) + 1);
      this.overlay.ask(false);
    } } finally { removeEventListener("click", press_, true); removeEventListener("pointerdown", press_, true); for (const name of HOLDS) removeEventListener(name, hold_, true); }
    const proof = await this.until(turn, () => this.met(step.expect), 15_000);
    await this.still(turn, proof);
    this.hooks.aim(boxOf(proof), partOf(proof), step.moves.length);
    await this.glideFrame(turn, boxOf(proof), 300);
    this.overlay.good(done(proof));
    await this.clock.wait(turn, calm() ? 0 : 700);
  }

  /** What CI does: every step at full speed, and every proof has to appear. */
  async check(steps: readonly Step[], line: (step: Step, problem?: string) => void) {
    const turn = this.clock.begin(true);
    hold.focus = hold.fast = true;
    for (const step of steps) {
      try {
        for (const [index, move] of step.moves.entries()) await this.move(turn, move, index);
        await this.until(turn, () => this.met(step.expect));
        line(step);
      } catch (problem) {
        if (problem instanceof Cancelled) throw problem;
        line(step, (problem as Error).message);
        return;
      }
    }
  }
  stop() { this.clock.begin(); hold.fast = false; this.overlay.clear(); }
}
