import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
type AdminBooking = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.bookings.admin.listForAdmin>["bookings"][number];
import { ChevronDown } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { addDaysIso } from "@/lib/booking/dates";
import { Row } from "@/components/ui/layout/row";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useSearchParams } from "@/platform/navigation";
import { formatMoney } from "@/shared/format";
import { balanceTotals, bookedAhead, canEditBooking, checkoutDue, paymentText, stayBalance } from "./admin-bookings-shared";

import { Button } from "@/components/ui/button";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useStayCheckout } from "./stay-spa";
import { BookedOnBill } from "./BookedOnBill";
import Link from "@/platform/link";
import { customerPath, TOUCH } from "./customers/customer-ui";
import { useStaffAccess } from "./staff-access";
import { PageLink } from "./customers/PageLink";
import { visitKey } from "convex/shared/visitKey";
import { useGuestProfiles } from "./customers/useGuestProfiles";
import { TierBadge } from "./customers/TierBadge";
import { ChaseDueLink } from "./customers/ChaseDueLink";

export type TodayGroup = "arriving" | "leaving" | "inHouse" | "balanceDue";
const GROUPS: { key: TodayGroup; label: string }[] = [
  { key: "arriving", label: "Arriving" },
  { key: "leaving", label: "Leaving" },
  { key: "inHouse", label: "In house" },
  { key: "balanceDue", label: "Balance due" },
];

export function todayGroups(bookings: readonly AdminBooking[], today: string): Record<TodayGroup, AdminBooking[]> {
  const live = bookings.filter((b) => b.status !== "cancelled").sort((a, b) => a.guestName.localeCompare(b.guestName));
  const arriving = live.filter((b) => !b.stayStatus && b.checkIn === today);
  const leaving = live.filter((b) => b.checkOut === today || (b.stayStatus === "checked_in" && b.checkOut < today));
  const inHouse = live.filter((b) => b.stayStatus === "checked_in" || (!b.stayStatus && b.checkIn < today && b.checkOut > today));
  const balanceDue = live.filter((b) => stayBalance(b) > 0 && (b.stayStatus === "checked_in" || (b.checkIn <= today && b.checkOut >= today)));
  return { arriving, leaving, inHouse, balanceDue };
}

export function todayBookingArgs(today: string) {
  return { from: addDaysIso(today, -1), to: addDaysIso(today, 1), bookingsOnly: true, includeRecordedStays: true };
}

