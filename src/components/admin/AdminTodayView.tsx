import { useForReach } from "@/components/admin/customers/use-for-today";
import { api } from "convex/_generated/api";
import { DAY_MS, LATE_ARRIVAL_MS, resortMidnight } from "convex/shared/time";
import { Button } from "@/components/ui/button";
import { isOpenAppointmentOn, useNow } from "@/lib/staff-bookings";
import Link from "@/platform/link";
import { staffDate, useResortBusinessDate } from "@/shared/format/dates";
import { canOpenResortDesk, worksAtResort } from "./admin-access";
import { todayBookingArgs } from "./calendar-days";
import { SetupLink } from "./SetupChecklist";
import { useStaffAccess } from "./staff-access";
import { DayBoard } from "./today/DayBoard";
import { DayLists } from "./today/DayLists";
import { MoneyToday } from "./today/MoneyToday";
import { LAST_DAY, MonthEnd } from "./today/MonthEnd";
import { useRead } from "./today/use-read";
import { useWaiting } from "./today/waiting";
import { WaitingList } from "./today/WaitingList";
import { todayGroups } from "./TodayStrip";

/**
 * Today: the money taken, what waits for this person, then the day. Each part comes from the same read model as the
 * page it links to, under that page's own server access check, and shows only when this person may open that page.
 * Hotel and Chats are the primary-resort desks, while Spa uses operations access.
 */
export function AdminTodayView() {
  const access = useStaffAccess();
  const canOpenHotel = canOpenResortDesk(access, "bookings");
  const canOpenChats = canOpenResortDesk(access, "chats");
  const canOpenSpa = access.capabilities.services;
  const today = useResortBusinessDate();
  const lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const now = useNow();
  const start = resortMidnight(today);
  const stayRead = useRead(api.bookings.admin.listForAdmin, useForReach(canOpenHotel ? todayBookingArgs(today) : "skip"));
  const scheduleRead = useRead(api.services.admin.listSchedule, useForReach(canOpenSpa ? { from: start, to: start + DAY_MS, appointmentsOnly: true } : "skip"));
  const stays = stayRead.data;

  const groups = stays ? todayGroups(stays.bookings, today, lateDay) : null;
  const villas = new Map(stays?.villas?.map((villa) => [villa._id as string, villa.name]));
  const open = scheduleRead.data?.appointments.filter((appointment) => isOpenAppointmentOn(appointment, start, start + DAY_MS, now));
  const upcoming = open?.filter((appointment) => appointment.end > now).sort((a, b) => a.start - b.start);
  const waiting = useWaiting(today, now, groups, stayRead);
  // A day with nothing on it is when there is time to finish setting up.
  const emptyDay = Boolean(groups) && ![groups!.arriving, groups!.leaving, groups!.balanceDue, groups!.inHouse].some((list) => list.length) && !(canOpenSpa && open?.length !== 0) && !waiting.pending && !waiting.jobs.length;

  return (
    <div className="mx-auto grid w-full max-w-7xl gap-4 px-4 py-4 sm:px-6">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
        <p className="text-sm text-muted-foreground"><time dateTime={today}>{staffDate(start, { weekday: true })}</time></p>
        {access.capabilities.checkout ? (
          <span className="flex flex-wrap gap-x-4 text-sm font-semibold">
            {worksAtResort(access) ? <Link href="/admin/cash-count" className="inline-flex min-h-11 items-center underline underline-offset-4">Count the drawer</Link> : null}
            <Link href="/admin/checkout" className="inline-flex min-h-11 items-center underline underline-offset-4">Open Checkout</Link>
          </span>
        ) : null}
      </div>
      {access.marketingCapabilities?.sales ? <MoneyToday today={today} /> : null}
      {!canOpenHotel && !canOpenSpa && !canOpenChats ? <p className="text-sm">Your role has no access to Hotel, Spa or Chats. Use the navigation to open a workspace.</p> : null}
      <WaitingList waiting={waiting} />
      {emptyDay && access.capabilities.manageTeam ? <SetupLink /> : null}
      {/* The whole company's month: the owner's, and only while last month still needs closing. */}
      {access.role === "owner" && Number(today.slice(8)) <= LAST_DAY ? <MonthEnd key={today.slice(0, 7)} today={today} ready={!waiting.pending && !stayRead.pending && !scheduleRead.pending} /> : null}
      {canOpenHotel || canOpenSpa ? <DayBoard today={today} lateDay={lateDay} dayStart={start} now={now} groups={groups} hotel={canOpenHotel ? stayRead : null} spa={canOpenSpa ? scheduleRead : null} /> : null}
      {scheduleRead.failed ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm"><span role="status">Could not read the spa day.</span><Button variant="ghost" className="min-h-11" aria-label="Try again: Spa" onClick={scheduleRead.again}>Try again</Button></p>
      ) : null}
      <DayLists groups={groups} villas={villas} today={today} lateDay={lateDay} appointments={upcoming} open={open?.length} dayStart={start} />
    </div>
  );
}
