import { useMutation, useQueries, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useMemo, useRef, useState } from "react";
import { RULE_TEXT } from "@/components/admin/customer-visit/list/parts/rules";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { and, bookArgs, firstName, guestName, newBooking, placesAsk, withPerson, type HandBooking, type HandMassage, type HandSnapshot, type Intake } from "@/lib/admin/in-hand/hold";
import type { Wanted } from "@/lib/admin/in-hand/places";
import { serviceOption } from "@/lib/service-options";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { HandBar } from "./HandBar";
import { readLastLengths, readLastService, rememberMassage } from "./last-massage";
import type { HandSceneStore, HandStart } from "./scene";
import { usePlaces, type HandSchedule } from "./use-places";
import { useSame } from "./use-still";

type StaffId = Id<"staff">;
type Service = Doc<"services">;

/** Said on the calendar once it is saved, with what Undo gives back. `stays`: it says more than "saved", so it waits to be read. */
export type HandSaved = { key: string; start: number; appointmentId: Id<"appointments">; message: string; stays: boolean; back: HandSnapshot };

/** Somebody at the desk without a booking comes now, not later today. */
const WALK_IN_MS = 60 * 60_000;
const NO_ADD_ONS: Doc<"serviceAddOns">[] = [];

/** A booking in the hand: it keeps what was chosen, asks where it fits (use-places.ts), and saves it. */
export function InHand({ start, store, date, onDate, schedule, services, staff, mayChangeBeds, onClose, onForm, onBreak, onSaved }: {
  start: HandStart;
  store: HandSceneStore;
  /** The calendar's day. */
  date: string;
  onDate: (date: string) => void;
  schedule: HandSchedule;
  services: readonly Service[];
  staff: readonly Doc<"staff">[];
  mayChangeBeds: boolean;
  /** Closed without saving. `left`: what was in the hand, when closing lost something. */
  onClose: (left: HandSnapshot | null) => void;
  /** The form with every field, over the bar: for a start off the quarter hour, or work already done. */
  onForm: (held: HandBooking) => void;
  /** A break instead, where this booking was held. `left` as with `onClose`. */
  onBreak: (left: HandSnapshot | null, at: Wanted<StaffId> | undefined) => void;
  onSaved: (saved: HandSaved) => void;
}) {
  const addOns = useQuery(api.services.addOns.listAddOns, {}) ?? NO_ADD_ONS;
  const serviceById = useMemo(() => new Map(services.map((service) => [service._id as string, service])), [services]);
  const addOnById = useMemo(() => new Map(addOns.map((addOn) => [addOn._id as string, addOn])), [addOns]);
  const nameOf = useCallback((id: string) => staff.find((person) => person._id === id)?.name ?? "Somebody", [staff]);

  const [booking, setBooking] = useState<HandBooking>(() => start.back?.booking ?? start.booking ?? firstBooking(services, start.wanted?.staffId));
  const [saving, setSaving] = useState(false), [error, setError] = useState("");

  const massages = [...new Set(booking.people.map((person) => person.serviceId))].sort().join();
  const asked = useQueries(useMemo(() => Object.fromEntries(massages.split(",").map((serviceId) => [serviceId, { query: api.services.intake.bookingFields, args: { serviceId } }])), [massages])) as Record<string, Intake | Error | null | undefined>;
  // A question that can't be read holds nothing up: the save says what is missing.
  const intakes = useMemo(() => new Map(Object.entries(asked).flatMap(([id, intake]) => intake && !(intake instanceof Error) ? [[id, intake] as const] : [])), [asked]);

  const guest = guestName(booking.guest), named = booking.guest ? firstName(guest) : "", names = booking.people.map((person) => serviceById.get(person.serviceId)?.name);
  const titles = booking.people.map((person, i) => ({ what: names[i] ?? "", title: person.name.trim() || (i && named ? `${named} +${i}` : named) }));
  const places = usePlaces({
    people: placesAsk(booking, serviceById), turnarounds: booking.people.map((person) => serviceById.get(person.serviceId)?.bufferMin ?? 0), wishes: booking.people.map((person) => person.staffId),
    massage: new Set(names).size === 1 ? names[0] : undefined, titles: useSame(titles), date, onDate, schedule, store, saving, nameOf, onChoose: useCallback(() => setError(""), []),
    first: start.back ? start.back.wanted && { ...start.back.wanted, keep: "time" } : start.wanted ? { ...start.wanted, keep: start.wanted.staffId ? "therapist" : "time" } : null,
  });
  const { now, today, day, place, waiting, setChosen, wanted } = places;

  const change = useCallback((next: HandBooking | ((booking: HandBooking) => HandBooking)) => {
    setBooking(next);
    setChosen((before) => before && { ...before, keep: "time" });
    setError("");
  }, [setChosen]);
  const changePerson = useCallback((id: number, next: Partial<HandMassage>) => {
    change((before) => withPerson(before, id, next));
    // A wish for a therapist moves a chosen time to them; without a chosen time the first place is theirs anyway.
    if ("staffId" in next) setChosen((before) => before && { start: before.start, staffId: next.staffId, keep: next.staffId ? "therapist" : "time" });
  }, [change, setChosen]);

  // Typed or chosen by hand: leaving the page would lose it.
  const typed = booking !== start.booking && (booking.guest !== null || booking.search.trim() !== "" || booking.notes.trim() !== "" || booking.people.some((person) => person.name.trim() !== ""));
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
      onSaved({ key, start: saved[0].start, appointmentId: saved[0].appointmentId, message: rules.length ? `${message}. ${rules.join(" ")}` : message, stays: rules.length > 0, back: { booking, date: day, wanted: { start: place.start, staffId: place.staffIds[0] } } });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t save the booking. Try again."));
    }
  }

  const left = () => typed ? { booking, date: day, wanted: wanted && { start: wanted.start, staffId: wanted.staffId } } : null;
  return (
    <HandBar
      booking={booking} services={services} serviceById={serviceById} addOns={addOns} addOnById={addOnById} intakes={intakes} staff={staff} places={places}
      error={error} saving={saving} walkIn={place !== null && place.start - now <= WALK_IN_MS} asksGuest={!start.back && !start.booking} mayChangeBeds={mayChangeBeds}
      nameOf={nameOf}
      onBooking={change} onPerson={changePerson} onEverybody={(next) => change((before) => ({ ...before, people: before.people.map(next) }))}
      onForm={() => onForm(booking)}
      onSave={() => void submit()}
      onBreak={() => onBreak(left(), place ? { start: place.start, staffId: place.staffIds[0] } : undefined)}
      onClose={() => onClose(left())}
    />
  );
}

/** Starts with the massage booked last on this device, as long as the therapist whose time was tapped does it. */
function firstBooking(services: readonly Service[], staffId?: StaffId): HandBooking {
  const fits = (service: Service) => !staffId || service.staffIds.includes(staffId), last = readLastService();
  const service = services.find((one) => one._id === last && fits(one)) ?? services.find(fits) ?? services[0];
  return newBooking(service, { durationMin: serviceOption(service, readLastLengths()[service._id]).durationMin });
}
