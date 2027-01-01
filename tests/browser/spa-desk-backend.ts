import type { Doc, Id } from "convex/_generated/dataModel";
import { giveAway, oneMove, type Movable } from "convex/shared/giveAway";
import { coverUntil, needsCover } from "convex/shared/cover";
import { addDaysIso } from "convex/shared/dates";
import { serviceOptions } from "convex/shared/serviceOptions";
import { mergeRanges } from "convex/shared/schedule";
import { fitsAt } from "convex/shared/places";
import { bedsClosed, bedSteps, bedsShort, usesBed, type BedRule } from "convex/shared/beds";
import { freeStretches, openRanges, START_STEP_MS, startsIn, type Choosing } from "convex/shared/places";
import type { FirstPlace } from "convex/shared/siteSettings";
import { DAY_MS, resortDateTime, resortMidnight, resortTodayIso } from "convex/shared/time";
import type { Range } from "convex/shared/schedule";
import { appointmentBaseline, appointmentQuestionCatalog, effectiveIntakeFields } from "convex/shared/intakeCatalog";
import type { FoundGuests } from "@/lib/admin/in-hand/hold";

/*
 * What openPlaces, bookTogether, moveTogether, cancelTogether, undoTogether, time off and who needs cover answer, for the desk
 * fixtures: the real rules (convex/shared/places, cover, giveAway and beds) over the desk's own appointments. The save looks again, as the server does.
 */

type Appointment = Doc<"appointments"> & { revision?: number };
type TimeOff = Doc<"staffTimeOff">;
type Room = { appointmentId: Id<"appointments">; expectedRevision: number; staffId: Id<"staff"> };
type Moved = { id: Id<"appointments">; start: number; end: number; blockedUntil: number; price: number; staffId: Id<"staff">; serviceDurationMin?: number };
type Person = { breakMin: number } | { serviceId: Id<"services">; durationMin?: number; addOnIds?: Id<"serviceAddOns">[]; staffId?: Id<"staff"> } | { appointmentId: Id<"appointments">; durationMin?: number; staffId?: Id<"staff"> };
type BookPerson = { serviceId: Id<"services">; durationMin?: number; staffId?: Id<"staff">; guestName: string; guestPhone: string; guestEmail?: string; bookingId?: Id<"bookings">; notes?: string; payPlan?: Appointment["payPlan"]; customerId?: Id<"customers">; pressure?: string; rebookedFromId?: Id<"appointments"> };

