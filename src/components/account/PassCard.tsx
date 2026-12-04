import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type PassTone = "member" | "voucher" | "package" | "credit";

/**
 * Card faces use dark grounds with light text (credit: light ground, dark text). Each pairing keeps
 * at least 4.5:1 contrast for the small uppercase labels, not just the large figures.
 */
const TONE: Record<PassTone, string> = {
  member: "bg-[linear-gradient(135deg,#0c1b2e,#173252_55%,#1f4266)] text-[#fffaf0]",
  voucher: "bg-[linear-gradient(135deg,#0d2f38,#164852_55%,#1d5453)] text-[#fffaf0]",
  package: "bg-[linear-gradient(135deg,#21362b,#324d3b_60%,#3b5639)] text-[#fffaf0]",
  credit: "bg-[linear-gradient(135deg,#f3e7cc,#e6d3ab_60%,#dcc497)] text-[#1c2740]",
};

type PassCardProps = {
  /** Stable id for aria-controls. */
  id: string;
  /** Accessible name of the card group, e.g. "Spa package, card 2 of 4". */
  label: string;
  tone: PassTone;
  front: ReactNode;
  back: ReactNode;
  flipped: boolean;
  onFlippedChange: (flipped: boolean) => void;
  labels: { flip: string; unflip: string; showingFront: string; showingBack: string };
  onSwipe?: (direction: -1 | 1) => void;
  className?: string;
};

/**
 * A wallet pass with a front and a reverse. Flip with the visible face's button (keyboard and
 * screen readers) or by tapping the card surface (touch). Only the visible face is reachable: the
 * hidden face is `inert`. Reduced motion swaps the turn for an instant change.
 */
export function PassCard({ id, label, tone, front, back, flipped, onFlippedChange, labels, onSwipe, className }: PassCardProps) {
  const frontButton = useRef<HTMLButtonElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const moveFocus = useRef(false);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  // Announce only a flip the guest made, never the initial face.
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    (flipped ? backButton : frontButton).current?.focus({ preventScroll: true });
  }, [flipped]);

  function toggle(focus: boolean) {
    moveFocus.current = focus;
    setAnnouncement(flipped ? labels.showingFront : labels.showingBack);
    onFlippedChange(!flipped);
  }

  // A tap on the card body flips it; taps on links and buttons inside a face keep their own action.
  function surfaceClick(event: MouseEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("a,button,input,select,textarea,[role=button]")) return;
    toggle(document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement));
  }

  const flipButton = (side: "front" | "back") => (
    <button
      ref={side === "front" ? frontButton : backButton}
      type="button"
      onClick={() => toggle(true)}
      aria-controls={`${id}-faces`}
      aria-expanded={flipped}
      aria-label={side === "front" ? labels.flip : labels.unflip}
      className={cn(
        "relative inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-bold tracking-wide",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current",
        tone === "credit"
          ? "border-[#1c2740]/40 bg-white/60 text-[#1c2740] hover:bg-white/80"
          : "border-white/60 bg-[#09121e]/60 text-[#fffaf0] hover:bg-[#09121e]/75",
      )}
    >
      <RefreshCw className="size-4" aria-hidden="true" />
      <span aria-hidden="true">{side === "front" ? labels.flip : labels.unflip}</span>
    </button>
  );

  return (
    <div role="group" aria-label={label} className={cn("[perspective:1400px] [touch-action:pan-y]", className)} data-testid="pass-card" data-flipped={flipped}>
      <div
        id={`${id}-faces`}
        onClick={surfaceClick}
        onTouchStart={onSwipe && (event => {
          const touch = event.touches.length === 1 ? event.touches[0] : null;
          touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
        })}
        onTouchCancel={onSwipe && (() => { touchStart.current = null; })}
        onTouchEnd={onSwipe && (event => {
          const start = touchStart.current;
          const end = event.changedTouches[0];
          touchStart.current = null;
          if (!start || !end) return;
          const dx = end.clientX - start.x;
          if (Math.abs(dx) >= 55 && Math.abs(dx) > 1.5 * Math.abs(end.clientY - start.y)) {
            onSwipe(dx < 0 ? 1 : -1);
          }
        })}
        className={cn(
          "relative aspect-[1.586] cursor-pointer rounded-2xl shadow-[0_18px_36px_-18px_rgb(12_23_36/0.55)] [transform-style:preserve-3d] [container-type:inline-size]",
          "motion-safe:transition-transform motion-safe:duration-700 motion-safe:ease-out",
          flipped && "[transform:rotateY(180deg)]",
        )}
      >
        <Face tone={tone} hidden={flipped} action={flipButton("front")}>{front}</Face>
        <Face tone={tone} hidden={!flipped} action={flipButton("back")} back>{back}</Face>
      </div>
      <p className="sr-only" aria-live="polite">{announcement}</p>
    </div>
  );
}

function Face({ tone, hidden, back, action, children }: { tone: PassTone; hidden: boolean; back?: boolean; action: ReactNode; children: ReactNode }) {
  return (
    <div
      inert={hidden}
      aria-hidden={hidden || undefined}
      data-face={back ? "back" : "front"}
      style={tone === "member" && !back ? {
        backgroundImage: `radial-gradient(ellipse 100% 100% at 0% 0%, rgb(9 18 30 / .56), transparent),
          radial-gradient(ellipse 100% 110% at 100% 100%, rgb(9 18 30 / .84), transparent),
          linear-gradient(180deg, rgb(9 18 30 / .78), rgb(9 18 30 / .64) 22%, transparent 44% 46%, rgb(9 18 30 / .62) 62%, rgb(9 18 30 / .86)),
          url("/account-pool.webp")`,
        backgroundSize: "cover",
        backgroundPosition: "60% 58%",
      } : undefined}
      className={cn(
        "absolute inset-0 overflow-hidden rounded-2xl [backface-visibility:hidden] [-webkit-backface-visibility:hidden]",
        back && "[transform:rotateY(180deg)]",
        TONE[tone],
      )}
    >
      <div className="relative flex h-full flex-col justify-between gap-2 p-[6cqw]">
        <div className="absolute right-[5cqw] top-[5cqw] z-10">{action}</div>
        {children}
      </div>
    </div>
  );
}
