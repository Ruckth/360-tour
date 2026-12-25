import { useRef, useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import { errorText } from "@/shared/format/errors";
import { useBookingMoved } from "../../page/booking-moved";
import type { VisitData } from "../../types";

type Head = { visit: string; seen: { customerId: Id<"customers"> | null; booking: string; revision: number }; operationKey: string };

/**
 * One write at a time on a visit. A second tap while saving does nothing; sending the same thing again
 * after a failure reuses its operation key, so it is saved once. Mount it per visit and customer.
 */
export function useVisitWrite(visit: Pick<VisitData, "key" | "booking" | "revision">, customerId: Id<"customers"> | null) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const moved = useBookingMoved();
  const attempt = useRef<{ what: string; key: string } | null>(null);
  async function write(what: unknown, send: (head: Head) => Promise<{ revision: number }>) {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    const wanted = JSON.stringify(what);
    if (attempt.current?.what !== wanted) attempt.current = { what: wanted, key: crypto.randomUUID() };
    try {
      // Only the page's revision: a new record (another service) starts over. The page has ours once a save resolves.
      await send({ visit: visit.key, seen: { customerId, booking: visit.booking, revision: visit.revision }, operationKey: attempt.current.key });
      attempt.current = null;
      return true;
    } catch (failure) {
      moved(failure);
      setError(errorText(failure, "Couldn’t save. Try again."));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { write, busy, error };
}
