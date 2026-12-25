import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { PILLOW_LABELS } from "convex/shared/guestProfileOptions";
import type { ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { statusMeta } from "@/components/admin/status-tones";
import Link from "@/platform/link";
import { staffDate, staffTime } from "@/shared/format/dates";
import { customerVisitPath } from "../page/visit-url";
import type { VisitCardComponent } from "../types";

const day = (date: string) => staffDate(Date.parse(`${date}T12:00:00+07:00`));
const LINK = "inline-flex min-h-11 items-center underline underline-offset-4";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="py-1 text-muted-foreground">{label}</dt><dd className="min-w-0 py-1 break-words">{children}</dd></>;
}

/** The stay as booked: dates, guests, villa, the airport car and what the guest asked for in their account. */
const StayCard: VisitCardComponent = ({ visit, customerId }) => visit.bookingId ? <Stay visitKey={visit.key} customerId={customerId} /> : null;

function Stay({ visitKey, customerId }: { visitKey: string; customerId: string | null }) {
  const stay = useQuery(api.visits.stay.details, { visit: visitKey });
  if (!stay) return <SkeletonRows label="Loading stay details" rows={3} />;
  const { car, preferences } = stay;
  return (
    <section aria-label="Stay details" className="grid min-w-0 gap-2 rounded-xl border border-border p-4">
      <h2 className="text-base font-semibold">This stay</h2>
      {stay.status === "cancelled" ? <p className="text-sm text-destructive">This stay was cancelled.</p> : null}
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-4 text-sm">
        <Row label="Dates">{day(stay.checkIn)} to {day(stay.checkOut)}, {stay.nights} {stay.nights === 1 ? "night" : "nights"}</Row>
        <Row label="Guests">{stay.guests}</Row>
        <Row label="Villa">{stay.place}</Row>
        {car ? (
          <Row label="Airport car">
            <span className="flex flex-wrap items-center gap-2">
              <span>{day(new Date(car.start + 7 * 3_600_000).toISOString().slice(0, 10))}, {staffTime(car.start)}{car.withName ? ` · ${car.withName}` : ""}</span>
              <StatusBadge {...statusMeta("appointment", car.status)} />
            </span>
            <Link className={LINK} href={car.own && customerId ? customerVisitPath(customerId, { visit: car.visit }) : `/admin/customers/visit/${car.visit}`}>Open the ride</Link>
          </Row>
        ) : null}
        {preferences?.pillow ? <Row label="Pillow">{PILLOW_LABELS[preferences.pillow]}</Row> : null}
        {preferences?.dietary ? <Row label="Dietary">{preferences.dietary}</Row> : null}
        {preferences?.occasion ? <Row label="Occasion">{preferences.occasion}</Row> : null}
      </dl>
      {stay.canEdit && stay.status !== "cancelled" ? <Link className={`${LINK} justify-self-start text-sm`} href={bookingPath(stay.bookingId)}>Change villa or dates</Link> : null}
    </section>
  );
}

export default StayCard;
