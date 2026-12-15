import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { TIER_FROM } from "convex/shared/customerValue";
import { Info } from "lucide-react";
import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { pluralize } from "@/components/admin/admin-bulk";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { staffDate, useResortBusinessDate } from "@/shared/format/dates";
import { EARNED_TIERS, NEXT_TIER, spendQualifiers, type HeldTier, type ValueSummary } from "./customer-value";
import { TIER_LABEL } from "./TierBadge";
import { metal, playOnce, reducedMotion, TierLadder } from "./TierLadder";

/** A promotion this recent flips the card once when the profile shows it: long enough to catch the guest's next visit to the desk. */
const FLIP_WINDOW_MS = 7 * 86_400_000;
const SPARKS = 16;
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/**
 * One key per guest: the tier and promotion time this browser last showed. A clawback keeps the
 * promotion time or falls back to the lower tier's own, so only a newer time to a higher tier is a
 * promotion; with nothing stored, any recent promotion time is.
 */
type Shown = { tier: HeldTier; tierAt: number | null };
const shownKey = (customerId: string) => `admin:customers:tier-card:${customerId}`;
const rank = (tier: HeldTier) => EARNED_TIERS.indexOf(tier);
const isHeldTier = (value: unknown): value is HeldTier => EARNED_TIERS.some((tier) => tier === value);

function lastShown(customerId: string): Shown | null {
  try {
    const shown: unknown = JSON.parse(localStorage.getItem(shownKey(customerId)) ?? "null");
    if (typeof shown !== "object" || shown === null || !("tier" in shown) || !("tierAt" in shown)) return null;
    const { tier, tierAt } = shown;
    return isHeldTier(tier) && (tierAt === null || typeof tierAt === "number") ? { tier, tierAt } : null;
  } catch { return null; }
}

function remember(customerId: string, shown: Shown) {
  try { localStorage.setItem(shownKey(customerId), JSON.stringify(shown)); } catch { /* Storage blocked: a promotion may play again. */ }
}

function isPromotion(shown: Shown | null, tier: HeldTier, tierAt: number | null) {
  if (tierAt === null || Date.now() - tierAt > FLIP_WINDOW_MS) return false;
  return !shown || ((shown.tierAt === null || tierAt > shown.tierAt) && rank(tier) > rank(shown.tier));
}

/** After the flip: one shine across the new metal and a burst of sparks around the card. */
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
    spark?.finished.then(() => dot.remove(), () => {});
  }
  return () => { played.forEach((animation) => animation?.cancel()); dots.forEach((dot) => dot.remove()); };
}

/**
 * The staff profile's tier card: the guest's earned tier as a metal card with the way to the next
 * tier, and ⓘ for the whole ladder. Nothing for a guest with no tier, or before the first count.
 * Amounts are the tier basis everyone with Customers access already sees on the Value card; only
 * VIP and the score are finance's, and the card shows neither.
 */
export function TierCard({ customerId, name, className }: { customerId: Id<"customers">; name: string; className?: string }) {
  const today = useResortBusinessDate();
  // The Value card's own query, so the page keeps one subscription.
  const value = useQuery(api.pos.customerValue.customerValue, { customerId, today });
  const brand = useQuery(api.settings.settings.publicProfile, {})?.businessName;
  // Holds the card's place while the value loads, so the page below doesn't jump when it arrives.
  if (value === undefined) return <div aria-hidden data-testid="tier-card-placeholder" className={cn("aspect-[1.586] w-[300px] max-w-full rounded-2xl bg-muted", className)} />;
  if (!value?.counted || value.tier === "none") return null;
  return <MetalCard customerId={customerId} name={name} brand={brand} tier={value.tier} value={value} className={className} />;
}

type CardValue = Pick<ValueSummary, "tierAt" | "tierSpend" | "stays" | "partial" | "otherCurrency">;

