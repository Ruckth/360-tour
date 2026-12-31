import { paidOnText } from "./site-guests/paid-on";
import { satangToBaht } from 'convex/shared/money';

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { stayDepositDue } from "convex/shared/stayRange";
import { formatReceiptNumber } from "convex/shared/orderMath";
import Link from "@/platform/link";
import { useRef, useState, type ReactNode } from "react";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { InfoTip } from "@/components/ui/info-tip";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { receiptPath } from "@/components/checkout/checkout-source";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { staffDateTime } from "@/shared/format/dates";
import { useStaffAccess } from "./staff-access";
import { useStayCheckout } from "./stay-spa";
import { BookedOnBill } from "./BookedOnBill";
import { cn } from "@/lib/utils";
import { BookingPromotionLine } from "./BookingPromotion";
import { couponProblemMessage } from "./marketing/marketing-format";
import type { CouponNotUsed } from "convex/shared/stayRange";
import { bookingPromotion, discountLines } from "@/lib/booking/coupon";
import { DisabledReason } from "./DisabledReason";
import { EffectiveTimeFields, MethodPicker, NotifyGuestField, ReceivedAtField, useEffectiveTime } from "./BookingMoneyFields";
import { BookingHistory } from "./BookingHistory";
import { bookingRefundSources, BookingRefundSourcePicker, paidByThaiQr, PICK_REFUND_METHOD, refundMethodsFor, stayRefundSources, THAI_QR_REFUND_NOTE } from "./BookingRefundSource";
import { formatMoney } from "@/shared/format";
import { REFUND_REASONS } from "./refund-summary";
import { PaidBar } from "./PaidBar";
import { ReasonField } from "@/components/ui/reason-field";
import { ConfirmAfterDeposit, type Deposited } from "./deposit/ConfirmAfterDeposit";
import { readDeposit } from "./deposit/deposit-amount";
import { PaymentAmount } from "./deposit/PaymentAmount";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import {
  DESK_PAYMENT_METHODS,
  MONEY_METHOD_LABELS,
  PAYMENT_ORIGIN_LABELS,
  bookedAhead,
  checkoutDue,
  dueParts,
  newAttemptKey,
  parseAmount,
  staffLabel,
  stayBalance,
  type DeskPaymentMethod,
  type RefundMethod,
} from "./admin-bookings-shared";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type Financials = NonNullable<FunctionReturnType<typeof api.bookings.admin.bookingFinancials>>;
const CHECKOUT_LIVE = "Wait for the guest's Stripe checkout to finish or expire.";
type Payment = Financials["payments"][number];

type Dialog =
  | { kind: "linkStripe"; refund: Financials["refunds"][number] }
  | { kind: "pay" }
  | { kind: "refund"; target?: string }
  | { kind: "amend"; payment: Payment }
  | { kind: "cancelEntry"; payment: Payment };

/**
 * The stay's money in the booking sheet: what was received (each payment with how and when),
 * what was refunded, and the corrections staff can make. Recording never moves money: refunds are
 * given back by staff, online payments stay the provider's record, and checkout payments are
 * corrected from their receipt.
 */
/**
 * The stay's money in the booking sheet: the money block on top, the sheet's own content
 * (`children`) under it, and one closed History holding payments and refunds, past orders
 * (`orders`), the price and every change. Recording never moves money: refunds are given back by
 * staff, online payments stay the provider's record, and checkout payments are corrected from
 * their receipt.
 */
export function BookingFinancials({
  booking,
  initialAction,
  justBooked,
  beforeTakePayment,
  orders,
  villaName,
  children,
}: {
  booking: BookingDetail;
  initialAction?: "pay";
  /** Opened by Create booking: whether the guest paid already is asked in those words. */
  justBooked?: boolean;
  beforeTakePayment?: () => Promise<boolean>;
  orders?: ReactNode;
  villaName?: (id: string) => string;
  children?: ReactNode;
}) {
  const data = useQuery(api.bookings.admin.bookingFinancials, { bookingId: booking._id });
  const history = (records?: ReactNode) => (
    <Card className="p-4 shadow-none"><BookingHistory bookingId={booking._id} currency={booking.currency} villaName={villaName ?? (() => "Villa")}>
      {records}
      {orders}
    </BookingHistory></Card>
  );
  if (data === undefined) return <><Skeleton className="h-20 w-full" aria-label="Loading payments" />{children}{history()}</>;
  if (data === null) return <>{children}{history()}</>;
  return <LoadedBookingFinancials booking={booking} data={data} initialAction={initialAction} justBooked={justBooked} history={history} beforeTakePayment={beforeTakePayment}>{children}</LoadedBookingFinancials>;
}

