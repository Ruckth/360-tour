import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";

/** What a deposit left behind on a stay nobody confirmed yet. `revision`: the booking right after it. */
export type Deposited = { amount: number; left: number; revision: number };

/** A deposit doesn't confirm a stay by itself, so confirming is offered right after it. */
export function ConfirmAfterDeposit({ booking, deposited, onClose }: {
  booking: { _id: Id<"bookings">; currency: string; emailed: boolean };
  deposited: Deposited;
  onClose: (done: string) => void;
}) {
  const updateBooking = useMutation(api.bookings.commands.updateBooking.updateBooking);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const paid = formatMoney(deposited.amount, booking.currency), left = formatMoney(deposited.left, booking.currency);

  async function confirm() {
    if (saving.current) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      await updateBooking({ bookingId: booking._id, action: "confirm", expectedRevision: deposited.revision });
      onClose(`${paid} recorded, ${left} left. Booking confirmed.`);
    } catch (err) {
      setError(errorText(err, "Could not confirm the booking. The payment is recorded."));
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  const later = () => { if (!saving.current) onClose(`${paid} recorded, ${left} left. The booking is still pending.`); };
  return (
    <Dialog open onOpenChange={(open) => !open && later()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pe-8">{paid} recorded</DialogTitle>
          <DialogDescription>{left} is left to pay. The booking is still pending; its dates are kept.{booking.emailed ? " Confirming emails the guest." : ""}</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" className="min-h-11" disabled={pending} onClick={later}>Not now</Button>
          <Button type="button" className="min-h-11" disabled={pending} onClick={() => void confirm()}>{pending ? <Spinner className="text-current" /> : null}Confirm booking</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
