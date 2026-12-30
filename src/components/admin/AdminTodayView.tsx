import { useForReach } from "@/components/admin/customers/use-for-today";
import type { AppHref } from "@/platform/href";
import { api } from "convex/_generated/api";
import { BedDouble, CalendarClock, MessageCircle, type LucideIcon } from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { appointmentGuestLabel, isOpenAppointmentOn, useNow } from "@/lib/staff-bookings";
import { useResortBusinessDate, staffDate, staffTime } from "@/shared/format/dates";
import { LATE_ARRIVAL_MS, resortMidnight } from "convex/shared/time";
import { Row } from "@/components/ui/layout/row";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { serviceWithAddOnsLabel } from "@/lib/service-options";
import Link from "@/platform/link";
import { staffCalendarHref } from "@/lib/staff-links";
import { canOpenResortDesk } from "./admin-access";
import { dueSoon, REFUNDS_TO_PAY_PATH, useRefundsToPay } from "@/components/checkout/refunds-to-pay";
import { balanceTotals, stayBalance } from "./admin-bookings-shared";
import { ArrivalExtras } from "./StayExtras";
import { formatMoney } from "@/shared/format";
import { useStaffAccess } from "./staff-access";
import { todayBookingArgs } from "./calendar-days";
import { dueSince, todayGroups, type TodayGroup } from "./TodayStrip";
import { useSafeQueueCounts, waitingBadge } from "./waiting-chats";
import { customerPath } from "./customers/customer-ui";
import { PageLink, useTodayLinks } from "./customers/PageLink";
import { visitKey } from "convex/shared/visitKey";
import { useArrivalProfiles } from "./customers/useGuestProfiles";
import { TierBadge } from "./customers/TierBadge";
import { ChaseDueLink } from "./customers/ChaseDueLink";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";
import { TodayMarketingLine } from "./share/TodayMarketingLine";
import { TodayStockLine } from "./TodayStockLine";
import { TodaySiteCalendars } from "./TodaySiteCalendars";
import { TodayTransfers } from "./TodayTransfers";

const DAY_MS = 86_400_000;

/** A link to the exact list a count describes: Hotel opens with that Today group expanded. */
function hotelTodayHref(group: TodayGroup): AppHref {
  return `/admin/hotel?today=${group}`;
}

