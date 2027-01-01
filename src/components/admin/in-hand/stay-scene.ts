import type { Id } from "convex/_generated/dataModel";
import { format } from "date-fns";
import type { AdminBooking } from "@/lib/admin/booking-types";
import type { HandStay, StaySnapshot } from "@/lib/admin/in-hand/stay";
import type { ShortGap, StayPlace, WantedStay } from "@/lib/admin/in-hand/villas";
import { nightsBetween } from "convex/shared/dates";
import { nightsText } from "@/lib/admin/in-hand/nights";
import { formatResort } from "@/shared/format/dates";
import { resortMidnight } from "convex/shared/time";
import { createScene, type SceneStore } from "./scene";

/* What the hotel calendar needs to know about a stay in the hand. The bar works it out (use-stays.ts) and leaves it here. */

type VillaId = Id<"properties">;
/** Starts a stay in the hand: New, a tapped or drawn night, one given back by Undo, or a stay that moves (`to`: where it was dropped). */
export type StayStart =
  | { kind: "new"; at?: WantedStay; stay?: Partial<HandStay>; back?: StaySnapshot }
  | { kind: "move"; booking: AdminBooking; to?: { villaId: VillaId; from: string; to: string } };

/** What is said about a villa while a stay is held. */
export type VillaLook = { name: string; /** "sleeps 4 · ฿12,000" */ about: string; /** For all the nights. */ total: string; /** It has enough beds, and it is the villa they asked for. */ can: boolean };
/** `stays`: a stay that moves, and is still where it was. */
export type HeldStay = StayPlace & { title: string; what: string; stays: boolean };
export type StayScene = {
  nights: number;
  /** The answer for what is in the hand isn't here yet, or it is being saved: nothing can be pressed. */
  waiting: boolean;
  tiles: readonly StayPlace[];
  short: readonly ShortGap[];
  held: HeldStay | null;
  /** Where a stay that moves is now, once another place is chosen. */
  own: { villaId: string; from: string; to: string; title: string } | null;
  villas: ReadonlyMap<string, VillaLook>;
  take: (place: StayPlace, keyboard: boolean) => void;
  /** Any other night was pressed: it says why it doesn't fit and goes to the closest place that does. Without a villa: a day in the month. */
  tap: (villaId: string | null, day: string) => void;
};
export type StaySceneStore = SceneStore<StayScene>;
export const createStayScene = createScene<StayScene>;

/** "3 January", as a screen reader says it. */
export const spokenDay = (iso: string) => formatResort(resortMidnight(iso), "d MMMM");
/** "Ocean Suite, 12 November to 15 November, 3 nights, free, ฿36,000", as a screen reader says it. */
export const spokenPlace = (villa: Pick<VillaLook, "name" | "total">, { from, to, asks }: Pick<StayPlace, "from" | "to" | "asks">, free = true) =>
  [villa.name, `${spokenDay(from)} to ${spokenDay(to)}`, nightsText(nightsBetween(from, to)), ...(free ? [asks ? `free, but ask ${asks} first` : "free"] : []), villa.total].join(", ");

/** The night under a press, also through a stay that lies over it. `villaId` is null in the month. */
export function nightUnder({ clientX, clientY }: { clientX: number; clientY: number }): { villaId: string | null; day: string } | null {
  // Pressed with the keyboard: no point on the screen.
  if (!clientX && !clientY) return null;
  for (const element of document.elementsFromPoint(clientX, clientY)) {
    const night = element.closest<HTMLElement>("[data-ec-day]");
    if (night) return { villaId: night.dataset.ecResource ?? null, day: format(Number(night.dataset.ecDay), "yyyy-MM-dd") };
  }
  return null;
}
