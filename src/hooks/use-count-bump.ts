import { useEffect, useRef } from "react";

// Up to 1.35× in 240 ms with an overshoot ease, then back the same way.
const OVERSHOOT = "cubic-bezier(.34,1.56,.64,1)";
const BUMP: Keyframe[] = [
  { transform: "scale(1)", easing: OVERSHOOT },
  { transform: "scale(1.35)", easing: OVERSHOOT },
  { transform: "scale(1)" },
];

/**
 * A ref for a count's element: it gives one small bump each time `count` goes up within the same
 * `scope` (Checkout passes its sale id). The first count seen for a scope never bumps, nor does a
 * decrease, nor any count while `scope` is null (the order is still loading, so it isn't known yet).
 * A new bump restarts one still playing; with reduced motion there is none.
 */
export function useCountBump<T extends HTMLElement>(scope: number | null, count: number) {
  const ref = useRef<T>(null);
  const shown = useRef<{ scope: number; count: number } | null>(null);
  const playing = useRef<Animation | null>(null);
  useEffect(() => {
    if (scope === null) return;
    const last = shown.current;
    shown.current = { scope, count };
    if (last?.scope !== scope || count <= last.count) return;
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    playing.current?.cancel();
    playing.current = el.animate(BUMP, { duration: 480 });
    // Cancelling rejects `finished`; browsers mark that as handled, test DOMs may not.
    playing.current.finished.catch(() => {});
  }, [scope, count]);
  return ref;
}
