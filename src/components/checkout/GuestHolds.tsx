import { useState } from "react";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useCheckoutActions } from "./checkout-actions";
import type { Run } from "./useOrderWrites";

export type Holds = NonNullable<NonNullable<FunctionReturnType<typeof api.pos.vouchers.onOrder>>["holds"]>;

const PART = "inline-flex min-h-11 min-w-0 items-center rounded-md text-left font-medium text-foreground underline decoration-border underline-offset-4 [overflow-wrap:anywhere] hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring disabled:no-underline disabled:opacity-60";

/**
 * One quiet line under the guest: what they already hold that could pay here. A tap on a package offers today's
 * booking for it, a tap on the voucher asks for its code. Nothing is applied by itself.
 */
export default function GuestHolds({ holds, run, disabled, onVoucher }: {
  holds: Holds; run: Run; disabled?: boolean;
  /** Absent: this bill can't take a voucher now, so its amount is only said. */
  onVoucher?: () => void;
}) {
  const actions = useCheckoutActions();
  const [open, setOpen] = useState<number | null>(null);
  const [error, setError] = useState("");
  const chosen = open === null ? undefined : holds.packages[open];
  const { count, amount } = holds.vouchers;
  const voucher = count ? count === 1 ? `${formatMoney(amount)} voucher` : `${formatMoney(amount)} in ${count} vouchers` : null;

  async function use(appointmentId: Id<"appointments">) {
    setError("");
    let reason = "Couldn't add the booking. Try again.";
    const ok = await run(async (orderId, payerArgs) => {
      try {
        return await actions.attach({ orderId, ...payerArgs, appointmentId });
      } catch (failure) {
        reason = errorText(failure, reason);
        throw failure;
      }
    }, () => setOpen(null), (message) => { reason = message; });
    if (!ok) setError(reason);
  }

  return (
    <div data-testid="guest-holds" className="border-b border-border/70 px-4 text-sm sm:px-5">
      <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
        <span>Has</span>
        {holds.packages.map((held, index) => (
          <button key={index} type="button" className={PART} disabled={disabled} aria-expanded={open === index} onClick={() => { setError(""); setOpen(open === index ? null : index); }}>
            {held.name} ({held.left} left)
          </button>
        ))}
        {voucher === null ? null : onVoucher
          ? <button type="button" className={PART} disabled={disabled} onClick={() => { setOpen(null); onVoucher(); }}>{voucher}</button>
          : <span className="flex min-h-11 items-center font-medium text-foreground">{voucher}</span>}
      </p>
      {chosen ? (
        <div className="flex flex-wrap items-center gap-x-2 pb-2">
          {chosen.visits.length ? chosen.visits.map((visit) => (
            <Button key={visit.appointmentId} type="button" variant="ghost" className="min-h-11 bg-muted" disabled={disabled} onClick={() => void use(visit.appointmentId)}>
              Use for today’s {visit.time} booking
            </Button>
          )) : <p className="text-muted-foreground">No other booking of theirs today can use it.</p>}
        </div>
      ) : null}
      {error ? <p role="alert" className="pb-2 text-destructive">{error}</p> : null}
    </div>
  );
}
