import type { Doc } from "convex/_generated/dataModel";
import { resortTodayIso } from "convex/shared/time";
import { hasDurations } from "@/lib/service-options";
import { shortName } from "@/lib/short-name";
import type { HandGuest, HandMassage } from "./hold";

/* What the calendar itself needs to know of the bar. Everything else (hold.ts, opened.ts, places.ts) loads with the bar. */

export const guestName = (guest: HandGuest | null) => !guest ? "" : guest.kind === "walkin" ? "Walk-in"
  : guest.name.trim() || (guest.kind === "joins" ? `${guest.lead || "Guest"} +${guest.ids.length}` : guest.kind === "again" ? "Walk-in" : "New guest");
/** "Maya", for a sentence about the guest. */
export const firstName = (name: string) => shortName(name) || name;

/** Whether it can go to another time or therapist from the calendar. An old one is put right on the full page. */
export const canMove = (one: Pick<Doc<"appointments">, "status" | "start">, now: number) => (one.status === "booked" || one.status === "arrived") && resortTodayIso(one.start) >= resortTodayIso(now);

/** What `openPlaces` is asked for one person. A wish for a therapist isn't in it, so choosing one asks nothing. */
export const massageAsk = (service: Doc<"services"> | undefined, { serviceId, durationMin, addOnIds }: Pick<HandMassage, "serviceId" | "durationMin" | "addOnIds">) =>
  ({ serviceId, ...(service && hasDurations(service) ? { durationMin } : {}), ...(addOnIds.length ? { addOnIds } : {}) });
