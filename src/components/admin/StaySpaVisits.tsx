import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortTodayIso } from "convex/shared/time";
import { appointmentStatus } from "@/lib/staff-bookings";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDateTime } from "@/shared/format/dates";
import { useStaffAccess } from "./staff-access";


/** The massages booked on this stay, each opening on the calendar, for someone who may open it. Nothing when there are none. */
export function StaySpaVisits({ bookingId, guestName }: { bookingId: Id<"bookings">; guestName: string }) {
  const spa = useStaffAccess().capabilities.services;
  // A failed read only leaves the list out: the stay works without it.
  const { data } = useQueryStatus(api.services.admin.stayVisits, spa ? { bookingId } : "skip");
  if (!data?.visits.length) return null;
  return (
    <section aria-label="Spa visits">
      <h3 className="text-sm font-semibold">Spa visits</h3>
      <ul className="divide-y divide-border">
        {data.visits.map((visit) => (
          <li key={visit._id}>
            <Link href={staffCalendarHref({ date: resortTodayIso(visit.start), appointmentId: visit._id })} className="flex min-h-11 flex-wrap items-center gap-x-3 py-1 text-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
              <span className="min-w-0 flex-1 wrap-anywhere">{visit.service}{visit.guestName === guestName ? "" : ` · ${visit.guestName}`}</span>
              <span className="text-muted-foreground tabular-nums">{staffDateTime(visit.start)}{visit.status === "booked" ? "" : ` · ${appointmentStatus(visit.status).label}`}</span>
            </Link>
          </li>
        ))}
      </ul>
      {data.more ? <p className="text-xs text-muted-foreground">There are more on the spa calendar.</p> : null}
    </section>
  );
}
