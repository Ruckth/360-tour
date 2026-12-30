import { parseMoneyInput } from '@/lib/money-input';

import { useRef, useState } from "react";
import type { Doc } from "convex/_generated/dataModel";
import { appointmentRevision } from "convex/shared/appointmentWindow";
import { feeCap } from "convex/shared/appointmentMoney";
import { visitCost } from "convex/shared/serviceAddOns";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { newAttemptKey } from "@/components/checkout/pay-desk";
import type { CheckoutActions, OrderId } from "@/components/checkout/types";
import { useCheckoutActions } from "@/components/checkout/checkout-actions";
import { orderPath, receiptPath } from "@/components/checkout/checkout-source";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Link } from "@/platform/localized-navigation";
import { errorText } from "@/shared/format/errors";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/shared/format";

type Appointment = Pick<Doc<"appointments">, "_id" | "status" | "paymentStatus" | "price" | "currency" | "revision" | "start" | "confirmationCode" | "addOns" | "addOnsPaid" | "addOnsBilled"> & { amountPaid?: number; amountRefunded?: number };
/** Mount in AppointmentSheet with its actual appointment document. Never uses the ordinary attachment path. */
export function AppointmentFeeAction({ appointment, onPendingChange }: { appointment: Appointment; onPendingChange?: (pending: boolean) => void }) {
  return <InlineErrorBoundary resetKey={appointment._id} message="Couldn't load appointment fees. Try again."><AppointmentFeeControls key={appointment._id} appointment={appointment} onPendingChange={onPendingChange} /></InlineErrorBoundary>;
}
/** Same controls run against the fixture provider in local behavioral tests. */
export function AppointmentFeeControls({ appointment, onPendingChange }: { appointment: Appointment; onPendingChange?: (pending: boolean) => void }) {
  const fees = useQuery(api.pos.orders.appointmentFees, { appointmentId: appointment._id });
  const actions = useCheckoutActions();
  const [reviewed, setReviewed] = useState(appointment);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<OrderId | null>(null);
  const sending = useRef(false);
  const [attempt, setAttempt] = useState<Parameters<CheckoutActions["addAppointmentFee"]>[0] | null>(null);
  const kind = reviewed.status === "no_show" ? "no_show" : "late_cancellation";
  const voidFee = fees?.find(f => f.order.state === "void");
  const voidView = useQuery(api.pos.orders.getOrder, useForReach(voidFee ? { orderId: voidFee.order._id } : "skip"));
  const active = fees?.find(f => f.order.state === "unpaid" || f.order.state === "paid") ?? (voidFee && voidView && !voidView.paymentRecord.voidUnreceived ? voidFee : undefined);
  const checking = fees === undefined || Boolean(voidFee && voidView === undefined);
  const { deposit, most } = feeCap(reviewed);
  const changed = appointmentRevision(appointment) !== appointmentRevision(reviewed) || appointment.status !== reviewed.status || visitCost(appointment) !== visitCost(reviewed) || appointment.paymentStatus !== reviewed.paymentStatus || appointment.currency !== reviewed.currency || feeCap(appointment).deposit !== deposit;
  const eligible = (reviewed.status === "no_show" || reviewed.status === "cancelled") && reviewed.paymentStatus === "unpaid" && reviewed.currency === "THB";
  const value = parseMoneyInput(amount);
  const valid = amount.trim() !== "" && Number.isFinite(value) && value > 0 && Number.isSafeInteger(value) && (most === null || value <= most) && reason.trim().length > 0;
  async function add() {
    if (sending.current || (!attempt && (!valid || changed || !eligible || active))) return;
    // Preserve the reviewed revision and attempt key after a lost response.
    const args = attempt ?? { appointmentId: reviewed._id, kind, amount: value, reason: reason.trim(), expectedRevision: appointmentRevision(reviewed), idempotencyKey: newAttemptKey() };
    setAttempt(args); sending.current = true; setPending(true); onPendingChange?.(true); setError("");
    try { const out = await actions.addAppointmentFee(args); setResult(out.orderId); }
    catch (err) { setError(errorText(err, "Couldn't add the fee. Review existing fee orders before retrying.")); }
    finally { sending.current = false; setPending(false); onPendingChange?.(false); }
  }
  return <section aria-label="Appointment fee" className="grid gap-3">
    <h3 className="font-semibold">No-show or cancellation fee</h3>
    <p className="text-sm text-muted-foreground">Creates a clearly labelled fee in checkout. The appointment’s status, service price and payment stay unchanged.</p>
    {fees === undefined ? <p role="status">Loading fee orders…</p> : null}
    {fees?.map(f => <div key={f.lineId} className="grid gap-1 border-t border-border pt-2 text-sm"><p>{f.kind === "no_show" ? "No-show fee" : "Late cancellation fee"} · {formatMoney(f.amount, f.currency)} · {f.order.state}</p><p>{f.reason}</p><Link aria-disabled={pending} onClick={(e) => { if (pending) e.preventDefault(); }} className="underline underline-offset-2" href={f.order.state === "paid" || f.order.state === "void" ? receiptPath(f.order._id) : orderPath(f.order._id)}>{f.order.title}</Link></div>)}
    {result ? <Link className="underline underline-offset-2" href={orderPath(result)}>Open fee order in checkout</Link> : null}
    {active ? <p className="text-sm">A fee is already {active.order.state !== "unpaid" ? "charged" : "on an unpaid order"}. Open {active.order.title} above to continue; another fee cannot be collected.</p> : null}
    {error && active ? <p role="status" className="text-sm">The response may have been lost. An existing fee is shown above; open its order to continue.</p> : null}
    {!eligible ? <p className="text-sm text-muted-foreground">Fees require an unpaid no-show or cancelled appointment priced in THB. Review payment records for prepaid appointments.</p> : null}
    {eligible && deposit > 0 ? <p className="text-sm font-medium tabular-nums">Deposit held {formatMoney(deposit)}{most === 0 ? ". It covers the whole price, so there is no fee to add." : ""}</p> : null}
    {eligible && most !== 0 && !result && (!active || (attempt && pending)) ? <>
      <Label htmlFor={`fee-amount-${appointment._id}`}>Fee amount (THB){most ? ` · at most ${formatMoney(most)}` : ""}</Label>
      <Input id={`fee-amount-${appointment._id}`} inputMode="decimal" value={amount} disabled={pending || Boolean(attempt)} onChange={e => setAmount(e.target.value)} />
      <Label htmlFor={`fee-reason-${appointment._id}`}>Reason for fee</Label><Textarea id={`fee-reason-${appointment._id}`} maxLength={500} value={reason} disabled={pending || Boolean(attempt)} onChange={e => setReason(e.target.value)} />
      {changed ? <p role="alert">Appointment changed. Review current details before adding a fee.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error} If the response was lost, use the existing order above. No second fee will be created.</p> : null}
      <Button disabled={pending || checking || (!attempt && (!valid || changed))} onClick={() => void add()}>{pending ? "Adding fee…" : attempt ? "Retry fee" : "Add fee to checkout"}</Button>
      {(changed || error) && !pending ? <Button variant="outline" onClick={() => { setAttempt(null); setReviewed(appointment); setError(""); }}>Review current appointment</Button> : null}
    </> : null}
  </section>;
}
