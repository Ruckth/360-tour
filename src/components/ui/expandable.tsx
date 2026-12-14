import { AnimatePresence, LazyMotion, domAnimation, useIsPresent, useReducedMotion } from "motion/react";
import * as m from "motion/react-m";
import type { ReactNode } from "react";

/** Quick start, soft landing: the curve Kokonut UI and cult-ui use for things that open. */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/**
 * Content that grows open in place under its trigger and folds away when it closes (after cult-ui's
 * Expandable). The trigger keeps its own `aria-expanded` / `aria-controls`. While it folds away the
 * leaving copy is inert and hidden from assistive tech, so focus and screen readers only meet the
 * open one. With reduced motion it appears and disappears without moving.
 * Put padding and borders on a child: this wrapper animates its height. It clips only while it moves,
 * so focus rings and shadows show once open, and focus moved in early can't leave it scrolled.
 */
export function ExpandableContent({ open, id, className, children }: {
  open: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  return (
    <LazyMotion features={domAnimation}>
      <AnimatePresence initial={false}>
        {open ? (
          <m.div
            key="content"
            id={id}
            className={className}
            initial={{ height: 0, opacity: 0, overflow: "hidden" }}
            animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }}
            exit={{ height: 0, opacity: 0, overflow: "hidden" }}
            transition={reduce ? { duration: 0 } : { height: { duration: 0.32, ease: EASE_OUT }, opacity: { duration: 0.2 } }}
          >
            <Leaving>{children}</Leaving>
          </m.div>
        ) : null}
      </AnimatePresence>
    </LazyMotion>
  );
}

/** One wrapper either way, so leaving doesn't remount the content. */
function Leaving({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  return <div inert={!present} aria-hidden={present ? undefined : true}>{children}</div>;
}
