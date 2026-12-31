import { useEffect, useMemo, useRef, useState } from "react";

/**
 * The value as it was when a finger or the mouse went down, until its click has been handled: an answer that arrives
 * in between never moves a place, or changes what a button does, under the finger.
 */
export function useStill<T>(value: T): T {
  const latest = useRef(value), [held, setHeld] = useState<{ value: T } | null>(null);
  useEffect(() => { latest.current = value; });
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const release = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => setHeld(null), ms);
    };
    const down = () => {
      clearTimeout(timer);
      setHeld({ value: latest.current });
    };
    // The click comes after the finger is up; without one (a scroll, a drag) it is let go a moment later.
    const up = () => release(350), click = () => release(0);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("click", click, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("click", click, true);
    };
  }, []);
  return held ? held.value : value;
}

const QUARTER = 15 * 60_000;
/** Now, told again whenever a quarter hour begins, since a start that has passed can't be booked. */
export function useQuarterHour(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      clearTimeout(timer);
      const at = Date.now();
      setNow((before) => Math.floor(before / QUARTER) === Math.floor(at / QUARTER) ? before : at);
      timer = setTimeout(tick, QUARTER - (at % QUARTER) + 50);
    };
    tick();
    // Timers stand still while a tablet sleeps.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

/** The same value until it says something else, so what hangs on it is worked out only then. */
export function useSame<T>(value: T): T {
  const key = JSON.stringify(value);
  return useMemo(() => JSON.parse(key) as T, [key]);
}
