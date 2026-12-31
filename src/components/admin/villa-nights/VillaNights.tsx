import { Ban, Check, Clock, Globe, Hourglass, Lock, Plus } from "lucide-react";
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { addDays, nightsBetween, stayDates } from "convex/shared/dates";
import { resortMidnight } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { EventCalendarViewContext, useEventCalendar, useEventCalendarSelector } from "@/components/reui/event-calendar/event-calendar";
import { useEventCalendarGestures, wasRecentChipPress, wasRecentDrag } from "@/components/reui/event-calendar/event-calendar-dnd";
import { EventCalendarEvent } from "@/components/reui/event-calendar/event-calendar-event";
import type { CalendarEvent, EventCalendarResource, EventCalendarSegment } from "@/components/reui/event-calendar/event-calendar-types";
import { isoDate, type HotelEventData } from "@/lib/admin/booking-calendar-events";
import { allNights, nightWords, villaRows, type NightItem, type VillaRow } from "@/lib/admin/villa-nights";
import type { Party } from "@/lib/admin/parties";
import { formatMoney } from "@/shared/format";
import { formatResort } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { displayDate, stayBalance, stayRange, statusKey } from "../admin-bookings-shared";
import { HeldShort } from "../HeldForGuest";
import { WhenStay } from "../in-hand/stay-load";
import { nightUnder, type StaySceneStore } from "../in-hand/stay-scene";
import { sourceLabel } from "../labels";
import { PartyCount, PartySpine } from "../PartyList";
import { useScrollHold } from "./use-scroll-hold";

type ListData = FunctionReturnType<typeof api.bookings.admin.listForAdmin>;
type Chosen = { villa: string; from: string; to: string };

/** Bars on a time line lying down, as the calendar's own row for all-day stays draws them. */
const ON_ROWS = { view: "resource" } as const;
const local = (iso: string) => new Date(`${iso}T00:00:00`);
/** "3 January", as a screen reader says it. */
const spoken = (iso: string) => formatResort(resortMidnight(iso), "d MMMM");
const share = (part: number) => `${(part * 100).toFixed(4)}%`;

/**
 * Villas down, nights across. A night runs from the middle of its day to the middle of the next, so on a day one guest
 * leaves and another arrives both halves can be read. Drags, taps and drops go through the calendar around it, as in
 * the month. One Tab stop: the arrow keys go from night to night and villa to villa.
 */
