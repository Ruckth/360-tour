import { LazyMotion } from "motion/react";
import { useSyncExternalStore, type ReactNode } from "react";

let ready = false;
const listeners = new Set<() => void>();
let loading: Promise<typeof import("./motion-features").default> | undefined;

/** One fetch for every caller; tells `useMotionReady` when it lands. */
function loadFeatures() {
  loading ??= import("./motion-features").then((module) => {
    ready = true;
    for (const listener of listeners) listener();
    return module.default;
  });
  return loading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Motion for `m` components, with the animation features (`domAnimation`) in their own chunk that
 * loads after first render (Motion's documented async LazyMotion), so a page pays only for `m`.
 * `strict` throws if a full `motion` component sneaks in and pulls everything back.
 */
export function MotionFeatures({ children }: { children: ReactNode }) {
  return <LazyMotion features={loadFeatures} strict>{children}</LazyMotion>;
}

/**
 * False until the features have loaded. Until then `m` components render their target styles but
 * can't animate, so callers render the end state at once (no `initial`) and do their own
 * "finished" work, instead of leaving content stuck at its starting frame.
 */
export function useMotionReady() {
  return useSyncExternalStore(subscribe, () => ready, () => false);
}
