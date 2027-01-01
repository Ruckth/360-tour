import { ChevronDown, ChevronUp } from "lucide-react";
import { resortTime24 } from "convex/shared/time";
import { useState, type CSSProperties, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { appointmentStatus, appointmentStatusColor, displayStatus } from "@/lib/staff-bookings";
import { staffCalendarHref } from "@/lib/staff-links";
import { useStoredState } from "@/lib/use-stored-state";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { balanceTotals, displayDate, hotelStatusColor, stayBalance, statusKey } from "../admin-bookings-shared";
import { useMayBook } from "../may-book";
import { dueSince } from "../TodayStrip";
import { clockOf, hoursOf, spaDay, villaLanes, type Appointment, type Groups, type Phase, type Stay, type Villa, type VillaLane } from "./day-board";
import type { Read } from "./use-read";
import { useRoom } from "./use-room";

/** Up to this many villas each has its line; with more, those with nobody today wait behind "12 quiet". */
const SHOWN = 8;
/** Name beside the line. Very large text puts it above. */
const LANE = "grid min-w-0 gap-x-3 @[20rem]:grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] @[28rem]:grid-cols-[minmax(0,9rem)_minmax(0,1fr)]";
const NAME = "self-center text-sm font-medium wrap-anywhere @max-[20rem]:pt-1";
const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";
/** The colour of its status on the calendars, dark enough beside the page to be seen as a shape. */
const TINT = "border-[color-mix(in_oklab,var(--bar)_70%,var(--color-foreground))] bg-[color-mix(in_oklab,var(--bar)_16%,transparent)]";
/** A number of the day: its word above it on a phone, beside it where it heads a column. */
const COUNT = cn("grid min-h-11 min-w-0 content-center rounded-md hover:bg-muted @max-[28rem]:px-2 @[28rem]:flex @[28rem]:items-center @[28rem]:gap-1.5", FOCUS);

/**
 * The day drawn, above its lists: a line per villa with who leaves, stays and arrives, what each still owes, and a line per
 * therapist with today's massages and the time it is now. A bar opens the stay or the massage. All of it from what Today
 * has read already. On a phone only the day's numbers show until it is opened, and it stays as it was left.
 */
export function DayBoard({ today, lateDay, dayStart, now, groups, hotel, spa }: {
  today: string;
  lateDay: string;
  dayStart: number;
  now: number;
  groups: Groups | null;
  /** Null for somebody without Hotel, or without Spa. */
  hotel: Read<{ villas?: readonly Villa[]; complete: boolean }> | null;
  spa: Read<{ appointments: readonly Appointment[] }> | null;
}) {
  const phone = useIsMobile(640);
  const [kept, keep] = useStoredState("today-board", "");
  const complete = hotel?.data?.complete !== false;
  const villas = groups ? villaLanes(groups, hotel?.data?.villas ?? []) : null;
  const day = spa?.data ? spaDay(spa.data.appointments, dayStart, now) : null;
  const loading = Boolean(hotel?.pending || spa?.pending);
  const empty = !loading && !villas?.lanes.length && !day?.lanes.length;
  const open = !empty && (!phone || kept === "open");
  const { box, style } = useRoom("board", 44, { loading, rest: !loading });
  const Chevron = open ? ChevronUp : ChevronDown;
  const fold = { type: "button", "aria-expanded": open, onClick: () => keep(open ? "" : "open") } as const;
  const count = (group: keyof typeof COUNTS) => <Count group={group} stays={groups?.[group]} more={!complete} failed={hotel!.failed} short={phone} />;
  const massages = day?.lanes.reduce((sum, lane) => sum + lane.massages.length, 0);
  return (
    <div ref={box} style={style} className="grid min-w-0 content-start gap-x-10 gap-y-3 grid-cols-[repeat(auto-fit,minmax(min(28rem,100%),1fr))]">
      {hotel ? (
        <section aria-label="Hotel" className="@container min-w-0">
          {/* Where there is room each number heads its column: in the villa, leaving on the left, arriving on the right. */}
          <div className="grid @max-[28rem]:-mx-2 @max-[28rem]:grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.3fr)_auto] @max-[18rem]:grid-cols-2 @[28rem]:grid-cols-[minmax(0,9rem)_minmax(0,1fr)_minmax(0,1fr)] @[28rem]:gap-x-3">
            {count("inHouse")}
            {count("leaving")}
            <span className="contents @[28rem]:flex @[28rem]:flex-wrap @[28rem]:justify-between @[28rem]:gap-x-2">{count("arriving")}{count("balanceDue")}</span>
            {phone && !empty ? (
              <button {...fold} className={cn(COUNT, "justify-items-center")}>
                <span className="text-xs leading-4 text-muted-foreground">Board</span><Chevron aria-hidden className="my-1 size-4" />
              </button>
            ) : null}
          </div>
          {complete ? null : <p role="status" className="text-xs text-muted-foreground">Some of today’s stays could not be loaded.</p>}
          {hotel.failed ? <Button variant="ghost" className="min-h-11" aria-label="Try again: Hotel counts" onClick={hotel.again}>Try again</Button> : null}
          {open && villas?.lanes.length ? <Villas lanes={villas.lanes} quiet={complete ? villas.quiet : []} today={today} lateDay={lateDay} /> : null}
        </section>
      ) : phone && massages ? (
        <button {...fold} className={cn("-mx-2 flex min-h-11 items-center justify-between gap-2 rounded-md px-2 text-start text-sm font-medium hover:bg-muted", FOCUS)}>
          {massages} {massages === 1 ? "massage" : "massages"} today <Chevron aria-hidden className="size-4 shrink-0" />
        </button>
      ) : null}
      {open && day?.lanes.length ? <Therapists day={day} today={today} dayStart={dayStart} /> : null}
    </div>
  );
}

const COUNTS = { inHouse: "In house", leaving: "Leaving", arriving: "Arriving", balanceDue: "Balance due" };

/** One of the hotel's four numbers, opening Hotel with that list. A zero is quiet, not gone. */
function Count({ group, stays, more, failed, short }: { group: keyof typeof COUNTS; stays: readonly Stay[] | undefined; more: boolean; failed: boolean; short: boolean }) {
  const money = group === "balanceDue";
  return (
    <Link
      href={`/admin/hotel?today=${group}`}
      aria-label={money && stays ? `Balance due: ${stays.length ? `${stays.length} ${stays.length === 1 ? "stay" : "stays"}, ${balanceTotals(stays).map(({ text }) => text).join(" and ")}` : "none"}` : undefined}
      className={COUNT}
    >
      <span className="text-xs leading-4 text-muted-foreground">{COUNTS[group]}</span>
      <span data-count="" className={cn("text-base leading-6 font-semibold wrap-anywhere tabular-nums @[28rem]:text-sm", stays && !stays.length && "font-normal text-muted-foreground")}>
        {failed ? <span className="text-xs">Unavailable</span> : !stays ? <><span className="sr-only">Loading count</span><Skeleton className="h-5 w-8" /></>
          : money ? stays.length ? short ? shortBalance(stays) : balanceTotals(stays).map(({ text }) => text).join(" + ") : "—" : `${stays.length}${more ? "+" : ""}`}
      </span>
    </Link>
  );
}

/** Each currency apart, short enough for a quarter of a phone: "฿13K". */
function shortBalance(stays: readonly Stay[]) {
  const totals = new Map<string, number>();
  for (const stay of stays) totals.set(stay.currency ?? "THB", (totals.get(stay.currency ?? "THB") ?? 0) + stayBalance(stay));
  return [...totals].map(([currency, total]) => formatMoney(total, currency, { decimals: "compact" })).join(" ");
}

function Villas({ lanes, quiet, today, lateDay }: { lanes: VillaLane[]; quiet: Villa[]; today: string; lateDay: string }) {
  const [showQuiet, setShowQuiet] = useState(false);
  const few = lanes.length + quiet.length <= SHOWN;
  return (
    <>
      <div aria-hidden className={cn(LANE, "text-xs text-muted-foreground @[28rem]:hidden")}><span /><span className="grid grid-cols-2 gap-x-1"><span>Leaving</span><span>Arriving</span></span></div>
      <ul aria-label="Villas today" className="divide-y divide-border border-y border-border">
        {lanes.map((lane) => <VillaLine key={lane.id} id={lane.id} name={lane.name} today={today}>{lane.stays.map(({ stay, phase }) => <StayBar key={stay._id} stay={stay} phase={phase} villa={lane.name} today={today} lateDay={lateDay} />)}</VillaLine>)}
        {few || showQuiet ? quiet.map((villa) => <VillaLine key={villa._id} id={villa._id} name={villa.name} today={today} />) : null}
      </ul>
      {!few && quiet.length ? <Button variant="ghost" className="-ms-4 min-h-11 font-normal text-muted-foreground" aria-expanded={showQuiet} onClick={() => setShowQuiet((current) => !current)}>{quiet.length} quiet</Button> : null}
    </>
  );
}

/** One villa's day: the left half is the morning, the right half the afternoon. */
function VillaLine({ id, name, today, children }: { id: string; name: string; today: string; children?: ReactNode }) {
  return (
    <li className={cn(LANE, "py-1")}>
      <span className={NAME}>{name}</span>
      <div data-villa={id} data-day={today} className="grid min-h-9 min-w-0 grid-flow-row-dense grid-cols-2 gap-1">{children ?? <span className="sr-only">Nobody today</span>}</div>
    </li>
  );
}

/** Where a stay's bar lies: one that goes on past today has no end on that side. */
const SHAPE: Record<Phase, string> = {
  leaving: "col-start-1 rounded-e-sm border-e-[3px]",
  arriving: "col-start-2 rounded-s-sm border-s-[3px]",
  here: "col-span-2",
  missing: "col-span-2 rounded-s-sm border-s-[3px]",
};
const SAID: Record<Phase, string> = { leaving: "leaving", arriving: "arriving", here: "staying", missing: "did not arrive" };

function StayBar({ stay, phase, villa, today, lateDay }: { stay: Stay; phase: Phase; villa: string; today: string; lateDay: string }) {
  const due = stayBalance(stay), pending = statusKey(stay) === "pending";
  const words = [
    phase === "missing" ? "Did not arrive" : null,
    pending ? "Not confirmed" : null,
    stay.stayStatus === "checked_out" ? "Checked out" : null,
    phase === "leaving" && !stay.stayStatus && stay.checkIn < lateDay ? "Not checked in" : null,
    phase === "leaving" && stay.checkOut < today ? `Due out ${displayDate(stay.checkOut)}` : null,
    phase === "arriving" && stay.checkIn < today ? dueSince(stay.checkIn, today) : null,
    phase === "here" && !due ? `Until ${displayDate(stay.checkOut)}` : null,
  ].filter((word) => word !== null);
  const owed = due > 0 ? `${formatMoney(due, stay.currency)} due` : null;
  return (
    <Link
      href={`/admin/hotel?booking=${encodeURIComponent(stay._id)}`}
      data-stay={stay._id} data-villa={stay.propertyId} data-day={today} data-phase={phase}
      aria-label={[stay.guestName, SAID[phase], villa, ...words.filter((word) => word.toLowerCase() !== SAID[phase]), owed].filter(Boolean).join(", ")}
      style={{ "--bar": hotelStatusColor(statusKey(stay)) } as CSSProperties}
      className={cn("grid min-h-11 min-w-0 content-center px-2 py-1 text-xs leading-4 hover:brightness-95 sm:pointer-fine:min-h-9 dark:hover:brightness-125", TINT, FOCUS, SHAPE[phase],
        (pending || phase === "missing") && "border-y border-dashed bg-transparent", stay.stayStatus === "checked_out" && "text-muted-foreground")}
    >
      <span className="font-semibold wrap-break-word">{stay.guestName}</span>
      {words.length || owed ? <span className="flex flex-wrap gap-x-2">{words.map((word) => <span key={word}>{word}</span>)}{owed ? <span className="font-semibold tabular-nums">{owed}</span> : null}</span> : null}
    </Link>
  );
}

function Therapists({ day, today, dayStart }: { day: ReturnType<typeof spaDay>; today: string; dayStart: number }) {
  const span = day.to - day.from, hours = hoursOf(day);
  const at = (minute: number) => ((minute - day.from) / span) * 100;
  const time = (minute: number) => clockOf(minute, dayStart);
  const inside = day.now >= day.from && day.now <= day.to, mayBook = useMayBook();
  // The next quarter of an hour: nothing is booked in the past.
  const next = Math.ceil(day.now / 15) * 15;
  return (
    <section aria-label="Therapists" className="@container min-w-0">
      <div className={cn(LANE, "text-xs text-muted-foreground")}>
        <span className="flex min-h-5 items-center gap-1.5 self-end text-foreground">{inside ? <><span aria-hidden className="h-3.5 w-0.5 bg-destructive" /><span className="tabular-nums">Now {time(Math.floor(day.now))}</span></> : null}</span>
        {/* The hours, each at its line. Close together, every second one. */}
        <div aria-hidden className="relative h-5 self-end tabular-nums sm:mt-6">
          {hours.map((minute, index) => <span key={minute} style={{ left: `${at(minute)}%` }} className={cn("absolute bottom-0 whitespace-nowrap", index % 2 && (hours.length > 12 ? "@max-[34rem]:hidden" : "@max-[20rem]:hidden"))}>{minute / 60}</span>)}
        </div>
      </div>
      <ul aria-label="Therapists today" className="divide-y divide-border border-y border-border">
        {day.lanes.map((lane) => (
          <li key={lane.id} className={cn(LANE, "py-1")}>
            <span className={NAME}>{lane.name}</span>
            {/* What an empty place on this line is: whose, which day, and between which hours. */}
            <div data-therapist={lane.id} data-day={today} data-from={time(day.from)} data-to={time(day.to)} className="@container relative min-w-0" style={{ height: `${lane.rows * 2.75}rem` }}>
              {hours.map((minute) => {
                const empty = mayBook && minute + 60 > next && !lane.massages.some((one) => one.start < minute + 60 && one.until > minute);
                return <Hour key={minute} therapist={lane} today={today} time={time(minute)} bookAt={empty ? time(Math.max(minute, next)) : null} style={{ left: `${at(minute)}%`, width: `${(60 / span) * 100}%` }} />;
              })}
              {/* Under the bars, so it crosses no word. */}
              {inside ? <span aria-hidden data-now="" style={{ left: `${at(day.now)}%` }} className="pointer-events-none absolute -inset-y-1 w-0.5 bg-destructive" /> : null}
              {lane.massages.map((massage) => <MassageBar key={massage.appointment._id} {...massage} therapist={lane} today={today} at={at} time={time} />)}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One hour on a therapist's line. With a mouse an empty one opens the calendar with a new booking there; the bar says so when the
 * therapist isn't working then. Not with a finger, which would miss a massage beside it, nor one by one with a keyboard: "New massage" is for them.
 */
function Hour({ therapist, today, time, bookAt, style }: { therapist: { id: string; name: string }; today: string; time: string; bookAt: string | null; style: CSSProperties }) {
  const place = { "aria-hidden": true, "data-place": "", "data-therapist": therapist.id, "data-day": today, "data-time": time, style } as const, line = "absolute inset-y-0 border-s border-border/60";
  if (!bookAt) return <span {...place} className={line} />;
  return (
    <Link {...place} tabIndex={-1} title={`New massage, ${bookAt} with ${therapist.name}`} href={staffCalendarHref({ date: today, staffId: therapist.id, bookAt })} className={cn(line, "group grid place-items-center pointer-coarse:pointer-events-none")}>
      <span className="grid size-[calc(100%-4px)] place-items-center rounded-sm border-[1.5px] border-dashed border-emerald-700 bg-card text-sm font-semibold opacity-0 group-hover:opacity-100 dark:border-emerald-500">+</span>
    </Link>
  );
}

/**
 * To scale, with its turnaround after it. Its words may stand past its end, as far as the next one; what has no room isn't cut in half.
 * A mouse opens it on the bar and on the words; what is empty beside them belongs to the hour. A finger gets all of it.
 */
function MassageBar({ appointment, who, start, end, until, room, row, therapist, today, at, time }: ReturnType<typeof spaDay>["lanes"][number]["massages"][number] & {
  therapist: { id: string; name: string }; today: string; at: (minute: number) => number; time: (minute: number) => string;
}) {
  const status = displayStatus(appointment), { label } = appointmentStatus(status);
  const wide = (to: number) => `${at(to) - at(start)}%`, across = (to: number) => `${at(to) - at(start)}cqw`;
  // Begun last night, or going on past midnight: its words keep the real times.
  const hours = `${resortTime24(appointment.start)} to ${resortTime24(appointment.end)}`;
  const top = `${row * 2.75}rem`, over = status === "completed" || status === "unpaid";
  return (
    <>
      <span aria-hidden data-bar="" style={{ left: `${at(start)}%`, width: wide(end), top, "--bar": appointmentStatusColor(status) } as CSSProperties} className={cn("absolute my-0.5 h-10 rounded-sm border-s-[3px]", TINT)} />
      {until > end ? <span aria-hidden style={{ left: `${at(end)}%`, width: `${at(until) - at(end)}%`, top }} className="absolute my-0.5 h-10 rounded-e-sm bg-[repeating-linear-gradient(135deg,var(--color-border)_0_1px,transparent_1px_5px)]" /> : null}
      <Link
        href={staffCalendarHref({ date: today, appointmentId: appointment._id })}
        data-appointment={appointment._id} data-therapist={therapist.id} data-day={today} data-time={time(start)} data-until={time(end)}
        aria-label={`${hours}: ${who}, ${appointment.serviceNameSnapshot}, with ${therapist.name}, ${label}`}
        style={{ left: `${at(start)}%`, top, width: `clamp(${across(end)}, 8rem, ${across(room)})` }}
        className={cn("absolute h-11 min-w-6 rounded-sm pointer-fine:pointer-events-none", FOCUS)}
      >
        <span aria-hidden style={{ width: across(end) }} className="absolute inset-y-0 min-w-6 pointer-events-auto" />
        <span aria-hidden className={cn("@container flex h-full flex-col justify-center ps-1.5 text-xs leading-4", over && "text-muted-foreground")}>
          <span className="pointer-events-auto hidden w-fit max-w-full font-semibold whitespace-nowrap tabular-nums @[2rem]:block">{resortTime24(appointment.start)}{status === "booked" ? null : <span className="hidden font-normal @[6.5rem]:inline"> {label}</span>}</span>
          <span className="pointer-events-auto hidden w-fit max-w-full truncate @[3.5rem]:block">{who}</span>
        </span>
      </Link>
    </>
  );
}
