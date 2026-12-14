import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/components/ui/expandable";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";
import { cn } from "@/lib/utils";

/** Press and hold − or +: wait, then repeat faster and faster (Kokonut UI's Cart Button). */
const HOLD_DELAY = 380;
const REPEAT_FIRST = 150;
const REPEAT_FASTEST = 55;
/** How long the "at most" message stays up. */
const LIMIT_FOR = 1600;
/** A small "no" shake. Two copies, flipped on each press, so a repeat press shakes again. */
const SHAKE = { rest: { x: 0 }, a: { x: [0, 3, -3, 2, 0], transition: { duration: 0.3 } }, b: { x: [0, 3, -3, 2, 0], transition: { duration: 0.3 } } };

function nextStepUp(value: number, min: number, step: number): number {
  if (value < min) return min;
  return min + (Math.floor((value - min) / step) + 1) * step;
}

function nextStepDown(value: number, min: number, step: number): number {
  return Math.max(min, min + (Math.ceil((value - min) / step) - 1) * step);
}

/**
 * − count + for a whole number (after Kokonut UI's Cart Button). Holding a button repeats,
 * the count rolls up or down as it changes, and + never moves, so repeated taps land in one place.
 * At the most, + stays pressable and says why it stopped (`limitMessage`) instead of going dead.
 * Screen readers can read the count in place; announcing changes is left to the caller's status line.
 */
export function QuantityStepper({
  value,
  min = 0,
  max,
  step = 1,
  formatValue,
  onChange,
  decreaseLabel,
  increaseLabel,
  limitMessage,
  className,
}: {
  value: number;
  min?: number;
  max: number;
  /** Positive whole-number increment applied per tap or hold repeat. Default: 1. */
  step?: number;
  /** Formats the displayed and announced count (e.g. `v => \`\${v} min\``). Default: `String`. */
  formatValue?: (value: number) => string;
  onChange: (next: number) => void;
  /** Accessible names, e.g. "Remove child" and "Add child". */
  decreaseLabel: string;
  increaseLabel: string;
  /** Shown and announced when + is pressed at the most, e.g. "Pool Villa hosts up to 6 guests." */
  limitMessage?: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  // Before Motion's features load, new numbers and the message appear as they are (no `initial`).
  const ready = useMotionReady();
  const [shake, setShake] = useState<keyof typeof SHAKE>("rest");
  // The latest count: ahead of the next render while a hold repeats, synced when the caller's lands.
  const current = useRef(value);
  useEffect(() => {
    current.current = value;
  }, [value]);
  const [direction, setDirection] = useState(1);
  const [limitShown, setLimitShown] = useState(false);
  const limitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(limitTimer.current), []);

  const showLimit = () => {
    if (!limitMessage) return;
    setLimitShown(true);
    clearTimeout(limitTimer.current);
    limitTimer.current = setTimeout(() => setLimitShown(false), LIMIT_FOR);
    if (!reduce) setShake((last) => (last === "a" ? "b" : "a"));
  };

  const increment = Number.isInteger(step) && step > 0 ? step : 1;

  /** One step snapped to the `min + k * increment` grid; false when it can't happen, which ends a hold. */
  const applyStep = (by: 1 | -1) => {
    if (by > 0) {
      const next = nextStepUp(current.current, min, increment);
      if (next > max) {
        showLimit();
        return false;
      }
      current.current = next;
      setDirection(by);
      onChange(next);
      return true;
    }
    if (current.current <= min) return false;
    const next = nextStepDown(current.current, min, increment);
    current.current = next;
    setDirection(by);
    onChange(next);
    return true;
  };

  const atMax = nextStepUp(value, min, increment) > max;
  const format = formatValue ?? String;
  const formattedValue = format(value);
  const maxFormatted = format(max);
  const minFormatted = format(min);

  return (
    <MotionFeatures>
      <m.div variants={SHAKE} initial={false} animate={shake} className={cn("relative flex items-center gap-2", className)}>
        <HoldButton label={decreaseLabel} disabled={value <= min} onStep={() => applyStep(-1)}>
          <Minus aria-hidden className="size-4" />
        </HoldButton>
        {/* The rolling copy is visual only (two can overlap mid-roll); this one is what's read. */}
        <span className="sr-only">{formattedValue}</span>
        <span
          aria-hidden
          className={cn(
            "relative grid h-7 min-w-7 place-items-center overflow-hidden text-lg font-semibold whitespace-nowrap tabular-nums",
            formatValue ? "px-1" : undefined,
          )}
        >
          <AnimatePresence initial={false} custom={direction}>
            <m.span
              key={value}
              custom={direction}
              data-stepper-value="true"
              className="col-start-1 row-start-1 whitespace-nowrap"
              variants={{
                enter: (dir: number) => ({ y: reduce ? 0 : `${dir * 70}%`, opacity: 0 }),
                center: { y: 0, opacity: 1 },
                leave: (dir: number) => ({ y: reduce ? 0 : `${dir * -70}%`, opacity: 0 }),
              }}
              initial={ready ? "enter" : false}
              animate="center"
              exit="leave"
              transition={{ duration: reduce ? 0 : 0.22, ease: EASE_OUT }}
            >
              {formattedValue}
            </m.span>
          </AnimatePresence>
          {/* Invisible sizers reserve the widest bound so the + button never shifts mid-hold. */}
          {formatValue || Math.max(maxFormatted.length, minFormatted.length) > 2 ? (
            <>
              <span className="invisible col-start-1 row-start-1 whitespace-nowrap" data-stepper-sizer="max">
                {maxFormatted}
              </span>
              {minFormatted.length > maxFormatted.length ? (
                <span className="invisible col-start-1 row-start-1 whitespace-nowrap" data-stepper-sizer="min">
                  {minFormatted}
                </span>
              ) : null}
            </>
          ) : null}
        </span>
        <HoldButton label={increaseLabel} softDisabled={atMax} onStep={() => applyStep(1)}>
          <Plus aria-hidden className="size-4" />
        </HoldButton>
        <AnimatePresence>
          {limitShown && limitMessage ? (
            <m.span
              key="limit"
              initial={ready ? { opacity: 0, y: -4 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reduce ? 0 : 0.18 }}
              className="pointer-events-none absolute top-full right-0 z-10 mt-1.5 w-max max-w-64 rounded-md bg-foreground px-2 py-1 text-xs font-medium text-background shadow-md"
            >
              {limitMessage}
            </m.span>
          ) : null}
        </AnimatePresence>
        {/* Always in the tree, so the message is announced when it appears. */}
        <span role="status" className="sr-only">{limitShown ? limitMessage : ""}</span>
      </m.div>
    </MotionFeatures>
  );
}

