import { Info } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { metal, playOnce, reducedMotion } from "@/components/admin/customers/TierLadder";
import { cn } from "@/lib/utils";
import { LevelLadder } from "./LevelLadder";
import type { ConditionView, LevelView } from "./types";

const SPARKS = 16;

/**
 * One key per person: the newest `celebrateKey` this browser has celebrated, so each level-up turns
 * the card once per device, however often the page opens; an older key never turns it again.
 * Unreadable storage never flips.
 */
const shownKey = (name: string) => `staff-pay:level-card:${name}`;

/** The stored key; null when nothing is stored; undefined when storage can't be read. */
function lastShown(name: string): number | null | undefined {
  try {
    const shown = Number(localStorage.getItem(shownKey(name)) ?? Number.NaN);
    return Number.isFinite(shown) ? shown : null;
  } catch { return undefined; }
}

function remember(name: string, key: number) {
  try { localStorage.setItem(shownKey(name), String(key)); } catch { /* Storage blocked: nothing is read back either, so nothing flips. */ }
}

/** After the flip: one shine across the metal and a burst of sparks around the card (as the customer tier card). */
function celebrate(sweep: HTMLElement | null, layer: HTMLElement | null) {
  const played = [playOnce(sweep, [{ transform: "translateX(-100%)" }, { transform: "translateX(100%)" }], { duration: 1100, easing: "ease-out" })];
  const dots: HTMLElement[] = [];
  for (let i = 0; layer && i < SPARKS; i++) {
    const dot = document.createElement("span");
    dot.className = "absolute left-1/2 top-1/2 size-1.5 rounded-full bg-gold opacity-0";
    layer.append(dot);
    dots.push(dot);
    const angle = (i / SPARKS) * 2 * Math.PI, reach = 110 + (i % 3) * 25;
    const spark = playOnce(dot, [
      { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
      { transform: `translate(calc(-50% + ${(Math.cos(angle) * reach).toFixed(1)}px), calc(-50% + ${(Math.sin(angle) * reach * 0.7).toFixed(1)}px)) scale(0.3)`, opacity: 0 },
    ], { duration: 850 + (i % 4) * 80, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
    played.push(spark);
    spark?.finished.then(() => dot.remove(), () => {});
  }
  return () => { played.forEach((animation) => animation?.cancel()); dots.forEach((dot) => dot.remove()); };
}

/**
 * A person's level as a metal card (the customer tier card's metal and motion): the level, since
 * when, and the months met toward the next level. ⓘ opens the level ladder. A truthy `celebrateKey`
 * names a level-up and grows with each one (e.g. when it started): the card turns once for it on
 * this device, then shines and sparks; under reduced motion it is only remembered.
 */
export function StaffLevelCard({ business, name, level, since, next, ladder, celebrateKey, className }: {
  business: string;
  name: string;
  level: LevelView;
  since: string;
  next?: { name: string; monthsMet: number; monthsNeeded: number };
  ladder: { levels: LevelView[]; heldIndex: number; conditions: ConditionView[]; months: number; note?: string };
  celebrateKey?: number;
  className?: string;
}) {
  const flipper = useRef<HTMLDivElement>(null);
  const sweep = useRef<HTMLSpanElement>(null);
  const sparks = useRef<HTMLDivElement>(null);

  // Before paint, so the new metal never shows for a frame before it turns. Remembered only when the
  // flip finishes (React's dev double run cancels the first); with reduced motion, at once.
  useLayoutEffect(() => {
    if (!celebrateKey) return;
    const shown = lastShown(name);
    if (shown === undefined || (shown !== null && celebrateKey <= shown)) return;
    if (reducedMotion()) { remember(name, celebrateKey); return; }
    const flip = playOnce(flipper.current, [{ transform: "rotateY(180deg)" }, { transform: "rotateY(0deg)" }],
      { duration: 900, delay: 200, easing: "cubic-bezier(0.6, -0.2, 0.25, 1.25)", fill: "backwards" });
    if (!flip) { remember(name, celebrateKey); return; }
    let after: (() => void) | undefined;
    flip.finished.then(() => { remember(name, celebrateKey); after = celebrate(sweep.current, sparks.current); }, () => {});
    return () => { flip.cancel(); after?.(); };
  }, [name, celebrateKey]);

  const needed = Math.max(0, next?.monthsNeeded ?? 0);
  const met = Math.min(needed, Math.max(0, next?.monthsMet ?? 0));
  return (
    <div className={cn("w-fit max-w-full perspective-[900px]", className)}>
      <div role="group" aria-label={`${name} · ${level.name} level`} data-testid="staff-level-card" data-metal={level.metal} className="relative aspect-[1.586] w-[300px] max-w-full transform-3d">
        <div ref={flipper} className="absolute inset-0 transform-3d">
          <div className="absolute inset-0 overflow-hidden rounded-2xl text-[#1b1f27] shadow-[0_22px_40px_-22px_rgba(0,0,0,0.6),inset_0_0_0_1px_rgba(255,255,255,0.55)] backface-hidden" style={{ background: metal(level.metal, true) }}>
            <span ref={sweep} aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(110deg,transparent_38%,rgba(255,255,255,0.65)_50%,transparent_62%)] mix-blend-soft-light" style={{ transform: "translateX(-100%)" }} />
            <div className="relative flex h-full flex-col pt-3.5 pr-3.5 pb-[15px] pl-[18px]">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-serif text-[17px] leading-tight font-semibold">{business}</span>
                <span className="text-[11.5px] leading-none font-extrabold tracking-[0.32em] uppercase [text-shadow:0_1px_0_rgba(255,255,255,0.75)]">{level.name}</span>
                <LevelLadder name={name} {...ladder}>
                  <button type="button" aria-label={`Level ladder for ${name}`} title="Level ladder" className="grid size-[30px] shrink-0 place-items-center rounded-full bg-white/55 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1),0_1px_2px_rgba(0,0,0,0.12)] hover:bg-white/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b1f27] pointer-coarse:size-10">
                    <Info aria-hidden className="size-[17px]" />
                  </button>
                </LevelLadder>
              </div>
              <p className="mt-5 truncate font-serif text-[25px] leading-tight font-semibold [text-shadow:0_1px_0_rgba(255,255,255,0.6)]">{name}</p>
              <p className="mt-0.5 truncate text-[11px] font-semibold">{level.name} since {since}</p>
              <div className="mt-auto">
                {next ? <>
                  <p className="mb-1.5 flex justify-between gap-2 text-[11px] font-bold">
                    <span className="tabular-nums">{met} of {needed} months met</span>
                    <span className="font-semibold">Next: {next.name}</span>
                  </p>
                  <div aria-hidden data-testid="staff-level-months" className="grid h-[7px] gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(1, needed)}, minmax(0, 1fr))` }}>
                    {Array.from({ length: needed }, (_, i) => (
                      <span key={i} data-month={i < met ? "met" : i === met ? "now" : "ahead"} className={cn(
                        "rounded-full shadow-[inset_0_1px_1px_rgba(0,0,0,0.18)]",
                        i < met ? "bg-[linear-gradient(90deg,#b4822b,#f3d58f_45%,#c99a3e)]"
                          : i === met ? "bg-[repeating-linear-gradient(135deg,rgba(180,130,43,.55)_0_4px,rgba(20,24,32,.12)_4px_8px)]"
                          : "bg-[rgba(20,24,32,0.16)]",
                      )} />
                    ))}
                  </div>
                </> : <p className="text-[11px] font-bold">Top level</p>}
              </div>
            </div>
          </div>
          {/* The back, seen only while the card turns: the business, no level. */}
          <div aria-hidden className="absolute inset-0 grid rotate-y-180 place-items-center overflow-hidden rounded-2xl bg-[#1f2633] px-6 text-center font-serif text-xl text-white/85 backface-hidden">{business}</div>
        </div>
        <div ref={sparks} aria-hidden className="pointer-events-none absolute inset-0" />
      </div>
    </div>
  );
}
