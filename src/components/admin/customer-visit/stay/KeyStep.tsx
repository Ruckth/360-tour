import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { stayStatusReason } from "convex/shared/stayStatus";
import { LATE_ARRIVAL_MS } from "convex/shared/time";
import { useId, useRef, useState, type ComponentType, type FormEvent } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { StepBodyProps } from "../types";
import { useFocusNextStep } from "./use-focus-next";
import { lockedWhile } from "../locked";

/** Check-in with the key: the booking's own record, the same one the booking page writes. */
const KeyStep: ComponentType<StepBodyProps> = (props) => {
  const stay = useQuery(api.visits.stay.details, { visit: props.visit.key });
  if (!stay) return <SkeletonRows label="Loading stay" rows={2} />;
  if (stay.status === "cancelled") return <p className="text-sm text-muted-foreground">This stay was cancelled.</p>;
  if (stay.status !== "booked") return <p className="text-sm text-muted-foreground">The key was handed over.</p>;
  return <HandOver {...props} stay={stay} />;
};

function HandOver({ visit, customerId, permissions, step, onDone, stay }: StepBodyProps & { stay: { checkIn: string; checkOut: string; bookingRevision: number } }) {
  // Asked by the server's own rule, on a clock that moves on by itself.
  const today = useResortBusinessDate(), lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const handKey = useMutation(api.visits.stay.handKey);
  const register = useQuery(api.visits.stay.registrationState, { visit: visit.key });
  const balance = useQuery(api.visits.stay.balance, permissions.includes("money") ? { visit: visit.key } : "skip");
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const operationKey = useRef<string | null>(null);
  const reasonId = useId();
  // This device's clock is behind the hotel's: the server asks, and the field appears.
  const [asked, setAsked] = useState(false);
  const late = asked || stayStatusReason(stay, "checked_in", { today, lateDay }) !== null;
  useUnsavedGuard(reason !== "");
  useFocusNextStep();

  async function hand(event: FormEvent) {
    event.preventDefault();
    if (working) return;
    setWorking(true);
    setError("");
    operationKey.current ??= crypto.randomUUID();
    try {
      await handKey({
        visit: visit.key, seen: { customerId, booking: visit.booking, revision: visit.revision }, expectedBookingRevision: stay.bookingRevision,
        operationKey: operationKey.current, ...(late ? { reason } : {}),
      });
      setReason("");
      onDone();
    } catch (failure) {
      const message = errorText(failure, "Couldn’t record the check-in. Try again.");
      if (message.startsWith("Enter a reason")) setAsked(true);
      setError(message);
      setWorking(false);
    }
  }

  return (
    <form {...lockedWhile(working)} className="grid min-w-0 gap-2" onSubmit={hand}>
      {register?.needed && !register.complete ? <p className="text-sm">{`${register.registered} of ${register.expected} guests registered.`}</p> : null}
      {balance?.collect != null ? <p className="text-sm">{`${formatMoney(balance.collect, balance.currency)} is not collected yet.`}</p> : null}
      {late ? (
        <div className="grid gap-1.5">
          <Label htmlFor={reasonId}>Why is the check-in early or late?</Label>
          <Input id={reasonId} className="max-md:min-h-11" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button className="min-h-11 justify-self-start" disabled={working}>
        {working ? <Spinner className="text-current" /> : null}
        {step.button}
      </Button>
    </form>
  );
}

export default KeyStep;