/**
 * A step button that repeats while held. A tap (or Enter / Space) steps once on click; a hold starts
 * repeating after a pause, and the pointer click that ends the hold is swallowed. `softDisabled` keeps the
 * button pressable but marked disabled, so pressing it can explain why.
 */
function HoldButton({ label, disabled, softDisabled, onStep, children }: {
  label: string;
  disabled?: boolean;
  softDisabled?: boolean;
  onStep: () => boolean;
  children: ReactNode;
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const repeated = useRef(false);
  // A hold keeps stepping with the latest props (limits, onChange), not the ones from when it began.
  const latestStep = useRef(onStep);
  useEffect(() => {
    latestStep.current = onStep;
  });
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const start = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || softDisabled) return;
    repeated.current = false;
    stop();
    let delay = REPEAT_FIRST;
    const repeat = () => {
      if (!latestStep.current()) return;
      repeated.current = true;
      delay = Math.max(REPEAT_FASTEST, delay * 0.8);
      timer.current = setTimeout(repeat, delay);
    };
    timer.current = setTimeout(repeat, HOLD_DELAY);
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="icon"
      className="size-11 touch-manipulation select-none [-webkit-touch-callout:none] aria-disabled:opacity-45"
      aria-label={label}
      aria-disabled={softDisabled || undefined}
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      // Focus or the pointer going elsewhere (alt-tab, a system gesture) ends a hold too.
      onLostPointerCapture={stop}
      onBlur={stop}
      onContextMenu={(event) => event.preventDefault()}
      onClick={(event) => {
        const endsHold = repeated.current;
        repeated.current = false;
        // A hold can end with no click (a touch long-press, or the button disabling at the least),
        // so a keyboard press (detail 0) always steps; only a pointer click right after a hold is swallowed.
        if (endsHold && event.detail > 0) return;
        onStep();
      }}
    >
      {children}
    </Button>
  );
}
