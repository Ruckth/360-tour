import { satangToBaht } from "convex/shared/money";
import { visitCost } from "convex/shared/serviceAddOns";
import { parseMoneyInput } from "@/lib/money-input";


import { staffDateTime } from "@/shared/format/dates";
import { Disclosure } from "@/components/ui/disclosure";
import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { MANUAL_PAYMENT_METHODS, REFUND_METHODS } from "convex/shared/financeValidators";
import { Link } from "@/platform/localized-navigation";
import { receiptPath } from "@/components/checkout/checkout-source";
import { ChangeConfirmDialog } from "./ChangeConfirmDialog";
import { EffectiveTimeFields, MethodPicker, ReceivedAtField, useEffectiveTime } from "./BookingMoneyFields";
import { formatMoney } from "@/shared/format";
import { MONEY_METHOD_LABELS, staffLabel } from "./admin-bookings-shared";
import { useRouter } from "@/platform/navigation";
import { Skeleton } from "@/components/ui/skeleton";
import { InfoTip } from "@/components/ui/info-tip";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { usualRefundMethod } from "./BookingRefundSource";
import { REFUND_REASONS, spreadRefund } from "./refund-summary";
import { PaidBar } from "./PaidBar";
import { visitRefundSources } from "./visit-refund";
import { ReasonField } from "@/components/ui/reason-field";

type Appointment = Doc<"appointments">;
type Finance = FunctionReturnType<typeof api.services.admin.getAppointmentFinancials>;
type Dialog =
  | { kind: "pay"; amount?: number }
  | { kind: "deposit"; offer: NonNullable<Finance["payableDepositOffer"]> }
  | { kind: "finalize" }
  | { kind: "refund"; paymentId?: Id<"appointmentPayments">; orderId?: Id<"orders">; max: number; initialAmount?: number }
  | { kind: "linkStripeRefund"; refund: Doc<"appointmentRefunds"> }
  | { kind: "amend" | "cancel"; payment: Doc<"appointmentPayments"> };

function paymentLabel(payment: Doc<"appointmentPayments">) {
  const kind = payment.kind === "deposit" ? "Deposit" : payment.kind === "balance" ? "Final balance" : null;
  const origin = payment.origin === "online" ? "Online payment" : "Recorded at the desk";
  return payment.status === "cancelled"
    ? "Voided: entered by mistake"
    : kind ? `${kind} · ${origin}` : origin;
}