export function VillaNights({ data: answer, asked, events, villas, today, phone, parties, hand }: {
  data: ListData | undefined;
  /** The days `data` is about. */
  asked: { from: string; to: string };
  events: readonly CalendarEvent<HotelEventData>[]; villas: readonly EventCalendarResource[]; today: string; phone: boolean; parties: ReadonlyMap<string, Party>;
  /** While a stay is held: the empty places it fits in stand in the rows instead of single free nights. */
  hand?: StaySceneStore;
}) {
  const visible = useEventCalendarSelector((state) => state.visibleRange);
  const first = isoDate(visible.start), end = isoDate(visible.end), count = nightsBetween(first, end);
  // For a moment after a step the answer may still be about other days: a night must never look free because of that.
  const data = answer && asked.from < first && asked.to > end ? answer : undefined;
  // The rows stay while other nights load, so nothing jumps.
  const [kept, keep] = useState(villas);
  if (villas !== kept && villas.length) keep(villas);
  const shown = villas.length ? villas : kept;
  const rows = useMemo<VillaRow[]>(() => data ? villaRows({ data, events, villas: shown, first, count })
    : shown.map(({ id, title }) => ({ id, name: title, status: "active", items: [], lanes: 1, free: [], nights: null, before: null })), [data, events, shown, first, count]);
  const days = useMemo(() => stayDates(first, addDays(first, count)), [first, count]);
  const all = data && rows.length > 1 ? allNights(rows) : null;
  const grid = useRef<HTMLDivElement>(null);
  useScrollHold(grid);

  // One Tab stop. `at`: where the keys are now; the first night of today until somebody moves.
  const [at, setAt] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  // While a stay is held its empty places are Tab stops of their own, and the stays share this one.
  const stops = rows.flatMap((row) => [...(hand ? [] : row.free).filter((night) => night >= today).map((night) => `${row.id} ${night}`), ...row.items.map((item) => `${row.id} ${item.event.id}`)]);
  const stop = at && stops.includes(at) ? at : stops[0];
  const column = useRef<string | null>(null);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const here = (event.target as HTMLElement).closest<HTMLElement>("[data-stop]");
    if (event.key === "Escape" && chosen) {
      event.stopPropagation();
      setChosen(null);
      return;
    }
    if (!here || event.altKey || event.metaKey) return;
    const cells = [...grid.current!.querySelectorAll<HTMLElement>("[data-stop]")].map((el) => ({ el, row: Number(el.dataset.row), from: el.dataset.from!, to: el.dataset.to! }));
    const from = cells.find((cell) => cell.el === here)!, inRow = (row: number) => cells.filter((cell) => cell.row === row).sort((a, b) => a.from.localeCompare(b.from));
    const mine = inRow(from.row), index = mine.indexOf(from);
    if (event.shiftKey && (event.key === "ArrowRight" || event.key === "ArrowLeft") && here.dataset.night !== undefined) {
      event.preventDefault();
      const next = mine[index + (event.key === "ArrowRight" ? 1 : -1)];
      // Only over empty nights in a row.
      if (next?.el.dataset.night === undefined || (event.key === "ArrowRight" ? next.from !== from.to : next.to !== from.from)) return;
      const villa = rows[from.row].id, start = chosen?.villa === villa ? chosen : { villa, from: from.from, to: from.to };
      const grows = event.key === "ArrowRight" ? next.to > start.to : next.from < start.from;
      setChosen(event.key === "ArrowRight" ? (grows ? { ...start, to: next.to } : { ...start, from: next.from }) : (grows ? { ...start, from: next.from } : { ...start, to: next.to }));
      column.current = next.from;
      next.el.focus();
      return;
    }
    const upright = event.key === "ArrowUp" || event.key === "ArrowDown";
    const night = column.current && from.from <= column.current && column.current < from.to ? column.current : from.from < first ? first : from.from;
    let to: (typeof cells)[number] | undefined;
    if (event.key === "ArrowRight") to = mine[index + 1];
    else if (event.key === "ArrowLeft") to = mine[index - 1];
    else if (event.key === "Home") to = event.ctrlKey ? inRow(cells[0].row)[0] : mine[0];
    else if (event.key === "End") to = event.ctrlKey ? inRow(cells[cells.length - 1].row).at(-1) : mine.at(-1);
    else if (upright) {
      const step = event.key === "ArrowUp" ? -1 : 1;
      for (let row = from.row + step; !to && row >= 0 && row < rows.length; row += step) {
        const line = inRow(row);
        to = line.find((cell) => cell.from <= night && night < cell.to) ?? line.findLast((cell) => cell.from <= night) ?? line[0];
      }
    } else return;
    event.preventDefault();
    if (!to) return;
    column.current = upright ? night : to.from;
    setChosen(null);
    to.el.focus();
  }

  const width = 100 / count;
  const lines: CSSProperties = { backgroundImage: "linear-gradient(to right, color-mix(in oklab, var(--color-border) 55%, transparent) 1px, transparent 1px)", backgroundSize: `${width}% 100%` };
  const names = "sm:grid sm:grid-cols-[clamp(9rem,22%,15rem)_minmax(0,1fr)]";
  const total = all && !hand ? <NightLine words={nightWords(all.nights, all.before, true)} label="All villas" /> : null;
  return (
    <EventCalendarViewContext.Provider value={ON_ROWS}><div
      ref={grid} data-slot="event-calendar-resource-view" role="grid" aria-label="Villas by nights" aria-colcount={count + 1} aria-busy={!data}
      className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}
      onFocus={(event) => {
        const key = (event.target as HTMLElement).closest<HTMLElement>("[data-stop]")?.dataset.stop;
        if (key) setAt(key);
      }}
    >
      {phone && total ? <div role="none" className="px-3 pt-2">{total}</div> : null}
      <div data-slot="scroll-area-viewport" role="none" className="min-h-0 overflow-y-auto overscroll-y-auto">
        <div role="row" className={cn("sticky top-0 z-20 border-b bg-card", names)}>
          <div role="columnheader" className="max-sm:sr-only flex items-end px-3 py-2 lg:px-4">{phone ? "Villa" : total ?? <span className="sr-only">Villa</span>}</div>
          <div role="none" className="grid" style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}>
            {days.map((day, index) => (
              <div key={day} role="columnheader" aria-label={`${formatResort(resortMidnight(day), "EEEE d MMMM")}${day === today ? ", today" : ""}`} className="grid justify-items-center gap-0.5 py-2 text-xs text-muted-foreground">
                <span aria-hidden>{formatResort(resortMidnight(day), "EEE")}</span>
                <span aria-hidden className={cn("grid h-7 min-w-7 place-items-center rounded-full px-1 text-sm font-semibold whitespace-nowrap tabular-nums text-foreground", day === today && "bg-primary text-primary-foreground")}>
                  {index && day.endsWith("-01") ? formatResort(resortMidnight(day), "d MMM") : Number(day.slice(8))}
                </span>
              </div>
            ))}
          </div>
        </div>
        {rows.map((row, index) => (
          <div key={row.id} role="row" className={cn("border-b last:border-b-0", names)}>
            <div role="rowheader" className="flex min-w-0 flex-wrap items-baseline gap-x-3 px-3 pt-2 sm:flex-col sm:justify-center sm:gap-y-0.5 sm:py-1.5 lg:px-4">
              <span className="max-w-full text-sm font-semibold wrap-anywhere">{row.name}</span>
              {hand ? <WhenStay store={hand}>{({ VillaAbout }) => <VillaAbout store={hand} villaId={row.id} />}</WhenStay> : row.nights ? <NightLine words={nightWords(row.nights, row.before)} /> : data ? <span className="text-xs text-muted-foreground">{row.status === "draft" ? "Draft" : "Archived"}</span> : null}
            </div>
            <Strip row={row} index={index} first={first} count={count} today={today} stop={stop} chosen={chosen?.villa === row.id ? chosen : null} parties={parties} style={lines} hand={hand} />
          </div>
        ))}
      </div>
    </div></EventCalendarViewContext.Provider>
  );
}

