import type { Id } from "convex/_generated/dataModel";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { useSyncExternalStore } from "react";
import type { HandBooking, HandSnapshot, SavedGuest } from "@/lib/admin/in-hand/hold";
import type { Piece, Tile, TimeWish, Wanted } from "@/lib/admin/in-hand/places";

/*
 * What the calendar needs to know about a booking in the hand. The bar works it out (its code loads when it is
 * needed) and leaves it here; the columns and the week above them draw it, without the calendar drawing again.
 */

type StaffId = Id<"staff">;
/** Starts a booking in the hand: New, a tapped time, one more for a guest who has a booking, or one given back by Undo. `lists`: it is for the waiting list, until a place is tapped. */
export type HandStart = { date: string; wanted?: Wanted<StaffId>; booking?: HandBooking; time?: TimeWish; lists?: boolean; back?: HandSnapshot; asked?: AskedFor; customer?: SavedGuest };
/** Agreed with a guest in a chat: the massage, for how many, and who that chat is with (null when it says nothing about them). Without `chat` it can't be read any more. */
type AskedFor = { serviceId: Id<"services">; durationMin: number; people: number; chat?: Id<"conversations">; guest: { name: string; phone: string; email: string; language?: MessageLanguage } | null };

export type HandTile = Tile<StaffId>;
/** `stays`: a booking that moves, and is still where it was. */
export type HandPiece = Piece<StaffId> & { title: string; what: string; stays: boolean };
type HandDate = { date: string; left: number | null; closed: boolean };
export type HandScene = {
  /** The day the places are for. */
  date: string;
  /** The answer for what is in the hand isn't here yet, or it is being saved: nothing can be pressed. */
  waiting: boolean;
  /** The empty places of that day, one by one. */
  tiles: readonly HandTile[];
  held: readonly HandPiece[];
  /** Another booking that makes room: it goes to this therapist in the same save, and is drawn there. */
  room: { appointmentId: Id<"appointments">; staffId: StaffId } | null;
  dates: readonly HandDate[];
  /** Minutes the shortest of them takes, so the day can be drawn high enough for a finger. */
  shortest: number;
  /** An empty place was pressed. */
  take: (tile: HandTile, keyboard: boolean) => void;
  /** Anything else in a therapist's column was pressed: it says why it doesn't fit and goes to the closest place that does. */
  tap: (staffId: StaffId, start: number) => void;
  /** The empty places of any day of this week as they are drawn: a break has whole free stretches. */
  tilesOn: (date: string) => readonly HandTile[];
  /** One therapist's day was pressed in the week, at this time (null: with the keyboard): it goes to the closest of its places. */
  tapDay: (staffId: StaffId, date: string, time: number | null) => void;
  go: (date: string) => void;
  week: (by: 1 | -1) => void;
};

/** What a bar says to its calendar: null while nothing is held, or it isn't known yet where it fits. */
export type SceneStore<Scene extends object> = { get: () => Scene | null; set: (next: Scene | null) => void; subscribe: (listener: () => void) => () => void };

export function createScene<Scene extends object>(): SceneStore<Scene> {
  let scene: Scene | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => scene,
    set(next) {
      if (next === scene) return;
      scene = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type HandSceneStore = SceneStore<HandScene>;
export const createHandScene = createScene<HandScene>;
export const useHandScene = <Scene extends object>(store: Pick<SceneStore<Scene>, "get" | "subscribe">) => useSyncExternalStore(store.subscribe, store.get, () => null);

/**
 * Brings a booking or a place on the calendar into sight. In a low window, or with large text, the bar lies over the
 * calendar's lower part: then it goes above the bar.
 */
export function intoSight(box: HTMLElement | null, behavior: ScrollBehavior = "instant") {
  if (!box) return;
  const bar = document.querySelector("[data-in-hand]")?.getBoundingClientRect(), calendar = box.closest("[data-bar]")?.firstElementChild?.getBoundingClientRect();
  const covered = bar && calendar && calendar.bottom > bar.top + 1;
  // Counted from the calendar's own end and from the screen's: both scroll.
  box.style.scrollMarginBottom = covered ? `${Math.round(Math.max(window.innerHeight, calendar.bottom) - bar.top) + 16}px` : "";
  box.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
}
/** What is held stays in sight, wherever it goes. Not "auto": the page's own style makes that glide, also for whoever asked for less motion. */
export const showHeld = (box: HTMLElement | null) => intoSight(box, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth");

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
