import type { GuideScreen as Screen } from "convex/shared/guides/types";
import type { Box } from "./protocol";

/**
 * The pointer and the frame around a control. Both sit above the app's own screen, take no presses and are the only
 * things a guide draws itself. Their size stays the same however far the camera has moved in.
 */
const CSS_TEXT = `
[data-guide-overlay]{position:fixed;inset:0;pointer-events:none;z-index:2147483000;overflow:hidden;--k:1}
[data-guide-overlay] *{position:absolute;left:0;top:0;pointer-events:none}
.g-ring{border:calc(2.5px / var(--k)) solid var(--gold);border-radius:calc(12px / var(--k));opacity:0;transition:opacity .2s,border-color .25s,box-shadow .25s;box-shadow:0 0 0 calc(4px / var(--k)) color-mix(in oklab,var(--gold) 22%,transparent)}
.g-ring.on{opacity:1}
.g-ring.good{border-color:var(--color-emerald-600,#059669);box-shadow:0 0 0 calc(4px / var(--k)) color-mix(in oklab,var(--color-emerald-600,#059669) 20%,transparent)}
.dark .g-ring.good{border-color:var(--color-emerald-400,#34d399)}
.g-ring.ask{animation:g-ask 1.6s ease-in-out infinite}
@keyframes g-ask{50%{box-shadow:0 0 0 calc(9px / var(--k)) color-mix(in oklab,var(--gold) 14%,transparent)}}
.g-tick{width:20px;height:20px;border-radius:99px;background:var(--color-emerald-600,#059669);color:#fff;display:grid;place-items:center;opacity:0;transform-origin:0 0}
.g-tick svg{position:static;width:13px;height:13px}
.g-tick.on{opacity:1}
.g-hand{opacity:0;transition:opacity .18s;transform-origin:0 0}
.g-hand.on{opacity:1}
.g-finger{width:38px;height:38px;margin:-19px 0 0 -19px;border-radius:99px;background:color-mix(in oklab,var(--foreground) 26%,transparent);border:2px solid color-mix(in oklab,var(--background) 92%,transparent);box-shadow:0 2px 10px rgb(0 0 0/.28);transition:scale .12s ease-out}
.g-arrow{width:24px;height:24px;filter:drop-shadow(0 2px 3px rgb(0 0 0/.35));transition:scale .12s ease-out;transform-origin:4px 3px}
.g-hand.down>.g-finger{scale:.74}.g-hand.down>.g-arrow{scale:.86}
.g-wave{width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:99px;border:2px solid var(--gold);opacity:0}
.g-wave.go{animation:g-wave .5s ease-out}
@keyframes g-wave{from{opacity:.9;scale:.35}to{opacity:0;scale:1.35}}
@media (prefers-reduced-motion:reduce){.g-ring.ask,.g-wave.go{animation:none}}
`;

export class Overlay {
  private root = document.createElement("div");
  private ring = document.createElement("i");
  private tick = document.createElement("i");
  private hand = document.createElement("i");
  private wave = document.createElement("i");
  private at: Box | null = null;
  k = 1;
  x = 0;
  y = 0;
  constructor() {
    const style = document.createElement("style");
    style.textContent = CSS_TEXT;
    document.head.append(style);
    this.root.setAttribute("data-guide-overlay", "");
    this.root.setAttribute("aria-hidden", "true");
    this.ring.className = "g-ring";
    this.tick.className = "g-tick";
    this.tick.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="m5 13 4.5 4.5L19 7.5"/></svg>';
    this.hand.className = "g-hand";
    this.wave.className = "g-wave";
    this.root.append(this.ring, this.tick, this.wave, this.hand);
    document.body.append(this.root);
  }
  screen(screen: Screen) {
    if (screen === "phone") this.hand.innerHTML = '<b class="g-finger"></b>';
    else this.hand.innerHTML = '<svg class="g-arrow" viewBox="0 0 24 24"><path d="M4 3l6.5 17 2.4-7.1L20 10.4z" fill="var(--foreground)" stroke="var(--background)" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    this.x = innerWidth * 0.6;
    this.y = innerHeight * 0.72;
    this.place();
  }
  scale(k: number) { this.k = k; this.root.style.setProperty("--k", String(k)); this.place(); if (this.at) this.frame(this.at); }
  place(x = this.x, y = this.y) {
    this.x = x; this.y = y;
    this.hand.style.transform = `translate(${x}px,${y}px) scale(${1 / this.k})`;
    this.wave.style.translate = `${x}px ${y}px`;
  }
  show(on: boolean) { this.hand.classList.toggle("on", on); }
  down(on: boolean) {
    this.hand.classList.toggle("down", on);
    if (on) { this.wave.classList.remove("go"); void this.wave.offsetWidth; this.wave.classList.add("go"); }
  }
  frame(box: Box | null) {
    this.at = box;
    this.ring.classList.toggle("on", !!box);
    if (!box) { this.good(false); return; }
    const pad = 5 / this.k;
    this.ring.style.width = `${box.w + pad * 2}px`;
    this.ring.style.height = `${box.h + pad * 2}px`;
    this.ring.style.transform = `translate(${box.x - pad}px,${box.y - pad}px)`;
    this.tick.style.transform = `translate(${box.x + box.w - 8 / this.k}px,${box.y - 13 / this.k}px) scale(${1 / this.k})`;
  }
  /** Out of sight until the next control: what it framed has gone. */
  fade() { this.ring.classList.remove("on"); this.show(false); }
  good(on: boolean) { this.ring.classList.toggle("good", on); this.tick.classList.toggle("on", on); }
  ask(on: boolean) { this.ring.classList.toggle("ask", on); }
  get box() { return this.at; }
  clear() { this.frame(null); this.ask(false); this.show(false); this.down(false); }
}