function NightLine({ words, label }: { words: string[]; label?: string }) {
  return (
    // The dot stands before each word and is cut off where a line begins.
    <div className="min-w-0 max-w-full overflow-hidden text-xs text-muted-foreground tabular-nums">
      <p className="-ms-3 flex flex-wrap">
        {[...(label ? [label] : []), ...words].map((word, index) => <span key={word} className={cn("before:inline-block before:w-3 before:text-center before:content-['·']", label && !index && "font-medium text-foreground")}>{word}</span>)}
      </p>
    </div>
  );
}

function Strip({ row, index, first, count, today, stop, chosen, parties, style, hand }: {
  row: VillaRow; index: number; first: string; count: number; today: string; stop: string | undefined; chosen: Chosen | null;
  parties: ReadonlyMap<string, Party>; style: CSSProperties; hand: StaySceneStore | undefined;
}) {
  const { settings } = useEventCalendar<HotelEventData>();
  const gestures = useEventCalendarGestures<HotelEventData>();
  /** Middle of a day, as a share of the strip. */
  const middle = (day: string) => Math.min(1, Math.max(0, (nightsBetween(first, day) + 0.5) / count));
  const place = (start: string, end: string): CSSProperties => ({ left: share(middle(start)), width: share(middle(end) - middle(start)) });
  const free = new Set(hand ? [] : row.free.filter((night) => night >= today));

  function onNight(night: string, event: MouseEvent) {
    if (wasRecentDrag() || wasRecentChipPress()) return;
    if (chosen && chosen.from <= night && night < chosen.to) {
      settings.onSelectSlot?.({ start: local(chosen.from), end: local(chosen.to), allDay: true, view: "resource", resourceId: row.id });
      return;
    }
    settings.onSlotClick?.({ date: local(night), allDay: true, view: "resource", resourceId: row.id }, event);
  }

  return (
    <div
      role="none" className={cn("relative touch-pan-y", hand && "bg-muted/70")} style={{ ...style, minHeight: `calc(var(--ec-hour-height-override, 4rem) * ${row.lanes})` }}
      // A night that isn't a place: the bar says why, and goes to the closest that is.
      onClick={hand && ((event) => { const night = nightUnder(event); if (night) hand.get()?.tap(row.id, night.day); })}
    >
      {[addDays(first, -1), ...stayDates(first, addDays(first, count))].map((night, column) => {
        const drop = { "data-ec-day": local(night).getTime(), "data-ec-resource": row.id, "data-ec-night": "", style: place(night, addDays(night)) };
        if (!free.has(night)) return <span key={night} aria-hidden className="absolute inset-y-0" {...drop} />;
        const key = `${row.id} ${night}`, picked = chosen && chosen.from <= night && night < chosen.to;
        return (
          <div key={night} role="gridcell" aria-colindex={column + 1} className="absolute inset-y-0" {...drop}>
            <button
              type="button" data-stop={key} data-row={index} data-from={night} data-to={addDays(night)} data-night="" tabIndex={stop === key ? 0 : -1}
              aria-label={`${row.name}, ${spoken(night)}, free${picked ? `, ${nightsBetween(chosen.from, chosen.to)} nights chosen` : ""}`}
              className={cn("group/night grid size-full cursor-pointer place-items-center rounded-md outline-none transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", picked && "bg-primary/10 hover:bg-primary/15")}
              onPointerDown={(event) => gestures.beginCreate(event, local(night), true)}
              onClick={(event) => onNight(night, event)}
            >
              <Plus aria-hidden className="size-4 text-muted-foreground opacity-0 group-hover/night:opacity-70 group-focus-visible/night:opacity-100" />
            </button>
          </div>
        );
      })}
      {row.items.map((item) => (
        <div
          key={item.event.id} role="gridcell" aria-colindex={Math.max(1, nightsBetween(first, item.start) + 2)} aria-colspan={Math.max(1, nightsBetween(item.start < first ? first : item.start, item.end))}
          className="absolute z-10 px-px py-1"
          style={{ ...place(item.start, item.end), top: share(item.lane / row.lanes), height: share(1 / row.lanes) }}
        >
          {/* The day lines end at a bar. */}
          <div role="none" className={cn("h-full bg-card", item.data.kind === "booking" && "rounded-md")}><Bar item={item} villa={row.name} row={index} stop={stop === `${row.id} ${item.event.id}`} stopKey={`${row.id} ${item.event.id}`} before={item.start < first} after={item.end > addDays(first, count - 1)} party={item.data.kind === "booking" ? parties.get(item.data.booking._id) : undefined} /></div>
        </div>
      ))}
      {hand ? <WhenStay store={hand}>{({ VillaPlaces }) => <VillaPlaces store={hand} villaId={row.id} row={index} shown={{ from: first, to: addDays(first, count) }} place={place} />}</WhenStay> : null}
      <Ghost villa={row.id} place={place} />
    </div>
  );
}

