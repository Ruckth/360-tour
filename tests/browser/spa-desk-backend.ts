import type { Doc, Id } from "convex/_generated/dataModel";
import { bedsClosed, bedSteps, bedsShort, usesBed, type BedRule } from "convex/shared/beds";
import { freeStretches, openRanges, START_STEP_MS, startsIn, type Choosing } from "convex/shared/places";
import type { FirstPlace } from "convex/shared/siteSettings";
import { DAY_MS, resortDateTime, resortMidnight, resortTodayIso } from "convex/shared/time";
import type { Range } from "convex/shared/schedule";
import { appointmentBaseline, appointmentQuestionCatalog, effectiveIntakeFields } from "convex/shared/intakeCatalog";
import type { FoundGuests } from "@/lib/admin/in-hand/hold";

/*
 * What openPlaces, bookTogether, moveTogether, cancelTogether and undoTogether answer, for the desk fixtures: the real rules
 * (convex/shared/places and beds) over the desk's own appointments. The save looks again, as the server does.
 */

type Appointment = Doc<"appointments"> & { revision?: number };
type Person = { breakMin: number } | { serviceId: Id<"services">; durationMin?: number; addOnIds?: Id<"serviceAddOns">[]; staffId?: Id<"staff"> } | { appointmentId: Id<"appointments">; staffId?: Id<"staff"> };
type BookPerson = { serviceId: Id<"services">; durationMin?: number; staffId?: Id<"staff">; guestName: string; guestPhone: string; guestEmail?: string; bookingId?: Id<"bookings">; notes?: string; payPlan?: Appointment["payPlan"]; customerId?: Id<"customers">; pressure?: string; rebookedFromId?: Id<"appointments"> };

export type SpaDesk = {
  appointments: Appointment[];
  staff: Doc<"staff">[];
  services: Doc<"services">[];
  addOns: Doc<"serviceAddOns">[];
  hours: { from: string; to: string };
  breaks: { staffId: Id<"staff">; start: number; end: number }[];
  beds: BedRule;
  rule: FirstPlace;
  /** Everybody who can be found: those with `checkIn` stay here. */
  guests: (Partial<Omit<FoundGuests["stays"][number], "bookingId">> & { name: string; bookingId?: Id<"bookings">; phone?: string; email?: string })[];
  /** What a doctor said about somebody, told when a massage is booked for them. */
  rules: Record<string, "hold" | "gentle" | "doctor">;
  /** Their bill changed since they were cancelled: Undo can't put them back on it. */
  offBill: string[];
  /** Massages that ask for the pressure. */
  asksPressure: string[];
  /** The guest can be told of a change, by email. */
  tells: boolean;
  /** The answer hasn't come yet. */
  held?: () => boolean;
  add: (fields: BookPerson & { staffId: Id<"staff">; start: number }) => Appointment;
};

