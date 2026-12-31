import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { useCallback, useMemo, useRef, useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { NewBookingPrefill } from "@/components/admin/NewBookingDialog";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { firstName, guestName } from "@/lib/admin/in-hand/calendar";
import { asNew } from "@/lib/admin/in-hand/hold";
import { forStayForm, guestsOf, newStay, stayArgs, typedStay, type HandStay, type StayExtra, type StaySnapshot } from "@/lib/admin/in-hand/stay";
import { datesWords, type HandVilla, type Standing, type StayPlace } from "@/lib/admin/in-hand/villas";
import { errorText } from "@/shared/format/errors";
import { useNobodyYet } from "./GuestTray";
import type { StaySceneStore, StayStart } from "./stay-scene";
import { StayBar } from "./StayBar";
import { useStays } from "./use-stays";

/** Said on the calendar once it is saved, with what Undo gives back. */
export type StaySaved = { key: string; id: Id<"bookings">; from: string; message: string; back: StaySnapshot };
/** What the bar needs of the calendar. */
export type StayGiven = { villas: readonly HandVilla[]; shown: { from: string; to: string }; standing: readonly Standing[] };

const NO_EXTRAS: StayExtra[] = [];

/** A new stay in the hand: it keeps what was chosen, asks where it fits (use-stays.ts), and saves it. */
export function StayHand({ start, store, given: { villas, shown, standing }, holdMinutes, onDay, onClose, onForm, onBlock, onSaved }: {
  start: Extract<StayStart, { kind: "new" }>;
  store: StaySceneStore;
  given: StayGiven;
  /** How long nights are kept for somebody who still has to pay, from Settings. */
  holdMinutes: number | undefined;
  onDay: (day: string) => void;
  /** Closed without saving. `left`: what was in the hand, when closing lost something. */
  onClose: (left: StaySnapshot | null) => void;
  /** The form with every field, over the bar. */
  onForm: (held: NewBookingPrefill) => void;
  /** These nights kept closed instead. */
  onBlock: (left: StaySnapshot | null, place: StayPlace | null) => void;
  onSaved: (saved: StaySaved) => void;
}) {
  const { approve, checkout } = useStaffAccess().capabilities;
  const [chosen, setStay] = useState<HandStay>(() => start.back?.stay ?? newStay(start.stay));
  // A name nobody has yet needs no second question. The list stays open, so somebody can still be found.
  const nobody = useNobodyYet(chosen.guest ? "" : chosen.search, resortTodayIso()), stay = useMemo(() => nobody ? { ...chosen, guest: asNew(chosen.search.trim()) } : chosen, [chosen, nobody]);
  const [saving, setSaving] = useState(false), [error, setError] = useState("");
  // Extras go on a bill, as in Checkout.
  const extras = useQuery(api.bookings.stayAddOns.listStayAddOns, checkout ? {} : "skip")?.items ?? NO_EXTRAS;
  const name = guestName(stay.guest).trim(), first = start.back?.at ?? start.at;
  const stays = useStays({
    villas, nights: stay.nights, guests: guestsOf(stay), wish: stay.villaId, arrival: stay.arrival, title: firstName(name),
    first: first ? { ...first, keep: first.villaId ? "villa" : "days" } : null,
    shown, onDay, standing, store, saving, onChoose: useCallback(() => setError(""), []),
  });
  const { place, waiting, setChosen, nameOf } = stays;

  const change = useCallback((next: Partial<HandStay>) => {
    setStay((before) => ({ ...before, ...next }));
    // A chosen day stays chosen; the villa may change under it.
    if ("nights" in next || "adults" in next || "children" in next) setChosen((before) => before && { ...before, keep: "days" });
    if ("villaId" in next) setChosen((before) => before && { from: before.from, villaId: next.villaId ?? before.villaId, keep: next.villaId ? "villa" : "days" });
    if ("arrival" in next) setChosen((before) => next.arrival ? { from: next.arrival, villaId: before?.villaId, keep: "days" } : before);
    setError("");
  }, [setChosen]);

  const typed = stay !== start.back?.stay && typedStay(stay);
  useUnsavedGuard(typed || saving, { search: false });

  const save = useMutation(api.bookings.commands.createBooking.createBooking);
  const attempt = useRef<{ what: string; key: string } | null>(null), busy = useRef(false);
  async function submit() {
    const villa = villas.find((one) => one._id === place?.villaId);
    if (!place || !villa || waiting || busy.current) return;
    const args = stayArgs(stay, place, villa, extras), what = JSON.stringify(args);
    // One key for one stay, also when it is sent again after a lost answer: it is never booked twice.
    const key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      const id = await save({ ...args, idempotencyKey: key, undo: true });
      const where = `${nameOf(place.villaId)}, ${datesWords(place)}`;
      onSaved({ key, id, from: place.from, message: stay.held ? `${where} is held for ${name}${holdMinutes ? ` until ${resortTime24(Date.now() + holdMinutes * 60_000)}` : ""}` : `${name} is booked in ${where}`, back: { stay, at: { from: place.from, villaId: place.villaId } } });
    } catch (failure) {
      busy.current = false;
      setSaving(false);
      setError(errorText(failure, "Couldn’t save the booking. Try again."));
    }
  }

  const left = (): StaySnapshot | null => typedStay(stay) ? { stay, at: stays.chosen && { from: stays.chosen.from, villaId: stays.chosen.villaId } } : null;
  return (
    <StayBar
      stay={stay} stays={stays} villas={villas} extras={extras} mayPrice={approve} holdMinutes={holdMinutes} error={error} saving={saving}
      asksGuest={!start.back && !start.stay?.guest} onStay={change}
      onForm={() => onForm(forStayForm(stay, place, extras))} onBlock={() => onBlock(left(), place)} onSave={() => void submit()} onClose={() => onClose(left())}
    />
  );
}
