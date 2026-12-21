import { useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { useMotionReady } from "@/components/ui/lazy-motion";
import { EASE_OUT } from "@/components/ui/expandable";
import { cn } from "@/lib/utils";
import type { FigureChange } from "./period-change";

const TONE = {
  good: "bg-emerald-50 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
  bad: "bg-red-50 text-red-700 dark:bg-red-400/15 dark:text-red-300",
  neutral: "bg-muted text-muted-foreground",
} as const;

/**
 * A figure's change against the previous period: an arrow and signed text ("+12%"), so it never
 * relies on colour; the sentence is read out. A new value fades in, still under reduced motion.
 * Render inside `MotionFeatures`.
 */
export function PeriodChange({ change, className }: { change: FigureChange | null | undefined; className?: string }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  if (!change) return null;
  const Icon = change.direction === "up" ? ArrowUpRight : change.direction === "down" ? ArrowDownRight : Minus;
  return (
    <m.span
      key={change.text}
      data-slot="period-change"
      data-direction={change.direction}
      initial={ready ? (reduce ? { opacity: 0 } : { opacity: 0, y: 3 }) : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduce ? 0.12 : 0.2, ease: EASE_OUT }}
      className={cn("inline-flex w-fit shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 align-middle font-sans text-xs font-semibold leading-4 tracking-normal tabular-nums", TONE[change.tone], className)}
    >
      <Icon aria-hidden className="size-3.5" />
      <span aria-hidden>{change.text}</span>
      <span className="sr-only">{change.spoken}</span>
    </m.span>
  );
}
