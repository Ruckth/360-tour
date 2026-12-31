import type { Id } from "convex/_generated/dataModel";
import type { BedsShort } from "convex/shared/beds";
import { useSyncExternalStore } from "react";
import type { HandBooking, HandSnapshot } from "@/lib/admin/in-hand/hold";
import type { Piece, Wanted } from "@/lib/admin/in-hand/places";

/*
 * What the calendar needs to know about a booking in the hand. The bar works it out (its code loads when it is
 * needed) and leaves it here; the columns and the week above them draw it, without the calendar drawing again.
 */

type StaffId = Id<"staff">;
/** Starts a booking in the hand: New, a tapped time, one more for a guest who has a booking, or one given back by Undo. */
export type HandStart = { date: string; wanted?: Wanted<StaffId>; booking?: HandBooking; back?: HandSnapshot };

export type HandTile = Piece<StaffId> & { short: BedsShort | null };
/** `stays`: a booking that moves, and is still where it was. */
export type HandPiece = Piece<StaffId> & { title: string; what: string; stays: boolean };
export type HandDate = { date: string; left: number | null; closed: boolean };
export type HandScene = {
  /** The day the places are for. */
  date: string;
  /** The answer for what is in the hand isn't here yet, or it is being saved: nothing can be pressed. */
  waiting: boolean;
  tiles: readonly HandTile[];
  held: readonly HandPiece[];
  dates: readonly HandDate[];
  /** An empty place was pressed. */
  take: (tile: HandTile, keyboard: boolean) => void;
  /** Anything else in a therapist's column was pressed: it says why it doesn't fit and goes to the closest place that does. */
  tap: (staffId: StaffId, start: number) => void;
  go: (date: string) => void;
  week: (by: 1 | -1) => void;
};

export function createHandScene() {
  let scene: HandScene | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => scene,
    set(next: HandScene | null) {
      if (next === scene) return;
      scene = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type HandSceneStore = ReturnType<typeof createHandScene>;
export const useHandScene = (store: HandSceneStore) => useSyncExternalStore(store.subscribe, store.get, () => null);

/** The therapist and the time under a press in the day view, on the quarter hour; null outside a therapist's column. */
export function placeUnder(event: { target: EventTarget | null; clientY: number }): { staffId: StaffId; start: number } | null {
  const column = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-slot=event-calendar-day-column][data-ec-resource]") : null;
  if (!column) return null;
  const from = Number(column.dataset.ecBoundsStart), to = Number(column.dataset.ecBoundsEnd), box = column.getBoundingClientRect();
  // Pressed with the keyboard: no point on the screen.
  if (!event.clientY || !box.height) return null;
  const minutes = from + ((event.clientY - box.top) / box.height) * (to - from);
  return { staffId: column.dataset.ecResource as StaffId, start: Number(column.dataset.ecDay) + Math.floor(minutes / 15) * 15 * 60_000 };
}