export function AppointmentFinancials({ appointment }: { appointment: Appointment }) {
  const data = useQuery(api.services.admin.getAppointmentFinancials, { appointmentId: appointment._id });
  const [dialog, setDialog] = useState<Dialog | null>(null);
  if (!data) return <p className="text-sm text-muted-foreground">Loading payment records…</p>;
  const money = (n: number) => formatMoney(n, appointment.currency);
  const records = data.orders.length + data.payments.length + data.refunds.length;
  if (records === 0 && appointment.paymentStatus !== "refunded" && !dialog) return null;
  return <Disclosure className="font-sans tabular-nums" aria-label="Appointment payments" label={`Payments and refunds (${records})`} contentClassName="grid gap-3 pb-2">
    <p className="text-sm">Paid {money(data.received.net)} · Refunded {money(data.received.refunded)}</p>
    {data.orders.map(order => <div key={order.orderId} className="grid gap-2 border-t border-border pt-3 text-sm">
      <Link className="underline underline-offset-2" href={receiptPath(order.orderId)}>Receipt {order.receiptNumber ?? "record"} · {money(order.charged)}</Link>
      <p className="text-muted-foreground">Correct the tender or payment date, or void a payment recorded in error, from this receipt.</p>
      {data.money.net > 0 && order.refundable > 0 ? <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "refund", orderId: order.orderId, max: Math.min(order.refundable, data.money.net) })}>Refund from receipt</Button> : null}
    </div>)}
    {data.addOns.map(addOn => <div key={addOn.lineId} className="grid gap-1 border-t border-border pt-3 text-sm">
      <p>{addOn.name} {money(addOn.charged)}{addOn.returned > 0 ? ` · ${money(addOn.returned)} given back` : ""}</p>
      {addOn.returned < addOn.charged ? <Link className="flex min-h-11 items-center underline underline-offset-2" href={receiptPath(addOn.orderId)}>Give it back on receipt {addOn.receiptNumber ?? "record"}</Link> : null}
    </div>)}
    {data.payments.map(payment => <div key={payment._id} className="grid gap-2 border-t border-border pt-3 text-sm">
      <p>{money(payment.amount)} · {MONEY_METHOD_LABELS[payment.method] ?? payment.method} · {paymentLabel(payment)}</p>
      <p className="text-muted-foreground">Received {staffDateTime(payment.effectiveAt)} · Recorded {staffDateTime(payment.recordedAt)} · {staffLabel(payment.recordedBy)}</p>
      {payment.cancelReason ? <p>{payment.cancelReason}</p> : null}
      {payment.status === "recorded" ? <div className="flex flex-wrap gap-2">
        {!data.orders.length && payment.origin !== "online" && (payment.method === "unrecorded" || MANUAL_PAYMENT_METHODS.some(method => method === payment.method)) ? <><Button size="sm" variant="outline" onClick={() => setDialog({ kind: "amend", payment })}>Correct…</Button><Button size="sm" variant="outline" disabled={data.money.refunded > 0} onClick={() => setDialog({ kind: "cancel", payment })}>Entered by mistake…</Button></> : null}
        {data.money.net > 0 && payment.amount > payment.refunded ? <Button size="sm" variant="outline" onClick={() => setDialog({ kind: "refund", paymentId: payment._id, max: Math.min(payment.amount - payment.refunded, data.money.net) })}>Refund from payment</Button> : null}
      </div> : null}
    </div>)}
    {data.refunds.map(refund => <div key={refund._id} className="grid gap-1 border-t border-border pt-3 text-sm">
      <p>
        Refund {money(refund.amount)} · {MONEY_METHOD_LABELS[refund.method] ?? refund.method}
        {refund.status === "pending" ? " · Pending Stripe confirmation" : refund.status === "confirmed" ? " · Confirmed" : ""}
      </p>
      <p>{refund.reason}</p>
      <p className="text-muted-foreground">Returned {staffDateTime(refund.effectiveAt)} · Recorded {staffDateTime(refund.recordedAt)} · {staffLabel(refund.recordedBy)}</p>
      {refund.method === "stripe" && !refund.providerEventId && !refund.providerRefundId ? (
        <Button size="sm" variant="outline" className="w-fit" onClick={() => setDialog({ kind: "linkStripeRefund", refund })}>Link Stripe refund…</Button>
      ) : null}
    </div>)}
    {appointment.paymentStatus === "refunded" && data.refunds.length === 0 ? <p className="text-sm text-muted-foreground">Legacy full refund. Its original amount, method and actor were not recorded separately.</p> : null}
    {dialog ? <AppointmentMoneyDialog appointment={appointment} revision={data.revision} data={data} dialog={dialog} onClose={() => setDialog(null)} /> : null}
  </Disclosure>;
}

/**
 * The money at the top of the appointment sheet: what is due, Take payment (checkout for a fixed
 * appointment, on its stay's order when it has one) or native ranged deposit/finalization/balance
 * controls and guest payment link for ranged appointments.
 */
/** What is still due on the appointment (0 while loading), and its financial record. */
function useAppointmentOwed(appointment: Appointment) {
  const data = useQuery(api.services.admin.getAppointmentFinancials, { appointmentId: appointment._id });
  const chargeable = appointment.paymentStatus === "unpaid" && appointment.status !== "cancelled" && appointment.status !== "no_show";
  return { data, owed: data && chargeable ? data.money.owed : 0 };
}

