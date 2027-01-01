import { ToastLine, useToast } from "@/components/ui/toast";
import { useMutation } from "convex/react";
import { useState, type ReactNode } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { stayStatusReason } from "convex/shared/stayStatus";
import { LATE_ARRIVAL_MS, resortDateLabel, resortTodayIso } from "convex/shared/time";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { useNow } from "@/lib/staff-bookings";
import { formatMoney } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { BookedOnBill } from "./BookedOnBill";
import { cn } from "@/lib/utils";
import { checkoutDue, displayDate, dueParts } from "./admin-bookings-shared";
import { DisabledReason } from "./DisabledReason";
import { ReasonField } from "@/components/ui/reason-field";
import { useStaffAccess } from "./staff-access";
import { useStayCheckout } from "./stay-spa";

type Status = "checked_in" | "checked_out" | "not_checked_in";
export type StayAtDesk = {
  _id: Id<"bookings">; guestName: string; status: string; stayStatus?: "checked_in" | "checked_out"; revision: number; checkIn: string; checkOut: string;
  currency: string; villaDue: number; spaDue: number; extrasDue?: number; extrasApart?: number; spaApart: number; spaBooked: number; checkoutLive: boolean;
  /** False when the stay has more visits or open bills than its balance was counted from. */
  dueComplete?: boolean;
  /** Unpaid visits up to today still booked. */
  unmarked: { _id: Id<"appointments">; serviceName: string; start: number; revision: number }[];
  /** Visits still booked that Take payment's bill asks for: today's (`counted` in spaDue) and later ones staff put on it. */
  stillBooked: { serviceName: string; start: number; due: number; counted: boolean }[];
};

const CHECKOUT_LIVE = "Wait for the guest's Stripe checkout to finish or expire.";
const DEBT_REASONS = ["Pays by bank transfer", "Their company pays", "Agreed to pay later"];
const VISIT_REASONS = ["The spa records it later"];
const UNCOUNTED_REASONS = ["Orders checked, nothing owed"];
const TIMING_REASONS: Record<Status, string[]> = {
  checked_in: ["Arrived early", "Arrived late", "Recorded late"],
  checked_out: ["Leaves early", "Leaves late", "Recorded late"],
  not_checked_in: ["Tapped on the wrong stay", "Has not arrived yet"],
};
const ACTIONS: Record<Status, { title: string; save: string; done: string }> = {
  checked_in: { title: "Record check-in", save: "Record check-in", done: "Check-in recorded." },
  checked_out: { title: "Record check-out", save: "Record check-out", done: "Check-out recorded." },
  not_checked_in: { title: "Not checked in after all", save: "Take the check-in back", done: "Not checked in." },
};

/**
 * Record check-in and check-out for one stay, on the stay and on its receipt. A press that needs a reason
 * (stayStatusReason, the server's own rule) asks for it then; a check-out with money due says how much first. A
 * visit still booked has no amount yet: check-out asks whether it was done, with both answers in place. One tapped
 * by mistake is taken back with a reason, so the stay can be cancelled or be a no-show again.
 */
