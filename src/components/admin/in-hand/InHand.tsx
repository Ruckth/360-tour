import { useMutation, useQueries, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { addDaysIso } from "convex/shared/dates";
import { DAY_MS, resortMidnight, resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RULE_TEXT } from "@/components/admin/customer-visit/list/parts/rules";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { and, bookArgs, firstName, guestName, newBooking, placesAsk, withPerson, type HandBooking, type HandMassage, type HandSnapshot, type Intake } from "@/lib/admin/in-hand/hold";
import { firstOf, nearestPlace, placeAt, placesLeft, planDay, stepPlace, tilesOf, whyNot, withWishes, type Place, type Taken, type TimeWish, type Wanted } from "@/lib/admin/in-hand/places";
import type { ScheduleData } from "@/lib/schedule-changes";
import { serviceOption } from "@/lib/service-options";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { focusMain } from "./Choice";
import { HandBar } from "./HandBar";
import { readLastLengths, readLastService, rememberMassage } from "./last-massage";
import type { HandSceneStore, HandStart } from "./scene";
import { useQuarterHour, useStill } from "./use-still";

type StaffId = Id<"staff">;
type Service = Doc<"services">;
type HandPlace = Place<StaffId>;
/** Where somebody pointed, and what matters more if it is taken. */
type Chosen = Wanted<StaffId> & { keep: "therapist" | "time" };

/** Said on the calendar once it is saved, with what Undo gives back. `stays`: it says more than "saved", so it waits to be read. */
export type HandSaved = { key: string; start: number; message: string; stays: boolean; back: HandSnapshot };

/** Somebody at the desk without a booking comes now, not later today. */
const WALK_IN_MS = 60 * 60_000;
const NO_ADD_ONS: Doc<"serviceAddOns">[] = [];
const same = (a: { start: number; staffIds: readonly string[] } | null | undefined, b: { start: number; staffIds: readonly string[] } | null | undefined) =>
  a?.start === b?.start && (a?.staffIds.join() ?? "") === (b?.staffIds.join() ?? "");

/** A booking in the hand: it asks where the massage fits, keeps what was chosen, and saves it. The calendar draws the places (scene.ts). */
export function InHand({ start, store, date, onDate, schedule, services, staff, mayChangeBeds, onClose, onForm, onSaved }: {
  start: HandStart;
  store: HandSceneStore;
  /** The calendar's day. */
  date: string;
  onDate: (date: string) => void;
  schedule: Pick<ScheduleData, "appointments" | "blocks" | "shifts">;
  services: readonly Service[];
  staff: readonly Doc<"staff">[];
  mayChangeBeds: boolean;
  /** Closed without saving. `left`: what was in the hand, when closing lost something. */
  onClose: (left: HandSnapshot | null) => void;
  /** The form with every field, over the bar: for a start off the quarter hour, or work already done. */
  onForm: (held: HandBooking) => void;
  onSaved: (saved: HandSaved) => void;
}) {
  const now = useStill(useQuarterHour()), today = resortTodayIso(now);
  const addOns = useQuery(api.services.addOns.listAddOns, {}) ?? NO_ADD_ONS;
  const serviceById = useMemo(() => new Map(services.map((service) => [service._id as string, service])), [services]);
  const addOnById = useMemo(() => new Map(addOns.map((addOn) => [addOn._id as string, addOn])), [addOns]);
  const nameOf = useCallback((id: string) => staff.find((person) => person._id === id)?.name ?? "Somebody", [staff]);

  const [booking, setBooking] = useState<HandBooking>(() => start.back?.booking ?? firstBooking(services, start.wanted?.staffId));
  const [chosen, setChosen] = useState<Chosen | null>(() => {
    const wanted = start.back ? start.back.wanted : start.wanted;
    return wanted ? { ...wanted, keep: start.back ? "time" : "therapist" } : null;
  });
  const [time, setTime] = useState<TimeWish>("any");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false), [error, setError] = useState("");

  const massages = [...new Set(booking.people.map((person) => person.serviceId))].sort().join();
  const asked = useQueries(useMemo(() => Object.fromEntries(massages.split(",").map((serviceId) => [serviceId, { query: api.services.intake.bookingFields, args: { serviceId } }])), [massages])) as Record<string, Intake | Error | null | undefined>;
  // A question that can't be read holds nothing up: the save says what is missing.
  const intakes = useMemo(() => new Map(Object.entries(asked).flatMap(([id, intake]) => intake && !(intake instanceof Error) ? [[id, intake] as const] : [])), [asked]);

  // The open day first and the rest of the week after it, so the first places wait for one day only. Another day of
  // the same week asks nothing.
  const day = date < today ? today : date;
  const [week, setWeek] = useState(() => ({ from: weekOf(day, today), first: day }));
  if (day < week.from || day > addDaysIso(week.from, 6)) setWeek({ from: weekOf(day, today), first: day });
  const dates = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysIso(week.from, i)), [week.from]);
  // The question by its content, so typing a name asks nothing again.
  const question = JSON.stringify(placesAsk(booking, serviceById)), people = useMemo(() => JSON.parse(question) as ReturnType<typeof placesAsk>, [question]);
  const firstDay = useQuery(api.services.places.openPlaces, { people, dates: [week.first] });
  const otherDays = useQuery(api.services.places.openPlaces, firstDay && !firstDay.problem ? { people, dates: dates.filter((one) => one !== week.first && one >= today) } : "skip");
  const live = useMemo(() => ({ question, firstDay, otherDays, schedule }), [question, firstDay, otherDays, schedule]);
  // An answer to another question than the one on screen says nothing about it.
  const seen = useStill(live), answer = seen.question === question ? seen.firstDay : undefined;

  const wishes = useMemo(() => booking.people.map((person) => person.staffId), [booking.people]);
  const plans = useMemo(() => {
    const choosing = answer?.choosing;
    if (!answer || !choosing) return new Map<string, ReturnType<typeof planDay<StaffId>>>();
    const asked = withWishes(answer.people.map((person, i) => ({ ...person, turnaroundMs: (serviceById.get(booking.people[i]?.serviceId ?? "")?.bufferMin ?? 0) * 60_000 })), wishes);
    return new Map([...answer.days, ...(seen.otherDays?.days ?? [])].map((one) => [one.date, planDay<StaffId>(one, asked, choosing, { time, since: now })]));
  }, [answer, seen.otherDays, booking.people, serviceById, wishes, time, now]);
  const plan = plans.get(day);

  // A chosen time goes along to another day, with the same therapist when they are free then.
  const wanted = useMemo(() => chosen && { ...chosen, start: resortMidnight(day) + chosen.start - resortMidnight(resortTodayIso(chosen.start)) }, [chosen, day]);
  const place = useMemo(() => plan ? wanted ? nearestPlace(plan, wanted, wanted.keep) : firstOf(plan) : null, [plan, wanted]);
  const words = useCallback((one: Pick<HandPlace, "start" | "staffIds">) => `${resortTime24(one.start)} with ${and(one.staffIds.map(nameOf))}`, [nameOf]);

  // Says so when the place changed without this person's doing, or when it no longer suits what they chose.
  const ask = JSON.stringify([question, wishes, time, day]);
  const [last, setLast] = useState<{ ask: string; chosen: Chosen | null; place: HandPlace | null } | null>(null);
  if (plan && (!last || last.ask !== ask || last.chosen !== chosen || !same(last.place, place))) {
    const byOthers = last?.ask === ask && last.chosen === chosen ? last.place : null;
    let kept = chosen;
    if (byOthers) {
      setNote(`${words(byOthers)} ${byOthers.start < now ? "has passed" : "was just taken"}.${place ? ` Now ${words(place)}.` : ""}`);
      // It stays where it is now, also when the first place opens up again.
      if (chosen && place) setChosen(kept = { start: place.start, staffId: place.staffIds.find((id) => id === chosen.staffId) ?? place.staffIds[0], keep: "therapist" });
    } else if (last?.ask !== ask) setNote(wanted && place && place.start !== wanted.start ? `${resortTime24(wanted.start)} doesn’t fit. Nearest: ${words(place)}.` : "");
    setLast({ ask, chosen: kept, place });
  }

  const guest = guestName(booking.guest), waiting = !plan || saving;
  const taken = useMemo(() => takenBy(seen.schedule), [seen.schedule]);

  const choose = useCallback((next: Pick<HandPlace, "start" | "staffIds">, staffId?: StaffId) => {
    setChosen({ start: next.start, staffId: staffId ?? next.staffIds[0], keep: "therapist" });
    setError("");
  }, []);
  const change = useCallback((next: HandBooking | ((booking: HandBooking) => HandBooking)) => {
    setBooking(next);
    setChosen((before) => before && { ...before, keep: "time" });
    setError("");
  }, []);
  const changePerson = useCallback((id: number, next: Partial<HandMassage>) => {
    change((before) => withPerson(before, id, next));
    // A wish for a therapist moves a chosen time to them; without a chosen time the first place is theirs anyway.
    if ("staffId" in next) setChosen((before) => before && { start: before.start, staffId: next.staffId, keep: next.staffId ? "therapist" : "time" });
  }, [change]);
  const goTo = useCallback((next: string) => {
    if (next < today) return;
    setChosen((before) => before && { ...before, keep: "therapist" });
    onDate(next);
  }, [onDate, today]);

  const take = useCallback((tile: { start: number; staffId: StaffId }, keyboard: boolean) => {
    if (waiting) return;
    setNote("");
    choose({ start: tile.start, staffIds: [tile.staffId] }, tile.staffId);
    // The place is gone from the calendar once it is held, so Enter goes on with the button.
    if (keyboard) requestAnimationFrame(focusMain);
  }, [choose, waiting]);
  const tap = useCallback((staffId: StaffId, at: number) => {
    if (waiting || !plan) return;
    const exact = placeAt(plan, { start: at, staffId });
    if (exact) {
      setNote("");
      choose(exact, staffId);
      return;
    }
    const service = new Set(booking.people.map((person) => person.serviceId)).size === 1 ? serviceById.get(booking.people[0].serviceId)?.name : undefined;
    const why = whyNot(plan, { start: at, staffId }, nameOf(staffId), { taken, shifts: seen.schedule.shifts, service, only: booking.people.length === 1 && wishes[0] ? nameOf(wishes[0]) : undefined, now, time });
    const theirs = plan.open.get(staffId)?.length ? nearestPlace(plan, { start: at, staffId }, "therapist") : null;
    setNote(theirs ? `${why} Nearest: ${resortTime24(theirs.start)}.` : why);
    if (theirs) choose(theirs, staffId);
  }, [booking.people, choose, nameOf, now, plan, seen.schedule.shifts, serviceById, taken, time, waiting, wishes]);

  // What the calendar draws. While a new answer is on its way the old places stay, but can't be pressed.
  const drawn = useMemo(() => {
    if (!plan) return null;
    const what = booking.people.map((person) => serviceById.get(person.serviceId)?.name ?? "");
    return {
      tiles: tilesOf(plan, place ? [place.start] : [], place?.pieces),
      held: (place?.pieces ?? []).map((piece) => ({ ...piece, what: what[piece.person], title: booking.people[piece.person].name.trim() || (piece.person && guest ? `${firstName(guest)} +${piece.person}` : firstName(guest)) })),
    };
  }, [booking.people, guest, place, plan, serviceById]);
  const shown = useRef<{ day: string; drawn: NonNullable<typeof drawn> } | null>(null);
  const moveWeek = useCallback((by: 1 | -1) => {
    const next = addDaysIso(week.from, 7 * by);
    goTo(by < 0 && addDaysIso(day, -7) < today ? today : next < today ? today : addDaysIso(day, 7 * by));
  }, [day, goTo, today, week.from]);
  const dayCounts = useMemo(() => dates.map((one) => {
    const known = plans.get(one);
    return { date: one, left: one < today ? 0 : known ? placesLeft(known) : null, closed: known ? !known.day.rostered : false };
  }), [dates, plans, today]);
  useLayoutEffect(() => {
    if (drawn) shown.current = { day, drawn };
    const { tiles, held } = shown.current?.day === day ? shown.current.drawn : { tiles: [], held: [] };
    store.set({ date: day, waiting, tiles, held, dates: dayCounts, take, tap, go: goTo, week: moveWeek });
  }, [day, dayCounts, drawn, goTo, moveWeek, store, take, tap, waiting]);
  useLayoutEffect(() => () => store.set(null), [store]);
  // A day that is over has no empty places: the calendar goes to today.
  useEffect(() => { if (date !== day) onDate(day); }, [date, day, onDate]);

  // Typed or chosen by hand: leaving the page would lose it.
  const typed = booking.guest !== null || booking.search.trim() !== "" || booking.notes.trim() !== "" || booking.people.some((person) => person.name.trim() !== "");
  useUnsavedGuard(typed || saving, { search: false });

  const save = useMutation(api.services.commands.bookTogether.bookTogether);
  const attempt = useRef<{ what: string; key: string } | null>(null), busy = useRef(false);
  async function submit() {
    if (!place || waiting || busy.current) return;
    const args = bookArgs(booking, place, serviceById, addOnById, intakes), what = JSON.stringify(args);
    // One key for one booking, also when it is sent again after a lost answer: it is never booked twice.
    const key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await save({ key, ...args });
      for (const person of booking.people) rememberMassage(person.serviceId, person.durationMin);
      const who = booking.people.length > 1 ? `${guest || "Walk-in"} and ${booking.people.length - 1} more are booked` : !guest || booking.guest?.kind === "walkin" ? "Walk-in is booked" : `${guest} is booked`;
      const day = resortTodayIso(place.start), when = day === today ? resortTime24(place.start) : `${formatDate(day, { style: "short", weekday: true })}, ${resortTime24(place.start)}`;
      const rules = [...new Set(saved.flatMap(({ rule }) => rule ? [RULE_TEXT[rule]] : []))], message = `${who}, ${when} with ${and(place.staffIds.map(nameOf))}`;
      onSaved({ key, start: saved[0]?.start ?? place.start, message: rules.length ? `${message}. ${rules.join(" ")}` : message, stays: rules.length > 0, back: { booking, date: day, wanted: { start: place.start, staffId: place.staffIds[0] } } });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t save the booking. Try again."));
    }
  }

  const nextDay = useMemo(() => dayCounts.find((one) => one.date > day && one.left)?.date, [day, dayCounts]);
  return (
    <HandBar
      booking={booking} services={services} serviceById={serviceById} addOns={addOns} addOnById={addOnById} intakes={intakes} staff={staff}
      place={place} plan={plan} day={day} today={today} time={time} beds={answer?.beds ?? null} problem={answer?.problem ?? null}
      note={note} error={error} saving={saving} chosen={chosen !== null} walkIn={place !== null && place.start - now <= WALK_IN_MS} asksGuest={!start.back} mayChangeBeds={mayChangeBeds} nextDay={nextDay}
      nameOf={nameOf}
      onBooking={change} onPerson={changePerson} onEverybody={(next) => change((before) => ({ ...before, people: before.people.map(next) }))} onTime={(next) => { setTime(next); setChosen(null); }} onDay={goTo}
      onStep={(by) => { const next = plan && place && stepPlace(plan, place, by); if (next) { setNote(""); choose(next); } }}
      canStep={(by) => Boolean(plan && place && stepPlace(plan, place, by))}
      onForm={() => onForm(booking)}
      onSave={() => void submit()}
      onClose={() => onClose(typed ? { booking, date: day, wanted: wanted && { start: wanted.start, staffId: wanted.staffId } } : null)}
    />
  );
}

