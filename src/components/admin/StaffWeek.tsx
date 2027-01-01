import type { Doc } from "convex/_generated/dataModel";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AskedHeart } from "@/components/admin/AskedFor";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { hoursOf, offHours, shareOf, type Hours } from "@/lib/admin/in-hand/week";
import { DAY_MS, resortMidnight } from "convex/shared/time";
import { formatDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

type Person = Doc<"staff">;
/** One line in a therapist's day. `until`: when the room is ready again. */
export type WeekItem = {
  id: string; staffId: string; start: number; end: number; until: number;
  kind: "booking" | "away" | "break";
  time: string; name: string; what: string;
  /** What a screen reader says. */
  says: string;
  color: string;
  quiet?: boolean; struck?: boolean; moves?: boolean;
  /** With the therapist they asked for. */
  asked?: boolean;
};

/** Hatched, as in the day: this person doesn't work then. */
const OFF = "bg-muted bg-[repeating-linear-gradient(135deg,transparent_0_7px,color-mix(in_oklab,var(--color-foreground)_9%,transparent)_7px_8px)]";
const within = (item: { start: number; until: number }, date: string) => {
  const midnight = resortMidnight(date);
  return item.start < midnight + DAY_MS && item.until > midnight;
};

/**
 * The week on Staff bookings: a row for each therapist and a column for each day. A computer and an iPad name every
 * booking; a phone, and a booking in the hand, draw them as bars at their time of day.
 */
export function StaffWeek({ dates, today, staff, items, shifts, bars, compact, holding, openedId, onDay, onItem, canDrop, onDrop, head, cell }: {
  dates: readonly string[];
  today: string;
  staff: readonly Person[];
  items: readonly WeekItem[];
  shifts: readonly { staffId: string; start: number; end: number }[];
  /** Bars without names. */
  bars: boolean;
  /** Zoomed out: rows as low as they go. Otherwise few therapists fill the height. */
  compact: boolean;
  /** Something is in the hand: `head` and `cell` say and draw where it fits. */
  holding: boolean;
  openedId?: string;
  /** To the day itself, with this therapist in sight. */
  onDay: (date: string, staffId?: string) => void;
  onItem: (id: string) => void;
  canDrop: (id: string, staffId: string) => boolean;
  /** Dragged with the mouse to another day or therapist: it keeps its time. */
  onDrop: (id: string, date: string, staffId: string) => void;
  head: (date: string) => ReactNode;
  cell: (person: Person, date: string, hours: Hours) => ReactNode;
}) {
  const hours = hoursOf(dates, [...shifts, ...items.filter((item) => item.kind === "booking")]);
  const dragged = useRef<string | null>(null), [over, setOver] = useState("");
  return (
    <div data-slot="staff-week" className="min-h-0 flex-1 overflow-auto border-t border-border">
      <table className={cn("w-full table-fixed border-separate border-spacing-0 text-sm", !compact && "h-full")}>
        <caption className="sr-only">Therapists by day, {formatDate(dates[0], { style: "long", weekday: true })} to {formatDate(dates[6], { style: "long", weekday: true })}</caption>
        <colgroup><col className="w-11 sm:w-20 lg:w-36" />{dates.map((date) => <col key={date} />)}</colgroup>
        <thead>
          <tr>
            <td className="sticky top-0 z-20 border-b border-border bg-card" />
            {dates.map((date) => {
              const count = items.filter((item) => item.kind === "booking" && !item.struck && within(item, date)).length;
              const label = <>
                <span className="block text-xs text-muted-foreground">{formatDate(date, { style: "short", weekday: true }).slice(0, 3)}</span>
                <span className={cn("block text-[15px] font-semibold tabular-nums", date === today && "underline decoration-2 underline-offset-4")}>{Number(date.slice(8))}</span>
              </>;
              return (
                <th key={date} scope="col" aria-current={date === today ? "date" : undefined} className="sticky top-0 z-20 border-b border-s border-border bg-card p-0 font-normal">
                  {holding ? <div className="px-0.5 py-1.5 text-center leading-tight">{label}{head(date)}</div> : (
                    <button type="button" aria-label={`${formatDate(date, { style: "long", weekday: true })}, ${count === 1 ? "1 massage" : `${count || "no"} massages`}`} onClick={() => onDay(date)} className="block min-h-11 w-full px-0.5 py-1.5 text-center leading-tight outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                      {label}
                      <span aria-hidden className="block text-xs text-muted-foreground tabular-nums">{count || "–"}<span className="hidden lg:inline">{count ? count === 1 ? " massage" : " massages" : ""}</span></span>
                    </button>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {staff.map((person) => {
            const theirs = shifts.filter((shift) => shift.staffId === person._id);
            return (
              <tr key={person._id}>
                <th scope="row" className="border-b border-border px-1 font-normal sm:px-2 lg:px-4">
                  <span className="flex min-w-0 flex-col items-center gap-1 text-center lg:flex-row lg:gap-2.5 lg:text-start">
                    <StaffAvatar staff={person} className="size-7 text-xs sm:size-9" />
                    <span className="block w-full min-w-0 truncate text-[11px] sm:text-sm sm:font-semibold">{person.name}</span>
                  </span>
                </th>
                {dates.map((date) => {
                  const mine = items.filter((item) => item.staffId === person._id && within(item, date)), gaps = offHours(theirs, date, hours), key = `${person._id} ${date}`;
                  const off = gaps.length === 1 && gaps[0].end - gaps[0].start >= (hours.to - hours.from) * 60_000, count = mine.filter((item) => item.kind === "booking").length;
                  return (
                    <td
                      key={date}
                      data-week-cell={key}
                      className={cn("relative border-b border-s border-border p-0 align-top", holding ? "h-[max(8.5rem,calc(var(--ec-hour-height-override)*2.125))] bg-muted/70" : "h-[calc(var(--ec-hour-height-override)*1.625)] sm:h-[calc(var(--ec-hour-height-override)*1.375)]", off && OFF, over === key && "ring-2 ring-foreground ring-inset")}
                      onDragOver={(event) => {
                        if (!dragged.current || !canDrop(dragged.current, person._id)) return;
                        event.preventDefault();
                        setOver(key);
                      }}
                      onDragLeave={() => setOver((before) => before === key ? "" : before)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setOver("");
                        if (dragged.current && canDrop(dragged.current, person._id)) onDrop(dragged.current, date, person._id);
                      }}
                    >
                      {/* The day's heading does the same with the keyboard. */}
                      {holding ? null : (
                        <button
                          type="button" tabIndex={-1} onClick={() => onDay(date, person._id)}
                          aria-label={`${person.name}, ${formatDate(date, { style: "short", weekday: true })}, ${off ? "not working" : count === 1 ? "1 massage" : `${count || "no"} massages`}. Open the day`}
                          className="absolute inset-0 w-full outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                        />
                      )}
                      {off && !bars && !mine.length ? <span aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center text-xs text-muted-foreground">Off</span> : null}
                      {bars ? <Bars items={mine} gaps={off ? [] : gaps} date={date} hours={hours} grey={holding} openedId={openedId} /> : (
                        <div className="@container pointer-events-none relative grid gap-0.5 p-1">
                          {mine.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              data-slot="week-booking"
                              data-appointment={item.id}
                              data-opened={item.id === openedId || undefined}
                              aria-label={item.says}
                              title={item.says}
                              draggable={item.moves}
                              onDragStart={(event) => {
                                dragged.current = item.id;
                                event.dataTransfer.effectAllowed = "move";
                              }}
                              onDragEnd={() => {
                                dragged.current = null;
                                setOver("");
                              }}
                              onClick={() => onItem(item.id)}
                              style={{ "--item": item.color } as CSSProperties}
                              className={cn(
                                "pointer-events-auto flex min-h-6 w-full min-w-0 items-baseline gap-x-1.5 overflow-hidden rounded-e-sm border-s-[3px] px-1.5 py-0.5 text-start text-[13px] leading-tight outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-opened:ring-2 data-opened:ring-foreground pointer-coarse:min-h-11 @max-[7.5rem]:min-h-9 @max-[7.5rem]:flex-col",
                                item.kind === "booking" ? "border-s-(--item)! bg-card" : "border-s-transparent bg-muted text-muted-foreground",
                              )}
                            >
                              <span className={cn("shrink-0 tabular-nums", item.kind === "booking" && "font-semibold", item.quiet && "text-muted-foreground")}>{item.time}</span>
                              <span className={cn("block max-w-full min-w-0 truncate", item.quiet && "text-muted-foreground", item.struck && "line-through")}>{item.name}</span>
                              {item.asked ? <AskedHeart className="self-center" /> : null}
                              <span className="hidden min-w-0 truncate text-xs text-muted-foreground @min-[13rem]:block">{item.what}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {holding ? cell(person, date, hours) : null}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** What is taken in one day, at its time of day. The bar or the day itself says who. */
function Bars({ items, gaps, date, hours, grey, openedId }: { items: readonly WeekItem[]; gaps: readonly { start: number; end: number }[]; date: string; hours: Hours; grey: boolean; openedId?: string }) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      {gaps.map((gap) => <span key={`off-${gap.start}`} className={cn("absolute inset-x-0", OFF)} style={shareOf(gap, date, hours) ?? { display: "none" }} />)}
      {items.map((item) => {
        const place = shareOf({ start: item.start, end: item.kind === "booking" && grey ? item.until : item.end }, date, hours);
        return place ? (
          <span
            key={item.id}
            data-opened={item.id === openedId || undefined}
            className={cn("absolute inset-x-0.5 min-h-1 rounded-sm data-opened:ring-2 data-opened:ring-foreground sm:inset-x-1", grey ? "bg-[color-mix(in_oklab,var(--color-muted),var(--color-foreground)_24%)]" : "opacity-70", item.kind === "break" && "opacity-50")}
            style={{ ...place, ...(grey ? {} : { backgroundColor: item.kind === "booking" ? item.color : "var(--color-muted-foreground)" }) }}
          />
        ) : null;
      })}
    </span>
  );
}
