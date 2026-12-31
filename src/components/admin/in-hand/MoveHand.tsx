import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision, turnaroundMinutes } from "convex/shared/appointmentWindow";
import { DAY_MS, resortMidnight, resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useEffect, useRef, useState } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { heardLine } from "@/components/admin/guest-news";
import { CommissionMove } from "@/components/checkout/CommissionMove";
import { Button } from "@/components/ui/button";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { canMove, firstName } from "@/lib/admin/in-hand/calendar";
import { and } from "@/lib/admin/in-hand/hold";
import { TIMES } from "@/lib/admin/in-hand/places";
import { appointmentServiceLabel } from "@/lib/service-options";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { Choice, Lines } from "./Choice";
import { Frame, type Main } from "./Frame";
import { PlaceLine, therapistLines, WhenTray } from "./Places";
import type { HandSceneStore } from "./scene";
import { TellTick, toldAnyway, useHeard } from "./Tell";
import { usePlaces, type HandSchedule } from "./use-places";
import { useSame } from "./use-still";

type StaffId = Id<"staff">;
type Appointment = Doc<"appointments">;
export type HandMoved = { key: string; start: number; from: number; message: string };

/** A booking that moves, with whoever came together: its old place stays empty behind it until it is saved. */
export function MoveHand({ people: picked, only, onOnly, store, date, onDate, schedule, serviceById, staff, mayChangeBeds, onClose, onGone, onSaved }: {
  /** The one that was tapped first. */
  people: readonly Appointment[];
  /** The first one alone; the others keep their time. */
  only: boolean;
  onOnly: (only: boolean) => void;
  store: HandSceneStore;
  /** The calendar's day. */
  date: string;
  onDate: (date: string) => void;
  /** Without the bookings that move. */
  schedule: HandSchedule;
  serviceById: ReadonlyMap<string, Doc<"services">>;
  staff: readonly Doc<"staff">[];
  mayChangeBeds: boolean;
  onClose: () => void;
  /** Somebody else cancelled, started or moved it to another day meanwhile. */
  onGone: (message: string) => void;
  onSaved: (moved: HandMoved) => void;
}) {
  // As it is now, also while the calendar shows another day: what a colleague changes is seen here.
  const home = resortMidnight(resortTodayIso(picked[0].start));
  const live = useQuery(api.services.admin.listSchedule, useForReach({ from: home, to: home + DAY_MS, lists: false }))?.appointments;
  const [now] = useState(Date.now);
  const known = picked.flatMap((one) => live ? live.find(({ _id }) => _id === one._id) ?? [] : [one]).filter((one) => canMove(one, now));
  const tapped = known.find((one) => one._id === picked[0]._id), all = tapped ? known.filter((one) => one.start === tapped.start) : [];
  const gone = tapped === undefined, people = only || gone ? [tapped ?? picked[0]] : all, others = all.slice(1);

  const nameOf = useCallback((id: string) => staff.find((person) => person._id === id)?.name ?? "Somebody", [staff]);
  const names = people.map((one) => firstName(one.guestName) || "Guest"), [name] = names, service = serviceById.get(people[0].serviceId);
  const own = useSame({ start: people[0].start, staffIds: people.map((one) => one.staffId), pieces: people.map((one, person) => ({ person, staffId: one.staffId, start: one.start, end: one.end, until: one.blockedUntil })) });
  const [wish, setWish] = useState<StaffId>(), [tell, setTell] = useState(false), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const places = usePlaces({
    people: people.map((one) => ({ appointmentId: one._id })), turnarounds: people.map(turnaroundMinutes), wishes: people.map((_, i) => i || people.length > 1 ? undefined : wish),
    massage: new Set(people.map((one) => one.serviceId)).size === 1 ? service?.name : undefined,
    titles: useSame(people.map((one, i) => ({ title: names[i], what: serviceById.get(one.serviceId)?.name ?? "" }))),
    own, first: { start: own.start, staffId: own.staffIds[0], keep: "therapist" },
    date, onDate, schedule, store, saving, nameOf, onChoose: useCallback(() => setError(""), []),
  });
  const { place, plan, day, words, problem, nextDay, time, setTime, setNote, goTo } = places;
  const moved = place !== null && !(place.start === own.start && place.staffIds.join() === own.staffIds.join());

  // A colleague moved it while it was in the hand: said, and what was chosen here stays chosen.
  const was = words(own), [seen, setSeen] = useState({ was, count: people.length });
  if (!saving && seen.was !== was) {
    setSeen({ was, count: people.length });
    if (seen.count === people.length) setNote(`Somebody just moved this to ${was}.`);
  }
  useEffect(() => {
    if (gone && !saving) onGone(`${firstName(picked[0].guestName) || "This booking"} was just changed by somebody else. Open it again.`);
  }, [gone, saving, onGone, picked]);

  const heard = useHeard(moved ? { appointmentId: people[0]._id, start: place.start, staffId: place.staffIds[0] } : "skip");
  useUnsavedGuard(saving, { search: false });
  const move = useMutation(api.services.commands.moveTogether.moveTogether), attempt = useRef<{ what: string; key: string } | null>(null), busy = useRef(false);
  const when = place && (resortTodayIso(place.start) === resortTodayIso(own.start) ? resortTime24(place.start) : `${formatDate(resortTodayIso(place.start), { style: "short", weekday: true })}, ${resortTime24(place.start)}`);
  async function submit() {
    if (!place || !moved || busy.current) return;
    const args = { start: place.start, tellGuest: tell, people: people.map((one, i) => ({ appointmentId: one._id, expectedRevision: appointmentRevision(one), staffId: place.staffIds[i] })) };
    // One key for one move, also when it is sent again after a lost answer.
    const what = JSON.stringify(args), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const [saved] = await move({ key, ...args });
      onSaved({ key, start: saved?.start ?? place.start, from: own.start, message: `${and(names)} moved to ${when} with ${and(place.staffIds.map(nameOf))}` });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t move the booking. Try again."));
    }
  }

  const main: Main = saving ? { label: "Saving…", run: () => {}, off: true }
    : problem ? { label: "Can’t be moved", run: () => {}, off: true }
    : !plan ? { label: "Looking for places…", run: () => {}, off: true }
    : !place ? nextDay ? { label: `See ${formatDate(nextDay, { style: "short", weekday: true })}`, detail: "The next day with a place", run: () => goTo(nextDay) } : { label: "No place this day", run: () => {}, off: true }
    : !moved ? { label: "Tap an empty place", run: () => {}, off: true }
    : { label: `Move to ${when} with ${and(place.staffIds.map(nameOf))}`, run: () => void submit() };

  const [tray, setTray] = useState<"therapist" | "when" | null>(null), [chose, setChose] = useState(false);
  const opens = (which: "therapist" | "when") => ({ open: tray === which, disabled: saving, chose, onOpenChange: (open: boolean) => { setChose(false); setTray(open ? which : null); } });
  const done = () => { setChose(true); setTray(null); };
  const stay = only && others.length ? ` ${and(others.map((one) => firstName(one.guestName) || "The other guest"))} ${others.length > 1 ? "stay" : "stays"} at ${resortTime24(own.start)}.` : "";
  return (
    <Frame
      label="Move a booking" testid="move-hand" escapes main={main} busy={saving} closeLabel="Close without moving" onClose={onClose}
      who={<>
        <p className="text-base leading-tight font-semibold">{and(names)}</p>
        <p className="text-xs text-muted-foreground">{people.length > 1 ? `${people.length} people, together` : appointmentServiceLabel(service, people[0])}</p>
      </>}
      choices={<>
        {others.length ? (
          <Button variant="ghost" size="sm" aria-pressed={only} disabled={saving} className="h-9 border-0 px-2 font-normal aria-pressed:bg-muted aria-pressed:font-semibold pointer-coarse:h-11" onClick={() => { setWish(undefined); onOnly(!only); }}>Only {name}</Button>
        ) : null}
        {people.length > 1 ? null : (
          <Choice label="Therapist" value={wish ? nameOf(wish) : "Anyone"} quiet={!wish} {...opens("therapist")}>
            <Lines
              label="Therapist" value={wish ?? ""} lines={[{ value: "", label: "Anyone" }, ...therapistLines(staff, service, plan)]}
              onChoose={(id) => {
                const staffId = id ? id as StaffId : undefined;
                setWish(staffId);
                // The time goes along to them, or the closest one they have.
                if (staffId) places.setChosen((before) => ({ start: before?.start ?? own.start, staffId, keep: "therapist" }));
                done();
              }}
            />
          </Choice>
        )}
        <Choice label="When" value={TIMES[time].label} quiet={time === "any"} {...opens("when")}><WhenTray places={places} onTime={setTime} onDone={done} /></Choice>
        {moved ? <TellTick name={name} heard={heard} tell={tell} onTell={setTell} disabled={saving} /> : null}
      </>}
      line={<>
        <PlaceLine places={places} error={error} saving={saving} savingText="No connection. This is moved as soon as you are back online." mayChangeBeds={mayChangeBeds}>
          {moved ? `Was ${day === resortTodayIso(own.start) ? "" : `${formatDate(resortTodayIso(own.start), { style: "short", weekday: true })}, `}${was}.${stay}` : `Now ${was}.${stay} Tap an empty place to move ${people.length > 1 ? "them" : "it"}.`}
          {moved && toldAnyway(heard) ? ` ${heardLine(heard, "moved")}` : ""}
        </PlaceLine>
        {place && moved ? people.map((one, i) => <CommissionMove key={one._id} appointment={one} staffId={place.staffIds[i]} nameOf={nameOf} />) : null}
      </>}
    />
  );
}