/** The seven days from today that `day` is in. */
function weekOf(day: string, today: string) {
  const ahead = Math.round((resortMidnight(day) - resortMidnight(today)) / DAY_MS);
  return addDaysIso(today, Math.floor(ahead / 7) * 7);
}

/** Starts with the massage booked last on this device, as long as the therapist whose time was tapped does it. */
function firstBooking(services: readonly Service[], staffId?: StaffId): HandBooking {
  const fits = (service: Service) => !staffId || service.staffIds.includes(staffId), last = readLastService();
  const service = services.find((one) => one._id === last && fits(one)) ?? services.find(fits) ?? services[0];
  return newBooking(service, { durationMin: serviceOption(service, readLastLengths()[service._id]).durationMin });
}

/** What stands in each therapist's day, for the sentence about a place that doesn't fit. */
function takenBy({ appointments, blocks }: Pick<ScheduleData, "appointments" | "blocks">): Taken[] {
  return [
    ...appointments.filter((one) => one.status !== "cancelled" && one.status !== "no_show").flatMap((one): Taken[] => [
      { staffId: one.staffId, from: one.start, to: one.end, what: "booking", name: firstName(one.guestName) || "a booking" },
      ...(one.blockedUntil > one.end ? [{ staffId: one.staffId, from: one.end, to: one.blockedUntil, what: "turnaround" as const, name: "" }] : []),
    ]),
    ...blocks.map((one): Taken => ({ staffId: one.staffId, from: one.start, to: one.end, what: one.kind === "break" ? "break" : "time_off", name: one.label })),
  ];
}
