import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

const HOLD_MS = 1000;
const KEYS = new Set([" ", "Enter"]);
/** How far a held pointer may drift (px) before the hold is cancelled. */
const SLOP = 10;
type Phase = "idle" | "holding" | "busy" | "done";

export type HoldTone = "destructive" | "calm";

const PLAIN_BASE = "h-auto min-h-12 w-full whitespace-normal text-[15px] disabled:opacity-100 disabled:border-border disabled:text-muted-foreground";
/** The plain one-tap confirm that "Confirm without holding" brings back (an outline Button), per tone: money out is never primary. */
export const PLAIN_CONFIRM_TONE: Record<HoldTone, string> = {
  destructive: `${PLAIN_BASE} border-destructive/50 text-destructive hover:bg-destructive/5 hover:text-destructive`,
  calm: `${PLAIN_BASE} border-primary/50 text-primary hover:bg-primary/5 hover:text-primary`,
};
/** The red plain confirm, for voids and refunds. */
export const PLAIN_CONFIRM = PLAIN_CONFIRM_TONE.destructive;

/** Border, fill and text per tone. Calm is for an expected step (Mark paid), red for undoing money (voids, refunds). */
const TONE: Record<HoldTone, { face: string; fill: string; fillText: string }> = {
  destructive: { face: "border-destructive text-destructive", fill: "bg-destructive", fillText: "text-destructive-foreground" },
  calm: { face: "border-primary text-primary", fill: "bg-primary", fillText: "text-primary-foreground" },
};

/** For one-tap confirms next to a hold: a held Enter's repeats never activate them. */
export function ignoreKeyRepeat(event: KeyboardEvent) {
  if (event.repeat && KEYS.has(event.key)) event.preventDefault();
}

export type HoldButtonCopy = {
  /** Under the button while idle: how to use it. */
  hint: string;
  /** Announced once when a hold starts; the countdown after it is visual only. */
  holding: string;
  seconds: (seconds: string) => string;
  /** While onConfirm runs. */
  busy: string;
  /** After onConfirm succeeds. */
  done: string;
  /** A link under the hint that opens a plain confirm step instead, for screen-reader and switch users. */
  fallback?: string;
};

/** Focuses `target` when `when` becomes truthy and focus was dropped (on the body or a now-disabled control). */
export function useCatchFocus(target: RefObject<HTMLElement | null>, when: unknown) {
  useEffect(() => {
    const active = document.activeElement as HTMLButtonElement | null;
    if (when && (!active || active === document.body || active.disabled)) target.current?.focus();
  }, [target, when]);
}

/**
 * Confirms only after a 1 s hold (pointer, or Space/Enter held). Letting go early cancels and does nothing
 * (WCAG 2.5.2). The label never changes while held: a copy of it in the fill's foreground colour is clipped
 * to the fill, so every part of the text keeps its contrast. Sliding off, scrolling, the window losing focus,
 * becoming disabled or a new `resetKey` cancels too. onConfirm runs exactly once per hold; when it
 * returns false or throws (the action failed), the button resets. It stays focusable while busy
 * (aria-disabled), so focus never drops.
 */