export function spaDeskBackend(desk: SpaDesk) {
  const saves = new Map<string, { made?: Id<"appointments">[]; moved?: { id: Id<"appointments">; start: number; staffId: Id<"staff"> }[]; cancelled?: { id: Id<"appointments">; status: Appointment["status"] }[]; result: unknown; what?: string; undone?: boolean }>();
  const rests = new Map<string, SpaDesk["breaks"][number]>();
  const blocks = (one: Appointment) => one.status !== "cancelled" && one.status !== "no_show";
  const service = (id: string) => desk.services.find((one) => one._id === id)!;
  const byId = (id: string) => desk.appointments.find((one) => one._id === id)!;
  const choosing = (): Choosing => ({ rule: desk.rule, shortestMs: Math.min(...desk.services.map((one) => (one.durationMin + one.bufferMin) * 60_000)) });

  function ask(people: readonly Person[]) {
    return people.map((person) => {
      if ("breakMin" in person) return { occupyMs: person.breakMin * 60_000, can: desk.staff.filter((one) => one.status === "active").map((one) => one._id), usesBed: false, moving: undefined };
      if ("appointmentId" in person) {
        const one = byId(person.appointmentId), svc = service(one.serviceId);
        return { occupyMs: one.blockedUntil - one.start, can: [...new Set([...svc.staffIds, one.staffId])], usesBed: usesBed(svc), moving: one._id };
      }
      const svc = service(person.serviceId), extra = (person.addOnIds ?? []).reduce((sum, id) => sum + (desk.addOns.find((one) => one._id === id)?.durationMin ?? 0), 0);
      return { occupyMs: ((person.durationMin ?? svc.durationMin) + extra + svc.bufferMin) * 60_000, can: [...svc.staffIds], usesBed: usesBed(svc), moving: undefined };
    });
  }

  function dayOf(people: ReturnType<typeof ask>, date: string) {
    const midnight = resortMidnight(date), end = midnight + DAY_MS, moving = people.flatMap((one) => one.moving ?? []);
    const others = desk.appointments.filter((one) => blocks(one) && !moving.includes(one._id) && one.blockedUntil > midnight && one.start < end);
    const shift: Range = [resortDateTime(date, desk.hours.from), resortDateTime(date, desk.hours.to)];
    const therapists = desk.staff.filter((one) => one.status === "active" && people.some(({ can }) => can.includes(one._id))).map((one) => {
      const busy = [...others.filter((other) => other.staffId === one._id).map((other): Range => [other.start, other.blockedUntil]), ...desk.breaks.filter((rest) => rest.staffId === one._id && rest.start < end && rest.end > midnight).map((rest): Range => [rest.start, rest.end])].sort((a, b) => a[0] - b[0]);
      return { id: one._id, name: one.name, massages: others.filter((other) => other.staffId === one._id).length, free: freeStretches(busy, shift) };
    });
    const starts = Array.from({ length: DAY_MS / START_STEP_MS }, (_, i) => midnight + i * START_STEP_MS).filter((start) => start >= Date.now());
    const inUse = bedSteps(others.filter((one) => usesBed(service(one.serviceId))).map((one): Range => [one.start, one.blockedUntil]));
    const held = moving.map(byId).filter((one) => usesBed(service(one.serviceId))).map((one): Range => [one.start, one.blockedUntil]);
    const missing = new Map(starts.flatMap((start) => { const short = bedsShort(desk.beds.have, inUse, people.filter((one) => one.usesBed).map((one): Range => [start, start + one.occupyMs]), held); return short ? [[start, short] as const] : []; }));
    const never = bedsClosed(desk.beds, false), open = openRanges(people, therapists, never ? starts.filter((start) => !missing.has(start)) : starts);
    const free = startsIn([...(never ? openRanges(people, therapists, [...missing.keys()]) : open).values()].flat());
    return { date, rostered: therapists.length > 0, therapists: therapists.map((one) => ({ ...one, open: open.get(one.id) ?? [] })), short: free.flatMap((start) => missing.has(start) ? [{ start, ...missing.get(start)! }] : []) };
  }
  /** One answer per question until something it reads changes, as the real client gives. */
  const answers = new Map<string, unknown>();
  let seen = "";
  const openPlaces = (args: { people: Person[]; dates: string[] }) => {
    if (desk.held?.()) return undefined;
    const now = JSON.stringify([desk.appointments, desk.breaks, desk.beds, desk.rule, desk.hours, desk.staff, desk.services, Math.floor(Date.now() / START_STEP_MS)]), key = JSON.stringify(args);
    if (now !== seen) answers.clear();
    seen = now;
    if (!answers.has(key)) answers.set(key, placesFor(args));
    return answers.get(key);
  };
  const placesFor = ({ people, dates }: { people: Person[]; dates: string[] }) => {
    const asked = ask(people), nobody = asked.findIndex((one) => !one.can.length);
    if (nobody >= 0) return { problem: `Nobody performs ${service((people[nobody] as { serviceId: string }).serviceId).name}`, person: nobody, people: [], choosing: null, beds: null, days: [] };
    return { problem: null, person: null, people: asked.map(({ occupyMs, can, usesBed }) => ({ occupyMs, can, usesBed })), choosing: choosing(), beds: desk.beds.have ? desk.beds : null, days: [...new Set(dates)].sort().map((date) => dayOf(asked, date)) };
  };
  /** Refuses a place that isn't open any more, in the server's words. */
  function check(people: readonly Person[], start: number, staffIds: readonly (string | undefined)[]) {
    const asked = ask(people), day = dayOf(asked, resortTodayIso(start));
    people.forEach((_, i) => {
      const therapist = day.therapists.find((one) => one.id === staffIds[i]);
      if (!therapist || !asked[i].can.includes(therapist.id) || !therapist.free.some(([from, to]) => from <= start && start + asked[i].occupyMs <= to)) throw new Error("That time is no longer available. Pick another time.");
    });
  }
  const intakes = new Map<string, unknown>();
  function intakeOf(serviceId: string) {
    const fields = effectiveIntakeFields(appointmentQuestionCatalog("thai-massage"), appointmentBaseline("thai-massage", {}), desk.asksPressure.includes(serviceId) ? { pressure: "optional" } : {});
    if (!intakes.has(serviceId)) intakes.set(serviceId, { revision: "sample", fields, answers: true });
    return intakes.get(serviceId);
  }
  /** One answer per question, as openPlaces. */
  const found = new Map<string, FoundGuests>();
  function guestsToBook(query: string, date: string): FoundGuests {
    const key = `${date} ${query} ${desk.guests.length}`, text = query.toLowerCase(), known = { customerId: null, last: null, sessions: [] };
    const matches = desk.guests.filter((one) => [one.name, one.villaName ?? "", one.phone ?? ""].some((value) => value.toLowerCase().includes(text)));
    if (!found.has(key)) found.set(key, {
      stays: matches.flatMap((one) => one.checkIn && one.checkOut && one.checkIn <= date && date <= one.checkOut ? [{ ...known, name: one.name, last: one.last ?? null, sessions: one.sessions ?? [], customerId: one.customerId ?? null, bookingId: one.bookingId!, villaName: one.villaName!, checkIn: one.checkIn, checkOut: one.checkOut }] : []),
      before: text.length < 2 ? [] : matches.flatMap((one) => one.checkIn ? [] : [{ ...known, name: one.name, last: one.last ?? null, sessions: one.sessions ?? [], customerId: one.customerId ?? null, contact: one.phone ? { kind: "phone" as const, last4: one.phone.slice(-4) } : { kind: "none" as const } }]),
      more: false,
    });
    return found.get(key)!;
  }
  const answer = (one: Appointment) => ({ appointmentId: one._id, confirmationCode: one.confirmationCode, status: one.status, staffId: one.staffId, start: one.start, revision: one.revision ?? 0, rule: null, offBill: desk.offBill.includes(one._id) });

  return {
    /** Booked by createAppointment with a key for Undo. */
    keepMade: (key: string, id: Id<"appointments">) => { saves.set(key, { made: [id], result: [] }); },
    queries: {
      "services/places:openPlaces": openPlaces,
      "services/addOns:listAddOns": () => desk.addOns,
      "services/intake:appointmentDetails": () => null,
      "notifications/admin:beforeVisitChange": ({ appointmentId }: { appointmentId: string }) => desk.tells ? { apps: byId(appointmentId).guestEmail ? ["email"] : [], soon: true, held: false, nothing: byId(appointmentId).guestEmail ? null : "no_app", confirmation: false, canSkip: true } : null,
      "services/intake:bookingFields": ({ serviceId }: { serviceId: string }) => intakeOf(serviceId),
      "services/guests:guestsToBook": ({ query, date }: { query: string; date: string }) => guestsToBook(query, date),
      "services/guests:guestContact": ({ customerId, bookingId }: { customerId?: string; bookingId?: string }) => {
        const one = desk.guests.find((guest) => customerId ? guest.customerId === customerId : guest.bookingId === bookingId);
        return { phone: one?.phone ?? "", email: one?.email ?? "" };
      },
    },
    mutations: {
      "services/roster:addBreak": ({ staffId, start, minutes }: { staffId: Id<"staff">; start: number; minutes: number }) => {
        check([{ breakMin: minutes }], start, [staffId]);
        const rest = { staffId, start, end: start + minutes * 60_000 };
        desk.breaks.push(rest);
        rests.set(`batch-${desk.breaks.length}`, rest);
        return { batchId: `batch-${desk.breaks.length}` };
      },
      "services/roster:undo": ({ batchId }: { batchId: string }) => {
        desk.breaks.splice(desk.breaks.indexOf(rests.get(batchId)!), 1);
        return { ok: true, restored: 1, running: false };
      },
      "services/commands/bookTogether:bookTogether": ({ key, start, people, joins = [] }: { key: string; start: number; people: BookPerson[]; joins?: Id<"appointments">[] }) => {
        const before = saves.get(key), what = JSON.stringify([start, people, joins]);
        if (before && before.what !== what) throw new Error("This was saved already with other details. Look at the calendar, then start again.");
        if (before) return before.result;
        check(people, start, people.map((one) => one.staffId));
        const made = people.map((one) => desk.add({ ...one, staffId: one.staffId!, start })), theirs = joins.map(byId), mark = people.length > 1 || joins.length ? { togetherId: theirs[0]?.togetherId ?? `mark-${key}` } : {};
        for (const one of [...made, ...theirs]) Object.assign(one, mark);
        made.forEach((one, i) => { if (people[i].rebookedFromId) one.rebookedFromId = people[i].rebookedFromId; });
        const result = made.map((one, i) => ({ ...answer(one), rule: desk.rules[people[i].customerId ?? ""] ?? null }));
        saves.set(key, { made: made.map((one) => one._id), result, what });
        return result;
      },
      "services/commands/moveTogether:moveTogether": ({ key, start, people }: { key: string; start: number; people: { appointmentId: Id<"appointments">; expectedRevision: number; staffId: Id<"staff"> }[] }) => {
        const before = saves.get(key);
        if (before) return before.result;
        for (const one of people) if ((byId(one.appointmentId).revision ?? 0) !== one.expectedRevision) throw new Error("This appointment changed. Look at it again.");
        check(people.map(({ appointmentId }) => ({ appointmentId })), start, people.map((one) => one.staffId));
        const moved = people.map(({ appointmentId }) => { const { start, staffId } = byId(appointmentId); return { id: appointmentId, start, staffId }; });
        for (const one of people) moveTo(byId(one.appointmentId), start, one.staffId);
        const result = people.map((one) => answer(byId(one.appointmentId)));
        saves.set(key, { moved, result });
        return result;
      },
      "services/commands/cancelTogether:cancelTogether": ({ key, reason, people }: { key: string; reason?: string; people: { appointmentId: Id<"appointments">; expectedRevision: number }[] }) => {
        const before = saves.get(key);
        if (before) return before.result;
        for (const one of people) if ((byId(one.appointmentId).revision ?? 0) !== one.expectedRevision) throw new Error("This appointment changed. Look at it again.");
        const cancelled = people.map(({ appointmentId }) => ({ id: appointmentId, status: byId(appointmentId).status }));
        for (const { id } of cancelled) Object.assign(byId(id), { status: "cancelled", cancellationReason: reason, cancelledAt: Date.now(), revision: (byId(id).revision ?? 0) + 1 });
        const result = people.map((one) => answer(byId(one.appointmentId)));
        saves.set(key, { cancelled, result });
        return result;
      },
      "services/commands/undoTogether:undoTogether": ({ key }: { key: string }) => {
        const save = saves.get(key);
        if (!save || save.undone) throw new Error("This can’t be taken back any more.");
        for (const id of save.made ?? []) Object.assign(byId(id), { status: "cancelled", cancellationReason: "Undone right after booking", undone: true, revision: (byId(id).revision ?? 0) + 1 });
        for (const { id, start, staffId } of save.moved ?? []) moveTo(byId(id), start, staffId);
        for (const { id, status } of save.cancelled ?? []) Object.assign(byId(id), { status, cancellationReason: undefined, cancelledAt: undefined, revision: (byId(id).revision ?? 0) + 1 });
        save.undone = true;
        return [...(save.made ?? []), ...(save.moved ?? []).map((one) => one.id), ...(save.cancelled ?? []).map((one) => one.id)].map((id) => answer(byId(id)));
      },
    },
  };

  function moveTo(one: Appointment, start: number, staffId: Id<"staff">) {
    const by = start - one.start;
    Object.assign(one, { start, end: one.end + by, blockedUntil: one.blockedUntil + by, staffId, revision: (one.revision ?? 0) + 1 });
  }
}
