import { visitKey } from "convex/shared/visitKey";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { serviceWithAddOnsLabel } from "@/lib/service-options";
import { appointmentGuestLabel } from "@/lib/staff-bookings";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { staffTime } from "@/shared/format/dates";
import { displayDate, stayBalance } from "../admin-bookings-shared";
import { customerPath } from "../customers/customer-ui";
import { PageLink, useTodayLinks } from "../customers/PageLink";
import { TierBadge } from "../customers/TierBadge";
import { useArrivalProfiles } from "../customers/useGuestProfiles";
import { useMayBook } from "../may-book";
import { ArrivalExtras } from "../StayExtras";
import { useStaffAccess } from "../staff-access";
import { dueSince, type todayGroups } from "../TodayStrip";

type Groups = ReturnType<typeof todayGroups>;
type Stay = Groups["arriving"][number];
type Appointment = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.services.admin.listSchedule>["appointments"][number];

/** A day longer than this folds, so the next list is a short scroll away. */
const SHOWN = 8;
const LINK = "inline-flex min-h-11 items-center text-xs font-medium underline underline-offset-4";

/** One list of the day: every row, folded after a few with "Show all 14". Nothing at all for an empty one. `add`: one more of these. */
function List<T>({ title, heading, add, rows, children }: { title: string; heading?: ReactNode; add?: { label: string; href: Parameters<typeof Link>[0]["href"] }; rows: readonly T[]; children: (row: T) => ReactNode }) {
  const [all, setAll] = useState(false);
  if (!rows.length && !heading && !add) return null;
  return (
    <section aria-label={title} className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-sm font-semibold">{heading ?? <>{title} <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span></>}</h2>
        {add ? <Link href={add.href} className={`${LINK} -my-3`}>{add.label}</Link> : null}
      </div>
      <ul className="-mx-3 divide-y divide-border sm:-mx-4">{(all ? rows : rows.slice(0, SHOWN)).map(children)}</ul>
      {!all && rows.length > SHOWN ? <Button variant="ghost" className="-ms-4 min-h-11" aria-label={`Show all ${rows.length}: ${title}`} onClick={() => setAll(true)}>Show all {rows.length}</Button> : null}
    </section>
  );
}

const bookingHref = (stay: Stay) => `/admin/hotel?booking=${encodeURIComponent(stay._id)}` as const;
const name = (value: string) => <span className="block wrap-anywhere">{value}</span>;
const amount = (stay: Stay) => <span className="tabular-nums">{formatMoney(stayBalance(stay), stay.currency)}</span>;

/** Who arrives, who leaves, who owes, and the spa's next appointments, from what Today has already read. */
export function DayLists({ groups, villas, today, lateDay, appointments, open, dayStart }: {
  groups: Groups | null;
  villas: ReadonlyMap<string, string>;
  today: string;
  lateDay: string;
  /** Upcoming appointments, and how many are still open today; undefined without Spa or while loading. */
  appointments: Appointment[] | undefined;
  open: number | undefined;
  dayStart: number;
}) {
  const visitOn = useStaffAccess().customerSwitches?.visit === true;
  const linkOf = useTodayLinks(), mayBook = useMayBook();
  const visitLink = (visit: string) => ({ target: { visit }, known: linkOf(visit) });
  // Company-wide staff also get each linked guest's profile (Customers Phase 2).
  const profiles = useArrivalProfiles((groups?.arriving ?? []).map((stay) => stay._id), lateDay, today);
  const openVisit = (who: string, href: Parameters<typeof Link>[0]["href"]) => <Link href={href} aria-label={`Open visit: ${who}`} className={`${LINK} whitespace-nowrap`}>Open visit</Link>;
  return (
    <div className="grid items-start gap-4 sm:grid-cols-2 sm:gap-6 lg:gap-x-10 lg:grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]">
      <List title="Arrivals" rows={groups?.arriving ?? []} add={groups && mayBook ? { label: "New stay", href: "/admin/hotel?new=1" } : undefined}>
        {(stay) => (
          <Row
            key={stay._id}
            href={bookingHref(stay)}
            title={<span className="flex flex-wrap items-center gap-x-2">{name(stay.guestName)}{!visitOn && profiles.has(stay._id) ? <TierBadge tier={profiles.get(stay._id)!.tier} /> : null}</span>}
            subtitle={<>{villas.get(stay.propertyId)}{stay.checkIn < today ? ` · ${dueSince(stay.checkIn, today)}` : ""}{stay.stayStatus === "checked_in" ? " · Checked in" : ""}{stay.extras?.length ? <ArrivalExtras extras={stay.extras} /> : null}</>}
            meta={stayBalance(stay) > 0 ? <span className="text-xs text-muted-foreground">{amount(stay)} due</span> : null}
            // Beside the name, so it needs no line of its own.
            trailing={visitOn ? <PageLink {...visitLink(visitKey({ kind: "stay", bookingId: stay._id, date: today }))} off={null}>
              {(href, customerId) => <span className="flex items-center gap-2">
                {customerId && profiles.has(stay._id) ? <TierBadge tier={profiles.get(stay._id)!.tier} /> : null}
                {openVisit(stay.guestName, href)}
              </span>}
            </PageLink> : profiles.has(stay._id) ? <Link href={customerPath(profiles.get(stay._id)!.customerId)} aria-label={`View customer: ${stay.guestName}`} className={`${LINK} whitespace-nowrap`}>View customer</Link> : undefined}
          />
        )}
      </List>
      <List title="Leaving" rows={groups?.leaving ?? []}>
        {(stay) => (
          <Row
            key={stay._id}
            href={bookingHref(stay)}
            title={name(stay.guestName)}
            subtitle={[villas.get(stay.propertyId), stay.stayStatus === "checked_out" ? "Checked out" : stay.checkOut < today ? `Due out ${displayDate(stay.checkOut)}` : null].filter(Boolean).join(" · ")}
            meta={stayBalance(stay) > 0 ? <span className="text-xs text-muted-foreground">{amount(stay)} due</span> : null}
          />
        )}
      </List>
      <List title="Owing" rows={groups?.balanceDue ?? []}>
        {(stay) => <Row key={stay._id} href={bookingHref(stay)} title={name(stay.guestName)} subtitle={villas.get(stay.propertyId)} meta={<span className="font-medium">{amount(stay)}</span>} />}
      </List>
      {open !== undefined ? (
        <List
          title="Spa"
          // The calendar opens with the booking bar at the first free place: one more tap books it.
          add={mayBook ? { label: "New massage", href: "/admin/staff/calendar?new=1" } : undefined}
          rows={appointments ?? []}
          heading={<Link href={staffCalendarHref({ date: today, openOnly: true })} className="-my-3 inline-flex min-h-11 items-center underline-offset-4 hover:underline">Spa · {open} open</Link>}
        >
          {(appointment) => (
            <Row
              key={appointment._id}
              href={staffCalendarHref({ date: today, appointmentId: appointment._id })}
              title={name(appointmentGuestLabel(appointment))}
              subtitle={serviceWithAddOnsLabel(appointment.serviceNameSnapshot, appointment)}
              meta={<span className="tabular-nums">{appointment.start < dayStart ? "Since " : ""}{staffTime(appointment.start)}</span>}
              trailing={visitOn ? <PageLink {...visitLink(visitKey({ kind: "appointment", appointmentId: appointment._id }))} off={null}>
                {(href) => openVisit(appointmentGuestLabel(appointment), href)}
              </PageLink> : undefined}
            />
          )}
        </List>
      ) : null}
    </div>
  );
}
