import { resortTodayIso } from "convex/shared/time";
import { useEffect, useState } from "react";

/** The resort's business date, refreshed when the tab returns after midnight in Bangkok. */
export function useResortToday() {
  const [today, setToday] = useState(() => resortTodayIso());
  useEffect(() => {
    function refresh() {
      setToday(resortTodayIso());
    }
    document.addEventListener("visibilitychange", refresh);
    const timer = setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(timer);
    };
  }, []);
  return today;
}