/** Where a dragged stay would land, or the nights being dragged over for a new one. */
function Ghost({ villa, place }: { villa: string; place: (start: string, end: string) => CSSProperties }) {
  const ghost = useEventCalendarSelector<HotelEventData, { start: string; end: string; valid: boolean } | null>((state) => {
    const { drag, slotDraft } = state;
    if (drag) return (drag.proposedResourceId ?? drag.occurrence.event.resourceId) === villa ? { start: isoDate(drag.proposedStart), end: isoDate(drag.proposedEnd), valid: drag.valid } : null;
    return slotDraft?.allDay && slotDraft.resourceId === villa ? { start: isoDate(slotDraft.start), end: isoDate(slotDraft.end), valid: true } : null;
  }, { isEqual: (a, b) => a?.start === b?.start && a?.end === b?.end && a?.valid === b?.valid });
  if (!ghost) return null;
  return (
    <span aria-hidden style={place(ghost.start, ghost.end)} className={cn("pointer-events-none absolute inset-y-1 z-20 grid place-items-center overflow-hidden rounded-md text-xs font-medium whitespace-nowrap outline outline-2 -outline-offset-2 outline-dashed", ghost.valid ? "bg-primary/10 text-primary outline-primary/60" : "bg-destructive/10 text-destructive outline-destructive/60")}>
      {stayRange(ghost)}
    </span>
  );
}

const SITE_STRIPES = "bg-[repeating-linear-gradient(135deg,color-mix(in_oklab,var(--ec-event-color)_26%,transparent)_0_6px,transparent_6px_12px)] outline outline-1 -outline-offset-1 outline-(--ec-event-color)/40";
/** Told apart without colour: booked is filled with its arrival marked, held is dashed, another site's is striped, a block is square and locked. */
const SHAPES = {
  booked: "rounded-md border-s-[3px] border-(--ec-event-color)!",
  held: "rounded-md bg-transparent dark:bg-transparent outline outline-2 -outline-offset-2 outline-dashed outline-(--ec-event-color)",
  cancelled: "rounded-md bg-transparent dark:bg-transparent inset-ring-(--ec-event-color)/40 text-muted-foreground line-through",
  site: `rounded-md bg-transparent dark:bg-transparent ${SITE_STRIPES}`,
  block: "rounded-none bg-muted dark:bg-muted inset-ring-foreground/15",
};

