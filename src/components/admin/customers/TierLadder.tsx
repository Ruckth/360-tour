import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { EARNED_TIERS, TIER_CLAWBACK_NOTE, tierStart, type HeldTier } from "./customer-value";
import { TIER_LABEL } from "./TierBadge";

/** The earned tiers in order, with where each starts (tierStart). */
const STEPS = EARNED_TIERS.map((tier) => ({ tier, from: tierStart(tier) }));
const LAST = STEPS.length - 1;

/** Each tier's metal, light to dark; the darkest stop keeps dark card text at 4.5:1 or more. */
const METAL: Record<HeldTier, readonly string[]> = {
  bronze: ["#f3d2b3", "#c98d5a", "#f8e0c8", "#b97f4c", "#e7bf99"],
  silver: ["#eef0f3", "#b9c0c9", "#f7f8fa", "#a2aab4", "#dfe3e8"],
  gold: ["#fbefc9", "#d3a64a", "#fff4d2", "#b4822b", "#f0d38c"],
  platinum: ["#eef3fb", "#b9c6dc", "#fafcff", "#9fb0c9", "#dfe6f2"],
};

/** A tier's metal as a background: brushed for the card, plain for a medal. */
export function metal(tier: HeldTier, brushed = false) {
  const [a, b, c, d, e] = METAL[tier];
  const plate = `linear-gradient(135deg, ${a} 0%, ${b} 36%, ${c} 52%, ${d} 76%, ${e} 100%)`;
  return brushed ? `repeating-linear-gradient(90deg, rgba(255,255,255,.12) 0 1px, rgba(0,0,0,.04) 1px 3px), ${plate}` : plate;
}

export const reducedMotion = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Plays one Web Animation unless motion is reduced; the element's own styles are the end state. Returns a stop. */
export function playOnce(element: HTMLElement | null, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element || reducedMotion() || typeof element.animate !== "function") return undefined;
  const animation = element.animate(keyframes, options);
  // Cancelling rejects `finished`; browsers mark that as handled, test DOMs may not.
  animation.finished.catch(() => {});
  return animation;
}

const SPARKS = 16;

/** After the flip: one shine across the metal and a burst of sparks around the card (as the customer tier card). */
export function celebrate(sweep: HTMLElement | null, layer: HTMLElement | null) {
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

/** Where a tier basis sits on the track, 0–1: the stops are evenly spaced, each gap linear in baht. */
function trackAt(spend: number) {
  let step = 0;
  while (step < LAST && spend >= STEPS[step + 1].from) step++;
  if (step === LAST) return 1;
  return (step + Math.max(0, spend - STEPS[step].from) / (STEPS[step + 1].from - STEPS[step].from)) / LAST;
}

function Medal({ tier, on, next = false }: { tier: HeldTier; on: boolean; next?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-[26px] shrink-0 place-items-center rounded-full border-2 text-[11px] font-extrabold leading-none",
        on ? "border-black/20 text-[#1b1f27]" : next ? "border-dashed border-gold bg-card text-gold-text" : "border-border bg-card text-muted-foreground",
      )}
      style={on ? { background: metal(tier) } : undefined}
    >
      {TIER_LABEL[tier][0]}
    </span>
  );
}

/**
 * The tier ladder in a bottom sheet, opened by `children` (the card's ⓘ): every tier on one track
 * with a pin at the guest's tier basis, then a row per tier, Reached, Current or the baht still to go.
 * What it takes to reach each tier, never what a tier gives: tiers carry no rewards.
 */