export function AppointmentMoneyBlock({ appointment, disabled }: { appointment: Appointment; disabled?: boolean }) {
  const { data, owed } = useAppointmentOwed(appointment);
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [copied, setCopied] = useState(false);
  const payableOffer = data?.payableDepositOffer;
  const savedOffer = appointment.rangeOffer;
  const offer = payableOffer ?? (appointment.rangeReview || appointment.amountPaid > 0 || appointment.coverage ? savedOffer : undefined);
  const final = appointment.rangeFinal;
  const depositDue = data?.money.depositDue ?? 0;
  const depositCheckoutActive = data?.depositCheckoutActive;
  const surplus = data?.money.surplus ?? 0;
  const closed = appointment.status === "cancelled" || appointment.status === "no_show" || appointment.paymentStatus === "refunded";
  const format = (amount: number) => formatMoney(amount, appointment.currency);

  const headline = savedOffer
    ? depositCheckoutActive
      ? { label: "Online deposit checkout in progress", amount: savedOffer.dueNow }
      : depositDue > 0
        ? { label: "Deposit due", amount: depositDue }
        : !final && data && data.money.net > 0
          ? { label: "Deposit paid · set final price", amount: data.money.net }
          : owed > 0
            ? { label: "Balance due", amount: owed }
            : surplus > 0
              ? { label: "Overpayment to refund", amount: surplus }
              : data && data.money.net > 0
                ? { label: "Paid", amount: data.money.net }
                : { label: "Nothing due", amount: 0 }
    : owed > 0
      ? { label: "Balance due", amount: owed }
      : data && data.received.net > 0
        ? { label: "Paid", amount: data.received.net }
        : { label: "Nothing due", amount: 0 };

  const refundablePayment = data?.payments?.find(p => p.status === "recorded" && p.amount > p.refunded);

  async function copyPayLink() {
    if (!appointment.accessToken) return;
    const url = `${window.location.origin}/booking/pay?appointmentId=${appointment._id}&token=${appointment.accessToken}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return <Card role="region" aria-labelledby={`appointment-money-${appointment._id}`} className="grid gap-4 p-4 shadow-none">
    <div data-sentence-budget="ignore">
      <h3 id={`appointment-money-${appointment._id}`} className="text-xs font-medium text-muted-foreground">{data ? headline.label : "Balance due"}</h3>
      {data ? <p className="money font-sans text-4xl font-semibold tracking-tight tabular-nums">{format(headline.amount)}</p> : <Skeleton className="mt-1 h-10 w-32" />}
    </div>
    {offer ? (
      <div className="grid gap-1.5 rounded-lg border border-border/70 bg-muted/40 p-3 text-xs text-muted-foreground">
        <p className="font-medium text-foreground tabular-nums">
          {payableOffer ? "Current range" : "Saved range"}: {format(offer.minimum)}–{format(offer.maximum)} · Deposit: {format(offer.dueNow)}
          {appointment.receiptNumber ? ` · Receipt ${appointment.receiptNumber}` : ""}
        </p>
        <p>Conditions: {offer.conditions}</p>
        <p>Cancellation terms: {offer.cancellationPolicy}</p>
        {final ? (
          <p className="text-foreground tabular-nums">
            Final price: {format(final.price)}
            {(final.discount ?? 0) > 0 ? ` − ${format(final.discount!)} discount = ${format(appointment.price)}` : ""}
            {" "}({final.condition})
          </p>
        ) : null}
      </div>
    ) : null}
    <div className="grid grid-cols-1 items-center gap-2 sm:flex sm:flex-wrap">
      {!savedOffer ? (
        <>
          {owed > 0 ? <Button disabled={disabled} onClick={() => router.push(`/admin/checkout?appointment=${appointment._id}`)}>Take payment</Button> : null}
          {data && appointment.paymentStatus === "unpaid" && appointment.status !== "cancelled" ? (
            <span className="inline-flex items-center justify-center gap-1"><Button variant="ghost" className="min-h-11 flex-none" disabled={disabled} onClick={() => setDialog({ kind: "pay" })}>Record external payment…</Button><InfoTip label="About external payments">Record money taken outside checkout, e.g. a bank transfer.</InfoTip></span>
          ) : null}
        </>
      ) : (
        <>
          {payableOffer && !closed ? (
            <Button disabled={disabled} onClick={() => setDialog({ kind: "deposit", offer: payableOffer })}>Record desk deposit…</Button>
          ) : null}
          {(payableOffer || depositCheckoutActive) && !closed ? (
            <Button variant="outline" disabled={disabled} onClick={() => void copyPayLink()}>{copied ? "Payment link copied" : "Copy guest payment link"}</Button>
          ) : null}
          {data && !closed && (data.money.net > 0 || appointment.coverage) && !final ? (
            <Button disabled={disabled} onClick={() => setDialog({ kind: "finalize" })}>Set final price…</Button>
          ) : null}
          {data && !closed && final && owed > 0 ? (
            <>
              <Button disabled={disabled} onClick={() => setDialog({ kind: "pay", amount: owed })}>Record balance ({format(owed)})…</Button>
              <Button variant="outline" disabled={disabled} onClick={() => void copyPayLink()}>{copied ? "Payment link copied" : "Copy balance link"}</Button>
              <Button variant="ghost" disabled={disabled} onClick={() => setDialog({ kind: "finalize" })}>Adjust final price…</Button>
            </>
          ) : null}
          {data && !closed && final && appointment.paymentStatus === "paid" ? (
            <Button variant="outline" disabled={disabled} onClick={() => setDialog({ kind: "finalize" })}>Apply discount…</Button>
          ) : null}
          {data && surplus > 0 && refundablePayment ? (
            <Button variant="destructive" disabled={disabled} onClick={() => setDialog({ kind: "refund", paymentId: refundablePayment._id, max: Math.min(refundablePayment.amount - refundablePayment.refunded, data.money.net), initialAmount: Math.min(surplus, refundablePayment.amount - refundablePayment.refunded, data.money.net) })}>
              Refund surplus ({format(surplus)})…
            </Button>
          ) : null}
        </>
      )}
    </div>
    {dialog && data ? <AppointmentMoneyDialog appointment={appointment} revision={data.revision} data={data} dialog={dialog} onClose={() => setDialog(null)} /> : null}
  </Card>;
}

/** The visit's payments as the bar draws them, with `back` taken from the payment or receipt being refunded. */
function refundParts(data: Finance, from: { paymentId?: Id<"appointmentPayments">; orderId?: Id<"orders"> }, back: number, to: string) {
  const { sources } = visitRefundSources(data);
  const chosen = sources.filter(({ reference }) => "orderId" in reference ? reference.orderId === from.orderId : reference.paymentId === from.paymentId);
  const spread = spreadRefund(chosen, back);
  return sources.map((source) => ({ key: source.key, label: source.paidBy, amount: source.left, back: spread.get(source.key) ?? 0, to }));
}

/** Captures the reviewed revision, attempt key and draft once, including ambiguous network retries. */
export function AppointmentMoneyDialog({ appointment, revision, data, dialog, onClose, quickReasons = false }: {
  appointment: Appointment; revision: number; data?: Finance; dialog: Dialog; onClose: () => void;
  /** The customer page: a refund offers the usual reasons. */
  quickReasons?: boolean;
}) {
  const [original] = useState({ appointment, revision });
  const [key] = useState(() => crypto.randomUUID());
  const retry = useRef<(() => Promise<unknown>) | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [attempt, setAttempt] = useState<Parameters<typeof refund>[0] | null>(null);
  const payableAmount = dialog.kind === "pay" ? (dialog.amount ?? visitCost(appointment)) : appointment.price;
  const offer = dialog.kind === "deposit" ? dialog.offer : original.appointment.rangeOffer;
  const [amount, setAmount] = useState(
    dialog.kind === "refund"
      ? String(satangToBaht(dialog.initialAmount ?? dialog.max))
      : dialog.kind === "finalize"
        ? String(satangToBaht(appointment.rangeFinal?.price ?? offer?.minimum ?? appointment.price))
        : String(satangToBaht(payableAmount)),
  );
  const [discountInput, setDiscountInput] = useState(
    dialog.kind === "finalize" && appointment.rangeFinal?.discount ? String(satangToBaht(appointment.rangeFinal.discount)) : "",
  );
  const [method, setMethod] = useState<string>(() => {
    if (dialog.kind === "amend") return dialog.payment.method;
    if (dialog.kind !== "refund") return "cash";
    // Money from the website goes back in Stripe, which asks for more: staff choose that themselves.
    const receipt = data?.orders.find((order) => order.orderId === dialog.orderId);
    return usualRefundMethod(receipt ? { method: receipt.method ?? "cash" } : data?.payments.find((payment) => payment._id === dialog.paymentId && payment.origin !== "online"));
  });
  const [pendingProvider, setPendingProvider] = useState(false);
  const [reason, setReason] = useState(dialog.kind === "finalize" ? (appointment.rangeFinal?.condition ?? "") : "");
  const [chargeId, setChargeId] = useState("");
  const [providerRefundId, setProviderRefundId] = useState("");
  const effective = useEffectiveTime(dialog.kind === "amend" ? dialog.payment.effectiveAt : undefined);
  const [opening] = useState({ amount, discountInput, method, reason, chargeId, providerRefundId });
  const dirty =
    amount !== opening.amount
    || discountInput !== opening.discountInput
    || method !== opening.method
    || reason !== opening.reason
    || chargeId !== opening.chargeId
    || providerRefundId !== opening.providerRefundId
    || effective.edited;

  const pay = useMutation(api.services.commands.markAppointmentPaid.markAppointmentPaid);
  const recordDeposit = useMutation(api.services.commands.recordAppointmentDeposit.recordAppointmentDeposit);
  const finalizeRange = useMutation(api.services.commands.finalizeAppointmentRange.finalizeAppointmentRange);
  const refund = useMutation(api.services.commands.refundAppointment.refundAppointment);
  const correct = useMutation(api.services.commands.correctAppointmentPaymentEntry.correctAppointmentPaymentEntry);
  const linkStripeRefund = useMutation(api.services.payments.stripe.linkRecordedStripeRefund);

  const isRefund = dialog.kind === "refund";
  const isCancel = dialog.kind === "cancel";
  const isDeposit = dialog.kind === "deposit";
  const isFinalize = dialog.kind === "finalize";
  const isLinkStripe = dialog.kind === "linkStripeRefund";
  const format = (n: number) => formatMoney(n, appointment.currency);

  const parsedAmount = parseMoneyInput(amount);
  const parsedDiscount = discountInput.trim() ? parseMoneyInput(discountInput) : 0;
  const finalizeNetPaid = data?.money.net ?? Math.max(0, (appointment.amountPaid ?? 0) - (appointment.amountRefunded ?? 0));
  const finalizeTotal = Number.isSafeInteger(parsedAmount) && Number.isSafeInteger(parsedDiscount) ? Math.max(0, parsedAmount - parsedDiscount) : 0;
  const finalizeBalance = Math.max(0, finalizeTotal - finalizeNetPaid);
  const finalizeSurplus = Math.max(0, finalizeNetPaid - finalizeTotal);

  const validAmount = isRefund
    ? Number.isSafeInteger(parsedAmount) && parsedAmount > 0 && parsedAmount <= dialog.max
    : isFinalize && offer
      ? Number.isSafeInteger(parsedAmount)
        && parsedAmount >= offer.minimum
        && parsedAmount <= offer.maximum
        && Number.isSafeInteger(parsedDiscount)
        && parsedDiscount >= 0
        && parsedDiscount <= parsedAmount
      : true;

  const title = isRefund
    ? "Record refund"
    : isDeposit
      ? "Record disclosed deposit"
      : isFinalize
        ? (appointment.rangeFinal ? "Update final price" : "Set final price")
        : isLinkStripe
          ? "Link Stripe refund"
          : dialog.kind === "pay"
            ? (offer ? "Record final balance payment" : "Record a payment taken elsewhere")
            : isCancel
              ? "Entered by mistake"
              : "Correct payment";

  const confirmLabel = attempt
    ? "Retry same refund"
    : isRefund
      ? `Record refund ${format(parsedAmount || 0)}`
      : isDeposit && offer
        ? `Record deposit ${format(offer.dueNow)}`
        : isFinalize
          ? (finalizeBalance === 0 ? "Finalize & issue receipt" : `Save final price (${format(finalizeBalance)} due)`)
          : isLinkStripe
            ? "Link Stripe refund"
            : dialog.kind === "pay"
              ? `Record ${format(payableAmount)}`
              : isCancel
                ? "Void entry"
                : "Save correction";

  async function save() {
    if (retry.current) { await retry.current(); return; }
    const common = { appointmentId: original.appointment._id, expectedRevision: original.revision };
    if (dialog.kind === "refund") {
      // Freeze the submitted refund after an ambiguous error. Editing starts a fresh dialog/attempt.
      const input = attempt ?? {
        ...common,
        idempotencyKey: key,
        amount: parseMoneyInput(amount),
        currency: appointment.currency,
        method: method as typeof REFUND_METHODS[number],
        reason: reason.trim(),
        effectiveAt: effective.at!,
        ...(method === "stripe" && pendingProvider ? { pendingProvider: true } : {}),
        ...(dialog.paymentId ? { paymentId: dialog.paymentId } : {}),
        ...(dialog.orderId ? { orderId: dialog.orderId } : {}),
      };
      setAttempt(input);
      retry.current = () => refund(input);
    } else if (dialog.kind === "deposit" && offer) {
      const input = {
        ...common,
        offerVersion: offer.version,
        locale: "en",
        idempotencyKey: key,
        method: method as typeof MANUAL_PAYMENT_METHODS[number],
        effectiveAt: effective.at!,
      };
      retry.current = () => recordDeposit(input);
    } else if (dialog.kind === "finalize" && offer) {
      const input = {
        ...common,
        offerVersion: offer.version,
        price: parseMoneyInput(amount),
        condition: reason.trim(),
        ...(parsedDiscount > 0 ? { discount: parsedDiscount } : {}),
      };
      retry.current = () => finalizeRange(input);
    } else if (dialog.kind === "linkStripeRefund") {
      const input = {
        ...common,
        refundId: dialog.refund._id,
        chargeId: chargeId.trim(),
        providerRefundId: providerRefundId.trim(),
      };
      retry.current = () => linkStripeRefund(input);
    } else if (dialog.kind === "pay") {
      const input = { ...common, idempotencyKey: key, method: method as typeof MANUAL_PAYMENT_METHODS[number], effectiveAt: effective.at! };
      retry.current = () => pay(input);
    } else if (dialog.kind === "amend" || dialog.kind === "cancel") {
      const input = { ...common, idempotencyKey: key, paymentId: dialog.payment._id, action: isCancel ? "cancel" as const : "amend" as const, reason: reason.trim(), ...(dialog.kind === "amend" ? { ...(method !== "unrecorded" ? { method: method as typeof MANUAL_PAYMENT_METHODS[number] } : {}), effectiveAt: effective.at! } : {}) };
      retry.current = () => correct(input);
    } else {
      return;
    }
    setSubmitted(true);
    await retry.current!();
  }

  const description = isRefund
    ? "Record money already given back to the guest."
    : isDeposit && offer
      ? `Confirm you disclosed the ${format(offer.minimum)}–${format(offer.maximum)} range, pricing conditions, and cancellation terms before taking the ${format(offer.dueNow)} deposit.`
      : isFinalize && offer
        ? `Enter the unit price within ${format(offer.minimum)}–${format(offer.maximum)} and state which disclosed condition applies.`
        : isLinkStripe
          ? "Supply the actual Stripe charge (ch_…) and refund (re_…) identifiers so webhook reconciliation matches this entry."
          : isCancel
            ? "Void this entry; no money was received."
            : dialog.kind === "pay"
              ? `Record ${format(payableAmount)} the guest already paid.`
              : "The amount stays as recorded.";

  const confirmDisabled = isLinkStripe
    ? !/^ch_[A-Za-z0-9]+$/.test(chargeId.trim()) || !/^re_[A-Za-z0-9]+$/.test(providerRefundId.trim())
    : isFinalize
      ? !validAmount || !reason.trim()
      : isDeposit
        ? !offer || !effective.at
        : !validAmount || (!isCancel && !effective.at) || (dialog.kind !== "pay" && !reason.trim());

  return <ChangeConfirmDialog
    dirty={dirty}
    title={title}
    description={description}
    rows={isRefund ? [] : isFinalize
      ? [
        { label: "Final total", before: format(appointment.price), after: format(finalizeTotal), keep: true },
        { label: "Deposit credit", before: format(finalizeNetPaid), after: format(finalizeNetPaid), keep: true },
        { label: finalizeSurplus > 0 ? "Refundable surplus" : "Balance due", before: "—", after: format(finalizeSurplus > 0 ? finalizeSurplus : finalizeBalance) },
      ]
      : isDeposit && offer
        ? [{ label: "Deposit", before: "Unpaid", after: format(offer.dueNow) }]
        : isLinkStripe
          ? [{ label: "Refund", before: format(dialog.refund.amount), after: `${chargeId.trim() || "ch_…"} / ${providerRefundId.trim() || "re_…"}` }]
          : [{ label: "Amount", before: format(payableAmount), after: isCancel ? "No money received" : format(payableAmount), keep: true }]}
    confirmLabel={confirmLabel}
    keepLabel={isCancel ? "Keep payment" : null}
    destructive={isCancel}
    confirmDisabled={confirmDisabled}
    onConfirm={save}
    onClose={onClose}
  >
    {isRefund && data ? <PaidBar parts={refundParts(data, dialog, validAmount ? parsedAmount : 0, MONEY_METHOD_LABELS[method] ?? method)} currency={appointment.currency} /> : null}
    <fieldset disabled={submitted} className="grid gap-4">
      {isRefund && offer ? (
        <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Saved cancellation terms</p>
          <p className="mt-1 whitespace-pre-wrap">{offer.cancellationPolicy}</p>
        </div>
      ) : null}
      {isDeposit && offer ? (
        <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Disclosed terms</p>
          <p className="mt-1">{offer.conditions}</p>
          <p className="mt-1">{offer.cancellationPolicy}</p>
        </div>
      ) : null}
      {isFinalize && offer ? (
        <>
          <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Original disclosed conditions</p>
            <p className="mt-1 whitespace-pre-wrap">{offer.conditions}</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="af-final-price">Final unit price ({format(offer.minimum)}–{format(offer.maximum)})</Label>
              <Input
                id="af-final-price"
                type="number"
                inputMode="decimal"
                min={satangToBaht(offer.minimum)}
                max={satangToBaht(offer.maximum)}
                step="0.01"
                value={amount}
                onChange={e => setAmount(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="af-final-discount">Discount (optional)</Label>
              <Input
                id="af-final-discount"
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                value={discountInput}
                onChange={e => setDiscountInput(e.target.value)}
              />
            </div>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="af-reason">Which disclosed condition applies? (required)</Label>
            <Textarea id="af-reason" maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} />
          </div>
        </>
      ) : null}
      {isLinkStripe ? (
        <>
          <div className="grid gap-2">
            <Label htmlFor="af-charge-id">Stripe charge ID (ch_…)</Label>
            <Input id="af-charge-id" value={chargeId} onChange={e => setChargeId(e.target.value)} placeholder="ch_..." />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="af-provider-refund-id">Stripe refund ID (re_…)</Label>
            <Input id="af-provider-refund-id" value={providerRefundId} onChange={e => setProviderRefundId(e.target.value)} placeholder="re_..." />
          </div>
        </>
      ) : null}
      {isRefund ? <div className="grid gap-2"><Label htmlFor="af-amount">Refund amount (up to {format(dialog.max)})</Label><Input id="af-amount" type="number" inputMode="decimal" min="0.01" max={satangToBaht(dialog.max)} step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></div> : null}
      {!isCancel && !isFinalize && !isLinkStripe ? <>
        <MethodPicker
          label={isRefund ? "Refund method" : "Payment method"}
          methods={isRefund ? REFUND_METHODS : dialog.kind === "amend" && dialog.payment.method === "unrecorded" ? ["unrecorded", ...MANUAL_PAYMENT_METHODS] : MANUAL_PAYMENT_METHODS}
          value={method}
          onChange={setMethod}
        />
        {isRefund && method === "stripe" ? (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-foreground" checked={pendingProvider} onChange={e => setPendingProvider(e.target.checked)} />
            Mark as pending Stripe confirmation
          </label>
        ) : null}
        {dialog.kind === "pay" || isDeposit ? <ReceivedAtField id="af" label="Payment date" value={effective} /> : <EffectiveTimeFields id="af" label={isRefund ? "Refund date" : "Payment date"} value={effective} />}
      </> : null}
      {!isFinalize && !isDeposit && !isLinkStripe && dialog.kind !== "pay" ? quickReasons && isRefund ? <ReasonField id="af-reason" chipsLabel="Quick reasons" label="Reason (required)" chips={REFUND_REASONS} maxLength={500} value={reason} onChange={setReason} /> : <div className="grid gap-2"><Label htmlFor="af-reason">Reason (required)</Label><Textarea id="af-reason" maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></div> : null}
    </fieldset>
    {submitted ? <p className="text-sm text-muted-foreground">Retry sends the same details. Reopen this dialog to enter a different correction.</p> : null}
  </ChangeConfirmDialog>;
}