export function HoldButton({ label, doneLabel, copy, tone = "destructive", disabled = false, resetKey, onConfirm, onFallback, className, ...rest }: {
  label: ReactNode;
  /** Red (the default) undoes money; calm (primary) confirms an expected step such as Mark paid. */
  tone?: HoldTone;
  doneLabel: ReactNode;
  copy: HoldButtonCopy;
  disabled?: boolean;
  /** What the hold confirms (say, the amount and reason): a change mid-hold cancels it, so it confirms only what was on screen. */
  resetKey?: unknown;
  onConfirm: () => Promise<boolean> | boolean | void;
  onFallback?: () => void;
  className?: string;
} & { [data: `data-${string}`]: string }) {
  const hintId = useId();
  const [phase, setPhase] = useState<Phase>("idle");
  // Handlers read the phase from here: a release right after the 1 s mark must see "busy", not a stale render.
  const now = useRef<Phase>("idle");
  const go = (next: Phase) => { now.current = next; setPhase(next); };
  // What holds it: a pointer's id, or the keyboard. Other pointers and the mouse during a key hold are ignored.
  const holder = useRef<number | "key" | null>(null);
  const [left, setLeft] = useState(HOLD_MS);
  const timers = useRef<{ done?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> }>({});
  const [stepped, setStepped] = useState(false);
  const origin = useRef({ x: 0, y: 0 });
  // The hold confirms with the onConfirm of its last render.
  const latest = useRef(onConfirm);
  useLayoutEffect(() => { latest.current = onConfirm; });
  const holding = phase === "holding";
  const full = phase !== "idle";
  // Busy and done keep the filled face even when the parent disables the button meanwhile.
  const off = disabled && phase === "idle";

  const clear = () => { clearTimeout(timers.current.done); clearInterval(timers.current.tick); timers.current = {}; };
  // Touches only refs and a state setter, so one function serves every render and the listeners below.
  const stop = useCallback(() => { if (now.current === "holding") { clear(); go("idle"); } }, []);
  useEffect(() => clear, []);
  // Becoming disabled or a new resetKey drops a running hold at once (a layout effect, so before its timer can fire).
  useLayoutEffect(() => stop(), [disabled, resetKey, stop]);
  // Switching apps or windows mid-hold cancels it (Safari sends no pointer event then).
  useEffect(() => {
    if (!holding) return;
    const hidden = () => { if (document.visibilityState === "hidden") stop(); };
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("blur", stop); document.removeEventListener("visibilitychange", hidden); };
  }, [holding, stop]);

  async function confirm() {
    clear();
    go("busy");
    let ok: boolean | void = false;
    try { ok = await latest.current(); } catch { ok = false; }
    go(ok === false ? "idle" : "done");
    if (ok !== false) navigator.vibrate?.(20);
  }
  function start(by: number | "key") {
    if (disabled || now.current !== "idle") return;
    holder.current = by;
    setStepped(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
    const t0 = Date.now();
    setLeft(HOLD_MS);
    go("holding");
    timers.current.tick = setInterval(() => setLeft(Math.max(0, HOLD_MS - (Date.now() - t0))), 100);
    timers.current.done = setTimeout(() => void confirm(), HOLD_MS);
  }
  const mine = (event: { pointerId: number }) => holder.current === event.pointerId;
  // Filling takes the full second (stepped with reduced motion); letting go slides back.
  const motion = {
    transitionProperty: "transform, clip-path",
    transitionDuration: holding ? `${HOLD_MS}ms` : phase === "idle" && !stepped ? "250ms" : "0ms",
    transitionTimingFunction: holding ? (stepped ? "steps(5, end)" : "linear") : "ease-out",
  };
  const text = phase === "done" ? <><Check aria-hidden className="size-4 shrink-0" />{doneLabel}</> : label;
  const face = "flex items-center justify-center gap-2 px-4 py-2 text-center";
  const colors = TONE[tone];

  return (
    <div className="grid gap-1.5">
      <button
        {...rest}
        type="button"
        disabled={off}
        aria-disabled={phase === "busy" || phase === "done" || undefined}
        aria-describedby={hintId}
        aria-busy={phase === "busy" || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0 || disabled || now.current !== "idle") return;
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not an active pointer */ }
          origin.current = { x: event.clientX, y: event.clientY };
          start(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (now.current !== "holding" || !mine(event)) return;
          // With pointer capture there is no pointerleave: check the drift and the button's box instead.
          const { x, y } = origin.current;
          const box = event.currentTarget.getBoundingClientRect();
          const outside = event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
          if (outside || Math.hypot(event.clientX - x, event.clientY - y) > SLOP) stop();
        }}
        onPointerUp={(event) => { if (mine(event)) stop(); }}
        onPointerCancel={(event) => { if (mine(event)) stop(); }}
        onLostPointerCapture={(event) => { if (mine(event)) stop(); }}
        onKeyDown={(event) => {
          if (!KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          if (!event.repeat) start("key");
        }}
        onKeyUp={(event) => { if (KEYS.has(event.key)) { event.preventDefault(); if (holder.current === "key") stop(); } }}
        onBlur={stop}
        onContextMenu={(event) => event.preventDefault()}
        className={cn(
          "relative grid min-h-12 w-full touch-manipulation select-none overflow-hidden rounded-xl border-[1.5px] bg-background text-[15px] font-semibold [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          colors.face,
          "cursor-pointer disabled:cursor-not-allowed aria-disabled:cursor-default",
          off && "border-border text-muted-foreground",
          className,
        )}
      >
        <span aria-hidden className={cn("absolute inset-0 origin-left", colors.fill)} style={{ ...motion, transform: `scaleX(${full ? 1 : 0})` }} />
        <span className={cn(face, "relative")}>{text}</span>
        {off ? null : <span aria-hidden className={cn(face, "absolute inset-0", colors.fillText)} style={{ ...motion, clipPath: `inset(0 ${full ? 0 : 100}% 0 0)` }}>{text}</span>}
      </button>
      <p id={hintId} className="min-h-[2lh] text-center text-xs text-muted-foreground text-pretty">
        {/* Only the phase is announced; the countdown beside it is visual. */}
        <span role="status">{holding ? copy.holding : phase === "busy" ? copy.busy : phase === "done" ? copy.done : copy.hint}</span>
        {holding ? <span aria-hidden> · {copy.seconds((left / 1000).toFixed(1))}</span> : null}
      </p>
      {copy.fallback && onFallback && phase === "idle" ? (
        <button type="button" onClick={onFallback} className="justify-self-center rounded px-3 py-1 pointer-coarse:min-h-11 text-xs font-medium text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          {copy.fallback}
        </button>
      ) : null}
    </div>
  );
}
