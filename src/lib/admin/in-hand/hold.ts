import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionArgs } from "convex/server";
import type { api } from "convex/_generated/api";
import type { PayPlan } from "convex/shared/payPlan";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { addOnsForService } from "convex/shared/serviceAddOns";
import { MAX_TOGETHER } from "convex/shared/places";
import { hasDurations, serviceOption } from "@/lib/service-options";
import type { Place, Wanted } from "./places";

/*
 * What is in the hand: a booking that isn't saved yet. Changing it books nothing; the calendar shows where it fits.
 */

type Service = Doc<"services">;
type AddOn = Doc<"serviceAddOns">;
export type HandGuest =
  /** Nobody asks a walk-in for a name. */
  | { kind: "walkin" }
  | { kind: "new"; name: string; phone: string; email: string; language?: MessageLanguage }
  | { kind: "stay"; bookingId: Id<"bookings">; name: string; villaName: string; checkIn: string; checkOut: string };

/** One person's massage. `id` keeps their row while others come and go. */
export type HandMassage = {
  id: number;
  /** Of the second and later people; the first is the guest. */
  name: string;
  serviceId: Id<"services">;
  durationMin: number;
  addOnIds: Id<"serviceAddOns">[];
  /** The therapist they asked for. */
  staffId?: Id<"staff">;
};

export type HandBooking = { guest: HandGuest | null; people: HandMassage[]; payPlan?: PayPlan; notes: string };

export const guestName = (guest: HandGuest | null) => !guest ? "" : guest.kind === "walkin" ? "Walk-in" : guest.name.trim() || "New guest";
/** "Maya", for a sentence about the guest. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;
export const and = (names: readonly string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export function newBooking(service: Service, { durationMin, staffId }: { durationMin?: number; staffId?: Id<"staff"> } = {}): HandBooking {
  return { guest: null, people: [{ id: 1, name: "", serviceId: service._id, durationMin: serviceOption(service, durationMin).durationMin, addOnIds: [], staffId }], notes: "" };
}

/** Another service keeps the length where it has it, and drops add-ons that don't go with it. */
export function withService(person: HandMassage, service: Service, addOns: readonly AddOn[], lastMinutes?: number): HandMassage {
  const offered = new Set(addOnsForService([...addOns], service).map((addOn) => addOn._id));
  const kept = hasDurations(service) ? serviceOption(service, serviceOption(service, person.durationMin).durationMin === person.durationMin ? person.durationMin : lastMinutes) : serviceOption(service);
  return { ...person, serviceId: service._id, durationMin: kept.durationMin, addOnIds: person.addOnIds.filter((id) => offered.has(id)) };
}

/** More people start with the same massage as the first, with anybody; fewer leaves the last ones out. */
export function withPeople(booking: HandBooking, count: number): HandBooking {
  const wanted = Math.min(MAX_TOGETHER, Math.max(1, count)), [first] = booking.people, people = booking.people.slice(0, wanted);
  for (let id = Math.max(...people.map((person) => person.id)) + 1; people.length < wanted; id++) people.push({ ...first, id, name: "", staffId: undefined });
  return { ...booking, people };
}

export const withPerson = (booking: HandBooking, id: number, change: Partial<HandMassage>): HandBooking =>
  ({ ...booking, people: booking.people.map((person) => person.id === id ? { ...person, ...change } : person) });

/** Everybody has the same: then the bar's one choice is for all of them. */
export const allSame = ({ people: [first, ...others] }: HandBooking, ...keys: ("serviceId" | "durationMin" | "addOnIds")[]) =>
  others.every((person) => keys.every((key) => String(person[key]) === String(first[key])));

/** What `openPlaces` is asked. The wishes for a therapist stay here, so choosing one asks nothing. */
export const placesAsk = (booking: HandBooking, services: ReadonlyMap<string, Service>) => booking.people.map(({ serviceId, durationMin, addOnIds }) => {
  const service = services.get(serviceId);
  return { serviceId, ...(service && hasDurations(service) ? { durationMin } : {}), ...(addOnIds.length ? { addOnIds } : {}) };
});

export type HandPrice = { from: number; to: number; currency: string };
/** What they cost together. `to` is more than `from` for a price that is set at the visit. */
export function handPrice(booking: HandBooking, services: ReadonlyMap<string, Service>, addOns: ReadonlyMap<string, AddOn>): HandPrice | null {
  let from = 0, to = 0, currency = "THB";
  for (const person of booking.people) {
    const service = services.get(person.serviceId);
    if (!service) return null;
    const option = serviceOption(service, person.durationMin), extra = person.addOnIds.reduce((sum, id) => sum + (addOns.get(id)?.price ?? 0), 0);
    from += (option.rangedPrice?.minimum ?? option.price) + extra;
    to += (option.rangedPrice?.maximum ?? option.price) + extra;
    ({ currency } = service);
  }
  return { from, to, currency };
}

export type BookArgs = FunctionArgs<typeof api.services.commands.bookTogether.bookTogether>;

/** What Save sends: exactly the place and the prices that are on screen. The server refuses it if either changed. */
export function bookArgs(booking: HandBooking, place: Pick<Place<Id<"staff">>, "start" | "staffIds">, services: ReadonlyMap<string, Service>, addOns: ReadonlyMap<string, AddOn>): Omit<BookArgs, "key"> {
  const { guest, notes, payPlan } = booking, stay = guest?.kind === "stay" ? guest : undefined, contact = guest?.kind === "new" ? guest : undefined;
  const lead = guest?.kind === "walkin" || !guest ? "" : guest.name.trim();
  return {
    start: place.start,
    people: booking.people.map((person, i) => {
      const service = services.get(person.serviceId)!, option = serviceOption(service, person.durationMin), chosen = person.addOnIds.flatMap((id) => addOns.get(id) ?? []);
      return {
        serviceId: person.serviceId, staffId: place.staffIds[i],
        ...(hasDurations(service) ? { durationMin: option.durationMin } : {}),
        ...(chosen.length ? { addOnIds: chosen.map(({ _id }) => _id), expectedAddOns: { minutes: chosen.reduce((sum, one) => sum + one.durationMin, 0), price: chosen.reduce((sum, one) => sum + one.price, 0) } } : {}),
        expectedPrice: option.price, expectedRange: option.rangedPrice ?? null,
        guestName: i ? person.name.trim() || (lead ? `${lead} +${i}` : "") : lead,
        guestPhone: contact?.phone.trim() ?? "", guestEmail: contact?.email.trim() || undefined,
        ...(contact?.language ? { guestLocale: contact.language } : {}),
        ...(stay ? { bookingId: stay.bookingId } : {}),
        ...(payPlan ? { payPlan } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      };
    }),
  };
}

/** Everything needed to give a booking back into the hand after Undo, or after the bar was closed by mistake. */
export type HandSnapshot = { booking: HandBooking; date: string; wanted: Wanted<Id<"staff">> | null };