function MetalCard({ customerId, name, brand, tier, value, className }: { customerId: string; name: string; brand?: string; tier: HeldTier; value: CardValue; className?: string }) {
  const cardRef = useRef<HTMLDivElement>(null);
  const flipper = useRef<HTMLDivElement>(null);
  const sweep = useRef<HTMLSpanElement>(null);
  const sparks = useRef<HTMLDivElement>(null);
  const { tierAt, tierSpend } = value;
  const label = TIER_LABEL[tier];
  const next = NEXT_TIER[tier];
  const from = tier === "bronze" ? 0 : TIER_FROM[tier];
  const progress = next ? clamp01((tierSpend - from) / (next.from - from)) : 1;
  const since = [tierAt === null ? null : `${label} since ${staffDate(tierAt)}`, value.stays ? pluralize(value.stays, "stay") : null].filter(Boolean).join(" · ");

  // Once per promotion: the card turns from its back to the new metal. Remembered only when the flip
  // finishes (React's dev double run cancels the first); with reduced motion, the end state at once.
  // Before paint, so the new metal never shows for a frame before it turns.
  useLayoutEffect(() => {
    const shown = lastShown(customerId);
    const now = { tier, tierAt };
    if (!isPromotion(shown, tier, tierAt)) {
      if (shown?.tier !== tier || shown.tierAt !== tierAt) remember(customerId, now);
      return;
    }
    const flip = playOnce(flipper.current, [{ transform: "rotateY(180deg)" }, { transform: "rotateY(0deg)" }],
      { duration: 900, delay: 400, easing: "cubic-bezier(0.6, -0.2, 0.25, 1.25)", fill: "backwards" });
    if (!flip) { remember(customerId, now); return; }
    let after: (() => void) | undefined;
    flip.finished.then(() => { remember(customerId, now); after = celebrate(sweep.current, sparks.current); }, () => {});
    return () => { flip.cancel(); after?.(); };
  }, [customerId, tier, tierAt]);

  // Tilt and glare follow the pointer only (no motion sensor), and stop over ⓘ. Read on the wrapper,
  // which doesn't rotate, so the card's edge pulling back as it tilts can't flicker the pointer out.
  // The ladder sheet is a React child, so its events bubble here from elsewhere on the page: only the card's own count.
  const tilt = (event: PointerEvent<HTMLDivElement>) => {
    const area = event.currentTarget, card = cardRef.current;
    if (!card || !(event.target instanceof Element) || !area.contains(event.target) || event.target.closest("button") || reducedMotion()) return;
    const box = area.getBoundingClientRect();
    if (!box.width || !box.height) return;
    // Clamped: a touch drag keeps reporting to the card after it passes the edge.
    const x = clamp01((event.clientX - box.left) / box.width), y = clamp01((event.clientY - box.top) / box.height);
    card.dataset.tilt = "";
    card.style.setProperty("--rx", `${((0.5 - y) * 16).toFixed(2)}deg`);
    card.style.setProperty("--ry", `${((x - 0.5) * 22).toFixed(2)}deg`);
    card.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
    card.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
  };
  const settle = () => {
    const card = cardRef.current;
    if (!card) return;
    delete card.dataset.tilt;
    card.style.setProperty("--rx", "0deg");
    card.style.setProperty("--ry", "0deg");
  };

  return (
    // A horizontal drag tilts; vertical scrolling and pinch-zoom stay the page's.
    <div data-testid="tier-card-area" onPointerMove={tilt} onPointerLeave={settle} onPointerCancel={settle} className={cn("touch-pan-y touch-pinch-zoom perspective-[900px]", className)}>
      <div
        ref={cardRef}
        role="group"
        aria-label={`${label} tier card`}
        data-testid="tier-card"
        data-tier={tier}
        className="group relative aspect-[1.586] w-[300px] max-w-full transform-3d transition-transform duration-500 ease-[cubic-bezier(0.2,0.8,0.2,1)] data-[tilt]:transition-none motion-reduce:transition-none"
        style={{ transform: "rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg))" }}
      >
        <div ref={flipper} className="absolute inset-0 transform-3d">
          <div data-testid="tier-card-metal" className="absolute inset-0 overflow-hidden rounded-2xl text-[#1b1f27] shadow-[0_22px_40px_-22px_rgba(0,0,0,0.6),inset_0_0_0_1px_rgba(255,255,255,0.55)] backface-hidden" style={{ background: metal(tier, true) }}>
            <span aria-hidden className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(115deg,transparent_0%,oklch(0.85_0.12_230/0.55)_7%,oklch(0.85_0.13_320/0.5)_14%,oklch(0.9_0.12_90/0.55)_21%,transparent_28%)] bg-[length:260%_260%] bg-[position:var(--mx,50%)_var(--my,50%)] opacity-0 mix-blend-color-dodge transition-opacity duration-300 group-data-[tilt]:opacity-30" />
            <span aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(farthest-corner_circle_at_var(--mx,50%)_var(--my,50%),rgba(255,255,255,0.8)_0%,rgba(255,255,255,0.18)_32%,transparent_62%)] opacity-0 mix-blend-soft-light transition-opacity duration-300 group-data-[tilt]:opacity-100" />
            <span ref={sweep} aria-hidden className="pointer-events-none absolute inset-0 bg-[linear-gradient(110deg,transparent_38%,rgba(255,255,255,0.65)_50%,transparent_62%)] mix-blend-soft-light" style={{ transform: "translateX(-100%)" }} />
            <div className="relative flex h-full flex-col pt-3.5 pr-3.5 pb-[15px] pl-[18px]">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-serif text-[17px] leading-tight font-semibold">{brand}</span>
                <span className="text-[11.5px] leading-none font-extrabold tracking-[0.32em] uppercase [text-shadow:0_1px_0_rgba(255,255,255,0.75)]">{label}</span>
                <TierLadder name={name} tier={tier} tierSpend={tierSpend} notes={spendQualifiers(value).map((mark) => `${mark.why}.`)} onOpen={settle}>
                  <button type="button" aria-label={`Tier ladder for ${name}`} title="Tier ladder" className="grid size-[30px] shrink-0 place-items-center rounded-full bg-white/55 shadow-[inset_0_0_0_1px_rgba(0,0,0,0.1),0_1px_2px_rgba(0,0,0,0.12)] hover:bg-white/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1b1f27] pointer-coarse:size-10">
                    <Info aria-hidden className="size-[17px]" />
                  </button>
                </TierLadder>
              </div>
              <p className="mt-5 truncate font-serif text-[25px] leading-tight font-semibold [text-shadow:0_1px_0_rgba(255,255,255,0.6)]">{name}</p>
              {since ? <p className="mt-0.5 truncate text-[11px] font-semibold">{since}</p> : null}
              <div className="mt-auto">
                {next ? <>
                  <p className="mb-1.5 flex justify-between gap-2 text-[11px] font-bold">
                    <span className="tabular-nums">{formatMoney(Math.max(0, next.from - tierSpend))} to {next.name}</span>
                    <span className="font-semibold tabular-nums">{next.name} {formatMoney(next.from)}</span>
                  </p>
                  <div aria-hidden className="relative h-[7px] overflow-hidden rounded-full bg-[rgba(20,24,32,0.16)] shadow-[inset_0_1px_1px_rgba(0,0,0,0.18)]">
                    <span data-testid="tier-card-progress" className="absolute inset-y-0 left-0 rounded-full bg-[linear-gradient(90deg,#b4822b,#f3d58f_45%,#c99a3e)]" style={{ width: `${progress * 100}%` }} />
                  </div>
                </> : <p className="text-[11px] font-bold">Top tier</p>}
              </div>
            </div>
          </div>
          {/* The back, seen only while the card turns: it names no tier, since the tier before isn't known here. */}
          <div aria-hidden className="absolute inset-0 grid rotate-y-180 place-items-center overflow-hidden rounded-2xl bg-[#1f2633] px-6 text-center font-serif text-xl text-white/85 backface-hidden">
            {brand}
          </div>
        </div>
        <div ref={sparks} aria-hidden className="pointer-events-none absolute inset-0" />
      </div>
    </div>
  );
}
