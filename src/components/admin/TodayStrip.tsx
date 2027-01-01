import type { ToastAction } from "@/components/ui/toast";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
type AdminBooking = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.bookings.admin.listForAdmin>["bookings"][number];
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { addDaysIso } from "@/lib/booking/dates";
import { Row } from "@/components/ui/layout/row";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useSearchParams } from "@/platform/navigation";
import { formatMoney } from "@/shared/format";
import { balanceTotals, bookedAhead, canEditBooking, checkoutDue, displayDate, paymentText, stayBalance } from "./admin-bookings-shared";

import { Button } from "@/components/ui/button";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useStayCheckout } from "./stay-spa";
import { todayBookingArgs } from "./calendar-days";
import { BookedOnBill } from "./BookedOnBill";
import { ArrivalExtras } from "./StayExtras";
import { lazySheet } from "./lazy-sheet";
import Link from "@/platform/link";
import { opensInPlace } from "@/platform/href";
import { customerPath, TOUCH } from "./customers/customer-ui";
import { useStaffAccess } from "./staff-access";
import { PageLink } from "./customers/PageLink";
import { visitKey } from "convex/shared/visitKey";
import { didNotArrive, OVERDUE_DEPARTURE_DAYS } from "convex/shared/stayCancel";
import { LATE_ARRIVAL_MS } from "convex/shared/time";
import { useGuestProfiles } from "./customers/useGuestProfiles";
import { TierBadge } from "./customers/TierBadge";
import { ChaseDueLink } from "./customers/ChaseDueLink";
import { bookingPath } from "@/components/admin/customers/customer-stays";

export type TodayGroup = "notArrived" | "arriving" | "leaving" | "inHouse" | "balanceDue";
const GROUPS: { key: TodayGroup; label: string }[] = [
  { key: "notArrived", label: "Did not arrive" },
  { key: "arriving", label: "Arriving" },
  { key: "leaving", label: "Leaving" },
  { key: "inHouse", label: "In house" },
  { key: "balanceDue", label: "Balance due" },
];

/** `lateDay`: the hotel day late arrivals belong to (lateArrivalDay). Everything else is the calendar day. */
export function todayGroups(bookings: readonly AdminBooking[], today: string, lateDay = today): Record<TodayGroup, AdminBooking[]> {
  const live = bookings.filter((b) => b.status !== "cancelled").sort((a, b) => a.guestName.localeCompare(b.guestName));
  // Said to be still coming: they arrive on that hotel day. Otherwise somebody has to decide while the stay runs.
  const late = live.filter((b) => didNotArrive(b, lateDay));
  const notArrived = late.filter((b) => b.checkOut > today && b.stillComingOn !== lateDay);
  const arriving = live.filter((b) => b.checkOut >= today && ((!b.stayStatus && (b.checkIn === today || b.checkIn === lateDay)) || (b.stillComingOn === lateDay && late.includes(b))));
  // Should have gone: still checked in, or nobody recorded anything. Without money owed those are listed for a
  // week, with it for a month; older debts are on the customer debt list.
  const overdue = (b: AdminBooking) => b.checkOut < today && (b.stayStatus === "checked_in" || (!b.stayStatus && b.status === "confirmed"
    && (b.checkOut > addDaysIso(today, -7) || (stayBalance(b) > 0 && b.checkOut >= addDaysIso(today, -OVERDUE_DEPARTURE_DAYS)))));
  // From its check-out day a stay nobody recorded is a departure: it is here and in no other of these three lists.
  const leaving = live.filter((b) => (b.checkOut === today && !arriving.includes(b)) || overdue(b));
  const inHouse = live.filter((b) => b.stayStatus === "checked_in");
  const balanceDue = live.filter((b) => stayBalance(b) > 0 && (b.stayStatus === "checked_in" || (b.checkIn <= today && b.checkOut >= today)));
  return { notArrived, arriving, leaving, inHouse, balanceDue };
}

/** Where a listed guest is, in a few words. */
function rowState(booking: AdminBooking, group: TodayGroup, today: string) {
  if (booking.stayStatus === "checked_in") return "Checked in";
  if (booking.stayStatus === "checked_out") return "Checked out";
  if (group === "notArrived") return `Booked from ${displayDate(booking.checkIn)}`;
  if (group === "arriving" && booking.checkIn < today) return dueSince(booking.checkIn, today);
  if (group === "leaving" && booking.checkOut < today) return `Due out ${displayDate(booking.checkOut)}`;
  return "Scheduled";
}

