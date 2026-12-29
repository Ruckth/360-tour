import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useState } from "react";
import { DatePicker } from "@/components/ui/date-picker";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { addDaysIso, nightsBetweenIso } from "@/lib/booking/dates";
import { formatMoney } from "@/shared/format";
import { ChangeConfirmDialog } from "./ChangeConfirmDialog";
import { PaidBar } from "./PaidBar";
import { RefundRows, useRefundRows } from "./RefundRows";
import { agreedNightsPrice } from "./StayNightPrices";
import { displayDate, newAttemptKey, serverTodayIso, type AdminProperty } from "./admin-bookings-shared";
import { bookingEditPrice, reviewedPrice } from "./booking-edit-price";
import { paidByThaiQr, stayRefundSources, THAI_QR_REFUND_NOTE } from "./BookingRefundSource";
import { useBookingEditQuote } from "./useBookingEditQuote";

type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
const REASONS = ["Changed plans", "Unwell", "Travel problem", "Not happy"];

/** The first day a stay under way can end on: today, but never without a night. */
export const earliestCheckOut = (stay: { checkIn: string }, today: string) => {
  const oneNight = addDaysIso(stay.checkIn, 1);
  return oneNight > today ? oneNight : today;
};
/** A guest in the villa with nights left that can be given up. */
export const canLeaveEarly = (stay: { status: string; stayStatus?: string; checkIn: string; checkOut: string }, today: string) =>
  stay.status !== "cancelled" && stay.stayStatus === "checked_in" && stay.checkOut > earliestCheckOut(stay, today);

/**
 * A checked-in guest who leaves before the booked day: the stay gets a new check-out date through the stay edit,
 * at that edit's own price. What was paid over it goes back here, or is kept, which then is the price of the stay.
 */
