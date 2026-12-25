import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useMemo, useState } from "react";
import type { useQuery } from "convex/react";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { useQueryStatus } from "@/shared/convex/use-query-status";

export type PageData = NonNullable<ReturnType<typeof useQuery<typeof api.visits.visit.open>>>;

/**
 * visits/visit:open, live, for one visit at a time: the header above the tabs and the Visit tab read the
 * same answer. An address that names no visit keeps the one it first showed: finishing it would otherwise
 * move the page to the customer's next one under the person's hand. A failed read is handed back, so the
 * tabs that don't need it stay.
 *
 * `visit.booking` stays what this visit opened with, until `acceptBooking` is told what it is now
 * (./booking-moved): everything saved on the page says so that the person knew.
 */
export function usePageData(customerId: Id<"customers"> | null, asked: string | undefined): { data: PageData | undefined; moved: boolean; error: Error | undefined; acceptBooking: (booking: string) => void } {
  const [held, setHeld] = useState<{ customerId: Id<"customers"> | null; visit: string; booking: string; data: PageData }>();
  const same = held?.customerId === customerId;
  const key = asked ?? (same ? held.visit : undefined);
  const read = useQueryStatus(api.visits.visit.open, useForToday(customerId ? { customerId, ...(key ? { visit: key } : {}) } : { visit: key! }));
  const data = read.data;
  /** The address it was noticed at, so the notice goes with the next one. */
  const [moved, setMoved] = useState<{ asked: string | undefined } | null>(null);
  if (data && (data.visit ? !same || held.data !== data : same && held.visit === key)) {
    // The visit on screen is no longer this customer's, or is someone else's now.
    const before = same && held.visit === key ? held.data.visit?.customerId : null;
    if (before && (data.visit?.key !== key || data.visit?.customerId !== before)) setMoved({ asked });
    if (data.visit) {
      const still = same && held.visit === data.visit.key && held.data.visit?.customerId === data.visit.customerId;
      setHeld({ customerId, visit: data.visit.key, booking: still ? held.booking : data.visit.booking, data });
    }
    else setHeld(undefined);
  }
  const acceptBooking = useCallback((booking: string) => setHeld((now) => now && { ...now, booking }), []);
  // While the same visit is asked for by its key, what is on screen stays.
  const live = read.error ? undefined : data ?? (same && held.visit === key ? held.data : undefined);
  const booking = held && live && held.data === live ? held.booking : undefined;
  return {
    data: useMemo(() => live?.visit && booking !== undefined && booking !== live.visit.booking ? { ...live, visit: { ...live.visit, booking } } : live, [live, booking]),
    acceptBooking,
    moved: !!moved && moved.asked === asked,
    error: read.error,
  };
}
