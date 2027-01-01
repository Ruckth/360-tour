import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import Link from "@/platform/link";
import { ChangeConfirmDialog } from "@/components/admin/ChangeConfirmDialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Disclosure } from "@/components/ui/disclosure";
import { ReasonField } from "@/components/ui/reason-field";
import { orderPath } from "@/components/checkout/checkout-source";
import { cn } from "@/lib/utils";
import { resortTodayIso } from "convex/shared/time";
import { useRouter } from "@/platform/navigation";
import { staffDateTime } from "@/shared/format/dates";
import { NotifyGuestField, ReceivedAtField, useEffectiveTime } from "./BookingMoneyFields";
import { paidByThaiQr, stayRefundSources, THAI_QR_REFUND_NOTE } from "./BookingRefundSource";
import { useForReach } from "./customers/use-for-today";
import { PaidBar } from "./PaidBar";
import { RefundRows, useRefundRows } from "./RefundRows";
import { useStaffAccess } from "./staff-access";
import { formatMoney } from "@/shared/format";
import { governingPolicy } from "./BookingTermsAccepted";
import { displayDate, newAttemptKey, parseAmount, serverTodayIso } from "./admin-bookings-shared";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;

/** The stay a correction affects: villa, check-in → checkout, and how many nights. */
function StaySummary({ booking, nightsLabel }: { booking: Pick<BookingDetail, "propertyName" | "checkIn" | "checkOut" | "nights">; nightsLabel: string }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
      <dt className="text-muted-foreground">Villa</dt>
      <dd className="font-medium">{booking.propertyName}</dd>
      <dt className="text-muted-foreground">Stay</dt>
      <dd>{displayDate(booking.checkIn)} → {displayDate(booking.checkOut)}</dd>
      <dt className="text-muted-foreground">{nightsLabel}</dt>
      <dd>{booking.nights} {booking.nights === 1 ? "night" : "nights"}</dd>
    </dl>
  );
}

const CANCEL_REASONS = ["Changed plans", "Unwell", "Travel problem", "Booked by mistake"];
const NO_SHOW_REASONS = ["No answer", "Missed the flight", "Went elsewhere"];
/** Why a spa visit of the stay is not cancelled with it (shared/stayCancel visitStays). */
const VISIT_KEPT = { done: "Already done", session: "Paid with a package session", paid: "Already paid" } as const;

type StayVisit = FunctionReturnType<typeof api.bookings.admin.stayAppointments>["appointments"][number];
/**
 * The stay's spa visits: booked ones go too unless staff untick them; an arrived guest's only when they tick it.
 * `leaving`: only those from the new check-out day that have not begun, and on that day itself none unless ticked.
 */
export function useVisitsToCancel(bookingId: BookingDetail["_id"], leaving?: { on: string; now: number }) {
  const data = useQuery(api.bookings.admin.stayAppointments, useForReach({ bookingId }));
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const day = (visit: StayVisit) => resortTodayIso(visit.start);
  const visits = (data?.appointments ?? []).filter((visit) => visit.stays !== "over" && (!leaving || (day(visit) >= leaving.on && visit.start > leaving.now)));
  const ticked = (visit: StayVisit) => visit.stays === null && (ticks[visit._id] ?? (visit.status === "booked" && (!leaving || day(visit) > leaving.on)));
  return {
    visits, ticked, edited: Object.keys(ticks).length > 0, loading: data === undefined, complete: data?.complete !== false,
    tick: (id: string, on: boolean) => setTicks((now) => ({ ...now, [id]: on })),
    chosen: visits.filter(ticked).map((visit) => ({ appointmentId: visit._id, expectedRevision: visit.revision })),
  };
}

