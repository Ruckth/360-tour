import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import { staffDateTime, staffTime } from "@/shared/format/dates";
import { resortTodayIso } from "convex/shared/time";

type Hold = { until: number | null | undefined; payingUntil: number | null | undefined };

/**
 * "Held for the guest until 14:32", with the minutes left; nothing once the hold is over. "Guest paying" only while
 * a payment they started is open.
 */
export function HeldForGuest({ until, payingUntil, className }: Hold & { className?: string }) {
  const now = useNow();
  if (!until || until <= now) return null;
  const time = resortTodayIso(until) === resortTodayIso(now) ? staffTime(until) : staffDateTime(until);
  const minutes = Math.ceil((until - now) / 60_000);
  return (
    <p className={cn("rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100", className)}>
      {(payingUntil ?? 0) > now ? `Guest paying on the website · free again ${time} if unpaid` : `Held for the guest until ${time}`}
      <span className="tabular-nums"> · {minutes < 60 ? `${minutes} min left` : `${Math.floor(minutes / 60)} h ${minutes % 60} min left`}</span>
    </p>
  );
}

/** The same for dates staff can't have: says when they are free again, and nothing when something else has them. */
export function HeldDates(stay: { propertyId: Id<"properties">; checkIn: string; checkOut: string; excludeBookingId?: Id<"bookings"> }) {
  const { data } = useQueryStatus(api.bookings.admin.datesHeldUntil, stay);
  return <HeldForGuest until={data?.until} payingUntil={data?.payingUntil} />;
}

/** The hold on a calendar bar, where only a few words fit. */
export function HeldShort({ until, payingUntil }: { until: number; payingUntil: number | null }) {
  const now = useNow();
  if (until <= now) return null;
  const minutes = Math.ceil((until - now) / 60_000);
  return <>{(payingUntil ?? 0) > now ? "Paying now" : "Held"} · {minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`}</>;
}
