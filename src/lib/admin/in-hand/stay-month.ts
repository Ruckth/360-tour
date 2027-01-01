import type { StayScene } from "@/components/admin/in-hand/stay-scene";
import { spokenPlace } from "@/components/admin/in-hand/stay-scene";
import type { CalendarEvent } from "@/components/reui/event-calendar/event-calendar-types";
import type { StayPlace } from "./villas";

/** One bar of the month: a free place, or the stay that is held. */
export type MonthMark = StayPlace & { name: string; what: string; title: string; held: boolean; stays: boolean };
export type MonthMarkData = { kind: "place"; mark: MonthMark };

/** So many villas have their own free bars in the month: with more, a week is higher than the screen. The Villas view shows them all. */
export const MONTH_VILLAS = 6;

/** Whole nights, as the days they begin on: places after one another then share a line. */
const nights = ({ from, to }: { from: string; to: string }) => ({ start: new Date(`${from}T00:00:00`), end: new Date(`${to}T00:00:00`), allDay: true as const });

/** The free places and the held stay as bars of the month, and how many villas with a place have none of them. */
export function monthMarks({ tiles, held, villas }: Pick<StayScene, "tiles" | "held" | "villas">, shown: { from: string; to: string }): { events: CalendarEvent<MonthMarkData>[]; more: number } {
  const there = <One extends { from: string; to: string }>(one: One) => one.from < shown.to && one.to > shown.from;
  // The chosen villa first, then as the calendar has them.
  const free = [...new Set([...(held ? [held.villaId as string] : []), ...[...villas.keys()].filter((id) => tiles.some((tile) => tile.villaId === id && there(tile)))])], drawn = free.slice(0, MONTH_VILLAS);
  const mark = (one: StayPlace, more: Partial<MonthMark>): CalendarEvent<MonthMarkData> => {
    const villa = villas.get(one.villaId), full: MonthMark = { ...one, name: villa?.name ?? "Villa", what: villa?.total ?? "", title: "", held: false, stays: false, ...more };
    return {
      // Its order among bars that begin on the same day.
      id: `${full.held ? "0-held" : `1-place-${String(drawn.indexOf(one.villaId)).padStart(2, "0")}`}-${one.from}`,
      title: full.held ? `Chosen: ${spokenPlace({ name: full.name, total: full.what }, one, false)}` : spokenPlace({ name: full.name, total: full.what }, one), ...nights(one), resourceId: one.villaId,
      color: full.asks ? "var(--color-amber-600)" : "var(--color-emerald-600)", readOnly: true, data: { kind: "place", mark: full },
    };
  };
  return {
    events: [
      ...(held && there(held) ? [mark(held, { title: held.title, what: held.what, held: true, stays: held.stays })] : []),
      ...tiles.filter((tile) => drawn.includes(tile.villaId) && there(tile)).map((tile) => mark(tile, {})),
    ],
    more: free.length - drawn.length,
  };
}
