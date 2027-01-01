import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { applicableIntakeFields, pressureQuestion, type IntakeAnswers, type IntakeField } from "convex/shared/intakeRules";
import type { PayPlan } from "convex/shared/payPlan";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { addOnsForService } from "convex/shared/serviceAddOns";
import { canBookAgain, serviceMinutes } from "convex/shared/appointmentWindow";
import { looksLikePhone } from "convex/shared/phone";
import { MAX_TOGETHER } from "convex/shared/places";
import { hasDurations, serviceOption } from "@/lib/service-options";
import { resortTodayIso } from "convex/shared/time";
import { formatDate } from "@/shared/format/dates";
import { guestName, massageAsk } from "./calendar";
import { TIMES, type Place, type TimeWish, type Wanted } from "./places";

/*
 * What is in the hand: a booking that isn't saved yet. Changing it books nothing; the calendar shows where it fits.
 */

type Service = Doc<"services">;
type AddOn = Doc<"serviceAddOns">;
export type FoundGuests = FunctionReturnType<typeof api.services.guests.guestsToBook>;
/** What is known about a guest who was found: their profile, their last massage and the sessions they have left. */
type Known = Pick<FoundGuests["before"][number], "customerId" | "last" | "sessions">;
export type StayGuest = Known & { kind: "stay"; bookingId: Id<"bookings">; name: string; villaName: string; checkIn: string; checkOut: string };
export type HandGuest =
  /** Nobody asks a walk-in for a name. */
  | { kind: "walkin" }
  | { kind: "new"; name: string; phone: string; email: string; language?: MessageLanguage }
  | StayGuest
  /** Has been here before and isn't staying here. */
  | Known & { kind: "before"; name: string; contact: FoundGuests["before"][number]["contact"] }
  /** Of a booking that is there, or of the waiting list. `again`: it was cancelled, or nobody came, and this one is instead of it. */
  | { kind: "again"; name: string; contact: Contact; stay?: Stay; again?: Id<"appointments"> } & Partial<Known>
  /** Comes along with people who have a booking at `start`. `name` is empty until somebody says it. */
  | { kind: "joins"; name: string; contact: Contact; stay?: Stay; lead: string; ids: Id<"appointments">[]; start: number };
type Contact = { phone: string; email: string; language?: MessageLanguage };
export type Stay = Pick<StayGuest, "bookingId" | "villaName" | "checkIn" | "checkOut">;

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
  /** Chosen where the massage asks for it (`intakeOf`). */
  pressure?: string;
  /** To the questions a massage asks when it is booked. Kept for another massage that asks the same. */
  answers?: IntakeAnswers;
};

/** `search`: typed to find the guest, and not chosen yet. `waitingId`: they are on the waiting list until this is saved. `chat`: where it was agreed. */
export type HandBooking = { guest: HandGuest | null; people: HandMassage[]; payPlan?: PayPlan; notes: string; search: string; waitingId?: Id<"spaWaiting">; chat?: Id<"conversations"> };

