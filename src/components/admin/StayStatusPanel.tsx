import { useMutation } from "convex/react";
import { useState, type ReactNode } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { stayStatusReason } from "convex/shared/stayStatus";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { displayDate } from "./admin-bookings-shared";
import { DisabledReason } from "./DisabledReason";
import { ReasonField } from "@/components/ui/reason-field";
import { useStayCheckout } from "./stay-spa";

type Status = "checked_in" | "checked_out";
export type StayAtDesk = {
  _id: Id<"bookings">; guestName: string; status: string; stayStatus?: Status; revision: number; checkIn: string; checkOut: string;
  currency: string; owed: number; spaDue: number; checkoutLive: boolean;
};

const CHECKOUT_LIVE = "Wait for the guest's Stripe checkout to finish or expire.";
const DEBT_REASONS = ["Pays by bank transfer", "Their company pays", "Agreed to pay later"];
const TIMING_REASONS: Record<Status, string[]> = {
  checked_in: ["Arrived early", "Arrived late", "Recorded late"],
  checked_out: ["Leaves early", "Leaves late", "Recorded late"],
};

/**
 * Record check-in and check-out for one stay, on the stay and on its receipt. A press that needs a reason
 * (stayStatusReason, the server's own rule) asks for it then; a check-out with money due says how much first.
 */
export function StayStatusButtons({ stay, only, size = "sm", variant = "outline", beforeTakePayment, onDone }: {
  stay: StayAtDesk;
  /** Just this one, where the other makes no sense (the receipt). */
  only?: Status;
  size?: "sm" | "default";
  variant?: "outline" | "default";
  beforeTakePayment?: () => Promise<boolean>;
  onDone: (notice: string) => void;
}) {
  const today = useResortBusinessDate();
  const record = useMutation(api.bookings.commands.updateBooking.recordStayStatus);
  const openCheckout = useStayCheckout();
  const [asking, setAsking] = useState<Status | null>(null);
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<Status | "pay" | null>(null);
  const [error, setError] = useState("");
  const due = stay.owed + stay.spaDue;

  async function run(what: Status | "pay", work: () => Promise<void>) {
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
    onDone(next === "checked_in" ? "Check-in recorded." : "Check-out recorded.");
  });
  const press = (next: Status) => {
    setError("");
    if (stayStatusReason(stay, next, today, due)) {
      setReason("");
      setAsking(next);
    } else void save(next);
  };
  const button = (next: Status, label: string) => (
    <Button size={size} variant={variant} disabled={pending !== null} onClick={() => press(next)}>
      {pending === next && !asking ? <Spinner className="text-current" /> : null}
      {label}
    </Button>
  );
  const why = asking && stayStatusReason(stay, asking, today, due);
  const problem = error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;

  return (
    <>
      {stay.stayStatus !== "checked_in" && only !== "checked_out" ? button("checked_in", stay.stayStatus === "checked_out" ? "Correct to checked in" : "Record check-in") : null}
      {stay.stayStatus !== "checked_out" && only !== "checked_in" ? button("checked_out", "Record check-out") : null}
      {asking ? null : problem}
      {asking ? (
        <Dialog open onOpenChange={(open) => { if (!open && pending === null) { setAsking(null); setError(""); } }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-serif text-2xl font-semibold">
                {why === "balance" ? `${formatMoney(due, stay.currency)} still due` : asking === "checked_in" ? "Record check-in" : "Record check-out"}
              </DialogTitle>
              <DialogDescription>
                {why === "balance" ? <>
                  {stay.guestName} has not paid everything{stay.spaDue > 0 ? <>: stay {formatMoney(stay.owed, stay.currency)}, spa {formatMoney(stay.spaDue, stay.currency)}</> : null}.
                </> : asking === "checked_in" ? `Booked to arrive ${displayDate(stay.checkIn)}. Say why it is recorded now.`
                  : `Booked to leave ${displayDate(stay.checkOut)}. Say why it is recorded now.`}
              </DialogDescription>
            </DialogHeader>
            {why === "balance" ? (
              <DisabledReason reason={stay.checkoutLive && CHECKOUT_LIVE}>
                <Button className="w-full" disabled={pending !== null || stay.checkoutLive} onClick={() => void run("pay", async () => {
                  if (beforeTakePayment && !(await beforeTakePayment())) return;
                  const problems = await openCheckout(stay._id);
                  if (problems.length) setError(problems.join(" "));
                })}>
                  {pending === "pay" ? <Spinner className="text-current" /> : null}
                  Take payment
                </Button>
              </DisabledReason>
            ) : null}
            <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (reason.trim() && pending === null) void save(asking); }}>
              <ReasonField label={why === "balance" ? "Or check out anyway. Why?" : "Reason"} chips={why === "balance" ? DEBT_REASONS : TIMING_REASONS[asking]} value={reason} onChange={setReason} maxLength={500} disabled={pending !== null} />
              {problem}
              <DialogFooter>
                <Button type="submit" variant={why === "balance" ? "outline" : "default"} disabled={!reason.trim() || pending !== null}>
                  {pending === asking ? <Spinner className="text-current" /> : null}
                  {why === "balance" ? "Check out anyway" : asking === "checked_in" ? "Record check-in" : "Record check-out"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

/** Where the guest is, with the buttons to record it. */
export function StayStatusPanel({ stay, beforeTakePayment, children }: { stay: StayAtDesk; beforeTakePayment: () => Promise<boolean>; children?: ReactNode }) {
  const [notice, setNotice] = useState("");
  return (
    <section className="grid gap-2 rounded-lg border border-border p-3" aria-label="Guest stay status">
      <p className="text-sm font-medium">{stay.stayStatus === "checked_in" ? "Checked in" : stay.stayStatus === "checked_out" ? "Checked out" : "Scheduled · attendance unrecorded"}</p>
      {children}
      {stay.status === "confirmed" ? <div className="flex flex-wrap items-center gap-2"><StayStatusButtons stay={stay} beforeTakePayment={beforeTakePayment} onDone={setNotice} /></div> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
    </section>
  );
}
