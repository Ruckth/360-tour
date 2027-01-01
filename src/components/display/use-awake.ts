import { useEffect } from "react";

/**
 * Keeps the screen on while `on` and the page is in front. The browser lets go whenever the page is hidden, so it is
 * asked again on coming back. Where it can't, or says no (battery saver), nothing happens.
 */
export function useAwake(on: boolean) {
  useEffect(() => {
    if (!on || !("wakeLock" in navigator)) return;
    let held: WakeLockSentinel | null = null;
    let left = false;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock.request("screen").then((lock) => {
        if (left) return lock.release();
        held = lock;
      }).catch(() => undefined);
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      left = true;
      document.removeEventListener("visibilitychange", ask);
      void held?.release().catch(() => undefined);
    };
  }, [on]);
}