export function StayStatusButtons({ stay, only, size = "sm", variant = "ghost", main, className, ask, beforeTakePayment, onDone }: {
  stay: StayAtDesk;
  /** Just this one, where the other makes no sense (the receipt). */
  only?: "checked_in" | "checked_out";
  size?: "sm" | "default";
  variant?: "ghost" | "outline" | "default";
  /** The step of the day, drawn as the one filled button. */
  main?: Status;
  className?: string;
  /** Open `only`'s question at once: its button was already pressed, before the stay was read. For a press that always asks. */
  ask?: boolean;
  beforeTakePayment?: () => Promise<boolean>;
  /** `undo`: takes a check-in or check-out back, for a few seconds. */
  onDone: (notice: string, undo?: () => Promise<unknown>) => void;
}) {
  const today = useResortBusinessDate();
  const lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const record = useMutation(api.bookings.commands.updateBooking.recordStayStatus);
  const takeBack = useMutation(api.bookings.commands.updateBooking.undoStayStatus);
  const takeStepBack = useMutation(api.services.commands.undoAppointmentStep.undoAppointmentStep);
  // Inside the question, where a toast would hide behind it.
  const marked = useToast();
  const mark = useMutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus);
  const openCheckout = useStayCheckout();
  // Spa visits are marked by whoever runs the spa calendar.
  const { operations } = useStaffAccess().capabilities;
  const now = useNow();
  const [asking, setAsking] = useState<Status | null>(ask && only ? only : null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<Status | "pay" | Id<"appointments"> | null>(null);
  const [error, setError] = useState("");
  // Not the visits still booked: those are asked about, and one later than now isn't charged at all.
  const spa = stay.spaDue - stay.spaBooked, extras = stay.extrasDue ?? 0, due = stay.villaDue + spa + extras;
  // The bill asks for those too, so the button says all of it and names them.
  const bill = checkoutDue(stay), toPay = bill - stay.stillBooked.reduce((sum, visit) => sum + visit.due, 0);
  const parts = dueParts({ stay: stay.villaDue, spa, extras }, stay.currency);
  const unmarked = stay.unmarked.filter((visit) => visit.start <= now);
  const reasonFor = (next: Status) => next === "not_checked_in" ? "timing" : stayStatusReason(stay, next, { today, lateDay }, due, unmarked.length > 0, stay.dueComplete === false);

  async function run(what: NonNullable<typeof pending>, work: () => Promise<void>) {
    setPending(what);
    setError("");
    try {
      await work();
    } catch (err) {
      setError(errorText(err, what === "pay" ? "Couldn't open checkout for this stay." : "Could not update the booking."));
    } finally {
      setPending(null);
    }
  }
  const save = (next: Status) => run(next, async () => {
    await record({ bookingId: stay._id, expectedRevision: stay.revision, status: next, ...(reason.trim() ? { reason: reason.trim() } : {}) });
    setAsking(null);
    setReason("");
    onDone(ACTIONS[next].done, next === "not_checked_in" ? undefined : () => takeBack({ bookingId: stay._id, expectedRevision: stay.revision + 1 }));
  });
  const press = (next: Status) => {
    setError("");
    if (reasonFor(next)) {
      setReason("");
      setAsking(next);
    } else void save(next);
  };
  const button = (next: Status, label: string) => (
    <Button size={size} variant={next === main ? "default" : variant} className={className} disabled={pending !== null} onClick={() => press(next)}>
      {pending === next && !asking ? <Spinner className="text-current" /> : null}
      {label}
    </Button>
  );
  const why = asking && reasonFor(asking);
  const anyway = why === "balance" || why === "visit" || why === "uncounted";
  const problem = error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;

  return (
    <>
      {stay.stayStatus !== "checked_in" && only !== "checked_out" ? button("checked_in", stay.stayStatus === "checked_out" ? "Correct to checked in" : "Record check-in") : null}
      {stay.stayStatus !== "checked_out" && only !== "checked_in" ? button("checked_out", "Record check-out") : null}
      {stay.stayStatus && !only ? button("not_checked_in", "Not checked in after all") : null}
      {asking ? null : problem}
      {asking ? (
        <Dialog open onOpenChange={(open) => { if (!open && pending === null) { setAsking(null); setError(""); } }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-serif text-2xl font-semibold">
                {why === "balance" ? `${formatMoney(due, stay.currency)} still due` : ACTIONS[asking].title}
              </DialogTitle>
              <DialogDescription>
                {why === "balance" ? <>
                  {stay.guestName} has not paid everything{parts ? `: ${parts}` : null}.
                  {stay.spaApart > 0 ? <> {formatMoney(stay.spaApart, stay.currency)} of it is paid on the appointment.</> : null}
                  {stay.extrasApart ? <> {formatMoney(stay.extrasApart, stay.currency)} of it is on a separate bill, under Extras.</> : null}
                  {stay.dueComplete === false ? " There may be more: not every visit or open bill could be counted." : null}
                </> : why === "visit" ? `${unmarked.length === 1 ? "A spa visit is" : "Spa visits are"} still marked booked. Left like that, ${unmarked.length === 1 ? "it drops" : "they drop"} off the unpaid lists after the day.` : why === "uncounted" ? "This stay may still owe money: it has too many visits or open bills to count them all. Look at its orders first." : why === null ? "Nothing is left to ask." : asking === "not_checked_in" ? `For a ${stay.stayStatus === "checked_out" ? "check-out" : "check-in"} tapped by mistake. The stay goes back to booked, so it can be cancelled or be a no-show. The history keeps both.` : asking === "checked_in" ? `Booked to arrive ${displayDate(stay.checkIn)}. Say why it is recorded now.`
                  : `Booked to leave ${displayDate(stay.checkOut)}. Say why it is recorded now.`}
              </DialogDescription>
            </DialogHeader>
            {asking === "checked_out" && unmarked.length && operations ? (
              <ul className="divide-y divide-border border-y border-border" aria-label="Spa visits to mark">
                {unmarked.map((visit) => (
                  <li key={visit._id} className="grid gap-1 py-3">
                    <p className="text-sm font-medium wrap-anywhere">{visit.serviceName} {resortDateLabel(resortTodayIso(visit.start), { year: false })}: done or no-show?</p>
                    <div className="grid grid-cols-2 gap-2">
                      {([["completed", "Done"], ["no_show", "No-show"]] as const).map(([status, label]) => (
                        <Button key={status} variant="ghost" disabled={pending !== null} onClick={() => void run(visit._id, async () => {
                          const result = await mark({ appointmentId: visit._id, status, expectedRevision: visit.revision });
                          if (status === "no_show" && result?.undo) {
                            marked.show(`${visit.serviceName} marked no-show.`, { label: "Undo", run: () => takeStepBack({ appointmentId: visit._id, expectedRevision: visit.revision + 1 }) });
                          }
                        })}>{label}</Button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <ToastLine {...marked} />
            {why === "balance" && toPay > 0 ? (<div className="grid gap-1.5">
              <DisabledReason reason={stay.checkoutLive && CHECKOUT_LIVE}>
                <Button className="w-full" disabled={pending !== null || stay.checkoutLive} onClick={() => void run("pay", async () => {
                  if (beforeTakePayment && !(await beforeTakePayment())) return;
                  const problems = await openCheckout(stay._id);
                  if (problems.length) setError(problems.join(" "));
                })}>
                  {pending === "pay" ? <Spinner className="text-current" /> : null}
                  Take payment{stay.stillBooked.length ? ` ${formatMoney(bill, stay.currency)}` : null}
                </Button>
              </DisabledReason>
              <BookedOnBill visits={stay.stillBooked} currency={stay.currency} />
            </div>) : null}
            <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if ((reason.trim() || !why) && pending === null) void save(asking); }}>
              {why ? <ReasonField label={anyway ? "Or check out anyway. Why?" : "Reason"} chips={why === "balance" ? DEBT_REASONS : why === "visit" ? VISIT_REASONS : why === "uncounted" ? UNCOUNTED_REASONS : TIMING_REASONS[asking]} value={reason} onChange={setReason} maxLength={500} disabled={pending !== null} /> : null}
              {problem}
              <DialogFooter>
                <Button type="submit" variant={anyway ? "ghost" : "default"} disabled={(why !== null && !reason.trim()) || pending !== null}>
                  {pending === asking ? <Spinner className="text-current" /> : null}
                  {anyway ? "Check out anyway" : ACTIONS[asking].save}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** Where the guest is, with the buttons to record it. `onNoShow`: offered for a guest who should have arrived and did not. */
export function StayStatusPanel({ stay, beforeTakePayment, onNoShow, children }: { stay: StayAtDesk; beforeTakePayment: () => Promise<boolean>; onNoShow?: () => void; children?: ReactNode }) {
  const [notice, setNotice] = useState("");
  const toast = useToast();
  const today = useResortBusinessDate();
  // With nothing to take, checking the guest in or out is what the day asks for. Otherwise Take payment is.
  const main = stay.status !== "confirmed" || checkoutDue(stay) > 0 ? undefined : !stay.stayStatus && stay.checkIn <= today && today < stay.checkOut ? "checked_in" as const : stay.stayStatus === "checked_in" && stay.checkOut <= today ? "checked_out" as const : undefined;
  return (
    <section className="grid gap-1" aria-label="Guest stay status">
      <p className="text-sm font-medium">{stay.stayStatus === "checked_in" ? "Checked in" : stay.stayStatus === "checked_out" ? "Checked out" : "Scheduled · attendance unrecorded"}</p>
      {children}
      {stay.status === "confirmed" ? <div className={cn("flex flex-wrap items-center gap-x-1", !main && "-ms-3")}><StayStatusButtons stay={stay} main={main} className="max-md:min-h-11" beforeTakePayment={beforeTakePayment} onDone={(done, undo) => {
        setNotice(undo ? "" : done);
        if (undo) toast.show(done, { label: "Undo", run: undo });
        else toast.dismiss();
      }} />{onNoShow ? <Button size="sm" variant="ghost" className="max-md:min-h-11" disabled={stay.checkoutLive} onClick={onNoShow}>Cancel as no-show</Button> : null}</div> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
      <ToastLine {...toast} />
    </section>
  );
}