function Tile({ title, icon: Icon, className, children }: { title: string; icon: LucideIcon; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={cn("grid min-w-0 content-start gap-2 rounded-xl border border-border bg-card p-3 sm:p-4", className)}>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground sm:text-base">
        <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Asks a failed read again without reloading: skipped for one turn, Convex lets it go and then runs it anew. */
function useAskAgain() {
  const [skipped, setSkipped] = useState(false);
  useEffect(() => {
    if (!skipped) return;
    const id = setTimeout(() => setSkipped(false));
    return () => clearTimeout(id);
  }, [skipped]);
  return [skipped, () => setSkipped(true)] as const;
}

/** Under a tile's counts when they could not be read. */
function TryAgain({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <Button variant="outline" className="min-h-11 justify-self-start" aria-label={`Try again: ${what}`} onClick={(event: MouseEvent<HTMLButtonElement>) => {
      // The button goes while it asks: focus stays on the tile.
      event.currentTarget.closest("section")?.querySelector("a")?.focus();
      onClick();
    }}>Try again</Button>
  );
}

/** "Refunds to pay: 2 · ฿4,300", only when one is due within two days (or late). */
function RefundsDueLink({ now }: { now: number }) {
  const due = dueSoon(useRefundsToPay(true)?.rows ?? [], now);
  if (!due.length) return null;
  return <Link href={REFUNDS_TO_PAY_PATH} className="inline-flex min-h-11 items-center text-sm font-semibold tabular-nums underline underline-offset-4">Refunds to pay: {due.length} · {formatMoney(due.reduce((sum, row) => sum + row.amount, 0))}</Link>;
}

/** One count as a tappable stat: the label stays first so the link reads "Arriving 2". */
function CountLink({ href, label, count, sum }: { href: AppHref; label: string; count: number | string | undefined; sum?: string }) {
  return (
    <Link href={href} className="flex min-h-16 min-w-0 flex-col gap-1 rounded-lg bg-muted/40 px-3 py-2 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="text-muted-foreground">{label}</span>
      <span role="status" className={cn("font-semibold tabular-nums text-foreground", count !== undefined && !/[a-z]/i.test(String(count)) ? "text-2xl leading-none" : "text-sm")}>{count === undefined ? <><span className="sr-only">Loading count</span><Skeleton className="h-6 w-8" /></> : count}</span>
      {sum ? <span className="text-xs font-medium tabular-nums wrap-anywhere text-foreground">{sum}</span> : null}
    </Link>
  );
}

/**
 * Today for operations staff: each count comes from the same read model as the page it links to,
 * under that page's own server access check. A tile shows only when this person's capabilities
 * open its page. Hotel and Chats are the primary-resort desks, while Spa uses operations access.
 */
export function AdminTodayView() {
  const access = useStaffAccess();
  const visitOn = access.customerSwitches?.visit === true;
  const canOpenHotel = canOpenResortDesk(access, "bookings");
  const canOpenChats = canOpenResortDesk(access, "chats");
  const canOpenSpa = access.capabilities.services;
  const canOpenCheckout = access.capabilities.checkout;
  const today = useResortBusinessDate();
  const lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const now = useNow();
  const start = resortMidnight(today);
  const [hotelSkipped, askHotel] = useAskAgain();
  const [spaSkipped, askSpa] = useAskAgain();
  const [chatsAsked, setChatsAsked] = useState(0);
  const stayResult = useKeptQueryStatus(api.bookings.admin.listForAdmin, useForReach(canOpenHotel && !hotelSkipped ? todayBookingArgs(today) : "skip"));
  const scheduleResult = useKeptQueryStatus(api.services.admin.listSchedule, useForReach(canOpenSpa && !spaSkipped ? { from: start, to: start + DAY_MS, appointmentsOnly: true } : "skip"));
  const hotelFailed = stayResult.status === "error";
  const spaFailed = scheduleResult.status === "error";
  const stays = stayResult.data;
  const schedule = scheduleResult.data;
  const queue = useSafeQueueCounts(canOpenChats, chatsAsked);

  const groups = stays ? todayGroups(stays.bookings, today, lateDay) : null;
  const appointments = schedule?.appointments.filter((appointment) => isOpenAppointmentOn(appointment, start, start + DAY_MS, now));
  const nextAppointments = appointments?.filter(appointment => appointment.end > now).sort((a, b) => a.start - b.start).slice(0, 2) ?? [];
  const nextArrivals = groups?.arriving.slice(0, 2) ?? [];
  // Company-wide staff also get each linked guest's profile (Customers Phase 2).
  const profiles = useArrivalProfiles(nextArrivals.map(stay => stay._id), lateDay, today);
  const linkOf = useTodayLinks();
  const visitLink = (visit: string) => ({ target: { visit }, known: linkOf(visit) });
  const waitingText = queue === undefined ? undefined : waitingBadge(queue?.waiting)?.text ?? (queue === null ? "Count unavailable" : "0");

  // Spa or Chats alone fills the row instead of leaving an empty half.
  const soloDesk = canOpenSpa !== canOpenChats;
  const hotelCount = (group: TodayGroup) => hotelFailed ? "Count unavailable" : groups ? stays?.complete === false ? `${groups[group].length} (partial)` : groups[group].length : undefined;

  return (
    <div className="mx-auto grid w-full max-w-5xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="text-sm text-muted-foreground"><time dateTime={today}>{staffDate(resortMidnight(today), { weekday: true })}</time></p>
        <div className="flex flex-wrap items-center gap-x-4">
          <ChaseDueLink />
          {canOpenCheckout ? <RefundsDueLink now={now} /> : null}
          {canOpenCheckout ? <Link href="/admin/checkout" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Open Checkout</Link> : null}
        </div>
      </div>
      <TodayTransfers />
      {canOpenHotel ? <TodaySiteCalendars /> : null}
      <TodayStockLine today={today} />
      {access.capabilities.marketing ? <TodayMarketingLine today={today} /> : null}
      {!canOpenHotel && !canOpenSpa && !canOpenChats ? <p className="rounded-xl border p-4 text-sm">Your role has no access to Hotel, Spa or Chats. Use the navigation to open a workspace.</p> : null}
      {/* Hotel leads at full width so Chats and Spa share the next row instead of each leaving half
          a row empty; desktop fits all three tiles on one row. DOM order matches the visual order. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {canOpenHotel ? (
          <Tile title="Hotel" icon={BedDouble} className="col-span-2">
            {stays?.complete === false ? <p role="status" className="text-xs text-muted-foreground">Some of today’s stays could not be loaded.</p> : null}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {groups?.notArrived.length ? <div className="col-span-2 grid sm:col-span-4"><CountLink href={hotelTodayHref("notArrived")} label="Did not arrive" count={hotelCount("notArrived")} /></div> : null}
              <CountLink href={hotelTodayHref("arriving")} label="Arriving" count={hotelCount("arriving")} />
              <CountLink href={hotelTodayHref("leaving")} label="Leaving" count={hotelCount("leaving")} />
              <CountLink href={hotelTodayHref("inHouse")} label="In house" count={hotelCount("inHouse")} />
              <CountLink href={hotelTodayHref("balanceDue")} label="Balance due" count={hotelCount("balanceDue")} sum={groups?.balanceDue.length ? balanceTotals(groups.balanceDue).map(({ text }) => text).join(" + ") : undefined} />
            </div>
            {hotelFailed ? <TryAgain what="Hotel counts" onClick={askHotel} /> : null}
          </Tile>
        ) : null}
        {canOpenChats ? (
          <Tile title="Chats" icon={MessageCircle} className={soloDesk ? "col-span-2" : undefined}>
            <CountLink href="/admin/chats" label={queue === null ? "Open chat queue" : "Needs you"} count={waitingText} />
            {queue === null ? <TryAgain what="Chats count" onClick={() => setChatsAsked(asked => asked + 1)} /> : null}
          </Tile>
        ) : null}
        {canOpenSpa ? (
          <Tile title="Spa" icon={CalendarClock} className={soloDesk ? "col-span-2" : undefined}>
            <CountLink href={staffCalendarHref({ date: today, openOnly: true })} label="Open appointments" count={spaFailed ? "Count unavailable" : appointments?.length} />
            {spaFailed ? <TryAgain what="Spa count" onClick={askSpa} /> : null}
          </Tile>
        ) : null}
      </div>
      {nextArrivals.length + nextAppointments.length > 0 ? (
        <section aria-label="Today's stays and appointments" className="grid gap-3 sm:grid-cols-2">
          {nextArrivals.length > 0 ? (
            <div>
              <h2 className="px-3 text-sm font-semibold sm:px-4">Arrivals today</h2>
              <ul className="mt-1 divide-y divide-border">
                {nextArrivals.map(stay => (
                  <Row
                    key={stay._id}
                    href={`/admin/hotel?booking=${encodeURIComponent(stay._id)}`}
                    title={<span className="block wrap-anywhere">{stay.guestName}</span>}
                    subtitle={stay.extras?.length ? <ArrivalExtras extras={stay.extras} /> : undefined}
                    meta={stay.checkIn < today || stayBalance(stay) > 0 ? <span className="text-xs text-muted-foreground">
                      {[stay.checkIn < today ? dueSince(stay.checkIn, today) : null, stayBalance(stay) > 0 ? `${formatMoney(stayBalance(stay), stay.currency)} due` : null].filter(Boolean).join(" · ")}
                    </span> : null}
                    // Beside the name, so it needs no line of its own. Off: the rows are as they were.
                    trailing={visitOn ? <PageLink {...visitLink(visitKey({ kind: "stay", bookingId: stay._id, date: today }))} off={null}>
                      {(href, customerId) => <span className="flex items-center gap-2">
                        {customerId && profiles.has(stay._id) ? <TierBadge tier={profiles.get(stay._id)!.tier} /> : null}
                        <Link href={href} aria-label={`Open visit: ${stay.guestName}`} className="inline-flex min-h-11 items-center text-xs font-medium whitespace-nowrap underline underline-offset-4">Open visit</Link>
                      </span>}
                    </PageLink> : undefined}
                    controls={!visitOn && profiles.has(stay._id) ? <span className="flex items-center gap-2">
                      <Link href={customerPath(profiles.get(stay._id)!.customerId)} aria-label={`View customer: ${stay.guestName}`} className="inline-flex min-h-11 items-center text-xs font-medium underline underline-offset-4">View customer</Link>
                      <TierBadge tier={profiles.get(stay._id)!.tier} />
                    </span> : null}
                  />
                ))}
              </ul>
            </div>
          ) : null}
          {nextAppointments.length > 0 ? (
            <div>
              <h2 className="px-3 text-sm font-semibold sm:px-4">Upcoming spa appointments</h2>
              <ul className="mt-1 divide-y divide-border">
                {nextAppointments.map(appointment => (
                  <Row
                    key={appointment._id}
                    href={staffCalendarHref({ date: today, appointmentId: appointment._id })}
                    title={<span className="block wrap-anywhere">{appointmentGuestLabel(appointment)}</span>}
                    subtitle={serviceWithAddOnsLabel(appointment.serviceNameSnapshot, appointment)}
                    meta={<span className="tabular-nums">{appointment.start < start ? "Since " : ""}{staffTime(appointment.start)}</span>}
                    trailing={visitOn ? <PageLink {...visitLink(visitKey({ kind: "appointment", appointmentId: appointment._id }))} off={null}>
                      {href => <Link href={href} aria-label={`Open visit: ${appointmentGuestLabel(appointment)}`} className="inline-flex min-h-11 items-center text-xs font-medium whitespace-nowrap underline underline-offset-4">Open visit</Link>}
                    </PageLink> : undefined}
                  />
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
