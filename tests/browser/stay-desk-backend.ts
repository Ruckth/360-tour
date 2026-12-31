import type { Id } from "convex/_generated/dataModel";
import { addDays, stayDates } from "convex/shared/dates";
import type { BookedThrough } from "convex/shared/bookedThrough";
import type { HeardFrom } from "convex/shared/heardFrom";

/*
 * What openStays, createBooking, editBooking, cancelStay and undoStay answer, for the desk fixtures: the nights of the
 * desk's own stays and blocks. A save looks again, as the server does, and Undo puts back exactly what was there.
 */

type VillaId = Id<"properties">;
export type DeskStay = {
  _id: Id<"bookings">; propertyId: VillaId; guestName: string; checkIn: string; checkOut: string; guests: number; total: number;
  status: "pending" | "confirmed" | "cancelled" | "completed"; revision: number; heldUntil?: number; payments: { amount: number }[]; custom?: { total: number; reason: string };
  bookedThrough?: BookedThrough; agentName?: string; heardFrom?: HeardFrom;
};
type Blocked = { propertyId: VillaId; from: string; to: string };
export type StayDesk<Stay extends DeskStay> = {
  stays: () => Stay[];
  put: (stays: Stay[]) => void;
  villas: { _id: VillaId; slug: string; status: string; pricePerNight: number }[];
  /** Nights nobody can book: the owner's blocks and other sites'. */
  blocked: () => Blocked[];
  /** The answer hasn't come yet. */
  waits: () => boolean;
};

const GONE = "Those dates are no longer available. Choose other dates.";
const keeps = (stay: DeskStay) => stay.status === "confirmed" || stay.status === "completed" || stay.status === "pending" && (stay.heldUntil !== undefined || stay.payments.length > 0);

export function stayDeskBackend<Stay extends DeskStay>(desk: StayDesk<Stay>) {
  /** What Undo gives back: the stay as it was, or nothing for a new one. */
  const saves = new Map<string, { id: string; before: Stay | null; after: number }>();
  const on = (villa: string, from: string, to: string, but?: string) => [
    ...desk.stays().filter((stay) => keeps(stay) && stay._id !== but && stay.propertyId === villa).map(({ checkIn, checkOut }) => ({ from: checkIn, to: checkOut })),
    ...desk.blocked().filter((one) => one.propertyId === villa),
  ].filter((one) => one.from < to && from < one.to);
  const answers = new Map<string, unknown>();
  let seen = "";
  return {
    check(villa: string, from: string, to: string, but?: string) { if (on(villa, from, to, but).length) throw new Error(GONE); },
    keep(key: string | undefined, id: string, before: Stay | null) {
      const now = desk.stays().find((stay) => stay._id === id)!;
      if (key) saves.set(key, { id, before: before && structuredClone(before), after: now.revision });
    },
    /** One answer per question until something it reads changes, as the real client gives. */
    openStays(args: { from: string; to: string; bookingId?: string }) {
      if (desk.waits()) return undefined;
      const now = JSON.stringify([desk.stays(), desk.blocked()]), key = JSON.stringify(args);
      if (now !== seen) answers.clear();
      seen = now;
      if (!answers.has(key)) answers.set(key, desk.villas.filter((villa) => villa.status === "active").map((villa) => ({
        propertyId: villa._id,
        taken: [...new Set(on(villa._id, args.from, args.to, args.bookingId).flatMap(({ from, to }) => stayDates(from < args.from ? args.from : from, to > args.to ? args.to : to)))].sort(),
        asks: desk.stays().filter((stay) => stay.propertyId === villa._id && stay._id !== args.bookingId && stay.status === "pending" && !keeps(stay) && stay.checkIn < args.to && args.from < stay.checkOut).map((stay) => ({ name: stay.guestName, from: stay.checkIn, to: stay.checkOut })),
      })));
      return answers.get(key);
    },
    undoStay({ key }: { key: string }) {
      const save = saves.get(key), now = desk.stays().find((stay) => stay._id === save?.id);
      if (!save) throw new Error("This can’t be undone any more.");
      saves.delete(key);
      if (!now || now.revision !== save.after) throw new Error("This stay was changed since. Look at it again.");
      if (!save.before) desk.put(desk.stays().filter((stay) => stay._id !== save.id));
      else {
        if (on(save.before.propertyId, save.before.checkIn, save.before.checkOut, save.id).length) throw new Error("Its old nights are taken now.");
        const before = save.before;
        desk.put(desk.stays().map((stay) => stay._id === save.id ? { ...before, revision: stay.revision + 1 } : stay));
      }
      return { offBill: [] };
    },
  };
}
export const nightsFrom = (from: string, nights: number) => ({ checkIn: from, checkOut: addDays(from, nights) });