export function VisitsToCancel({ list }: { list: ReturnType<typeof useVisitsToCancel> }) {
  if (list.loading) return <p role="status" className="text-sm text-muted-foreground">Loading spa bookings…</p>;
  if (!list.visits.length) return null;
  return (
    <fieldset className="grid min-w-0 gap-1">
      <legend className="text-sm font-medium">Spa bookings: cancel too</legend>
      <ul className="divide-y divide-border border-y border-border">
        {list.visits.map((visit) => (
          <li key={visit._id}>
            <label className={cn("flex min-h-12 items-center gap-3 py-2 text-sm", visit.stays && "text-muted-foreground")}>
              <input type="checkbox" className="size-5 shrink-0 accent-foreground" checked={list.ticked(visit)} disabled={visit.stays !== null} onChange={(event) => list.tick(visit._id, event.target.checked)} />
              <span className="min-w-0 wrap-anywhere">
                {visit.serviceName}
                <span className="block text-muted-foreground tabular-nums">
                  {staffDateTime(visit.start, { weekday: true })}{visit.therapist ? ` · ${visit.therapist}` : ""}{visit.stays && visit.stays !== "over" ? ` · ${VISIT_KEPT[visit.stays]}` : visit.status === "arrived" ? " · Guest is here" : ""}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {list.complete ? null : <p className="text-xs text-muted-foreground">There are more than fit here. Check the spa calendar.</p>}
    </fieldset>
  );
}

/**
 * Cancels a stay, or marks one whose guest never came as a no-show. A paid stay keeps its payment unless staff
 * give back any part of it here, each payment the way it was paid; its spa visits go with it. One save does all of
 * it. The guest email choice is explicit and defaults to no for past stays. A no-show fee is a bill of its own.
 */
export function CancelStayDialog({ booking, noShow = false, onClose, onSaved }: { booking: BookingDetail; noShow?: boolean; onClose: () => void; /** Cancelled from the calendar, which says so; `undo`: with this key the server can take it back. */ onSaved?: (saved: { kept: number; undo?: string }) => void }) {
  const cancelStay = useMutation(api.bookings.commands.cancelStay.cancelStay);
  const addStayFee = useMutation(api.pos.commands.addStayFee.addStayFee);
  const router = useRouter();
  const { capabilities, cashierRules } = useStaffAccess();
  const { money } = booking;
  // Without the approver's switch the stay is cancelled by the policy, and the payment is kept.
  const { approve } = capabilities;
  const paid = money.net > 0;
  const [reviewed] = useState(() => ({ revision: booking.revision, key: newAttemptKey("cancel-refund"), feeKey: newAttemptKey("no-show-fee") }));
  const [choice, setChoice] = useState<"keep" | "refund">("keep");
  const [rangeCancellation, setRangeCancellation] = useState<"guest" | "resort">("guest");
  const data = useQuery(api.bookings.admin.bookingFinancials, paid ? { bookingId: booking._id } : "skip");
  const refund = useRefundRows(data ? stayRefundSources(data) : [], { cap: money.net, currency: money.currency, attempt: reviewed.key });
  const [attempt, setAttempt] = useState<Parameters<typeof cancelStay>[0] | null>(null);
  const visits = useVisitsToCancel(booking._id);
  const [reason, setReason] = useState("");
  const [notify, setNotify] = useState(booking.notifyByDefault);
  // Departing from the policy (e.g. refunding inside its no-refund window) needs a reason; the server records who.
  const [exception, setException] = useState(false);
  const [exceptionReason, setExceptionReason] = useState("");
  const policy = governingPolicy(booking);
  const when = useEffectiveTime();
  const fullRefund = booking.rangeOffer && paid && (rangeCancellation === "resort" || !booking.rangeOffer.cancellationPolicy.trim());
  const refunding = paid && choice === "refund" && !fullRefund;
  const thaiQr = paidByThaiQr(data);
  // What the payments don't account for (an old record) is still money kept.
  const listed = refund.parts.reduce((sum, part) => sum + part.amount, 0);
  const parts = [...refund.parts.map((part) => ({ ...part, back: fullRefund ? part.amount : refunding ? part.back : 0 })),
    ...(money.net > listed ? [{ key: "rest", label: data ? "Not listed" : "Payments", amount: money.net - listed, back: 0 }] : [])];

  // A no-show fee: only what the stay costs and nobody paid, never by itself.
  // It is an amount typed at the till, so it takes that right.
  const feeMost = noShow && capabilities.checkout && (approve || cashierRules.customPrice === "cashier") && booking.currency === "THB" ? Math.max(0, booking.total - money.net) : 0;
  const [feeChosen, setCharging] = useState(false);
  const charging = feeChosen && feeMost > 0 && !refunding;
  const [feeText, setFeeText] = useState("");
  const fee = parseAmount(feeText);
  const feeProblem = charging && feeText.trim() && (fee === null || fee <= 0 || fee > feeMost) ? `Enter an amount up to ${formatMoney(feeMost, booking.currency)}.` : null;
  const feeReady = !charging || (fee !== null && fee > 0 && fee <= feeMost);
  const [cancelled, setCancelled] = useState(false);

  const nights = `${booking.nights} ${booking.nights === 1 ? "night" : "nights"}`;
  const stripeRange = booking.rangeOffer && refund.stripe;
  return (
    <ChangeConfirmDialog
      title={noShow ? "Mark as a no-show?" : "Cancel this stay?"}
      description={`${booking.propertyName} · ${displayDate(booking.checkIn)} → ${displayDate(booking.checkOut)}. ${noShow ? "The nights left are free to sell again." : `${booking.nights === 1 ? "Its night is" : `Its ${nights} are`} free to sell again.`}`}
      rows={[]}
      confirmLabel={cancelled ? "Add the fee again" : fullRefund ? "Cancel & start full refund" : refunding ? stripeRange ? "Cancel & request Stripe refund" : `Cancel & record refund ${formatMoney(refund.total, money.currency)}` : noShow ? charging ? "Mark no-show & open the fee" : "Mark as no-show" : "Cancel stay"}
      keepLabel={cancelled ? "Close" : noShow && booking.checkOut > serverTodayIso() ? "Still coming" : "Keep stay"}
      destructive
      confirmDisabled={!attempt && !cancelled && (when.at === null || visits.loading || !feeReady || (exception && !exceptionReason.trim()) || (refunding && (!reason.trim() || !data?.complete || !refund.ready)))}
      footnote={refunding ? stripeRange ? "The refund is pending until Stripe confirms the return." : thaiQr ? THAI_QR_REFUND_NOTE : refund.stripe ? "Refund online payments in Stripe first. This only records it." : "Give the money back yourself. This only records it." : undefined}
      onConfirm={async () => {
        if (!cancelled) {
          const args = attempt ?? {
            bookingId: booking._id, expectedRevision: reviewed.revision, reason: reason.trim() || undefined, effectiveAt: when.at!, notifyGuest: notify,
            ...(noShow ? { noShow: true } : {}),
            ...(booking.rangeOffer && paid ? { rangeCancellation } : {}),
            ...(exception ? { policyExceptionReason: exceptionReason } : {}),
            ...(refunding ? { refunds: refund.refunds({ reason: reason.trim(), effectiveAt: when.at! }) } : {}),
            ...(visits.chosen.length ? { visits: visits.chosen } : {}),
          };
          if (refunding) setAttempt(args);
          const done = await cancelStay(onSaved ? { ...args, undoKey: reviewed.key } : args);
          onSaved?.({ kept: money.net - parts.reduce((sum, part) => sum + part.back, 0), ...(done.undo ? { undo: reviewed.key } : {}) });
        }
        if (!charging || !fee) return;
        setCancelled(true);
        const { orderId } = await addStayFee({ bookingId: booking._id, amount: fee, idempotencyKey: reviewed.feeKey });
        router.push(orderPath(orderId));
      }}
      onClose={onClose}
    >
      {cancelled ? <p role="status" className="text-sm">The stay is marked as a no-show. Only the fee is missing.</p> : null}
      {attempt && !cancelled ? <p className="text-sm text-muted-foreground">Retry sends the same cancellation and refund. Reopen to change it.</p> : null}
      <fieldset disabled={Boolean(attempt) || cancelled} className="grid min-w-0 gap-4 disabled:opacity-70">
      {booking.rangeOffer && paid ? <div className="grid gap-2">
        <span id="range-cancel-source" className="text-sm font-medium">Who cancelled?</span>
        <ToggleGroup variant="segmented" value={rangeCancellation} onValueChange={setRangeCancellation} aria-labelledby="range-cancel-source">
          <ToggleGroupItem value="guest">Guest</ToggleGroupItem>
          <ToggleGroupItem value="resort">Resort</ToggleGroupItem>
        </ToggleGroup>
        {fullRefund ? <p className="text-sm">Everything goes back the way it was paid. Online payments go back through Stripe.</p> : null}
      </div> : null}
      {paid ? <PaidBar parts={parts} currency={money.currency} /> : null}
      {paid && !fullRefund && !approve ? <p className="text-sm">The payment is kept. Someone who approves refunds can give money back afterwards.</p> : null}
      {paid && !fullRefund && approve ? (
        <ToggleGroup variant="segmented" sizing="fit" className="w-full" value={choice} onValueChange={setChoice} aria-label="What happens to the payment">
          <ToggleGroupItem value="keep" className="min-h-11 flex-auto">Keep the payment</ToggleGroupItem>
          <ToggleGroupItem value="refund" className="min-h-11 flex-auto">Record a refund</ToggleGroupItem>
        </ToggleGroup>
      ) : null}
      {refunding ? data === undefined ? <p role="status" className="text-sm">Loading refundable payments…</p>
        : !data?.complete ? <p role="alert" className="text-sm">Review the complete payment history before recording a refund. You can still cancel and keep the payment.</p>
          : <RefundRows id="cancel-refund" refund={refund} currency={money.currency} /> : null}
      {feeMost > 0 && !refunding ? <div className="grid gap-2">
        <ToggleGroup variant="segmented" sizing="fit" className="w-full" value={charging ? "fee" : "none"} onValueChange={(value) => setCharging(value === "fee")} aria-label="No-show fee">
          <ToggleGroupItem value="none" className="min-h-11 flex-auto">Charge nothing</ToggleGroupItem>
          <ToggleGroupItem value="fee" className="min-h-11 flex-auto">Charge a fee</ToggleGroupItem>
        </ToggleGroup>
        {charging ? <>
          <Label htmlFor="no-show-fee">No-show fee ({booking.currency}), at most {formatMoney(feeMost, booking.currency)}</Label>
          <Input id="no-show-fee" inputMode="decimal" value={feeText} onChange={(event) => setFeeText(event.target.value)} aria-invalid={Boolean(feeProblem)} aria-describedby={feeProblem ? "no-show-fee-problem" : undefined} />
          {feeProblem ? <p id="no-show-fee-problem" className="text-xs text-destructive">{feeProblem}</p> : null}
        </> : null}
      </div> : null}
      <VisitsToCancel list={visits} />
      <ReasonField id="cancel-reason" label={refunding ? "Reason (required)" : "Reason (optional)"} required={refunding} chips={noShow ? NO_SHOW_REASONS : CANCEL_REASONS} maxLength={500} value={reason} onChange={setReason} />
      <Disclosure label="Cancellation policy" data-testid="cancel-policy" contentClassName="grid gap-2">
        <p className="text-xs text-muted-foreground">{policy.label}</p>
        <p className="whitespace-pre-line text-muted-foreground">{policy.text || "No cancellation policy is set."}</p>
        {approve ? <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" className="size-5 accent-foreground" checked={exception} onChange={(event) => setException(event.target.checked)} />
          <span>This cancellation is an exception to the policy</span>
        </label> : null}
        {exception ? (
          <div className="grid gap-2">
            <Label htmlFor="cancel-exception-reason">Why the exception (required, kept in the booking history)</Label>
            <Textarea id="cancel-exception-reason" required maxLength={500} value={exceptionReason} onChange={(event) => setExceptionReason(event.target.value)} />
          </div>
        ) : null}
      </Disclosure>
      <ReceivedAtField id="cancel-when" verb={noShow ? "Marked" : "Cancelled"} label={noShow ? "Marked as a no-show on" : refunding ? "Cancelled and refunded on" : "Cancelled on"} value={when} />
      <NotifyGuestField id="cancel-notify" guestEmail={booking.guestEmail} hidden={booking.contactHidden} checked={notify} onChange={setNotify} action="the cancellation" news={{ bookingId: booking._id, message: "cancelled" }} />
      </fieldset>
    </ChangeConfirmDialog>
  );
}

/**
 * Reopens a cancelled, expired or refunded stay. Payments and refunds stay as recorded; a stay
 * still holding money comes back paid and confirmed. The nights are checked again on save.
 */
export function ReopenBookingDialog({ booking, onClose }: { booking: BookingDetail; onClose: () => void }) {
  const reopen = useMutation(api.bookings.commands.reopenBooking.reopenBooking);
  const [revision] = useState(booking.revision);
  const paid = booking.money.net > 0;
  const pendingAllowed = !paid && booking.source === "admin";
  const [confirmed, setConfirmed] = useState(true);
  const holds = confirmed || !pendingAllowed;
  const [reason, setReason] = useState("");
  const [villaReason, setVillaReason] = useState("");
  const [notify, setNotify] = useState(booking.notifyByDefault);
  const archived = booking.propertyStatus !== "active";
  const blocker = booking.reopenVillaBlocker === "archived"
    ? "This villa is archived. Archived villas can only record stays that started in the past. Restore it to reopen this stay."
    : booking.reopenVillaBlocker === "unavailable" ? "This villa is unavailable. Publish it before reopening the stay." : null;

  return (
    <ChangeConfirmDialog
      title="Reopen this booking?"
      description="Its payments and refunds stay as recorded. The nights are checked again and held if it is confirmed."
      rows={[
        { label: "Status", before: "Cancelled", after: holds ? "Confirmed" : "Pending" },
        { label: "Payment", before: formatMoney(booking.money.net, booking.currency) + " kept", after: paid ? "Paid " + formatMoney(booking.money.net, booking.currency) : `Balance due ${formatMoney(booking.total, booking.currency)}` },
      ]}
      confirmLabel="Reopen booking"
      keepLabel="Keep cancelled"
      confirmDisabled={Boolean(blocker) || !reason.trim() || (archived && !villaReason.trim())}
      onConfirm={async () => {
        await reopen({
          bookingId: booking._id, expectedRevision: revision, confirmed: holds, reason, notifyGuest: holds && notify,
          ...(archived ? { archivedVillaReason: villaReason } : {}),
        });
      }}
      onClose={onClose}
    >
      <StaySummary booking={booking} nightsLabel="Nights" />
      {blocker ? (
        <div role="alert" className="grid gap-2 rounded-lg border border-destructive/40 px-3 py-2 text-sm">
          <p>{blocker}</p>
          {booking.canOpenVilla ? <Link href={`/admin/properties/${booking.propertyId}`} className="font-medium underline underline-offset-2">Open {booking.propertyName}</Link> : null}
        </div>
      ) : (<>
      {pendingAllowed ? (
        <div className="grid gap-2">
          <span id="reopen-status" className="text-sm font-medium">Reopen as</span>
          <ToggleGroup variant="segmented" value={confirmed ? "confirmed" : "pending"} onValueChange={(value) => setConfirmed(value === "confirmed")} aria-labelledby="reopen-status">
            <ToggleGroupItem value="confirmed" className="min-h-9 flex-1">Confirmed (holds nights)</ToggleGroupItem>
            <ToggleGroupItem value="pending" className="min-h-9 flex-1">Pending</ToggleGroupItem>
          </ToggleGroup>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {paid ? "Money is still kept on it, so it reopens paid and confirmed." : "Online bookings reopen confirmed: pending ones expire automatically."}
        </p>
      )}
      {booking.noShow ? <p className="text-sm text-muted-foreground">A no-show fee stays on its own bill. Discard or refund it in Checkout.</p> : null}
      <div className="grid gap-2">
        <Label htmlFor="reopen-reason">Reason (required)</Label>
        <Textarea id="reopen-reason" required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Cancelled by mistake, guest arrived after all…" />
      </div>
      {archived ? (
        <div className="grid gap-2">
          <Label htmlFor="reopen-villa">This villa is archived. Why record this stay in it? (required)</Label>
          <Input id="reopen-villa" maxLength={500} value={villaReason} onChange={(event) => setVillaReason(event.target.value)} />
          <p className="text-xs text-muted-foreground">Allowed only for stays that started in the past.</p>
        </div>
      ) : null}
      {holds ? <NotifyGuestField id="reopen-notify" guestEmail={booking.guestEmail} hidden={booking.contactHidden} checked={notify} onChange={setNotify} action="the confirmed booking" news={{ bookingId: booking._id, message: "confirmed" }} /> : null}
      </>)}
    </ChangeConfirmDialog>
  );
}