export type SpaDesk = {
  appointments: Appointment[];
  staff: Doc<"staff">[];
  services: Doc<"services">[];
  addOns: Doc<"serviceAddOns">[];
  hours: { from: string; to: string };
  breaks: { staffId: Id<"staff">; start: number; end: number }[];
  off: TimeOff[];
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
  const saves = new Map<string, { made?: Id<"appointments">[]; moved?: Moved[]; offAdded?: TimeOff[]; offGone?: TimeOff[]; cancelled?: { id: Id<"appointments">; status: Appointment["status"] }[]; result: unknown; what?: string; undone?: boolean }>();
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
        return { occupyMs: person.durationMin ? (person.durationMin + svc.bufferMin) * 60_000 : one.blockedUntil - one.start, can: [...new Set([...svc.staffIds, one.staffId])], usesBed: usesBed(svc), moving: one._id };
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
      const busy = [...others.filter((other) => other.staffId === one._id).map((other): Range => [other.start, other.blockedUntil]), ...desk.breaks.filter((rest) => rest.staffId === one._id && rest.start < end && rest.end > midnight).map((rest): Range => [rest.start, rest.end]), ...desk.off.filter((off) => off.staffId === one._id && off.start < end && off.end > midnight).map((off): Range => [off.start, off.end])].sort((a, b) => a[0] - b[0]);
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
  const kept = <Args, Answer>(name: string, run: (args: Args) => Answer) => (args: Args): Answer | undefined => {
    if (desk.held?.()) return undefined;
    const now = JSON.stringify([desk.appointments, desk.breaks, desk.off, desk.beds, desk.rule, desk.hours, desk.staff, desk.services, Math.floor(Date.now() / START_STEP_MS)]), key = name + JSON.stringify(args);
    if (now !== seen) answers.clear();
    seen = now;
    if (!answers.has(key)) answers.set(key, run(args));
    return answers.get(key) as Answer;
  };
  const placesFor = ({ people, dates }: { people: Person[]; dates: string[] }) => {
    const asked = ask(people), nobody = asked.findIndex((one) => !one.can.length);
    if (nobody >= 0) return { problem: `Nobody performs ${service((people[nobody] as { serviceId: string }).serviceId).name}`, person: nobody, people: [], choosing: null, beds: null, days: [] };
    return { problem: null, person: null, people: asked.map(({ occupyMs, can, usesBed }) => ({ occupyMs, can, usesBed })), choosing: choosing(), beds: desk.beds.have ? desk.beds : null, days: [...new Set(dates)].sort().map((date) => dayOf(asked, date)) };
  };
  // ---------- Who needs cover, and what to do when nothing fits ----------

  const coverRows = (from: number, to: number, staffIds?: string[]) => desk.appointments
    .filter((one) => one.start < to && one.blockedUntil > from && (!staffIds || staffIds.includes(one.staffId)) && needsCover(one, desk.off.filter((off) => off.staffId === one.staffId), Math.max(from, Date.now())))
    .sort((a, b) => a.start - b.start || (a._id < b._id ? -1 : 1));
  const does = (one: Appointment) => service(one.serviceId).staffIds.filter((id) => id !== one.staffId);
  /** Everybody's day, as if `gone` weren't there. */
  const dayFor = (date: string, gone: readonly Appointment[] = []) => dayOf([{ occupyMs: START_STEP_MS, can: desk.staff.map((one) => one._id), usesBed: false, moving: undefined }, ...gone.map((one) => ({ occupyMs: START_STEP_MS, can: [], usesBed: false, moving: one._id }))], date).therapists;
  const freedBy = (one: Appointment, without: ReturnType<typeof dayFor>) => without.find((therapist) => therapist.id === one.staffId)!.free.flatMap(([from, to]): Range[] => Math.max(from, one.start) < Math.min(to, one.blockedUntil) ? [[Math.max(from, one.start), Math.min(to, one.blockedUntil)]] : []);
  const asked = (one: Appointment) => one.askedStaffId !== undefined && one.askedStaffId === one.staffId;
  function coverPlan({ from, to, staffIds }: { from: string; to: string; staffIds?: string[] }) {
    const rows = coverRows(resortMidnight(from), resortMidnight(to) + DAY_MS, staffIds), gives = new Map<string, Id<"staff">>(), could = new Map<string, Id<"staff">[]>();
    for (const date of new Set(rows.map((one) => resortTodayIso(one.start)))) {
      const those = rows.filter((one) => resortTodayIso(one.start) === date), day = dayFor(date), without = dayFor(date, those), units = new Map<string, Appointment[]>();
      for (const one of those) {
        could.set(one._id, day.filter((therapist) => does(one).includes(therapist.id) && fitsAt(therapist, one.start, one.blockedUntil - one.start)).map((therapist) => therapist.id));
        const key = one.togetherId ? `${one.togetherId}@${one.start}` : one._id;
        units.set(key, [...(units.get(key) ?? []), one]);
      }
      const easy = [...units].filter(([, people]) => !people.some(asked));
      const teams = giveAway(easy.map(([key, people]) => ({ key, start: people[0].start, people: people.map((one) => ({ occupyMs: one.blockedUntil - one.start, can: does(one), from: one.staffId, frees: mergeRanges(freedBy(one, without)) })) })), day, choosing());
      for (const [key, people] of easy) teams.get(key)?.forEach((staffId, i) => gives.set(people[i]._id, staffId));
    }
    return { more: false, rows: rows.map((one) => ({
      appointmentId: one._id, revision: one.revision ?? 0, staffId: one.staffId, start: one.start, until: coverUntil(one), guestName: one.guestName, service: one.serviceNameSnapshot, minutes: (one.end - one.start) / 60_000,
      togetherId: one.togetherId, gives: gives.get(one._id) ?? null, could: could.get(one._id) ?? [], asked: asked(one), paying: false, phone: one.guestPhone || undefined,
    })) };
  }
  function waysOut({ people, date, near, from, to, all }: { people: Person[]; date: string; near?: number; from: number; to: number; all: boolean }) {
    const them = ask(people).map((one, i) => ({ ...one, can: one.can.filter((id) => !("staffId" in people[i]) || !people[i].staffId || id === people[i].staffId) })), midnight = resortMidnight(date);
    const inside = (start: number) => start >= midnight + from * 3_600_000 && (to >= 24 || start < midnight + to * 3_600_000);
    const others = desk.appointments.filter((one) => blocks(one) && one.status !== "in_service" && one.start > Date.now() && resortTodayIso(one.start) === date && !asked(one) && !them.some((person) => person.moving === one._id));
    const day = dayFor(date, them.flatMap((one) => one.moving ? [byId(one.moving)] : [])), without = dayFor(date, others);
    const starts = Array.from({ length: DAY_MS / START_STEP_MS }, (_, i) => midnight + i * START_STEP_MS).filter((start) => start >= Date.now() && inside(start) && (all || start === near)).sort((a, b) => Math.abs(a - (near ?? 0)) - Math.abs(b - (near ?? 0)) || a - b);
    const found = near === undefined && !all ? null : oneMove(them, day, others.map((one): Movable<Id<"staff">> => ({ key: one._id, start: one.start, occupyMs: one.blockedUntil - one.start, can: does(one), from: one.staffId, frees: freedBy(one, without) })), starts, choosing());
    const other = found && byId(found.key);
    const fits = (asked: ReturnType<typeof ask>, on: string) => {
      const at = resortMidnight(on), open = dayOf(asked, on).therapists.flatMap((one) => startsIn(one.open)).filter((start) => start >= at + from * 3_600_000 && (to >= 24 || start < at + to * 3_600_000)).sort((a, b) => a - b), size = Math.max(...asked.map((one) => one.occupyMs));
      return dayOf(asked, on).therapists.reduce((sum, one) => { const mine = startsIn(one.open).filter((start) => open.includes(start)); return sum + (mine.length ? Math.floor((mine[mine.length - 1] - mine[0]) / size) + 1 : 0); }, 0);
    };
    const [first] = people, svc = "serviceId" in first ? service(first.serviceId) : "appointmentId" in first ? service(byId(first.appointmentId).serviceId) : null;
    const minutes = "serviceId" in first ? first.durationMin ?? svc!.durationMin : "appointmentId" in first ? (byId(first.appointmentId).end - byId(first.appointmentId).start) / 60_000 : 0;
    const shorter = !all || !svc ? null : serviceOptions(svc).filter((one) => one.durationMin < minutes).sort((a, b) => b.durationMin - a.durationMin)
      .map((one) => ({ durationMin: one.durationMin, price: one.price, currency: svc.currency, left: fits(them.map((person) => ({ ...person, occupyMs: (one.durationMin + svc.bufferMin) * 60_000 })), date) })).find((one) => one.left) ?? null;
    const next = !all ? null : Array.from({ length: 14 }, (_, i) => addDaysIso(date, i + 1)).map((on) => ({ date: on, left: fits(them, on) })).find((one) => one.left) ?? null;
    return { room: other ? { start: found.start, staffIds: found.staffIds, appointmentId: other._id, revision: other.revision ?? 0, guestName: other.guestName, at: other.start, from: other.staffId, to: found.to } : null, shorter, next };
  }
  const was = (id: Id<"appointments">): Moved => { const { start, end, blockedUntil, price, staffId, serviceDurationMin } = byId(id); return { id, start, end, blockedUntil, price, staffId, serviceDurationMin }; };
  /** The booking that goes to another therapist so others have a place. */
  function makesRoom(room: Room | undefined): Moved[] {
    if (!room) return [];
    const one = byId(room.appointmentId), before = was(one._id);
    if ((one.revision ?? 0) !== room.expectedRevision) throw new Error("The booking that was to make room changed. Look again.");
    check([{ appointmentId: one._id }], one.start, [room.staffId]);
    moveTo(one, one.start, room.staffId);
    return [before];
  }
  const back = ({ id, ...before }: Moved) => Object.assign(byId(id), before, { revision: (byId(id).revision ?? 0) + 1 });
  let offs = 0;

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
      "services/places:openPlaces": kept("places", placesFor),
      "services/places:waysOut": kept("ways", waysOut),
      "services/cover:needsCover": kept("needs", ({ today }: { today: string }) => ({ more: false, rows: coverRows(resortMidnight(today), Infinity).map((one) => ({ appointmentId: one._id, staffId: one.staffId, start: one.start, until: coverUntil(one) })) })),
      "services/cover:coverPlan": kept("plan", coverPlan),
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
      "services/commands/bookTogether:bookTogether": ({ key, start, people, joins = [], makeRoom }: { key: string; start: number; people: BookPerson[]; joins?: Id<"appointments">[]; makeRoom?: Room }) => {
        const before = saves.get(key), what = JSON.stringify([start, people, joins]);
        if (before && before.what !== what) throw new Error("This was saved already with other details. Look at the calendar, then start again.");
        if (before) return before.result;
        const moved = makesRoom(makeRoom);
        check(people, start, people.map((one) => one.staffId));
        const made = people.map((one) => desk.add({ ...one, staffId: one.staffId!, start })), theirs = joins.map(byId), mark = people.length > 1 || joins.length ? { togetherId: theirs[0]?.togetherId ?? `mark-${key}` } : {};
        for (const one of [...made, ...theirs]) Object.assign(one, mark);
        made.forEach((one, i) => { if (people[i].rebookedFromId) one.rebookedFromId = people[i].rebookedFromId; });
        const result = made.map((one, i) => ({ ...answer(one), rule: desk.rules[people[i].customerId ?? ""] ?? null }));
        saves.set(key, { made: made.map((one) => one._id), moved, result, what });
        return result;
      },
      "services/commands/moveTogether:moveTogether": ({ key, start, people, makeRoom }: { key: string; start: number; people: { appointmentId: Id<"appointments">; expectedRevision: number; staffId: Id<"staff">; shorter?: { durationMin: number; price: number } }[]; makeRoom?: Room }) => {
        const before = saves.get(key);
        if (before) return before.result;
        for (const one of people) if ((byId(one.appointmentId).revision ?? 0) !== one.expectedRevision) throw new Error("This appointment changed. Look at it again.");
        const moved = [...makesRoom(makeRoom), ...people.map((one) => was(one.appointmentId))];
        check(people.map(({ appointmentId, shorter }) => ({ appointmentId, durationMin: shorter?.durationMin })), start, people.map((one) => one.staffId));
        for (const { appointmentId, staffId, shorter } of people) {
          const one = byId(appointmentId), rest = one.blockedUntil - one.end;
          moveTo(one, start, staffId);
          if (shorter) Object.assign(one, { end: start + shorter.durationMin * 60_000, blockedUntil: start + shorter.durationMin * 60_000 + rest, price: shorter.price, serviceDurationMin: shorter.durationMin });
        }
        const result = people.map((one) => answer(byId(one.appointmentId)));
        saves.set(key, { moved, result });
        return result;
      },
      "services/commands/giveToOthers:giveToOthers": ({ key, people }: { key: string; people: Room[] }) => {
        const before = saves.get(key);
        if (before) return before.result;
        for (const one of people) if ((byId(one.appointmentId).revision ?? 0) !== one.expectedRevision) throw new Error("This appointment changed. Look at it again.");
        const moved = people.map((one) => was(one.appointmentId));
        for (const { appointmentId, staffId } of people) {
          const one = byId(appointmentId);
          check([{ appointmentId }], one.start, [staffId]);
          moveTo(one, one.start, staffId);
        }
        const result = people.map((one) => answer(byId(one.appointmentId)));
        saves.set(key, { moved, result });
        return result;
      },
      "services/commands/addTimeOff:addTimeOff": ({ key, staffIds, start, end, label }: { key?: string; staffIds: Id<"staff">[]; start: number; end: number; label: string }) => {
        const before = key && saves.get(key);
        if (before) return before.result;
        const added = staffIds.map((staffId): TimeOff => ({ _id: `fxoff${String(++offs).padStart(6, "0")}` as Id<"staffTimeOff">, _creationTime: Date.now(), staffId, start, end, label }));
        desk.off.push(...added);
        const result = added.map((off) => ({ staffId: off.staffId, name: desk.staff.find((one) => one._id === off.staffId)!.name, timeOffId: off._id, conflicts: coverRows(Math.max(start, resortMidnight(resortTodayIso(Date.now()))), end, [off.staffId]).map((one) => ({ appointmentId: one._id, start: one.start })) }));
        if (key) saves.set(key, { offAdded: added, result });
        return result;
      },
      "services/commands/removeTimeOff:removeTimeOff": ({ key, timeOffId }: { key?: string; timeOffId: string }) => {
        if (key && saves.has(key)) return null;
        const gone = desk.off.splice(desk.off.findIndex((off) => off._id === timeOffId), 1);
        if (key) saves.set(key, { offGone: gone, result: null });
        return null;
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
        for (const one of save.moved ?? []) back(one);
        for (const off of save.offAdded ?? []) desk.off.splice(desk.off.indexOf(off), 1);
        desk.off.push(...save.offGone ?? []);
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
