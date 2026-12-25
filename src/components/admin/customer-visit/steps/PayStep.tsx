import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { useState } from "react";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button, ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useResortBusinessDate } from "@/shared/format/dates";
import { useTakePayment } from "../money/pieces/use-take-payment";
import { customerVisitPath } from "../page/visit-links";
import type { StepBodyProps } from "../types";
import StepActions from "./StepActions";

/** The visit's Checkout step: the app's real Checkout with this visit's bill ready. */
export default function PayStep({ step, visit, customerId }: StepBodyProps) {
  if (!customerId) return <p className="text-sm text-muted-foreground">Link a customer to this visit first.</p>;
  const money = <ButtonLink href={customerVisitPath(customerId, { tab: "money", visit: visit.key })} variant="outline" className="min-h-11">Open Money</ButtonLink>;
  return (
    <InlineErrorBoundary resetKey={visit.key} message="" renderFallback={() => (
      <div className="grid justify-items-start gap-2 text-sm"><p role="alert">This bill couldn&apos;t be read here.</p>{money}</div>
    )}>
      <Pay step={step} visit={visit} customerId={customerId} money={money} />
    </InlineErrorBoundary>
  );
}

function Pay({ step, visit, customerId, money }: Pick<StepBodyProps, "step" | "visit"> & { customerId: Id<"customers">; money: React.ReactNode }) {
  // The Money tab's own read and own way to Checkout, so whose bill it is is decided in one place.
  const unpaid = useQuery(api.pos.customerMoney.unpaid, { customerId, today: useResortBusinessDate() });
  const [failed, setFailed] = useState("");
  const { take, busy } = useTakePayment(customerId, setFailed);
  const target = visit.appointmentId ? { appointmentId: visit.appointmentId } : { bookingId: visit.bookingId! };
  const item = unpaid?.items.find((row) => visit.appointmentId ? row.appointmentId === visit.appointmentId : row.bookingId === visit.bookingId);
  // What the Money tab gives no "Take payment" for: another customer's bill, a price still to set, and so on.
  const blocked = item && (item.note || item.elsewhere) ? item.note ?? "This is on another bill." : "";
  const why = blocked || failed;
  return (
    <>
      {why ? <div className="grid justify-items-start gap-2 text-sm"><p role="alert">{why}</p>{money}</div> : null}
      {blocked ? null : (
        <StepActions>
          <Button type="button" disabled={busy || unpaid === undefined} onClick={() => { setFailed(""); void take(target, visit.key); }}>
            {busy ? <Spinner className="text-current" /> : null}{step.button}
          </Button>
        </StepActions>
      )}
    </>
  );
}