export function TierLadder({ name, tier, tierSpend, notes, onOpen, children }: {
  name: string; tier: HeldTier; tierSpend: number; notes: string[];
  /** As the sheet opens: the pointer moves to the sheet, which React doesn't report as leaving the card. */
  onOpen: () => void;
  children: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const held = STEPS.findIndex((step) => step.tier === tier);
  return (
    <Sheet open={open} onOpenChange={(next) => { if (next) onOpen(); setOpen(next); }}>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <SheetContent side="bottom" data-testid="tier-ladder" className="md:bottom-4 md:left-1/2 md:right-auto md:w-[30rem] md:-translate-x-1/2 md:rounded-2xl md:border">
        <SheetHeader>
          <SheetTitle>Tier ladder</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">{name} · {formatMoney(tierSpend)} counted toward tiers</SheetDescription>
        </SheetHeader>
        <Track held={held} at={trackAt(tierSpend)} spend={tierSpend} />
        <ul aria-label="Tiers" className="grid">
          {STEPS.map((step, i) => (
            <li key={step.tier} data-status={i < held ? "reached" : i === held ? "current" : "ahead"} className="flex items-center gap-2.5 border-b border-border py-2 text-sm last:border-0">
              <Medal tier={step.tier} on={i <= held} />
              <span className="min-w-0 flex-1 font-semibold">
                {TIER_LABEL[step.tier]}
                <span className="block text-xs font-normal text-muted-foreground">{step.from ? `From ${formatMoney(step.from)}` : "From the first paid visit"}</span>
              </span>
              {i < held ? <span className="text-xs font-semibold whitespace-nowrap text-emerald-700 dark:text-emerald-400"><span aria-hidden>✓ </span>Reached</span>
                : i === held ? <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap text-primary-foreground">Current</span>
                : <span className={cn("text-xs font-semibold whitespace-nowrap tabular-nums", i === held + 1 && "text-gold-text")}>{formatMoney(Math.max(0, step.from - tierSpend))} to go</span>}
            </li>
          ))}
        </ul>
        <div className="grid gap-1 text-xs text-muted-foreground">
          <p>A tier is earned from lifetime spend and counts stays once they start. {TIER_CLAWBACK_NOTE}</p>
          {notes.map((note) => <p key={note}>{note}</p>)}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The track: a stop per tier, lit up to the held tier, and a pin at the tier basis that climbs once as the sheet opens. */
function Track({ held, at, spend }: { held: number; at: number; spend: number }) {
  const fill = useRef<HTMLSpanElement>(null);
  const pin = useRef<HTMLSpanElement>(null);
  // Before paint, so the end state never flashes before the climb.
  useLayoutEffect(() => {
    const options: KeyframeAnimationOptions = { duration: 900, delay: 150, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "backwards" };
    const climb = [
      playOnce(fill.current, [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }], options),
      playOnce(pin.current, [{ left: "0%" }, { left: `${at * 100}%` }], options),
    ];
    return () => climb.forEach((animation) => animation?.cancel());
  }, [at]);
  const position = `${at * 100}%`;
  return (
    <div aria-hidden className="px-7 pb-9">
      <div className="relative h-[76px]">
        {STEPS.map((step, i) => (
          <span key={step.tier} className="absolute bottom-0 grid w-[74px] -translate-x-1/2 justify-items-center" style={{ left: `${(i / LAST) * 100}%` }}>
            <b className="text-[11.5px] whitespace-nowrap">{TIER_LABEL[step.tier]}</b>
            <small className="mb-1 text-[10.5px] whitespace-nowrap text-muted-foreground">{step.from ? formatMoney(step.from, "THB", { decimals: "compact" }) : "First visit"}</small>
            <Medal tier={step.tier} on={i <= held} next={i === held + 1} />
            <span className="mt-1 h-[7px] w-0.5 bg-border" />
          </span>
        ))}
      </div>
      <div className="relative h-[5px] rounded-full bg-muted">
        <span ref={fill} className="absolute inset-y-0 left-0 origin-left rounded-full bg-primary" style={{ width: position }} />
        <span ref={pin} data-testid="tier-ladder-pin" className="absolute top-1/2" style={{ left: position }}>
          <span className="absolute -top-2 -left-2 size-4 rounded-full border-[3px] border-card bg-gold shadow-md" />
          <span className="absolute top-3.5 left-0 -translate-x-1/2 rounded-md bg-primary px-2 py-0.5 text-[11px] font-bold whitespace-nowrap text-primary-foreground tabular-nums">{formatMoney(spend)}</span>
        </span>
      </div>
    </div>
  );
}
