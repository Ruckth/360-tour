import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

const HOLD_MS = 1000;
const KEYS = new Set([" ", "Enter"]);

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

/**
 * Confirms only after a 1 s hold (pointer, or Space/Enter held). Letting go early cancels and does nothing
 * (WCAG 2.5.2). The label never changes while held: a white copy of it is clipped to the red fill, so the
 * text is red on white or white on red at every point. onConfirm runs exactly once per hold; when it
 * resolves false (the action failed), the button resets.
 */
export function HoldButton({ label, doneLabel, copy, disabled = false, onConfirm, onFallback, className, ...rest }: {
  label: ReactNode;
  doneLabel: ReactNode;
  copy: HoldButtonCopy;
  disabled?: boolean;
  onConfirm: () => Promise<boolean> | boolean | void;
  onFallback?: () => void;
  className?: string;
} & { [data: `data-${string}`]: string }) {
  const hintId = useId();
  const [phase, setPhase] = useState<"idle" | "holding" | "busy" | "done">("idle");
  const [left, setLeft] = useState(HOLD_MS);
  const timers = useRef<{ done?: ReturnType<typeof setTimeout>; tick?: ReturnType<typeof setInterval> }>({});
  const [stepped, setStepped] = useState(false);
  // The hold confirms with the props of its last render, and not when it became disabled meanwhile.
  const latest = useRef({ disabled, onConfirm });
  useEffect(() => { latest.current = { disabled, onConfirm }; });
  const holding = phase === "holding";
  const full = phase !== "idle";
  // Busy and done keep the red face even when the parent disables the button meanwhile.
  const off = disabled && phase === "idle";

  const clear = () => { clearTimeout(timers.current.done); clearInterval(timers.current.tick); timers.current = {}; };
  useEffect(() => clear, []);

  async function confirm() {
    clear();
    if (latest.current.disabled) { setPhase("idle"); return; }
    setPhase("busy");
    const ok = await Promise.resolve(latest.current.onConfirm()).catch(() => false);
    setPhase(ok === false ? "idle" : "done");
    if (ok !== false) navigator.vibrate?.(20);
  }
  function start() {
    if (disabled || phase !== "idle") return;
    setStepped(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
    const t0 = Date.now();
    setLeft(HOLD_MS);
    setPhase("holding");
    timers.current.tick = setInterval(() => setLeft(Math.max(0, HOLD_MS - (Date.now() - t0))), 100);
    timers.current.done = setTimeout(() => void confirm(), HOLD_MS);
  }
  function stop() {
    if (phase !== "holding") return;
    clear();
    setPhase("idle");
  }
  // Filling takes the full second (stepped with reduced motion); letting go slides back.
  const motion = {
    transitionProperty: "transform, clip-path",
    transitionDuration: holding ? `${HOLD_MS}ms` : phase === "idle" ? "250ms" : "0ms",
    transitionTimingFunction: holding ? (stepped ? "steps(5, end)" : "linear") : "ease-out",
  };
  const text = phase === "done" ? <><Check aria-hidden className="size-4 shrink-0" />{doneLabel}</> : label;
  const face = "flex items-center justify-center gap-2 px-4 py-2 text-center";

  return (
    <div className="grid gap-1.5">
      <button
        {...rest}
        type="button"
        disabled={off || phase === "busy" || phase === "done"}
        aria-describedby={hintId}
        aria-busy={phase === "busy" || undefined}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not an active pointer */ }
          start();
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onLostPointerCapture={stop}
        onKeyDown={(event) => { if (KEYS.has(event.key)) { event.preventDefault(); if (!event.repeat) start(); } }}
        onKeyUp={(event) => { if (KEYS.has(event.key)) { event.preventDefault(); stop(); } }}
        onBlur={stop}
        onContextMenu={(event) => event.preventDefault()}
        className={cn(
          "relative grid min-h-12 w-full touch-none select-none overflow-hidden rounded-xl border-[1.5px] border-destructive bg-background text-[15px] font-semibold text-destructive [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          "disabled:cursor-not-allowed enabled:cursor-pointer",
          off && "border-border text-muted-foreground",
          className,
        )}
      >
        <span aria-hidden className="absolute inset-0 origin-left bg-destructive" style={{ ...motion, transform: `scaleX(${full ? 1 : 0})` }} />
        <span className={cn(face, "relative")}>{text}</span>
        {off ? null : <span aria-hidden className={cn(face, "absolute inset-0 text-white")} style={{ ...motion, clipPath: `inset(0 ${full ? 0 : 100}% 0 0)` }}>{text}</span>}
      </button>
      <p id={hintId} role="status" className="min-h-[2lh] text-center text-xs text-muted-foreground text-pretty">
        {holding ? <>{copy.holding}<span aria-hidden> · {copy.seconds((left / 1000).toFixed(1))}</span></> : phase === "busy" ? copy.busy : phase === "done" ? copy.done : copy.hint}
      </p>
      {copy.fallback && onFallback && phase === "idle" ? (
        <button type="button" onClick={onFallback} className="justify-self-center rounded px-2 py-1 text-xs font-medium text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          {copy.fallback}
        </button>
      ) : null}
    </div>
  );
}
