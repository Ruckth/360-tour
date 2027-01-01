import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { resortTodayIso } from "convex/shared/time";
import { visitReceived } from "convex/shared/serviceAddOns";
import { useEffect, useRef, useState } from "react";
import type { Heard } from "@/components/admin/guest-news";
import { REASONS } from "@/components/admin/CancelAppointmentDialog";
import type { Freed } from "@/components/admin/waiting/freed";
import type { visitGiveBack } from "@/components/admin/visit-refund";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { firstName } from "@/lib/admin/in-hand/calendar";
import { and, waitsFor } from "@/lib/admin/in-hand/hold";
import type { TimeWish } from "@/lib/admin/in-hand/places";
import { holdsMoney } from "@/lib/admin/in-hand/opened";
import { useConnected } from "@/shared/convex/use-connected";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { canTell, newsLine, TellTick } from "./Tell";
import { TrayLine } from "./TrayLine";

type Appointment = Doc<"appointments">;
/** `owed`: those whose money or session is still here. `freed`: their time, for whoever waits for a place. */
export type Cancelled = { key: string; message: string; ids: Id<"appointments">[]; owed: Id<"appointments">[]; freed: Freed[] };
/** A second tap on "Cancel this booking" is no reason, nor is one on a line that just moved. */
const SECOND_TAP_MS = 320;

/**
 * Why it is cancelled: one tap on a reason does it. When something was paid, the window that gives it back opens
 * instead, with the reason in it. The first of `people` was tapped.
 */
export function CancelTray({ people, waits, back, heard, onDialog, onCancelled }: {
  people: readonly Appointment[];
  /** They go on the waiting list instead, for that day and this time of day. */
  waits?: TimeWish;
  /** What can go back to the first; undefined until it is known. */
  back: ReturnType<typeof visitGiveBack> | undefined;
  /** Whether the first would hear of it. */
  heard: Heard | null;
  onDialog: (reason: string, tell: boolean) => void;
  onCancelled: (cancelled: Cancelled) => void;
}) {
  const cancel = useMutation(api.services.commands.cancelTogether.cancelTogether), connected = useConnected();
  const [all, setAll] = useState(false), [tell, setTell] = useState(true), [other, setOther] = useState<string | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [first] = people, name = firstName(first.guestName) || "this guest", chosen = all ? people : [first], names = chosen.map((one) => firstName(one.guestName) || "Guest");
  const paid = holdsMoney(first), viaDialog = !all && paid && back?.can === true;
  const ready = useRef(false), attempt = useRef<{ what: string; key: string } | null>(null);
  const money = visitReceived(first).net, looking = !all && paid && !back;
  const said = all ? chosen.some(holdsMoney) ? "What was paid stays here until you give it back." : "Nothing was paid."
    : first.coverage ? back?.can === false ? "It was paid with a session. The session stays used." : "It was paid with a session. Next: give it back."
    : money > 0 ? `${formatMoney(money, first.currency)} was paid. ${back?.can === false ? "It stays here until somebody who may gives it back." : "Next: give it back."}`
    : first.payPlan === "villa_bill" ? "It doesn’t go on the villa bill." : "Nothing was paid.";
  const list = waits && waitsFor(resortTodayIso(first.start), waits);
  const news = newsLine(heard, "dropped", tell), ticks = canTell(heard);
  // What is found out meanwhile only counts when it moves the lines.
  useEffect(() => {
    ready.current = false;
    const timer = setTimeout(() => { ready.current = true; }, SECOND_TAP_MS);
    return () => clearTimeout(timer);
  }, [said, news, ticks, all]);

  async function run(reason: string) {
    if (!ready.current || busy) return;
    if (viaDialog) {
      onDialog(reason, tell);
      return;
    }
    const args = { reason: reason.trim() || undefined, tellGuest: tell, ...(waits ? { waits: waits === "any" ? {} : { time: waits } } : {}), people: chosen.map((one) => ({ appointmentId: one._id, expectedRevision: appointmentRevision(one) })) };
    const what = JSON.stringify(args), key = attempt.current?.what === what ? attempt.current.key : crypto.randomUUID();
    attempt.current = { what, key };
    setBusy(true);
    setError("");
    try {
      await cancel({ key, ...args });
      const owed = chosen.filter(holdsMoney).map((one) => one._id);
      onCancelled({
        key, ids: chosen.map((one) => one._id), owed,
        // Whoever goes on the list now isn't the one to offer it to.
        freed: waits ? [] : chosen.map((one) => ({ staffId: one.staffId, from: one.start, to: one.blockedUntil })),
        message: `${and(names)} ${names.length > 1 ? "are" : "is"} cancelled${list ? ` and on the waiting list: ${list}` : ""}${owed.length ? ". What was paid is still here" : ""}`,
      });
    } catch (failure) {
      setBusy(false);
      setError(errorText(failure, "Couldn’t cancel the booking. Try again."));
    }
  }

  return (
    <div className="grid gap-0.5">
      <p className="px-2.5 pt-1.5 text-sm font-semibold">Cancel {and(names)}{waits ? ", and keep them on the waiting list" : ""}. Why?</p>
      {people.length > 1 ? (
        <ToggleGroup variant="segmented" tone="subtle" aria-label="Who is cancelled" value={all ? "all" : "one"} disabled={busy} onValueChange={(who) => setAll(who === "all")} className="mx-2.5 my-1">
          <ToggleGroupItem value="one">Only {name}</ToggleGroupItem>
          <ToggleGroupItem value="all">{people.length === 2 ? "Both" : `All ${people.length}`}</ToggleGroupItem>
        </ToggleGroup>
      ) : null}
      <p role="status" className="px-2.5 pb-1 text-sm text-muted-foreground">{list ? `The list: ${list}. ` : ""}{said}{news}</p>
      {error ? <p role="alert" className="px-2.5 pb-1 text-sm text-destructive">{error}</p> : null}
      {busy ? <p role="status" className="flex min-h-11 items-center gap-2 px-2.5 text-sm">{connected ? <><Spinner className="text-current" />Cancelling…</> : "No connection. This is cancelled as soon as you are back online."}</p>
        : other === null ? <>
          {REASONS.map((reason) => <TrayLine key={reason} disabled={looking} onClick={() => void run(reason)}>{reason}</TrayLine>)}
          <TrayLine disabled={looking} onClick={() => { if (!ready.current) return; if (viaDialog) onDialog("", tell); else setOther(""); }}>Another reason…</TrayLine>
        </> : (
          <form className="grid gap-1.5 px-2.5 py-1" onSubmit={(event) => { event.preventDefault(); void run(other); }}>
            <Input aria-label="Reason" placeholder="Reason, or leave it empty" maxLength={500} autoFocus value={other} onChange={(event) => setOther(event.target.value)} className="h-10 max-md:text-base" />
            <Button type="submit" variant="ghost" className="h-11 justify-start border-0 px-0 text-destructive">Cancel {all ? "these bookings" : "this booking"}</Button>
          </form>
        )}
      <TellTick name={name} heard={heard} tell={tell} onTell={setTell} disabled={busy} />
    </div>
  );
}