/** For an arrival that was due before today: after midnight, or said to be still coming. */
export const dueSince = (checkIn: string, today: string) => checkIn === addDaysIso(today, -1) ? "Due yesterday" : `Due ${displayDate(checkIn)}`;

/**
 * Arriving · Leaving · In house · Balance due, and Did not arrive when there is anyone: one plain line of numbers, no
 * cards. A number lists its guests under it; a guest opens their stay's actions.
 */
export function TodayStrip({ villaName, oneVilla = false, onOpen, say }: {
  villaName: (id: string) => string;
  /** The calendar below shows one villa: say that these numbers don't. */
  oneVilla?: boolean;
  onOpen: (booking: AdminBooking, element: Element) => void;
  /** The page's own toast: the row of a guest just checked out goes, and its Undo stays. */
  say: (message: string, action?: ToastAction) => void;
}) {
  const today = useResortBusinessDate();
  // Moves on at 06:00, by itself.
  const lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const visitOn = useStaffAccess().customerSwitches?.visit === true;
  const data = useKeptQuery(api.bookings.admin.listForAdmin, useForReach(todayBookingArgs(today)));
  // `?today=arriving` (from the Today page) opens with that group's guests listed.
  const linked = useSearchParams().get("today");
  const [open, setOpen] = useState<TodayGroup | null>(() => GROUPS.find(({ key }) => key === linked)?.key ?? null);
  const bookings = data?.bookings;
  const groups = useMemo(() => bookings ? todayGroups(bookings, today, lateDay) : null, [bookings, today, lateDay]);
  const list = open && groups ? groups[open] : [];
  const missing = Boolean(groups?.notArrived.length) || open === "notArrived";
  // Company-wide staff also get each linked guest's profile (Customers Phase 2).
  const profiles = useGuestProfiles(list.map((booking) => booking._id));
  const amounts = balanceTotals(groups?.balanceDue ?? []).map(({ text, currency }) => `${text} ${currency}`);
  // Baht alone needs no code beside its ฿. Several currencies, or another one, are named.
  const shownAmounts = amounts.length === 1 ? [amounts[0].replace(/^(฿.*) THB$/, "$1")] : amounts;
  const balanceLabel = amounts.length ? amounts.join(", ") : "No balance due";

  return (
    <section aria-label="Today" className="grid shrink-0 gap-2">
      {data?.complete === false ? <p role="status" className="text-xs text-muted-foreground">Some of today’s stays could not be loaded.</p> : null}
      <ChaseDueLink className="justify-self-end text-xs" />
      {oneVilla ? <p className="text-xs text-muted-foreground">Counts and balance due: all villas</p> : null}
      {/* As wide as their words: with large text, or a fifth number on a phone, the line wraps instead of squeezing. */}
      <div className="-mx-2 flex flex-wrap gap-y-1 sm:gap-x-4">
        {GROUPS.filter(({ key }) => key !== "notArrived" || missing).map(({ key, label }) => (
          <button
            key={key}
            type="button"
            aria-label={key === "balanceDue" ? `Balance due ${groups ? balanceLabel + (data?.complete === false ? " (partial)" : "") : "loading"}` : undefined}
            aria-expanded={open === key}
            aria-controls="today-list"
            disabled={!groups}
            onClick={() => setOpen((current) => (current === key ? null : key))}
            className={cn(
              "grid min-h-14 max-w-full grow content-start gap-1 rounded-t-md px-2 py-2 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-28 sm:grow-0 sm:gap-1.5",
              open === key && "shadow-[inset_0_-2px_0_var(--color-foreground)]",
            )}
          >
            <span className="text-xs leading-tight font-normal text-muted-foreground">{label}</span>
            {groups ? <span className="money font-sans text-lg leading-none font-semibold tracking-tight tabular-nums sm:text-2xl sm:leading-none">{key === "balanceDue" ? amounts.length ? shownAmounts.map((amount) => <span key={amount} className="block text-pretty wrap-anywhere">{amount}</span>) : "—" : groups[key].length}</span> : <Skeleton className="h-6 w-10" />}
            {data?.complete === false ? <span className="text-xs text-muted-foreground">Partial</span> : null}
          </button>
        ))}
      </div>
      {open ? (
        <ul id="today-list" aria-label={GROUPS.find((g) => g.key === open)!.label} className="-mx-2 grid gap-1 border-y border-border py-1 sm:grid-cols-2 lg:grid-cols-3">
          {list.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">{!data ? "Loading stays…" : data.complete === false ? "No matching stays were loaded. This list is partial." : "No one today."}</li> : null}
          {list.map((booking) => (
            <Row
              key={booking._id}
              href={bookingPath(booking._id)}
              onClick={opensInPlace((link) => onOpen(booking, link))}
              // With the visit link beside it a long name wraps rather than being cut off.
              title={<span className={cn("block", visitOn ? "wrap-anywhere" : "truncate")}>{booking.guestName}</span>}
              subtitle={<span className={cn("block", !visitOn && "truncate")}>
                {villaName(booking.propertyId)} · {stayBalance(booking) > 0 ? <span className="font-medium text-foreground tabular-nums">{formatMoney(stayBalance(booking), booking.currency)} due</span> : paymentText(booking)} · {rowState(booking, open, today)}
                {open === "arriving" ? <ArrivalExtras extras={booking.extras} /> : null}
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
                {open === "balanceDue" ? <StayPayment booking={booking} />
                  : open === "notArrived" || (open === "leaving" && didNotArrive(booking, lateDay)) ? <NotArrived booking={booking} today={today} leaving={open === "leaving"} say={(text, undo) => say(text, undo && { label: "Undo", run: undo })} /> : null}
              </>}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

const StayStatusButtons = lazy(() => import("./StayStatusPanel").then((module) => ({ default: module.StayStatusButtons })));
const LazyCancelStayDialog = lazySheet(() => import("./BookingCorrectionDialogs").then((module) => module.CancelStayDialog));

/**
 * A guest who should have arrived and nobody checked in: on the way after all, or a no-show. Nothing is charged by
 * itself. `leaving`: their check-out day has come too, so the stay is checked out or a no-show.
 */
function NotArrived({ booking, today, leaving, say }: { booking: AdminBooking; today: string; leaving: boolean; say: (text: string, undo?: () => Promise<unknown>) => void }) {
  const stillComing = useMutation(api.bookings.commands.updateBooking.stillComing);
  const [asking, setAsking] = useState<"checkOut" | "noShow" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const detail = useQuery(api.bookings.admin.getForAdmin, useForReach(asking ? { bookingId: booking._id } : "skip"));
  async function coming() {
    setBusy(true);
    setError("");
    try {
      await stillComing({ bookingId: booking._id, expectedRevision: booking.revision });
    } catch (err) {
      setError(errorText(err, "Could not update the booking."));
    } finally {
      setBusy(false);
    }
  }
  const checkOutButton = <Button size="sm" variant="outline" className="min-h-11" disabled={asking === "checkOut"} onClick={() => setAsking("checkOut")}>Record check-out</Button>;
  return (
    <div className="grid gap-1">
      <div className="flex flex-wrap gap-2">
        {leaving ? detail
          ? <Suspense fallback={checkOutButton}><StayStatusButtons stay={detail} only="checked_out" ask={asking === "checkOut"} className="min-h-11" onDone={(done, undo) => { setAsking(null); say(`${booking.guestName}: ${done}`, undo); }} /></Suspense>
          : checkOutButton
          : booking.checkOut >= today ? <Button size="sm" variant="outline" className="min-h-11" disabled={busy} onClick={() => void coming()}>Still coming</Button> : null}
        <Button size="sm" variant="outline" className="min-h-11" disabled={busy || asking === "noShow"} onClick={() => setAsking("noShow")}>Cancel as no-show</Button>
      </div>
      {detail?.checkoutLive ? <p className="text-xs">Guest checkout is in progress.</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {asking === "noShow" && detail && !detail.checkoutLive ? <LazyCancelStayDialog booking={detail} noShow onClose={() => setAsking(null)} /> : null}
    </div>
  );
}

function StayPayment({ booking }: { booking: AdminBooking }) {
  const detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: booking._id }));
  const checkout = useStayCheckout();
  const busy = useRef(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const due = checkoutDue(detail ?? booking);
  const ready = detail && canEditBooking(detail) && due > 0 && !detail.checkoutLive && detail.dueComplete;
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
      {detail?.dueComplete === false ? <p className="text-xs">Too many visits or open bills to count them all. Look at them before taking payment.</p> : null}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
