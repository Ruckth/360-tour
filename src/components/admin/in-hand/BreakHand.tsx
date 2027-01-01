import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useMemo, useRef, useState } from "react";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { TIMES, type Wanted } from "@/lib/admin/in-hand/places";
import { formatDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { Choice, Lines } from "./Choice";
import { Frame, type Main } from "./Frame";
import { PlaceLine, WhenTray } from "./Places";
import type { HandSceneStore } from "./scene";
import { usePlaces, type HandSchedule } from "./use-places";

type StaffId = Id<"staff">;
const LENGTHS = [15, 30, 45, 60, 90];

/** A break for one therapist, that day only: held on the calendar like a massage, and put in an empty place. */
export function BreakHand({ from, store, date, onDate, schedule, staff, onClose, onSaved }: {
  /** Where the booking was that this break takes the place of. */
  from?: Wanted<StaffId>;
  store: HandSceneStore;
  /** The calendar's day. */
  date: string;
  onDate: (date: string) => void;
  schedule: HandSchedule;
  staff: readonly Doc<"staff">[];
  onClose: () => void;
  /** `batchId`: what Undo takes back; none when it was there already. */
  onSaved: (saved: { batchId: Id<"rosterBatches"> | null; start: number; message: string }) => void;
}) {
  const [minutes, setMinutes] = useState(30), [wish, setWish] = useState<StaffId>(), [saving, setSaving] = useState(false), [error, setError] = useState("");
  const nameOf = useCallback((id: string) => staff.find((person) => person._id === id)?.name ?? "Somebody", [staff]);
  const places = usePlaces({
    people: [{ breakMin: minutes }], turnarounds: [0], wishes: [wish], massage: "breaks", titles: useMemo(() => [{ title: "Break", what: `${minutes} min` }], [minutes]),
    stretches: true, first: from ? { ...from, keep: from.staffId ? "therapist" : "time" } : null,
    date, onDate, schedule, store, saving, nameOf, onChoose: useCallback(() => setError(""), []),
  });
  const { place, plan, problem, today, nextDay, time, setTime, goTo, setChosen } = places;

  useUnsavedGuard(saving, { search: false });
  const add = useMutation(api.services.roster.addBreak), busy = useRef(false);
  async function submit() {
    if (!place || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const { batchId } = await add({ staffId: place.staffIds[0], start: place.start, minutes }), day = resortTodayIso(place.start);
      onSaved({ batchId, start: place.start, message: `${nameOf(place.staffIds[0])} has a break${day === today ? "" : ` on ${formatDate(day, { style: "short", weekday: true })}`}, ${resortTime24(place.start)} to ${resortTime24(place.start + minutes * 60_000)}` });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t add the break. Try again."));
    }
  }

  const main: Main = saving ? { label: "Saving…", run: () => {}, off: true }
    : problem ? { label: "No break possible", run: () => {}, off: true }
    : !plan ? { label: "Looking for places…", run: () => {}, off: true }
    : !place ? nextDay ? { label: `See ${formatDate(nextDay, { style: "short", weekday: true })}`, detail: "The next day with a place", run: () => goTo(nextDay) } : { label: "No place this day", run: () => {}, off: true }
    : { label: `Add break ${resortTime24(place.start)}`, detail: `${resortTodayIso(place.start) === today ? "" : `${formatDate(resortTodayIso(place.start), { style: "short", weekday: true })} · `}${nameOf(place.staffIds[0])}`, run: () => void submit() };

  const [tray, setTray] = useState<"length" | "therapist" | "when" | null>(null), [chose, setChose] = useState(false);
  const opens = (which: "length" | "therapist" | "when") => ({ open: tray === which, disabled: saving, chose, onOpenChange: (open: boolean) => { setChose(false); setTray(open ? which : null); } });
  const done = () => { setChose(true); setTray(null); };
  // With a therapist chosen, only their places are known here.
  const room = (id: StaffId) => Boolean(plan?.open.get(id)?.length);
  return (
    <Frame
      label="Add a break" testid="break-hand" escapes main={main} busy={saving} closeLabel="Close without a break" onClose={onClose}
      who={<>
        <p className="text-base leading-tight font-semibold">Break</p>
        <p className="text-xs text-muted-foreground">This day only</p>
      </>}
      choices={<>
        <Choice label="Length" value={`${minutes} min`} {...opens("length")}>
          <Lines
            label="Length" value={String(minutes)} lines={LENGTHS.map((one) => ({ value: String(one), label: `${one} min` }))}
            onChoose={(one) => {
              setMinutes(Number(one));
              setChosen((before) => before && { ...before, keep: "time" });
              setError("");
              done();
            }}
          />
        </Choice>
        <Choice label="Therapist" value={wish ? nameOf(wish) : "Anyone"} quiet={!wish} {...opens("therapist")}>
          <Lines
            label="Therapist" value={wish ?? ""}
            lines={[{ value: "", label: "Anyone" }, ...staff.filter((person) => person.status === "active").map((person) => ({ value: person._id, label: person.name, icon: <StaffAvatar staff={person} className="size-7 text-xs" />, note: !plan || wish ? undefined : room(person._id) ? "free" : "no place", good: room(person._id) }))]}
            onChoose={(id) => {
              const staffId = id ? id as StaffId : undefined;
              setWish(staffId);
              if (staffId) setChosen((before) => ({ start: before?.start ?? place?.start ?? places.now, staffId, keep: "therapist" }));
              done();
            }}
          />
        </Choice>
        <Choice label="When" value={TIMES[time].label} quiet={time === "any"} {...opens("when")}><WhenTray places={places} onTime={setTime} onDone={done} /></Choice>
      </>}
      line={<PlaceLine places={places} error={error} saving={saving} savingText="No connection. The break is added as soon as you are back online." mayChangeBeds={false}>Tap an empty place for another time or therapist.</PlaceLine>}
    />
  );
}
