import { api } from "convex/_generated/api";
import { AnimatePresence, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import { EASE_OUT } from "@/components/ui/expandable";
import { MotionFeatures, useMotionReady } from "@/components/ui/lazy-motion";
import { useKeptQuery } from "@/shared/convex/kept-queries";

/**
 * How many referrals wait for a decision (the Overview's "N bookings need a decision"), or null while it
 * loads, when there are none, or when `enabled` is false (the query is skipped).
 */
export function useNeedsDecision(enabled = true) {
  const result = useKeptQuery(api.marketing.affiliateOverview.needsDecision, enabled ? {} : "skip");
  return result?.count ? result : null;
}

/**
 * A small count after a tab or nav label: "3", or "99+". It pops in when the count first appears and the
 * number rolls when it changes (instant with reduced motion). A screen reader hears "3 to decide".
 * `relative` holds its screen-reader label (absolutely placed) inside it: without a positioned ancestor
 * the label escapes a scrolling tab strip and widens the whole page on a phone.
 */
export function CountBadge({ count, more = false, label = "to decide" }: { count: number; more?: boolean; label?: string }) {
  const reduce = useReducedMotion();
  const ready = useMotionReady();
  const animate = ready && !reduce;
  const text = more ? `${count}+` : String(count);
  return (
    <MotionFeatures>
      <AnimatePresence initial={false}>
        {count > 0 ? (
          <m.span
            key="badge"
            data-slot="count-badge"
            data-count={text}
            className="relative inline-flex h-5 min-w-5 items-center justify-center overflow-hidden rounded-full bg-amber-500/15 px-1.5 text-[11px] font-semibold leading-none text-amber-800 tabular-nums dark:bg-amber-400/15 dark:text-amber-300"
            initial={animate ? { opacity: 0, scale: 0.6 } : false}
            animate={{ opacity: 1, scale: 1 }}
            exit={animate ? { opacity: 0, scale: 0.6 } : { opacity: 0, transition: { duration: 0 } }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
          >
            <AnimatePresence initial={false} mode="wait">
              <m.span
                key={text}
                className="block"
                initial={animate ? { y: "-70%", opacity: 0 } : false}
                animate={{ y: 0, opacity: 1 }}
                exit={animate ? { y: "70%", opacity: 0 } : { opacity: 0, transition: { duration: 0 } }}
                transition={{ duration: 0.16, ease: EASE_OUT }}
              >
                {text}
              </m.span>
            </AnimatePresence>
            <span className="sr-only"> {label}</span>
          </m.span>
        ) : null}
      </AnimatePresence>
    </MotionFeatures>
  );
}