export function LeavingEarlyDialog({ booking, properties, onClose }: { booking: BookingDetail; properties: AdminProperty[]; onClose: () => void }) {
  const editBooking = useMutation(api.bookings.commands.editBooking.editBooking);
  const [reviewed] = useState(() => ({ revision: booking.revision, key: newAttemptKey("leaving-early"), at: Date.now(), today: serverTodayIso() }));
  const { money } = booking;
  const earliest = earliestCheckOut(booking, reviewed.today), latest = addDaysIso(booking.checkOut, -1);
  const [checkOut, setCheckOut] = useState(earliest);
  const [choice, setChoice] = useState<"back" | "keep">("back");
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState<Parameters<typeof editBooking>[0] | null>(null);
  const slug = properties.find((property) => property._id === booking.propertyId)?.slug;
  const quote = useBookingEditQuote(slug ? {
    bookingId: booking._id, propertySlug: slug, checkIn: booking.checkIn, checkOut, guests: booking.guests, ...(booking.priceOverride ? { clearPriceOverride: true } : {}),
  } : null);
  const nights = nightsBetweenIso(booking.checkIn, checkOut), dropped = booking.nights - nights;
  // An agreed price is worth the same for each of its nights, as in the stay edit.
  const agreed = booking.priceOverride ? booking.priceOverride.total - agreedNightsPrice(booking.priceOverride.total, booking.nights, -dropped) : undefined;
  const price = bookingEditPrice({ current: { total: booking.total, currency: booking.currency }, custom: agreed, quote });
  const slept = reviewedPrice(price);
  const credit = slept ? Math.max(0, money.net - slept.total) : 0;
  const data = useQuery(api.bookings.admin.bookingFinancials, money.net > 0 ? { bookingId: booking._id } : "skip");
  const refund = useRefundRows(data ? stayRefundSources(data) : [], { cap: credit, currency: money.currency, attempt: reviewed.key });
  const giving = credit > 0 && choice === "back";
  const kept = money.net - (giving ? refund.total : 0);
  /** The stay then costs what the guest slept, or what is kept of the payment when that is more; never more than it did. */
  const total = slept ? Math.max(slept.total, credit > 0 ? Math.min(kept, booking.total) : 0) : null;
  const overpriced = slept !== null && total !== null && total > slept.total;
  const parts = refund.parts.length ? refund.parts.map((part) => ({ ...part, back: giving ? part.back : 0 })) : [{ key: "paid", label: "Payments", amount: money.net, back: 0 }];
  const due = total === null ? 0 : Math.max(0, total - money.net);

  return (
    <ChangeConfirmDialog
      title="Leaving early"
      description={`${booking.guestName} · ${booking.propertyName}, booked until ${displayDate(booking.checkOut)}.`}
      rows={[]}
      confirmLabel={giving && refund.total > 0 ? `Save & record refund ${formatMoney(refund.total, money.currency)}` : "Save new check-out"}
      keepLabel="Keep stay"
      dirty={checkOut !== earliest || choice !== "back" || refund.edited || reason !== ""}
      confirmDisabled={!attempt && (!slept || !reason.trim() || (giving && (!data?.complete || !refund.ready)))}
      footnote={giving ? paidByThaiQr(data) ? THAI_QR_REFUND_NOTE : refund.stripe ? "Refund online payments in Stripe first. This only records it." : "Give the money back yourself. This only records it." : undefined}
      onConfirm={async () => {
        const why = reason.trim();
        const args = attempt ?? {
          bookingId: booking._id, expectedRevision: reviewed.revision, propertyId: booking.propertyId, checkIn: booking.checkIn, checkOut, guests: booking.guests,
          guestName: booking.guestName, guestPhone: booking.guestPhone, guestEmail: booking.guestEmail || undefined, notifyGuest: false,
          expectedPrice: { total: total!, currency: booking.currency },
          ...(overpriced ? { priceOverride: { total: total!, reason: `Left early: ${why}` } } : booking.priceOverride ? { priceOverride: { total: total!, reason: booking.priceOverride.reason } } : {}),
          ...(giving ? { refunds: refund.refunds({ reason: `Left early: ${why}`, effectiveAt: reviewed.at }) } : {}),
        };
        if (giving) setAttempt(args);
        await editBooking(args);
      }}
      onClose={onClose}
    >
      {attempt ? <p className="text-sm text-muted-foreground">Retry sends the same dates and refund. Reopen to change them.</p> : null}
      <fieldset disabled={Boolean(attempt)} className="grid min-w-0 gap-4 disabled:opacity-70">
        <div className="grid gap-2">
          <Label htmlFor="leaving-date">New check-out</Label>
          <DatePicker id="leaving-date" value={checkOut} onValueChange={setCheckOut} min={earliest} max={latest} aria-label="New check-out" required />
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {price.kind === "loading" ? "Checking the price…" : slept ? <>{nights} {nights === 1 ? "night" : "nights"} cost {formatMoney(slept.total, slept.currency)} instead of {formatMoney(booking.total, booking.currency)}.{due > 0 ? ` ${formatMoney(due, booking.currency)} is still to pay.` : ""}</> : null}
          </p>
          {price.kind === "error" ? <p role="alert" className="text-sm text-destructive">{price.message}</p> : null}
        </div>
        {money.net > 0 ? <PaidBar parts={parts} currency={money.currency} /> : null}
        {credit > 0 ? <>
          <ToggleGroup value={choice} onValueChange={setChoice} aria-label="What happens to the nights not slept">
            <ToggleGroupItem value="back" className="min-h-11 flex-1">Give back</ToggleGroupItem>
            <ToggleGroupItem value="keep" className="min-h-11 flex-1">Keep the payment</ToggleGroupItem>
          </ToggleGroup>
          {giving ? data === undefined ? <p role="status" className="text-sm">Loading refundable payments…</p>
            : !data?.complete ? <p role="alert" className="text-sm">Review the complete payment history before recording a refund. You can still keep the payment.</p>
              : <RefundRows id="leaving-refund" refund={refund} currency={money.currency} /> : null}
        </> : null}
        <ReasonField id="leaving-reason" label="Reason" chips={REASONS} maxLength={400} value={reason} onChange={setReason} />
      </fieldset>
    </ChangeConfirmDialog>
  );
}