/** What a bar says: its shape, its mark, its name and one line more; `spoken` is all of it for a screen reader. */
function barOf(data: HotelEventData, title: string, villa: string) {
  if (data.kind === "hostBlock") {
    const { start, end, reason } = data.block;
    return { shape: "block" as const, Icon: Lock, name: "Blocked", line: reason, spoken: `Blocked: ${reason}, ${villa}, ${displayDate(start)} to ${displayDate(end)}` };
  }
  if (data.kind === "otaBlock") {
    const site = sourceLabel(data.source), dates = `${displayDate(data.start)} to ${displayDate(data.end)}`;
    if (data.source === "manual" || data.closed) {
      const name = data.closed ? `Closed on ${site}` : "Blocked";
      return { shape: "block" as const, Icon: Lock, name, line: stayRange(data), spoken: `${name}, ${villa}, ${dates}` };
    }
    return { shape: "site" as const, Icon: Globe, name: data.name ?? site, line: data.name ? site : stayRange(data), spoken: `${data.name ? `${data.name}, ` : ""}${site}, ${villa}, ${dates}` };
  }
  const { booking } = data, status = statusKey(booking), due = stayBalance(booking), dates = stayRange({ start: booking.checkIn, end: booking.checkOut });
  if (status === "cancelled") return { shape: "cancelled" as const, Icon: Ban, name: booking.guestName, line: dates, spoken: title };
  if (status === "pending") return { shape: "held" as const, Icon: Hourglass, name: booking.guestName, line: booking.heldUntil ? <HeldShort until={booking.heldUntil} payingUntil={booking.payingUntil} /> : "Not confirmed", spoken: title };
  return { shape: "booked" as const, Icon: status === "paid" ? Check : Clock, name: booking.guestName, line: due > 0 ? `${formatMoney(due, booking.currency)} due` : dates, spoken: due > 0 ? `${title}, ${formatMoney(due, booking.currency)} due` : title };
}

function Bar({ item, villa, row, stop, stopKey, before, after, party }: { item: NightItem; villa: string; row: number; stop: boolean; stopKey: string; before: boolean; after: boolean; party: Party | undefined }) {
  const { event, data } = item, { shape, Icon, name, line, spoken: label } = barOf(data, event.title, villa);
  const segment = useMemo<EventCalendarSegment<HotelEventData>>(() => ({
    occurrence: { key: event.id, eventId: event.id, event, start: event.start, end: event.end, allDay: Boolean(event.allDay), isRecurring: false },
    day: event.start, isStart: !before, isEnd: !after, continuesBefore: before, continuesAfter: after,
  }), [event, before, after]);
  return (
    <EventCalendarEvent
      segment={segment} tabIndex={stop ? 0 : -1} aria-label={label} title={label} aria-pressed={undefined}
      {...{ "data-stop": stopKey, "data-row": row, "data-from": item.start, "data-to": item.end, "data-shape": shape }}
      className={cn("h-full touch-pan-y items-center px-1 py-0.5 sm:px-1.5", SHAPES[shape], before && "rounded-s-none border-s-0", after && "rounded-e-none")}
    >
      {party ? <PartySpine party={party} /> : null}
      <Icon aria-hidden className="size-3.5 shrink-0 @max-[5rem]:hidden" />
      {/* One night has room for a name only, on two lines; half a night at the edge for none. */}
      <span className="grid min-w-0 text-xs leading-4 @max-[3rem]:-mx-1 @max-[3rem]:text-[0.6875rem] @max-[1.5rem]:invisible">
        <span className="flex min-w-0 items-center gap-1"><span className="truncate font-semibold @max-[4rem]:line-clamp-2 @max-[4rem]:text-clip @max-[4rem]:wrap-normal @max-[4rem]:whitespace-normal">{name}</span>{party ? <PartyCount party={party} /> : null}</span>
        <span className="truncate font-normal @max-[4rem]:hidden">{line}</span>
      </span>
    </EventCalendarEvent>
  );
}

/** What the shapes mean, under the calendar. */
export function VillaNightsKey({ cancelled }: { cancelled: boolean }) {
  const mark = "grid h-5 w-6 shrink-0 place-items-center";
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
      {([
        [Check, "bg-emerald-500/15 rounded-sm", "Paid"], [Clock, "bg-blue-500/15 rounded-sm", "Booked, money due"], [Hourglass, "rounded-sm outline outline-1 -outline-offset-1 outline-dashed outline-amber-500", "Held, not confirmed"],
        [Globe, `rounded-sm ${SITE_STRIPES}`, "Another site"], [Lock, "bg-muted", "Blocked"], ...(cancelled ? [[Ban, "", "Cancelled"]] as const : []),
      ] as const).map(([Icon, look, word]) => (
        <li key={word} className="flex items-center gap-1.5"><span aria-hidden className={cn(mark, look)} style={{ "--ec-event-color": "var(--color-violet-500)" } as CSSProperties}><Icon className="size-3 text-foreground" /></span>{word}</li>
      ))}
    </ul>
  );
}