export const and = (names: readonly string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export function newBooking(service: Service, { durationMin, staffId }: { durationMin?: number; staffId?: Id<"staff"> } = {}): HandBooking {
  return { guest: null, people: [{ id: 1, name: "", serviceId: service._id, durationMin: serviceOption(service, durationMin).durationMin, addOnIds: [], staffId }], notes: "", search: "" };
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
  for (let id = Math.max(...people.map((person) => person.id)) + 1; people.length < wanted; id++) people.push({ ...first, id, name: "", staffId: undefined, pressure: undefined, answers: undefined });
  return { ...booking, people };
}

export const withPerson = (booking: HandBooking, id: number, change: Partial<HandMassage>): HandBooking =>
  ({ ...booking, people: booking.people.map((person) => person.id === id ? { ...person, ...change } : person) });

/** Everybody has the same: then the bar's one choice is for all of them. */
export const allSame = ({ people: [first, ...others] }: HandBooking, ...keys: ("serviceId" | "durationMin" | "addOnIds")[]) =>
  others.every((person) => keys.every((key) => String(person[key]) === String(first[key])));

/** What `openPlaces` is asked. */
export const placesAsk = (booking: HandBooking, services: ReadonlyMap<string, Service>) => booking.people.map((person) => massageAsk(services.get(person.serviceId), person));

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

/** The guest's stay, while the massage is on one of its days: then it can be linked to it, and go on the villa's bill. */
export function stayOn(guest: HandGuest | null, day: string): Stay | undefined {
  const stay = stayOf(guest);
  return stay && stay.checkIn <= day && day <= stay.checkOut ? stay : undefined;
}
export const stayOf = (guest: HandGuest | null): Stay | undefined => guest?.kind === "stay" ? guest : guest && "stay" in guest ? guest.stay : undefined;

/** Sessions this guest has left for this massage at this length. */
export const sessionsLeft = (guest: HandGuest | null, { serviceId, durationMin }: Pick<HandMassage, "serviceId" | "durationMin">) =>
  guest && "sessions" in guest ? (guest.sessions ?? []).reduce((sum, one) => one.serviceIds.includes(serviceId) && (one.minutes?.includes(durationMin) ?? true) ? sum + one.left : sum, 0) : 0;

/** The guest's last massage as a choice for them now: with what is still offered. Nothing when it is no more, or is in the hand already. */
export function asLastTime(booking: HandBooking, services: ReadonlyMap<string, Service>, addOns: readonly AddOn[], works: (staffId: Id<"staff">) => boolean): Partial<HandMassage> | null {
  const last = booking.guest && "last" in booking.guest ? booking.guest.last : null, service = last && services.get(last.serviceId), [person] = booking.people;
  if (!last || !service) return null;
  const next = withService({ ...person, durationMin: last.minutes, addOnIds: last.addOnIds }, service, addOns), staffId = works(last.staffId) && service.staffIds.includes(last.staffId) ? last.staffId : undefined;
  const same = next.serviceId === person.serviceId && next.durationMin === person.durationMin && String([...next.addOnIds].sort()) === String([...person.addOnIds].sort()) && staffId === person.staffId;
  return same ? null : { serviceId: next.serviceId, durationMin: next.durationMin, addOnIds: next.addOnIds, staffId };
}

/** What a massage asks (`services/intake:bookingFields`). `answers`: this person may also say what the guest wants before it. */
export type Intake = { revision: string; fields: IntakeField[]; answers: boolean };
export type Intakes = ReadonlyMap<string, Intake>;
/** The pressures to choose from; empty where it isn't asked, or can't be saved in the same save. "Discuss on arrival" is not choosing. */
export const pressures = (intake: Intake | undefined) => intake?.answers ? (pressureQuestion(intake.fields)?.choices ?? []).filter((choice) => !/^discuss/i.test(choice)) : [];
const asked = (intake: Intake | undefined, answers: IntakeAnswers = {}) => intake ? applicableIntakeFields(intake.fields, "booking", "desk", answers) : [];
export const asksWhenBooked = (intake: Intake | undefined) => asked(intake).length > 0;
/** The first person with a question that must be answered before booking. */
export const unanswered = (booking: HandBooking, intakes: Intakes) =>
  booking.people.findIndex(({ serviceId, answers = {} }) => asked(intakes.get(serviceId), answers).some((field) => field.required && answers[field.key] === undefined));

export type BookArgs = FunctionArgs<typeof api.services.commands.bookTogether.bookTogether>;

/** What Save sends: exactly the place and the prices that are on screen. The server refuses it if either changed. */
export function bookArgs(booking: HandBooking, place: Pick<Place<Id<"staff">>, "start" | "staffIds">, services: ReadonlyMap<string, Service>, addOns: ReadonlyMap<string, AddOn>, intakes: Intakes = new Map()): Omit<BookArgs, "key"> {
  const { guest, notes } = booking, stay = stayOn(guest, resortTodayIso(place.start));
  // Whoever joins others at their start is told together with them; the server knows how to reach them.
  const joins = guest?.kind === "joins" && guest.start === place.start ? guest.ids : undefined;
  const contact = guest?.kind === "new" ? guest : guest?.kind === "again" || guest?.kind === "joins" && !joins ? guest.contact : undefined;
  const lead = guest?.kind === "walkin" || !guest ? "" : guest.kind === "joins" ? guestName(guest) : guest.name.trim(), customerId = guest && "customerId" in guest ? guest.customerId : null;
  const plan = planFor(booking, resortTodayIso(place.start));
  return {
    start: place.start,
    people: booking.people.map((person, i) => {
      const service = services.get(person.serviceId)!, option = serviceOption(service, person.durationMin), chosen = person.addOnIds.flatMap((id) => addOns.get(id) ?? []);
      const intake = intakes.get(person.serviceId), said = Object.fromEntries(asked(intake, person.answers).flatMap(({ key }) => person.answers?.[key] === undefined ? [] : [[key, person.answers[key]]]));
      // A session is the guest's own.
      const payPlan = plan === "package" && i ? undefined : plan;
      return {
        serviceId: person.serviceId, staffId: place.staffIds[i],
        // Only what the guest said: whoever the place happens to be with was not asked for.
        ...(person.staffId ? { askedStaffId: person.staffId } : {}),
        ...(hasDurations(service) ? { durationMin: option.durationMin } : {}),
        ...(chosen.length ? { addOnIds: chosen.map(({ _id }) => _id), expectedAddOns: { minutes: chosen.reduce((sum, one) => sum + one.durationMin, 0), price: chosen.reduce((sum, one) => sum + one.price, 0) } } : {}),
        expectedPrice: option.price, expectedRange: option.rangedPrice ?? null,
        guestName: i ? person.name.trim() || (lead ? `${lead} +${i}` : "") : lead,
        guestPhone: contact?.phone.trim() ?? "", guestEmail: contact?.email.trim() || undefined,
        ...(contact?.language ? { guestLocale: contact.language } : {}),
        ...(stay ? { bookingId: stay.bookingId } : {}),
        ...(customerId && !i ? { customerId } : {}),
        ...(guest?.kind === "again" && guest.again && !i ? { rebookedFromId: guest.again } : {}),
        ...(payPlan ? { payPlan } : {}),
        ...(person.pressure && pressures(intake).includes(person.pressure) ? { pressure: person.pressure } : {}),
        ...(intake && Object.keys(said).length ? { intakeRevision: intake.revision, intakeAnswers: said } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      };
    }),
    ...(joins ? { joins } : {}),
    ...(booking.waitingId ? { waitingId: booking.waitingId } : {}),
    ...(booking.chat ? { chatSessionId: booking.chat } : {}),
  };
}

export type WaitArgs = Omit<FunctionArgs<typeof api.services.waiting.keepOnList>, "key">;
/** Whether the waiting list can take them: it needs a name, and somebody who joins others waits for nothing. */
export const canWait = ({ guest }: HandBooking) => guest?.kind === "joins" ? "no" : !guest || guest.kind === "walkin" || !guest.name.trim() ? "name" : "yes";
/** What the waiting list keeps of a booking that found no place: one massage for all of them, and the first one's therapist. */
export function waitArgs(booking: HandBooking, day: string, time: TimeWish): WaitArgs {
  const { guest, notes, people: [first] } = booking, stay = stayOn(guest, day), contact = guest?.kind === "new" ? guest : guest?.kind === "again" ? guest.contact : undefined;
  const customerId = guest && "customerId" in guest ? guest.customerId : null;
  return {
    guestName: guestName(guest), ...(contact?.phone.trim() ? { guestPhone: contact.phone.trim() } : {}), ...(contact?.email.trim() ? { guestEmail: contact.email.trim() } : {}), ...(contact?.language ? { guestLocale: contact.language } : {}),
    ...(customerId ? { customerId } : {}), ...(stay ? { bookingId: stay.bookingId } : {}),
    serviceId: first.serviceId, durationMin: first.durationMin, people: booking.people.length, date: day, ...(time === "any" ? {} : { time }),
    ...(first.staffId ? { staffId: first.staffId } : {}), ...(notes.trim() ? { notes: notes.trim() } : {}),
  };
}
/** What was chosen and the list has no room for, in words; empty when it keeps everything. */
export function notKept({ people: [first, ...others], payPlan }: HandBooking): string {
  const lost = [
    [first, ...others].some((one) => one.addOnIds.length) && "add-ons", first.pressure && "the pressure", [first, ...others].some((one) => Object.keys(one.answers ?? {}).length) && "the answers", payPlan && "how it’s paid",
    others.some((one) => one.name.trim()) && "the other names", others.some((one) => one.staffId || one.serviceId !== first.serviceId || one.durationMin !== first.durationMin) && "what the others want",
  ].filter((one) => typeof one === "string");
  return lost.length ? `Not kept there: ${and(lost)}.` : "";
}
/** "Fri 13 Nov, after 15:00". */
export const waitsFor = (day: string, time: TimeWish = "any") => `${formatDate(day, { style: "short", weekday: true })}${time === "any" ? "" : `, ${TIMES[time].label.toLowerCase()}`}`;

/** "Thai massage 90 min"; a massage with one length has it in its name. */
export const massageName = (service: Service | undefined, minutes: number | undefined) => service ? hasDurations(service) ? `${service.name} ${minutes} min` : service.name : "";

export type WaitingRow = FunctionReturnType<typeof api.services.waiting.waitingList>[number];
type WaitingGuest = NonNullable<FunctionReturnType<typeof api.services.guests.waitingGuest>>;
/** Somebody from the waiting list in the hand: the same massage for as many people, with the therapist and the note they gave. */
export function fromWaiting(row: Pick<WaitingRow, "_id" | "people" | "minutes" | "staffId" | "notes">, { name, contact, phone, email, language, stay, ...known }: WaitingGuest, service: Service): HandBooking {
  const guest: HandGuest = phone || email ? { kind: "again", name, contact: { phone, email, ...(language ? { language } : {}) }, ...(stay ? { stay } : {}), ...known }
    : stay ? { kind: "stay", name, ...stay, ...known } : known.customerId ? { kind: "before", name, contact, ...known } : { kind: "new", name, phone, email, ...(language ? { language } : {}) };
  const one = newBooking(service, { durationMin: row.minutes, staffId: row.staffId && service.staffIds.includes(row.staffId) ? row.staffId : undefined });
  return { ...withPeople(one, row.people), guest, notes: row.notes ?? "", waitingId: row._id };
}

export type SavedGuest = NonNullable<FunctionReturnType<typeof api.services.guests.savedGuest>>;
/** A new one for a customer whose page is open: their last massage at its length, where it is still on sale. The bar offers the rest of it in one press. */
export function forCustomer({ name, contact, ...known }: SavedGuest, services: readonly Service[], other: Service): HandBooking {
  const last = services.find((service) => service._id === known.last?.serviceId);
  return { ...newBooking(last ?? other, last && { durationMin: known.last!.minutes }), guest: { kind: "before", name, contact, ...known } };
}

/** What a guest said yes to in a chat: that massage for as many people, for whom the chat is with. */
export function fromChat({ durationMin, people, chat, guest }: { durationMin: number; people: number; chat?: Id<"conversations">; guest: Omit<Extract<HandGuest, { kind: "new" }>, "kind"> | null }, service: Service): HandBooking {
  return { ...withPeople(newBooking(service, { durationMin }), people), guest: guest && (guest.name || guest.phone || guest.email) ? { kind: "new", ...guest } : null, chat };
}

/** "3 sessions left", else the last massage: what helps to choose, in a few words. */
export function aboutGuest({ last, sessions }: FoundGuests["before"][number] | FoundGuests["stays"][number]) {
  const left = sessions.reduce((sum, one) => sum + one.left, 0);
  if (left) return `${left} ${left === 1 ? "session" : "sessions"} left`;
  return last ? `${last.service}, ${last.therapist}, ${formatDate(last.start, { style: "short" })}` : "";
}

/** What was typed to find somebody is the start of who they are. */
export const asNew = (text: string): Extract<HandGuest, { kind: "new" }> => ({ kind: "new", name: "", phone: "", email: "", ...(text.includes("@") ? { email: text } : looksLikePhone(text) ? { phone: text } : { name: text }) });

/** What the form with every field takes over from the bar. Plain values: the form opens elsewhere too, and loads none of this file. */
export type HeldForm = {
  massage: HandMassage;
  name: string;
  contact: Contact;
  /** They were found, so their own phone and email are on file. */
  found: boolean;
  customerId?: Id<"customers">;
  stay?: Stay;
  again?: Id<"appointments">;
  notes: string;
  payPlan?: PayPlan;
  sessions: Known["sessions"];
  waitingId?: Id<"spaWaiting">;
  chat?: Id<"conversations">;
};
export function forForm({ guest: chosen, search, notes, payPlan, waitingId, chat, people: [massage] }: HandBooking, intakes: Intakes): HeldForm {
  const guest = chosen ?? (search.trim() ? asNew(search.trim()) : null);
  return {
    massage: { ...massage, pressure: pressures(intakes.get(massage.serviceId)).find((one) => one === massage.pressure) },
    name: !guest || guest.kind === "walkin" ? "" : guest.kind === "joins" ? guestName(guest) : guest.name.trim(),
    contact: guest?.kind === "new" ? { phone: guest.phone, email: guest.email, language: guest.language } : guest?.kind === "again" || guest?.kind === "joins" ? guest.contact : { phone: "", email: "" },
    found: guest?.kind === "stay" || guest?.kind === "before",
    customerId: guest && "customerId" in guest ? guest.customerId ?? undefined : undefined,
    stay: stayOf(guest), again: guest?.kind === "again" ? guest.again : undefined,
    notes, payPlan, waitingId, chat, sessions: guest && "sessions" in guest ? guest.sessions ?? [] : [],
  };
}

/** How it will be paid, as far as it still goes with the guest, the day and the massage. */
export function planFor({ guest, people: [first], payPlan }: HandBooking, day: string): PayPlan | undefined {
  if (payPlan === "villa_bill" && !stayOn(guest, day) || payPlan === "package" && !sessionsLeft(guest, first)) return undefined;
  return payPlan;
}

/** Everything needed to give a booking back into the hand after Undo, or after the bar was closed by mistake. */
export type HandSnapshot = { booking: HandBooking; date: string; wanted: Wanted<Id<"staff">> | null; time?: TimeWish };

type Appointment = Doc<"appointments">;
const contactOf = ({ guestPhone, guestEmail, guestLocale }: Appointment): Contact => ({ phone: guestPhone, email: guestEmail ?? "", ...(guestLocale ? { language: guestLocale } : {}) });
const massageOf = (appointment: Appointment, service: Service): Omit<HandMassage, "name"> => ({
  id: 1, serviceId: service._id, durationMin: serviceMinutes(appointment), addOnIds: (appointment.addOns ?? []).map((addOn) => addOn.addOnId),
});

/** The same massage once more for the guest of a booking, with the therapist they asked for; instead of it, when it was cancelled or nobody came. */
export const bookAgain = (appointment: Appointment, service: Service, stay?: Stay): HandBooking => ({
  guest: { kind: "again", name: appointment.guestName, contact: contactOf(appointment), stay, ...(canBookAgain(appointment) ? { again: appointment._id } : {}) },
  people: [{ ...massageOf(appointment, service), name: "", ...(appointment.askedStaffId && service.staffIds.includes(appointment.askedStaffId) ? { staffId: appointment.askedStaffId } : {}) }], notes: "", search: "",
});

/** Somebody who comes along with these people: the same massage and start, unless it is changed in the bar. */
export const addPerson = (appointment: Appointment, ids: Id<"appointments">[], service: Service, stay?: Stay): HandBooking => ({
  guest: { kind: "joins", name: "", contact: contactOf(appointment), stay, lead: appointment.guestName.trim(), ids, start: appointment.start },
  people: [{ ...massageOf(appointment, service), name: "", addOnIds: [] }], notes: "", search: "",
});