/** Arriving · Leaving · In house · Balance due. A tile lists its guests; a guest opens their stay's actions. */
export function TodayStrip({ villaName, onOpen }: { villaName: (id: string) => string; onOpen: (booking: AdminBooking, element: Element) => void }) {
  const today = useResortBusinessDate();
  const visitOn = useStaffAccess().customerSwitches?.visit === true;
  const data = useKeptQuery(api.bookings.admin.listForAdmin, useForReach(todayBookingArgs(today)));
  // `?today=arriving` (from the Today page) opens with that group's guests listed.
  const linked = useSearchParams().get("today");
  const [open, setOpen] = useState<TodayGroup | null>(() => GROUPS.find(({ key }) => key === linked)?.key ?? null);
  const bookings = data?.bookings;
  const groups = useMemo(() => bookings ? todayGroups(bookings, today) : null, [bookings, today]);
  const list = open && groups ? groups[open] : [];
  // Company-wide staff also get each linked guest's profile (Customers Phase 2).
  const profiles = useGuestProfiles(list.map((booking) => booking._id));
  const amounts = balanceTotals(groups?.balanceDue ?? []).map(({ text, currency }) => `${text} ${currency}`);
  const balanceLabel = amounts.length ? amounts.join(", ") : "No balance due";

  return (
    <section aria-label="Today" className="grid shrink-0 gap-2">
      {data?.complete === false ? <p role="status" className="text-xs text-muted-foreground">Some of today’s stays could not be loaded.</p> : null}
      <ChaseDueLink className="justify-self-end text-xs" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        {GROUPS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-label={key === "balanceDue" ? `Balance due ${groups ? balanceLabel + (data?.complete === false ? " (partial)" : "") : "loading"}` : undefined}
            aria-expanded={open === key}
            aria-controls="today-list"
            disabled={!groups}
            onClick={() => setOpen((current) => (current === key ? null : key))}
            className={cn(
              "grid min-h-14 min-w-0 content-start gap-1 rounded-xl border border-border bg-card px-3 py-2.5 text-start transition-colors hover:border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 sm:min-h-20 sm:gap-2 sm:px-4 sm:py-4",
              open === key && "border-foreground/40 bg-muted",
            )}
          >
            <span className="flex items-center justify-between gap-0.5 text-xs leading-tight font-normal text-muted-foreground sm:whitespace-nowrap">{label}<ChevronDown aria-hidden className={cn("size-2.5 shrink-0 transition-transform sm:size-3", open === key && "rotate-180")} /></span>
            {groups ? <span className="money font-sans text-lg leading-none font-semibold tracking-tight tabular-nums sm:text-[28px]">{key === "balanceDue" ? amounts.length ? amounts.map((amount) => <span key={amount} className="block text-pretty wrap-anywhere">{amount}</span>) : "—" : groups[key].length}</span> : <Skeleton className="h-6 w-10" />}
            {data?.complete === false ? <span className="text-xs text-muted-foreground">Partial</span> : null}
            {key === "balanceDue" ? <span className="text-pretty text-xs text-muted-foreground">Today’s guests · all villas</span> : null}
          </button>
        ))}
      </div>
      {open ? (
        <ul id="today-list" aria-label={GROUPS.find((g) => g.key === open)!.label} className="grid gap-1 rounded-xl border border-border bg-card p-1 sm:grid-cols-2 lg:grid-cols-3">
          {list.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">{!data ? "Loading stays…" : data.complete === false ? "No matching stays were loaded. This list is partial." : "No one today."}</li> : null}
          {list.map((booking) => (
            <Row
              key={booking._id}
              onClick={(event) => onOpen(booking, event.currentTarget)}
              // With the visit link beside it a long name wraps rather than being cut off.
              title={<span className={cn("block", visitOn ? "wrap-anywhere" : "truncate")}>{booking.guestName}</span>}
              subtitle={<span className={cn("block", !visitOn && "truncate")}>
                {villaName(booking.propertyId)} · {stayBalance(booking) > 0 ? <span className="font-medium text-foreground tabular-nums">{formatMoney(stayBalance(booking), booking.currency)} due</span> : paymentText(booking)} · {booking.stayStatus === "checked_in" ? "Checked in" : booking.stayStatus === "checked_out" ? "Checked out" : "Scheduled"}
              </span>}
              trailing={visitOn ? <PageLink target={{ visit: visitKey({ kind: "stay", bookingId: booking._id, date: booking.checkOut < today ? booking.checkOut : today }) }} off={null}>
                {(href, customerId) => <span className="flex items-center gap-2">
                  {customerId && profiles.has(booking._id) ? <TierBadge tier={profiles.get(booking._id)!.tier} /> : null}
                  <Link href={href} aria-label={`Open visit: ${booking.guestName}`} className={cn("inline-flex items-center text-xs font-medium whitespace-nowrap underline underline-offset-4", TOUCH)}>Open visit</Link>
                </span>}
              </PageLink> : undefined}
              controls={<>
                {!visitOn && profiles.has(booking._id) ? <span className="flex items-center gap-2">
                  <Link href={customerPath(profiles.get(booking._id)!.customerId)} aria-label={`View customer: ${booking.guestName}`} className={cn("inline-flex items-center text-xs font-medium underline underline-offset-4", TOUCH)}>View customer</Link>
                  <TierBadge tier={profiles.get(booking._id)!.tier} />
                </span> : null}
                {open === "balanceDue" ? <StayPayment booking={booking} /> : null}
              </>}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function StayPayment({ booking }: { booking: AdminBooking }) {
  const detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: booking._id }));
  const checkout = useStayCheckout();
  const busy = useRef(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const due = checkoutDue(detail ?? booking);
  const ready = detail && canEditBooking(detail) && due > 0 && !detail.checkoutLive && detail.spaComplete;
  async function pay() {
    if (!ready || busy.current) return;
    busy.current = true;
    setOpening(true);
    setError("");
    try {
      setError((await checkout(booking._id)).join(" "));
    } catch (err) {
      setError(errorText(err, "Couldn't open checkout for this stay."));
    } finally {
      busy.current = false;
      setOpening(false);
    }
  }
  return (
    <div className="grid justify-items-start">
      <Button size="sm" disabled={!ready || opening} onClick={() => void pay()}>{opening ? "Opening checkout…" : due > 0 ? `Take payment ${formatMoney(due, booking.currency)}` : "Take payment"}</Button>
      {detail && due > 0 ? <BookedOnBill visits={bookedAhead(detail)} currency={booking.currency} /> : null}
      {detail?.checkoutLive ? <p className="text-xs">Guest checkout is in progress.</p> : null}
      {detail?.spaComplete === false ? <p className="text-xs">Review linked appointments before collecting payment.</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
