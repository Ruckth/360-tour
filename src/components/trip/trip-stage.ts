import { useEffect, useState } from "react";
import type { TripStay } from "./TripPage";

type Staged = Pick<TripStay, "stage" | "startsAt" | "endsAt">;

/**
 * The stage an open My trip page has reached. Convex answers again only when the stay changes, so a page left open
 * past check-in or check-out goes on by itself, from the times the server gave. Wording only, and only forward: a
 * recorded check-in or check-out and a cancelled stay stand as the server said, and what is owed is always its answer.
 */
export function stageAt({ stage, startsAt, endsAt }: Staged, now: number): TripStay["stage"] {
  if (stage === "cancelled" || stage === "after") return stage;
  if (endsAt !== undefined && now >= endsAt) return "after";
  return startsAt !== undefined && now >= startsAt ? "during" : stage;
}

const EVERY_MS = 60_000;

/** The time, minute by minute, and at once when the guest comes back to the page. */
export function useMinute() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const timer = setInterval(refresh, EVERY_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return now;
}
