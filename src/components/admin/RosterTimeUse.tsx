import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { localDayRange } from "convex/shared/schedule";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { HATCH } from "@/components/admin/PaidBar";
import { useMayBook } from "@/components/admin/SiteStayDetails";
import { Button } from "@/components/ui/button";
import { staffCalendarHref } from "@/lib/staff-links";
import { useNow } from "@/lib/staff-bookings";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { isoWeekdayShort, staffTime } from "@/shared/format/dates";

type Week = FunctionReturnType<typeof api.services.roster.getWeek>;
type Use = Week["time"][number];

const QUARTER = 900_000;
const duration = (ms: number) => {
  const minutes = Math.round(ms / 60_000), hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${rest} min`;
};
const share = (part: number, whole: number) => whole ? (part / whole) * 100 : 0;
const percentText = ({ bookedMs, shiftMs }: Use) => {
  const percent = share(bookedMs, shiftMs);
  return percent > 0 && percent < 0.5 ? "<1%" : `${Math.round(percent)}%`;
};
const inWords = (use: Use) => !use.shiftMs
  ? `No shifts this week.${use.outsideMs ? ` ${duration(use.outsideMs)} is booked all the same.` : ""}`
  : `${duration(use.bookedMs)} booked and ${duration(use.turnaroundMs)} turnaround of ${duration(use.shiftMs)} on shift.${use.outsideMs ? ` ${duration(use.outsideMs)} more is booked outside shift hours or in a break.` : ""}`;

/**
 * How much of each therapist's shift hours is booked in the shown week. Time only: nobody is ranked or graded.
 * A row opens its free times, and a free time starts a booking there.
 */
export function RosterTimeUse({ staff, time, dates, shownDay }: {
  staff: Week["staff"];
  time: readonly Use[];
  dates: readonly string[];
  /** The day the roster is on, whose free times a row opens at. */
  shownDay: string;
}) {
  const [open, setOpen] = useState<Id<"staff"> | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const now = useNow();
  const byPerson = new Map(time.map((use) => [use.staffId, use]));
  const longest = Math.max(1, ...time.map((use) => use.shiftMs));
  const day = picked && dates.includes(picked) ? picked : shownDay;

  return (
    <section aria-labelledby="roster-time-use" className="border-t border-border">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
        <h2 id="roster-time-use" className="text-sm font-semibold">Time booked</h2>
        <p className="text-xs text-muted-foreground">Of shift hours this week, without breaks and time off. Longer bar, longer hours; hatched is turnaround.</p>
      </div>
      <ul>
        {staff.map((person) => {
          const use = byPerson.get(person._id);
          if (!use) return null;
          const shown = open === person._id;
          return (
            <li key={person._id} className="border-t border-border">
              <button
                type="button"
                aria-expanded={shown}
                aria-label={`${person.name}: ${use.shiftMs ? `${percentText(use)} booked. ` : ""}${inWords(use)} Free times`}
                className="flex min-h-11 w-full items-center gap-3 px-4 py-1 text-start text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() => setOpen(shown ? null : person._id)}
              >
                <span className="w-24 shrink-0 [overflow-wrap:anywhere] sm:w-44">{person.name}</span>
                <span className="min-w-0 max-w-xl flex-1">
                  {use.shiftMs ? (
                    <span aria-hidden className="relative block h-3 rounded-xs bg-muted ring-1 ring-inset ring-border" style={{ width: `${share(use.shiftMs, longest)}%` }}>
                      <span data-segment="booked" className="absolute inset-y-0 start-0 rounded-s-xs bg-foreground/70" style={{ width: `${share(use.bookedMs, use.shiftMs)}%` }} />
                      <span data-segment="turnaround" className={cn("absolute inset-y-0", HATCH)} style={{ insetInlineStart: `${share(use.bookedMs, use.shiftMs)}%`, width: `${share(use.turnaroundMs, use.shiftMs)}%` }} />
                    </span>
                  ) : <span className="text-xs text-muted-foreground">No shifts</span>}
                </span>
                <span className="ms-auto w-11 shrink-0 text-end tabular-nums">{use.shiftMs ? percentText(use) : "–"}</span>
              </button>
              {shown ? <FreeTimes use={use} dates={dates} day={day} onDay={setPicked} now={now} name={person.name} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function FreeTimes({ use, dates, day, onDay, now, name }: { use: Use; dates: readonly string[]; day: string; onDay: (date: string) => void; now: number; name: string }) {
  const mayBook = useMayBook();
  const over = day < resortTodayIso(now);
  const [dayStart, dayEnd] = localDayRange(day);
  // From the next quarter hour: that is where a booking can start. One that runs past midnight is under both days.
  const free = over ? [] : use.free.flatMap(([from, to]) => {
    const start = Math.ceil(Math.max(from, now, dayStart) / QUARTER) * QUARTER;
    return start < dayEnd && start + QUARTER <= to ? [{ start, end: to }] : [];
  });
  const line = "flex min-h-11 items-center gap-3 border-t border-border";
  return (
    <div className="grid gap-2 px-4 pb-3">
      <p className="text-sm text-muted-foreground">{inWords(use)}</p>
      <div role="group" aria-label="Day of the free times" className="flex flex-wrap gap-1">
        {dates.map((date) => (
          <Button key={date} type="button" size="sm" variant={date === day ? "secondary" : "ghost"} aria-pressed={date === day} className="min-h-11 min-w-11 px-2" onClick={() => onDay(date)}>
            {isoWeekdayShort(date)} {Number(date.slice(8))}
          </Button>
        ))}
      </div>
      {free.length ? (
        <ul aria-label={`${name}’s free times`} className="max-w-md">
          {free.map(({ start, end }) => {
            const words = <><span className="tabular-nums">{staffTime(start)}–{staffTime(end)}</span><span className="text-muted-foreground">{duration(end - start)}</span></>;
            return (
              <li key={start}>
                {mayBook ? (
                  <Link href={staffCalendarHref({ date: day, staffId: use.staffId, bookAt: resortTime24(start) })} className={cn(line, "text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring")}>
                    {words}
                    <span className="ms-auto flex items-center gap-1 font-medium">Book <ChevronRight aria-hidden className="size-4" /></span>
                  </Link>
                ) : <span className={cn(line, "text-sm")}>{words}</span>}
              </li>
            );
          })}
        </ul>
      ) : <p className="text-sm">{over ? "This day is over." : "No free time on this day."}</p>}
    </div>
  );
}