function LoadedBookingFinancials({
  booking,
  data,
  initialAction,
  justBooked = false,
  beforeTakePayment,
  history,
  children,
}: {
  booking: BookingDetail;
  data: Financials;
  initialAction?: "pay";
  justBooked?: boolean;
  beforeTakePayment?: () => Promise<boolean>;
  history: (records: ReactNode) => ReactNode;
  children?: ReactNode;
}) {
  const { money } = data;
  // Giving money back, correcting and voiding it: the approver's switch.
  const { approve } = useStaffAccess().capabilities;
  const promotion = bookingPromotion(booking);
  const cancelled = booking.status === "cancelled";
  const pendingRange = booking.rangeOffer && !booking.rangeFinal;
  const depositDue = pendingRange && booking.reviewableRange ? stayDepositDue(booking.reviewableRange, money.net, booking.providerRefundWaived) : 0;
  const canPay = !cancelled && (money.owed > 0 || depositDue > 0) && booking.paymentStatus !== "failed";
  // Wait for canonical financial data before taking the initial shortcut. A blocked
  // shortcut stays on the details; subsequent query updates never reopen the form.
  const [dialog, setDialog] = useState<Dialog | null>(() =>
    initialAction === "pay" && canPay && !booking.checkoutLive ? { kind: "pay" } : null,
  );
  const [notice, setNotice] = useState("");
  const close = (done?: string) => {
    setDialog(null);
    if (done) setNotice(done);
  };
  // Comes with the booking itself, so the balance never shows the stay alone first.
  const due = stayBalance(booking), parts = due > 0 ? dueParts({ stay: booking.villaDue, spa: booking.spaDue, extras: booking.extrasDue }, money.currency) : null;
  const openCheckout = useStayCheckout();
  const [opening, setOpening] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const siteText = paidOnText(booking);
  const headline = cancelled
    ? { label: money.net > 0 ? booking.rangeCancelRefundTarget ? "Refund still due" : "Kept" : "Settled", amount: money.net }
    : pendingRange
      ? { label: money.net > 0 ? "Deposit received · final price pending" : "Deposit due", amount: money.net || depositDue }
    : due > 0
      ? { label: "Balance due", amount: due }
      : money.credit > 0
        ? { label: "Credit", amount: money.credit }
        // Another site's guest: the villa was paid there, so no amount of ours stands beside it.
        : siteText && money.net <= 0 ? { label: siteText, amount: null } : { label: "Paid in full", amount: money.net };
  /** Extras or a spa visit of theirs are owed here like anybody's. */
  const siteNote = siteText && headline.amount !== null && !cancelled ? `The villa is p${siteText.slice(1)}` : null;
  const recordCount = data.payments.length + data.refunds.length;

  async function takePayment() {
    if (opening) return;
    setOpening(true);
    setProblems([]);
    try {
      // The booking sheet asks about its note and drops it on Discard, so opening checkout asks only
      // about work typed meanwhile.
      if (beforeTakePayment && !(await beforeTakePayment())) return;
      setProblems(await openCheckout(booking._id));
    } catch (err) {
      setProblems([errorText(err, "Couldn't open checkout for this stay.")]);
    } finally {
      setOpening(false);
    }
  }

  const records = (
    <>
      {recordCount ? (
        <div className="grid gap-3 font-sans tabular-nums">
          <h4 className="admin-eyebrow">Payments and refunds</h4>
          {data.payments.length ? (
            <ul className="grid gap-2">
              {data.payments.map((payment) => (
                <PaymentRow key={payment._id} payment={payment} refundable={money.refundable > 0} mayChange={approve} onAction={setDialog} />
              ))}
            </ul>
          ) : null}
          {data.refunds.length ? (
            <ul className="grid gap-1 text-sm" aria-label="Refunds">
              {data.refunds.map((refund) => (
                <li key={refund._id} className="grid gap-0.5">
                  <p>
                    Refunded {formatMoney(refund.amount, refund.currency)} · {MONEY_METHOD_LABELS[refund.method] ?? refund.method}
                    <span className="text-muted-foreground"> · {staffDateTime(refund.effectiveAt)}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {refund.reason}
                    {refund.order ? ` · from ${refund.order.title}` : ""} · recorded by {staffLabel(refund.recordedBy)}
                  </p>
                  {refund.providerRefundId ? <p className="break-all text-xs text-muted-foreground">Stripe refund {refund.providerRefundId}</p> : null}
                  {approve && refund.method === "stripe" && !refund.providerRefundId && !refund.providerEventId ? (
                    <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setDialog({ kind: "linkStripe", refund })}>Link Stripe refund evidence</Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="grid gap-1 font-sans tabular-nums text-muted-foreground">
        <h4 className="admin-eyebrow pt-2">Price</h4>
        {siteText && booking.total === 0 ? <p>{siteText}. It costs nothing here.</p> : pendingRange && booking.reviewableRange ? <StayRangeSummary offer={booking.reviewableRange} /> : <>
        {booking.nightPrices ? booking.nightPrices.map((group, index) => (
          <p key={index}>{formatMoney(Math.round(group.subtotal / group.nights), booking.currency)} × {group.nights} {group.nights === 1 ? "night" : "nights"} = {formatMoney(group.subtotal, booking.currency)}</p>
        )) : <p>{formatMoney(booking.nights > 0 ? Math.round(booking.subtotal / booking.nights) : 0, booking.currency)} × {booking.nights} {booking.nights === 1 ? "night" : "nights"} = {formatMoney(booking.subtotal, booking.currency)}</p>}
        {discountLines(booking.discountAmount, promotion ? { code: promotion.code, amount: promotion.discount } : null).map((line) =>
          line.kind === "coupon" && promotion ? (
            <BookingPromotionLine key="coupon" promotion={promotion} currency={booking.currency} redemption={booking.redemption} />
          ) : (
            <p key="direct">Direct discount −{formatMoney(line.amount, booking.currency)}</p>
          ),
        )}
        {booking.rangeFinal?.couponNotUsed && booking.rangeOffer?.couponCode ? <p><RangeCouponLine code={booking.rangeOffer.couponCode} amount={0} notUsed={booking.rangeFinal.couponNotUsed} currency={booking.currency} /></p> : null}
        {booking.rangeFinal ? <p>Pricing condition: {booking.rangeFinal.condition}</p> : null}
        {booking.priceOverride ? <p>Custom price (villa rate {formatMoney(booking.priceOverride.quotedTotal, booking.currency)}): {booking.priceOverride.reason}</p> : null}</>}
      </div>
    </>
  );

  return (
    <>
      <Card role="region" aria-labelledby="booking-payments" className="grid gap-4 p-4 shadow-none">
        <div data-sentence-budget="ignore">
          {headline.amount === null ? <h3 id="booking-payments" className="text-xl font-semibold">{headline.label}</h3> : <>
          <h3 id="booking-payments" className="text-xs font-medium text-muted-foreground">{headline.label}</h3>
          <p className="font-sans text-4xl font-semibold tracking-tight tabular-nums [overflow-wrap:anywhere]">{formatMoney(headline.amount, money.currency)}</p></>}
          {siteNote ? <p className="text-[13px] text-muted-foreground">{siteNote}</p> : null}
          {parts ? <p className="font-sans text-[13px] tabular-nums text-muted-foreground">{parts}</p> : null}
          {booking.spaApart > 0 ? <p className="font-sans text-[13px] tabular-nums text-muted-foreground">{formatMoney(booking.spaApart, money.currency)} of it is paid on the appointment</p> : null}
          {booking.extrasApart > 0 ? <p className="font-sans text-[13px] tabular-nums text-muted-foreground">{formatMoney(booking.extrasApart, money.currency)} of it is on a separate bill, under Extras</p> : null}
          {booking.dueComplete === false ? <p className="text-sm text-destructive">There may be more to pay: too many visits or open bills to count them all.</p> : null}
          {money.refunded > 0 ? <p className="text-xs text-muted-foreground">Refunded {formatMoney(money.refunded, money.currency)}</p> : null}
        </div>
        {booking.rangeOffer && booking.rangedReviewComplete && money.net > 0 && booking.status === "confirmed" && depositDue === 0 && booking.paymentStatus !== "paid" ? <FinalizeStayPrice booking={booking} /> : null}
        {booking.paymentStatus === "failed" ? <p className="text-sm text-destructive">Payment failed.</p> : null}
        <div className="grid grid-cols-1 items-center gap-2 empty:hidden sm:not-empty:flex sm:flex-wrap max-sm:[&>span]:w-full">
          {checkoutDue(booking) > 0 ? (
            <DisabledReason reason={booking.checkoutLive && CHECKOUT_LIVE}>
              <Button className="w-full sm:w-auto" disabled={booking.checkoutLive || opening} onClick={() => void takePayment()}>
                {opening ? <Spinner className="text-current" /> : null}
                Take payment{bookedAhead(booking).length ? ` ${formatMoney(checkoutDue(booking), money.currency)}` : null}
              </Button>
            </DisabledReason>
          ) : null}
          {checkoutDue(booking) > 0 ? <BookedOnBill visits={bookedAhead(booking)} currency={money.currency} /> : null}
          {canPay ? (
            <DisabledReason reason={booking.checkoutLive && CHECKOUT_LIVE}>
              <span className="inline-flex w-full items-center justify-center gap-1 sm:w-auto"><Button variant="ghost" className="min-h-11 flex-none" disabled={booking.checkoutLive} onClick={() => setDialog({ kind: "pay" })}>
                {justBooked && data.payments.length === 0 ? "Paid now" : "Record external payment…"}
              </Button><InfoTip className="size-11 after:inset-0" label="About external payments">Record money taken outside checkout, e.g. a bank transfer.</InfoTip></span>
            </DisabledReason>
          ) : null}
          {approve && money.refundable > 0 ? (
            <Button variant="outline" onClick={() => setDialog({ kind: "refund" })}>
              Record refund
            </Button>
          ) : null}
        </div>
        {booking.checkoutLive ? <p className="text-xs text-muted-foreground">{CHECKOUT_LIVE}</p> : null}
        {problems.length ? (
          <div role="alert" className="grid gap-1 text-sm text-destructive">
            {problems.map((problem) => <p key={problem}>{problem}</p>)}
          </div>
        ) : null}
      </Card>
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}

      {children}
      {history(records)}

      {dialog?.kind === "pay" ? <RecordPaymentDialog booking={booking} owed={depositDue || money.owed} onClose={close} /> : null}
      {dialog?.kind === "linkStripe" ? <LinkStripeRefundDialog booking={booking} refund={dialog.refund} onClose={close} /> : null}
      {dialog?.kind === "refund" ? <RefundDialog booking={booking} data={data} initialTarget={dialog.target} onClose={close} /> : null}
      {dialog?.kind === "amend" ? <AmendPaymentDialog booking={booking} payment={dialog.payment} onClose={close} /> : null}
      {dialog?.kind === "cancelEntry" ? (
        <CancelEntryDialog
          booking={booking}
          owedAfter={money.owed + (dialog.payment.amount)}
          amount={dialog.payment.amount}
          paymentId={dialog.payment._id}
          onClose={close}
        />
      ) : null}
    </>
  );
}

/** Closes with a confirmation line only when the save succeeded (ChangeConfirmDialog closes either way). */
function useDone(onClose: (done?: string) => void, message: string) {
  const saved = useRef(false);
  return {
    saved: () => { saved.current = true; },
    close: () => onClose(saved.current ? message : undefined),
  };
}

function PaymentRow({ payment, refundable, mayChange, onAction }: { payment: Payment; refundable: boolean; mayChange: boolean; onAction: (dialog: Dialog) => void }) {
  const cancelled = payment.status === "cancelled";
  const method = payment.origin === "pos" ? null : MONEY_METHOD_LABELS[payment.method] ?? payment.method;
  return (
    <li className="grid gap-1 text-sm">
      <p className={cn(cancelled && "text-muted-foreground line-through decoration-muted-foreground/50")}>
        {formatMoney(payment.amount, payment.currency)} · {PAYMENT_ORIGIN_LABELS[payment.origin]}
        {method ? ` · ${method}` : ""}
        {payment.priceStage ? ` · ${payment.priceStage === "deposit" ? "Deposit" : "Balance"}` : ""}
        {payment.order ? (
          <>
            {" · "}
            <Link className="underline-offset-2 hover:underline" href={receiptPath(payment.order._id)}>
              {payment.order.title}{payment.order.receiptNumber !== undefined ? ` · ${formatReceiptNumber(payment.order.receiptNumber)}` : ""}
            </Link>
          </>
        ) : null}
      </p>
      <p className="text-xs text-muted-foreground">
        Received {staffDateTime(payment.effectiveAt)} · recorded {staffDateTime(payment.recordedAt)} by {staffLabel(payment.recordedBy)}
        {payment.amendedBy ? ` · corrected by ${staffLabel(payment.amendedBy)}` : ""}
        {payment.note ? ` · ${payment.note}` : ""}
      </p>
      {payment.rangeRefund && payment.rangeRefund.status !== "succeeded" ? <p className="text-xs text-muted-foreground">Stripe refund {payment.rangeRefund.status} · {formatMoney(payment.rangeRefund.amount, payment.currency)}</p> : null}
      {payment.refunded > 0 ? <p className="text-xs text-muted-foreground">{formatMoney(payment.refunded, payment.currency)} of it refunded</p> : null}
      {cancelled ? <p className="text-xs text-muted-foreground">Voided, entered by mistake: {payment.cancelReason}</p> : null}
      {!cancelled && mayChange ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {payment.amendBlocker === null ? (
            <Button size="sm" variant="ghost" onClick={() => onAction({ kind: "amend", payment })}>Correct…</Button>
          ) : null}
          {payment.cancelBlocker === null ? (
            <Button size="sm" variant="ghost" onClick={() => onAction({ kind: "cancelEntry", payment })}>Entered by mistake…</Button>
          ) : null}
          {refundable && payment.refundable > 0 ? (
            <Button size="sm" variant="ghost" onClick={() => onAction({ kind: "refund", target: `payment:${payment._id}` })}>Refund from this</Button>
          ) : null}
          {payment.amendBlocker && payment.origin !== "manual" ? <span className="text-xs text-muted-foreground">{payment.amendBlocker}</span> : null}
        </div>
      ) : null}
    </li>
  );
}

function LinkStripeRefundDialog({ booking, refund, onClose }: { booking: BookingDetail; refund: Financials["refunds"][number]; onClose: (done?: string) => void }) {
  const link = useMutation(api.bookings.payments.stripe.linkRecordedStripeRefund);
  const [revision] = useState(booking.revision);
  const [chargeId, setChargeId] = useState("");
  const [refundId, setRefundId] = useState("");
  const attempt = useRef<{ bookingId: Id<"bookings">; refundId: Id<"bookingRefunds">; expectedRevision: number; chargeId: string; providerRefundId: string } | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const done = useDone(onClose, "Stripe refund evidence linked. Stripe can now retry reconciliation.");
  return <ChangeConfirmDialog
    title="Link Stripe refund evidence"
    dirty={chargeId !== "" || refundId !== ""}
    description="Use the charge and refund IDs from Stripe for this recorded refund. Linking prevents the same returned money being counted twice; it does not send a refund."
    rows={[{ label: "Recorded refund", before: formatMoney(refund.amount, refund.currency), after: formatMoney(refund.amount, refund.currency), keep: true }]}
    confirmLabel={submitted ? "Retry linking" : "Link refund"}
    keepLabel={null}
    confirmDisabled={!/^ch_[A-Za-z0-9]+$/.test(chargeId.trim()) || !/^re_[A-Za-z0-9]+$/.test(refundId.trim())}
    onConfirm={async () => {
      attempt.current ??= { bookingId: booking._id, refundId: refund._id, expectedRevision: revision, chargeId: chargeId.trim(), providerRefundId: refundId.trim() };
      setSubmitted(true);
      await link(attempt.current);
      done.saved();
    }}
    onClose={done.close}
  >
    <div className="grid gap-2"><Label htmlFor="stripe-charge-id">Stripe charge ID</Label><Input id="stripe-charge-id" value={chargeId} disabled={submitted} onChange={event => setChargeId(event.target.value)} placeholder="ch_…" /></div>
    <div className="grid gap-2"><Label htmlFor="stripe-refund-id">Stripe refund ID</Label><Input id="stripe-refund-id" value={refundId} disabled={submitted} onChange={event => setRefundId(event.target.value)} placeholder="re_…" /></div>
    {submitted ? <p className="text-xs text-muted-foreground">Retry uses the same reviewed IDs. Close and reopen to correct them.</p> : null}
  </ChangeConfirmDialog>;
}

function FinalizeStayPrice({ booking }: { booking: BookingDetail }) {
  const finalize = useMutation(api.bookings.commands.finalizeStayRange.finalizeStayRange);
  const [rate, setRate] = useState(booking.rangeFinal ? String(satangToBaht(booking.rangeFinal.rate)) : "");
  const [condition, setCondition] = useState(booking.rangeFinal?.condition ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const offer = booking.rangeOffer;
  if (!offer) return null;
  return (
    <form className="grid gap-2" onSubmit={async event => {
      event.preventDefault();
      const amount = parseAmount(rate);
      if (amount === null) return;
      setSaving(true);
      setError("");
      try {
        await finalize({ bookingId: booking._id, expectedRevision: booking.revision, offerVersion: offer.version, rate: amount, condition });
      } catch (err) {
        setError(errorText(err, "Could not save the final rate."));
      } finally {
        setSaving(false);
      }
    }}>
      <StayRangeSummary offer={{ ...offer, couponCode: undefined }} className="text-sm" />
      <Label htmlFor="stay-final-rate">Final nightly rate ({offer.currency})</Label>
      <Input id="stay-final-rate" inputMode="decimal" value={rate} onChange={event => setRate(event.target.value)} aria-describedby="stay-final-sum" required />
      <FinalPriceLine bookingId={booking._id} rate={parseAmount(rate)} minimum={offer.minimum} maximum={offer.maximum} currency={offer.currency} />
      <Label htmlFor="stay-final-condition">Applicable pricing condition</Label>
      <Textarea id="stay-final-condition" value={condition} onChange={event => setCondition(event.target.value)} required />
      <Button type="submit" disabled={saving || booking.checkoutLive}>{booking.rangeFinal ? "Update final price" : "Set final price"}</Button>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </form>
  );
}

/** What the guest's code did to a final price: "Code STAY20: −฿2,400", or why it took nothing off. */
function RangeCouponLine({ code, amount, notUsed, currency }: { code: string; amount: number; notUsed?: CouponNotUsed; currency: string }) {
  if (!notUsed) return <>Code {code}: −{formatMoney(amount, currency)}</>;
  return <>Code {code} not applied: {notUsed.code === "direct_better" ? "the direct discount is higher" : couponProblemMessage(notUsed)}</>;
}

/** The whole sum behind the nightly rate being typed, as the server will save it: "฿10,000 × 3 − ฿3,000 off = ฿27,000 · paid ฿6,000 · due ฿21,000". */
function FinalPriceLine({ bookingId, rate, minimum, maximum, currency }: { bookingId: Id<"bookings">; rate: number | null; minimum: number; maximum: number; currency: string }) {
  const inRange = rate !== null && rate >= minimum && rate <= maximum;
  const result = useQueryStatus(api.bookings.admin.quoteStayFinal, inRange ? { bookingId, rate } : "skip");
  const sum = inRange ? result.data : null;
  const money = (amount: number) => formatMoney(amount, currency);
  return (
    <p id="stay-final-sum" aria-live="polite" className="min-h-5 text-sm tabular-nums">
      {rate !== null && !inRange ? <span className="text-destructive">Between {money(minimum)} and {money(maximum)} a night.</span>
        : inRange && result.status === "error" ? <span className="text-destructive">{errorText(result.error, "Couldn’t work out the total.")}</span>
        : sum ? <>
          {money(rate!)} × {sum.nights} {sum.discount > 0 ? <>− {money(sum.discount)} discount </> : null}= <strong className="font-semibold">{money(sum.total)}</strong>
          {" · "}paid {money(sum.paid)}{" · "}{sum.credit > 0 ? `${money(sum.credit)} to give back` : `due ${money(sum.due)}`}
          {sum.coupon ? <span className="block text-muted-foreground"><RangeCouponLine code={sum.coupon.code} amount={sum.coupon.amount} notUsed={sum.coupon.notUsed} currency={currency} /></span> : null}
        </> : inRange ? <span className="text-muted-foreground">Working out the total…</span> : null}
    </p>
  );
}

/** Records money the guest already paid at the desk, all they owe or a deposit; one attempt key and the reviewed revision per open. */
export function RecordPaymentDialog({ booking, owed, onClose }: { booking: BookingDetail; owed: number; onClose: (done?: string) => void }) {
  const recordPayment = useMutation(api.bookings.commands.recordPayment.recordPayment);
  const [reviewed] = useState(() => ({
    revision: booking.revision, owed, total: booking.total, net: booking.money.net, pending: booking.status === "pending", key: newAttemptKey("pay"), offer: !booking.rangeFinal ? booking.reviewableRange : undefined,
    // A price-range stay has a deposit rule of its own, and one marked refunded is paid in full or reopened first.
    parts: !booking.rangeOffer && (booking.paymentStatus === "pending" || booking.paymentStatus === "paid"),
  }));
  const [disclosed, setDisclosed] = useState(false);
  const [everything] = useState(() => String(satangToBaht(owed)));
  const [amountText, setAmountText] = useState(everything);
  const { amount, problem } = reviewed.parts ? readDeposit(amountText, reviewed.owed, booking.currency) : { amount: reviewed.owed, problem: null };
  const taken = amount ?? reviewed.owed, left = reviewed.owed - taken;
  const [method, setMethod] = useState<DeskPaymentMethod>("cash");
  const [note, setNote] = useState("");
  const when = useEffectiveTime();
  const firstConfirmation = !booking.confirmationEmailed;
  /** A deposit doesn't confirm a stay, and the guest hears from us once it is. */
  const staysPending = reviewed.pending && left > 0;
  const [deposited, setDeposited] = useState<Deposited | null>(null);
  const done = useDone(onClose, left > 0 ? `${formatMoney(taken, booking.currency)} recorded, ${formatMoney(left, booking.currency)} left.` : "Payment recorded.");
  const [notify, setNotify] = useState(booking.notifyByDefault);
  const [openingNotify] = useState(notify);

  if (deposited) return <ConfirmAfterDeposit booking={{ _id: booking._id, currency: booking.currency, emailed: booking.notifyByDefault && Boolean(booking.guestEmail) }} deposited={deposited} onClose={onClose} />;
  return (
    <ChangeConfirmDialog
      title="Record a payment taken elsewhere"
      dirty={amountText !== everything || method !== "cash" || when.edited || note !== "" || notify !== openingNotify}
      description={`Record ${formatMoney(taken, booking.currency)} the guest already paid.`}
      rows={[
        { label: "Paid", before: formatMoney(reviewed.net, booking.currency), after: amount === null ? "—" : formatMoney(reviewed.net + taken, booking.currency) },
        { label: "Balance due", before: formatMoney(reviewed.owed, booking.currency), after: amount === null ? "—" : formatMoney(left, booking.currency) },
      ]}
      footnote={staysPending ? <p>The booking stays pending and its dates are kept. Nothing is sent to the guest yet.</p> : null}
      confirmLabel={amount === null ? "Record payment" : `Record ${formatMoney(taken, booking.currency)}`}
      keepLabel={null}
      confirmDisabled={amount === null || when.at === null || Boolean(reviewed.offer && !disclosed)}
      onConfirm={async () => {
        const saved = await recordPayment({
          bookingId: booking._id, expectedRevision: reviewed.revision, expectedAmount: reviewed.owed, ...(left > 0 ? { amount: taken } : {}), method,
          effectiveAt: when.at!, note: note.trim() || undefined, idempotencyKey: reviewed.key,
          ...(firstConfirmation && !staysPending ? { notifyGuest: notify } : {}),
          ...(reviewed.offer ? { rangeReview: { version: reviewed.offer.version, locale: "en" } } : {}),
        });
        if (staysPending) {
          setDeposited({ amount: taken, left, revision: saved.revision! });
          return false;
        }
        done.saved();
      }}
      onClose={done.close}
    >
      {reviewed.offer ? <div className="grid gap-2"><StayRangeSummary offer={reviewed.offer} /><label className="flex gap-2 text-sm"><input type="checkbox" checked={disclosed} onChange={event => setDisclosed(event.target.checked)} /> The guest reviewed this offer before paying.</label></div> : null}
      {reviewed.parts ? <PaymentAmount value={amountText} onChange={setAmountText} total={reviewed.total} owed={reviewed.owed} amount={amount} problem={problem} currency={booking.currency} /> : null}
      <MethodPicker label="Paid by" methods={DESK_PAYMENT_METHODS} value={method} onChange={setMethod} />
      <ReceivedAtField id="pay-when" label="Received on" value={when} />
      <div className="grid gap-2">
        <Label htmlFor="pay-note">Note (optional)</Label>
        <Input id="pay-note" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} placeholder="Slip number, who took it…" />
      </div>
      {firstConfirmation && !staysPending ? (
        <NotifyGuestField id="pay-notify" guestEmail={booking.guestEmail} hidden={booking.contactHidden} checked={notify} onChange={setNotify} action="the confirmed booking" news={{ bookingId: booking._id, message: "confirmed" }} />
      ) : null}
    </ChangeConfirmDialog>
  );
}

export function RefundDialog({ booking, data, initialTarget, onClose, quickReasons = false }: {
  booking: BookingDetail; data: Financials; initialTarget?: string; onClose: (done?: string) => void;
  /** The customer page: the usual reasons as one tap. */
  quickReasons?: boolean;
}) {
  const recordRefund = useMutation(api.bookings.commands.recordRefund.recordRefund);
  const { money } = data;
  const [reviewed] = useState(() => ({ revision: data.revision, key: newAttemptKey("refund") }));
  const [attempt, setAttempt] = useState<Parameters<typeof recordRefund>[0] | null>(null);
  const targets = bookingRefundSources(data);
  const [target, setTarget] = useState(initialTarget ?? targets[0]?.value ?? "none");
  const chosen = targets.find((t) => t.value === target);
  const cap = Math.min(money.refundable, chosen?.left ?? money.refundable);
  // Until staff type an amount it is what is left of the chosen payment.
  const [typed, setAmountText] = useState<string | null>(null);
  const amountText = typed ?? String(satangToBaht(cap));
  const thaiQr = paidByThaiQr(data);
  // A Thai QR stay starts with no method, so staff say how the money went back; never "Stripe".
  const [picked, setPicked] = useState<RefundMethod | null>(null);
  // A retry sends what was sent: it shows that, whatever is left of the payment by now.
  const method = attempt?.method ?? picked ?? (thaiQr ? null : chosen?.method ?? "cash");
  const giveBack = thaiQr ? THAI_QR_REFUND_NOTE : "Recording does not return money: give it back first (for Stripe payments, refund in the Stripe dashboard).";
  const [reason, setReason] = useState("");
  const when = useEffectiveTime();
  const amount = parseAmount(amountText);
  const amountProblem = amount === null || amount <= 0 ? "Enter an amount, at most 2 decimals." : amount > cap ? `At most ${formatMoney(cap, money.currency)}.` : null;
  const parts = stayRefundSources(data).map((source) => ({
    key: source.key, label: source.paidBy, amount: source.left, back: source.key === target && !amountProblem ? amount ?? 0 : 0, to: method ? MONEY_METHOD_LABELS[method] : undefined,
  }));
  const done = useDone(onClose, "Refund recorded. Remember: recording it does not return the money.");
  const [opening] = useState({ target });

  return (
    <ChangeConfirmDialog
      title="Record refund"
      dirty={target !== opening.target || typed !== null || picked !== null || when.edited || reason !== ""}
      description={
        money.refundContext === "credit"
          ? `Record money given back for what the guest paid above the price of the stay. ${giveBack}`
          : `Record money given back on this cancelled stay. ${giveBack} Any amount not refunded stays kept.`
      }
      rows={[]}
      confirmLabel={amount !== null && !amountProblem ? `Record refund ${formatMoney(amount, money.currency)}` : "Record refund"}
      keepLabel={null}
      destructive
      confirmDisabled={!attempt && (Boolean(amountProblem) || !reason.trim() || when.at === null || method === null)}
      onConfirm={async () => {
        const args = attempt ?? {
          bookingId: booking._id, expectedRevision: reviewed.revision, amount: amount!, currency: money.currency, method: method!,
          reason, effectiveAt: when.at!, idempotencyKey: reviewed.key,
          ...chosen?.reference,
        };
        setAttempt(args);
        await recordRefund(args);
        done.saved();
      }}
      onClose={done.close}
    >
      {attempt ? <p className="text-sm text-muted-foreground">Retry keeps the original amount, payment, reason and date. Close and reopen to review a different correction.</p> : null}
      <PaidBar parts={parts} currency={money.currency} />
      <fieldset disabled={Boolean(attempt)} className="grid min-w-0 gap-3 disabled:opacity-70">
      {targets.length > 1 ? (
        <BookingRefundSourcePicker id="refund-from" sources={targets} value={target} onChange={(next) => { setTarget(next); setAmountText(null); setPicked(null); }} />
      ) : null}
      <div className="grid gap-2">
        <Label htmlFor="refund-amount">Amount ({money.currency})</Label>
        <Input id="refund-amount" inputMode="decimal" value={amountText} onChange={(event) => setAmountText(event.target.value)} aria-invalid={Boolean(amountProblem)} aria-describedby="refund-amount-hint" />
        <p id="refund-amount-hint" className={cn("text-xs", amountProblem ? "text-destructive" : "text-muted-foreground")}>
          {amountProblem ?? `Up to ${formatMoney(cap, money.currency)} can be refunded.`}
        </p>
      </div>
      <MethodPicker label="Given back by" methods={refundMethodsFor(thaiQr)} value={method} onChange={setPicked} />
      {method === null ? <p className="text-xs text-muted-foreground">{PICK_REFUND_METHOD}</p> : null}
      <EffectiveTimeFields id="refund-when" label="Refunded on" value={when} />
      {quickReasons ? <ReasonField id="refund-reason" chipsLabel="Quick reasons" label="Reason (required)" chips={REFUND_REASONS} maxLength={500} value={reason} onChange={setReason} /> : <div className="grid gap-2">
        <Label htmlFor="refund-reason">Reason (required)</Label>
        <Textarea id="refund-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Left a night early, goodwill…" />
      </div>}
      </fieldset>
    </ChangeConfirmDialog>
  );
}

function AmendPaymentDialog({ booking, payment, onClose }: { booking: BookingDetail; payment: Payment; onClose: (done?: string) => void }) {
  const amendPayment = useMutation(api.bookings.commands.amendPayment.amendPayment);
  const [revision] = useState(booking.revision);
  const initialMethod = (DESK_PAYMENT_METHODS as readonly string[]).includes(payment.method) ? (payment.method as DeskPaymentMethod) : "cash";
  const [method, setMethod] = useState<DeskPaymentMethod>(initialMethod);
  const when = useEffectiveTime(payment.effectiveAt);
  const [note, setNote] = useState(payment.note ?? "");
  const [reason, setReason] = useState("");
  const done = useDone(onClose, "Payment corrected.");
  const changed = method !== payment.method || when.at !== payment.effectiveAt || note.trim() !== (payment.note ?? "");
  const [opening] = useState({ method, note });

  return (
    <ChangeConfirmDialog
      title="Correct payment"
      dirty={method !== opening.method || when.edited || note !== opening.note || reason !== ""}
      description="The amount stays as recorded."
      rows={[
        { label: "Method", before: MONEY_METHOD_LABELS[payment.method] ?? payment.method, after: MONEY_METHOD_LABELS[method] },
        { label: "Received", before: staffDateTime(payment.effectiveAt), after: when.at === null ? "—" : staffDateTime(when.at) },
      ]}
      confirmLabel="Save correction"
      keepLabel={null}
      confirmDisabled={!changed || !reason.trim() || when.at === null}
      onConfirm={async () => {
        await amendPayment({
          bookingId: booking._id, paymentId: payment._id, expectedRevision: revision,
          method, effectiveAt: when.at!, note: note.trim(), reason,
        });
        done.saved();
      }}
      onClose={done.close}
    >
      <MethodPicker label="Paid by" methods={DESK_PAYMENT_METHODS} value={method} onChange={setMethod} />
      <EffectiveTimeFields id="amend-when" label="Received on" value={when} />
      <div className="grid gap-2">
        <Label htmlFor="amend-note">Note</Label>
        <Input id="amend-note" maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="amend-reason">Reason (required)</Label>
        <Textarea id="amend-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
      </div>
    </ChangeConfirmDialog>
  );
}

function CancelEntryDialog({
  booking,
  amount,
  owedAfter,
  paymentId,
  onClose,
}: {
  booking: BookingDetail;
  amount: number;
  owedAfter: number;
  paymentId: Id<"bookingPayments">;
  onClose: (done?: string) => void;
}) {
  const cancelPayment = useMutation(api.bookings.commands.cancelPayment.cancelPayment);
  const [revision] = useState(booking.revision);
  const [reason, setReason] = useState("");
  const done = useDone(onClose, "Payment entry voided.");
  return (
    <ChangeConfirmDialog
      title="Entered by mistake"
      dirty={reason !== ""}
      description={`Void ${formatMoney(amount, booking.currency)} that nobody received; it stays in History.`}
      rows={[
        { label: "Paid", before: formatMoney(booking.money.net, booking.currency), after: formatMoney(booking.money.net - amount, booking.currency) },
        { label: "Balance due", before: formatMoney(booking.money.owed, booking.currency), after: formatMoney(owedAfter, booking.currency) },
      ]}
      confirmLabel={`Void ${formatMoney(amount, booking.currency)}`}
      keepLabel="Keep payment"
      destructive
      confirmDisabled={!reason.trim()}
      onConfirm={async () => {
        await cancelPayment({
          bookingId: booking._id, expectedRevision: revision, reason,
          paymentId,
        });
        done.saved();
      }}
      onClose={done.close}
    >
      <div className="grid gap-2">
        <Label htmlFor="cancel-entry-reason">Reason (required)</Label>
        <Textarea id="cancel-entry-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Entered on the wrong booking…" />
      </div>
    </ChangeConfirmDialog>
  );
}
