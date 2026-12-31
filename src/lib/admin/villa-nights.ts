import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { addDays, stayDates } from "convex/shared/dates";
import { addNights, occupancy, type NightCount } from "convex/shared/occupancy";
import type { CalendarEvent, EventCalendarResource } from "@/components/reui/event-calendar/event-calendar-types";
import type { HotelEventData } from "@/lib/admin/booking-calendar-events";

/** Villas down, nights across: what each villa has on the nights shown. Pure, tested in tests/unit/villa-nights.test.ts. */

type ListData = FunctionReturnType<typeof api.bookings.admin.listForAdmin>;

/** One stay or block on its villa's row; `lane` counts from the top when two would lie over each other. */
export type NightItem = { event: CalendarEvent<HotelEventData>; data: HotelEventData; start: string; end: string; lane: number };
export type VillaRow = {
  id: string; name: string; status: ListData["properties"][number]["status"];
  items: NightItem[]; lanes: number;
  /** Nights nothing is on, past ones too; none for a villa nobody can book. */
  free: string[];
  nights: NightCount | null;
  /** The same dates a year ago; null when the villa sold nothing then. */
  before: NightCount | null;
};

/** Arrival and departure of whatever a calendar event stands for. */
export function eventNights(data: HotelEventData): { start: string; end: string } {
  if (data.kind === "booking") return { start: data.booking.checkIn, end: data.booking.checkOut };
  return data.kind === "hostBlock" ? { start: data.block.start, end: data.block.end } : { start: data.start, end: data.end };
}

const isCancelled = (data: HotelEventData) => data.kind === "booking" && data.booking.status === "cancelled";

/** Each on the first line where it covers nobody, arrivals first; cancelled stays always below, so their nights still read as free. */
function inLanes(items: Omit<NightItem, "lane">[]): NightItem[] {
  const ends: string[] = [];
  return [...items].sort((a, b) => Number(isCancelled(a.data)) - Number(isCancelled(b.data)) || a.start.localeCompare(b.start) || a.end.localeCompare(b.end)).map((item) => {
    let lane = isCancelled(item.data) ? 1 : 0;
    while ((ends[lane] ?? "") > item.start) lane++;
    // A gap before it (a cancelled stay with nothing above) keeps its line.
    for (let above = ends.length; above < lane; above++) ends[above] = "";
    ends[lane] = item.end;
    return { ...item, lane };
  });
}

/** `first`: the first day shown; its night and the `count - 1` after it are counted. The night before is drawn too, for who leaves that day. */
export function villaRows({ data, events, villas, first, count }: {
  data: ListData; events: readonly CalendarEvent<HotelEventData>[]; villas: readonly EventCalendarResource[]; first: string; count: number;
}): VillaRow[] {
  const to = addDays(first, count), shownFrom = addDays(first, -1), nights = stayDates(first, to);
  return villas.map(({ id, title }) => {
    const status = data.properties.find((property) => property._id === id)?.status ?? "archived";
    const items = inLanes(events.flatMap((event) => {
      if (event.resourceId !== id || !event.data) return [];
      const range = eventNights(event.data);
      return range.start < to && range.end > shownFrom ? [{ event, data: event.data, ...range }] : [];
    }));
    const taken = items.filter((item) => !isCancelled(item.data));
    const imported = data.blocks.filter((block) => block.propertyId === id), manual = (block: { source: string }) => block.source === "manual";
    const before = data.before?.find((villa) => villa.propertyId === id);
    return {
      id, name: title, status, items, lanes: Math.max(1, ...items.map((item) => item.lane + 1)),
      free: status === "active" ? nights.filter((night) => !taken.some((item) => item.start <= night && night < item.end)) : [],
      nights: status === "active" ? occupancy({
        from: first, to,
        stays: data.bookings.filter((booking) => booking.propertyId === id).map(({ checkIn, checkOut, status: state }) => ({ start: checkIn, end: checkOut, status: state })),
        blocks: [...data.dateBlocks.filter((block) => block.propertyId === id), ...imported.filter(manual).map(({ date }) => ({ start: date, end: addDays(date) }))],
        imported: imported.filter((block) => !manual(block)),
      }) : null,
      before: status === "active" && before && before.sold > 0 ? before : null,
    };
  });
}

/** All villas shown together. Last year only over the villas that had stays then. */
export function allNights(rows: readonly VillaRow[]) {
  const before = rows.flatMap((row) => row.before ? [row.before] : []);
  return { nights: addNights(rows.flatMap((row) => row.nights ? [row.nights] : [])), before: before.length ? addNights(before) : null };
}

/** "9 of 12 sold", then what is said only when there is some: "2 blocked", "last year 7". `whole`: with the word "nights", once for the view. */
export function nightWords(nights: NightCount, before: NightCount | null, whole = false): string[] {
  return [
    nights.sellable ? `${nights.sold} of ${nights.sellable}${whole ? ` ${nights.sellable === 1 ? "night" : "nights"}` : ""} sold` : "None to sell",
    ...(nights.blocked ? [`${nights.blocked} blocked`] : []),
    ...(before ? [`last year ${before.sold}`] : []),
  ];
}
