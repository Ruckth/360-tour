import { useForReach } from "@/components/admin/customers/use-for-today";
import { PageLink } from "@/components/admin/customers/PageLink";
import { useResortBusinessDate } from "@/shared/format/dates";
import { StaySpaVisits } from "./StaySpaVisits";
import { visitKey } from "convex/shared/visitKey";
import { didNotArrive } from "convex/shared/stayCancel";
import { LATE_ARRIVAL_MS } from "convex/shared/time";
import { stayToday } from "convex/shared/customerToday";
import { Switch } from "@/components/ui/switch";
import { calculateDirectQuote } from "convex/shared/pricing";
import { capacityFor, staffCapacityLabel } from "convex/shared/guestCapacity";


import { Pencil, X } from "lucide-react";
import { staffDateTime } from "@/shared/format/dates";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { VillaPicker } from "@/components/admin/VillaPicker";
import { BookingRangePicker } from "@/components/booking/BookingDatePicker";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button, ButtonLink } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetClose, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { DeskSheetContent as SheetContent } from "./DeskSheetContent";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { addDaysIso, nightsBetweenIso } from "@/lib/booking/dates";
import { useAdminBookingDates } from "./useAdminBookingDates";
import { BookingAvailabilityNotice } from "./BookingAvailabilityNotice";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { BookingFinancials } from "./BookingFinancials";
import { HeldDates, HeldForGuest } from "./HeldForGuest";
import { StayStatusPanel } from "./StayStatusPanel";
import { agreedNightsPrice, amountText, CustomNightsChoice, StayNightPrices, type NightChoice } from "./StayNightPrices";
import { BookingTermsAccepted } from "./BookingTermsAccepted";
import { GuestLanguageField } from "./GuestLanguageField";
import { SubjectMessages } from "@/components/admin/notifications/SubjectMessages";
import { WhatsappYesRow } from "./WhatsappYesRow";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { BookingHeardFrom, BookingMarketingSource } from "./BookingMarketingSource";
import { hasTrackedLink } from "convex/shared/heardFrom";
import { agreedWith, throughText, type Through } from "./booked-through/booked-through";
import { BookedThroughField } from "./booked-through/BookedThroughField";
import { StayRangeSummary } from "@/components/booking/StayRangeSummary";
import { CONTACT_NOT_SHOWN } from "convex/shared/customerPermissions";
import { bookingEditPrice, reviewedPrice } from "./booking-edit-price";
import { useBookingEditQuote } from "./useBookingEditQuote";
import { MovingGuests, useMovingGuests } from "./villa-move/MovingGuests";
import { canLeaveEarly } from "./leaving-early";
import { LeavingEarlyDialog } from "./LeavingEarlyDialog";
import { bookingPromotion } from "@/lib/booking/coupon";
import { CancelStayDialog, ReopenBookingDialog } from "./BookingCorrectionDialogs";
import { NotifyGuestField } from "./BookingMoneyFields";
import { StayingGuests } from "./intake/StayingGuests";
import { BookingOrders } from "./BookingOrders";
import { StayExtras } from "./StayExtras";
import { canOpenCustomers } from "./admin-access";
import { BookingGuestCustomer } from "./customers/GuestCustomer";
import { useStaffAccess } from "./staff-access";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { DisabledReason } from "./DisabledReason";
import { StatusBadge } from "./StatusBadge";
import { MoreMenu } from "@/components/ui/more-menu";
import { GuestCountField } from "./GuestCountField";
import { sourceLabel } from "./labels";
import { formatMoney } from "@/shared/format";
import {
  balanceText,
  paidForPreview,
  canBookStaySpa,
  canCancelStay,
  canEditBooking,
  displayDate,
  hotelStatus,
  notifyDefault,
  parseAmount,
  payLink,
  serverTodayIso,
  staffLabel,
  statusKey,
  type AdminProperty,
} from "./admin-bookings-shared";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { firstName, TabTitle } from "@/lib/react/use-tab-title";

const CHECKOUT_LIVE = "Wait for the guest's Stripe checkout to finish or expire.";
type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 flex-wrap items-start gap-x-3 py-3 text-sm">
      <dt className="w-24 shrink-0 pt-px text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd className="min-w-[min(10rem,100%)] flex-1 wrap-anywhere text-foreground">{children}</dd>
    </div>
  );
}

/** `created`: Create booking opened it. */
export type BookingSheetAction = "pay" | "cancel" | "created";

export function BookingSheet({
  bookingId,
  initialAction,
  properties,
  onClose,
  onCloseAutoFocus,
  onBookSpa,
  onAnotherVilla,
  party,
  steps,
}: {
  /** The arrows to the stays before and after this one (378). */
  steps?: ReactNode;
  /** The other bookings under this phone number on these days. */
  party?: ReactNode;
  bookingId: string | null;
  initialAction?: BookingSheetAction;
  properties: AdminProperty[];
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
  onBookSpa?: (booking: BookingDetail) => void;
  /** "+ Another villa, same dates": opens New booking with this guest; it books nothing by itself. */
  onAnotherVilla?: (booking: BookingDetail) => void;
}) {
  const booking = useQuery(api.bookings.admin.getForAdmin, useForReach(bookingId ? { bookingId } : "skip"));
  // Asked for from the id with the booking, not after it: BookingFinancials reads the same answer below.
  useQueryStatus(api.bookings.admin.bookingFinancials, bookingId ? { bookingId: bookingId as Id<"bookings"> } : "skip");
  const currentBooking = useRef(booking);
  useEffect(() => {
    currentBooking.current = booking;
    return () => { currentBooking.current = undefined; };
  }, [booking]);
  const [dirty, setDirty] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const close = async () => { if (await confirmDiscard()) onClose(); };

  const { operations } = useStaffAccess().capabilities;
  async function anotherVilla() {
    if (!(await confirmDiscard())) return;
    const latest = currentBooking.current;
    if (latest && latest._id === bookingId) onAnotherVilla?.(latest);
  }
  async function bookSpa() {
    if (!(await confirmDiscard())) return;
    const latest = currentBooking.current;
    if (latest && latest._id === bookingId && canBookStaySpa(latest)) onBookSpa?.(latest);
  }

  return (
    <Sheet open={Boolean(bookingId)} onOpenChange={(open) => { if (!open) void close(); }}>
      <SheetContent
        showCloseButton={false}
        onCloseAutoFocus={onCloseAutoFocus}
        // On the panel, not its first button: that is the arrow to another guest's stay, one Enter away.
        onOpenAutoFocus={(event) => { event.preventDefault(); if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true }); }}
        className="w-full max-w-full overflow-y-auto bg-background p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-[30rem] sm:p-5"
      >
        {booking === undefined || booking === null ? <SheetClose asChild><Button size="icon" variant="ghost" aria-label="Close" className="absolute right-3 top-3"><X aria-hidden className="size-4" /></Button></SheetClose> : null}
        {booking === undefined ? (
          <div role="status" aria-label="Loading booking" className="grid gap-5">
            <SheetTitle className="sr-only">Booking</SheetTitle>
            <div className="grid gap-2">
              <Skeleton className="h-6 w-48" />
              <Skeleton className="h-5 w-28" />
            </div>
            <div className="grid gap-3 border-y border-border py-3">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-5 w-full" />
              ))}
            </div>
          </div>
        ) : booking === null ? (
          <>
            <SheetTitle>Booking not found</SheetTitle>
            <SheetDescription>It may have been deleted.</SheetDescription>
          </>
        ) : (
          <BookingDetails
            key={booking._id}
            booking={booking}
            initialAction={initialAction}
            properties={properties}
            onDeleted={onClose}
            onDirtyChange={setDirty}
            beforeLeave={confirmDiscard}
            onBookSpa={onBookSpa && operations && canBookStaySpa(booking) ? bookSpa : undefined}
            onAnotherVilla={onAnotherVilla ? anotherVilla : undefined}
            party={party}
            steps={steps}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

type OpenDialog = "edit" | "extraNight" | "leavingEarly" | "cancel" | "noShow" | "reopen" | null;

function BookingDetails({
  booking,
  initialAction,
  properties,
  onDeleted,
  onDirtyChange,
  beforeLeave,
  onBookSpa,
  onAnotherVilla,
  party,
  steps,
}: {
  party?: ReactNode;
  steps?: ReactNode;
  booking: BookingDetail;
  initialAction?: BookingSheetAction;
  properties: AdminProperty[];
  onDeleted: () => void;
  onDirtyChange: (dirty: boolean) => void;
  beforeLeave: () => Promise<boolean>;
  onBookSpa?: () => Promise<void>;
  onAnotherVilla?: () => Promise<void>;
}) {
  const today = useResortBusinessDate();
  const lateDay = useResortBusinessDate(-LATE_ARRIVAL_MS);
  const updateBooking = useMutation(api.bookings.commands.updateBooking.updateBooking);
  const resendBookingEmails = useMutation(api.bookings.commands.resendBookingEmails.resendBookingEmails);
  const deleteBooking = useMutation(api.bookings.commands.deleteBooking.deleteBooking);
  const updateNotes = useMutation(api.bookings.commands.updateNotes.updateNotes);
  const confirm = useConfirm();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // This details instance mounts only after the booking loads. Consume a shortcut once,
  // so later live updates or closing a form never reopen it.
  const [dialog, setDialog] = useState<OpenDialog>(() =>
    initialAction === "cancel" && canCancelStay(booking) && !booking.checkoutLive ? "cancel" : null,
  );
  const [paymentShortcut] = useState<"pay" | undefined>(() =>
    initialAction === "pay" && canEditBooking(booking) && !booking.checkoutLive ? "pay" : undefined,
  );
  const savedNotes = booking.adminNotes ?? "";
  /** What staff are typing, over the note it started from. Untouched, the box follows the saved note. */
  const [draft, setDraft] = useState<{ text: string; base: string } | null>(null);
  const notes = draft?.text ?? savedNotes;
  const [notesError, setNotesError] = useState("");
  const [notesNotice, setNotesNotice] = useState("");

  // Customer profiles are company-wide data until bookings carry a branch (Customers access rule).
  const staffAccess = useStaffAccess();
  const showCustomer = canOpenCustomers(staffAccess);
  const status = hotelStatus(statusKey(booking));
  const editable = canEditBooking(booking);
  const cancelled = booking.status === "cancelled";
  const deletable =
    !booking.stayStatus && (booking.status === "pending" || booking.status === "cancelled") &&
    booking.paymentStatus !== "paid" &&
    booking.paymentStatus !== "refunded" &&
    !booking.paidAt &&
    !booking.hasStripePayment &&
    booking.money.gross === 0;
  const notesChanged = draft !== null && draft.text.trim() !== savedNotes;
  /** A colleague saved another note since typing began: staff choose, and neither text is lost silently. */
  const notesClash = notesChanged && draft.base !== savedNotes && pending !== "notes";
  // A layout effect, so a note dropped with flushSync stops guarding before the code that follows.
  useLayoutEffect(() => { onDirtyChange(notesChanged); return () => onDirtyChange(false); }, [notesChanged, onDirtyChange]);
  const villaName = (id: string) => properties.find((p) => p._id === id)?.name ?? (id === booking.propertyId ? booking.propertyName : "Another villa");

  async function act(name: string, run: () => Promise<unknown>, done = "") {
    setPending(name);
    setError("");
    setNotice("");
    try {
      await run();
      setNotice(done);
    } catch (err) {
      setError(errorText(err, "Could not update the booking."));
    } finally {
      setPending(null);
    }
  }

  async function saveNotes() {
    if (!draft || notesClash) return;
    const sent = draft.text;
    setPending("notes");
    setNotesError("");
    setNotesNotice("");
    try {
      await updateNotes({ bookingId: booking._id, notes: sent, expectedRevision: booking.revision });
      // Words typed while it saved stay, now over the note just saved.
      setDraft((now) => (now && now.text !== sent ? { text: now.text, base: sent.trim() } : null));
      setNotesNotice("Notes saved.");
    } catch (err) {
      setNotesError(errorText(err, "Could not save the notes."));
    } finally {
      setPending(null);
    }
  }

  /**
   * Before Take payment: asks about an unsaved note, then puts the saved one back, as saved when staff
   * answer. Checkout then opens like any navigation, so a note typed while it opens is asked about again.
   */
  async function discardNotes() {
    if (!(await beforeLeave())) return false;
    flushSync(() => {
      setDraft(null);
      setNotesError("");
    });
    return true;
  }

  async function remove() {
    const ok = await confirm({
      title: "Delete this booking?",
      description: "Use this for test or duplicate bookings. It is removed and its dates are released. Its last details stay in the booking history.",
      confirmLabel: "Delete booking",
      cancelLabel: "Keep stay",
      destructive: true,
    });
    if (!ok || !(await beforeLeave())) return;
    setPending("delete");
    setError("");
    try {
      await deleteBooking({ bookingId: booking._id, expectedRevision: booking.revision });
      onDeleted();
    } catch (err) {
      setError(errorText(err, "Could not delete the booking."));
      setPending(null);
    }
  }

  async function copyReference() {
    if (!booking.confirmationCode) return;
    const code = booking.confirmationCode;
    await act("reference", () => navigator.clipboard.writeText(code), `Copied ${code}.`);
  }

  async function copyPayLink() {
    if (!booking.accessToken) return;
    const link = payLink(booking._id, booking.accessToken);
    await act("copy", () => navigator.clipboard.writeText(link), "Pay link copied.");
  }

  return (
    <div className="grid gap-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-[min(6.5rem,100%)] flex-1">
          <p className="mb-1 text-xs text-muted-foreground">Villa stay</p>
          <SheetTitle className="text-balance font-serif text-2xl font-semibold">{booking.guestName}</SheetTitle>
          <TabTitle record={firstName(booking.guestName)} />
          <SheetDescription className="mt-2 flex flex-wrap items-center gap-2"><StatusBadge {...status} /></SheetDescription>
        </div>
        <div className="flex flex-wrap items-center gap-0.5">
          {steps}
          {editable ? (
            <DisabledReason reason={booking.checkoutLive && CHECKOUT_LIVE}>
              <Button variant="ghost" size="icon" aria-label="Edit stay" onClick={() => setDialog("edit")} disabled={pending !== null || booking.checkoutLive}>
                <Pencil aria-hidden className="size-4" />
              </Button>
            </DisabledReason>
          ) : null}
          <MoreMenu
            label="More booking actions"
            disabled={pending !== null}
            items={[
              { label: "Copy pay link", onSelect: () => void copyPayLink(), hidden: !booking.accessToken },
              { label: "Copy reference", onSelect: () => void copyReference(), hidden: !booking.confirmationCode },
              { label: "Leaving early", onSelect: () => setDialog("leavingEarly"), hidden: !canLeaveEarly(booking, today), disabled: booking.checkoutLive || !staffAccess.capabilities.approve,
                ...(staffAccess.capabilities.approve ? {} : { description: "Ask someone who approves refunds." }) },
              { label: "Cancel stay", onSelect: () => setDialog("cancel"), destructive: true, hidden: !canCancelStay(booking), disabled: booking.checkoutLive },
              { label: "Delete booking", onSelect: () => void remove(), destructive: true, hidden: !deletable || !staffAccess.capabilities.operations },
            ]}
          />
          <SheetClose asChild><Button size="icon" variant="ghost" aria-label="Close"><X aria-hidden className="size-4" /></Button></SheetClose>
        </div>
      </header>
      {party}
      {booking.status === "confirmed" && booking.confirmationDeliveries?.length ? (
        <section className="grid gap-1" aria-label="Confirmation emails">
          <h3 className="text-sm font-medium">Confirmation emails</h3>
          {booking.confirmationDeliveries.map(delivery => {
            const { recipient, status, issue, generation, attempt } = delivery;
            const label = recipient === "guest" ? "Guest" : "Owner";
            const busy = status === "queued" || status === "sending";
            const statusText = { queued: "Queued", sending: "Sending", accepted: "Accepted by email provider", failed: "Failed",
              review: "Check provider history", unknown: "Previously queued · outcome unknown", unsent: "Not queued" }[status];
            const action = status === "accepted" ? "Send another copy" : status === "review" || status === "unknown" ? "Review and send" : status === "failed" ? "Retry" : "Send";
            return <div key={recipient} className="flex items-center justify-between gap-3">
              <div className="min-w-0 text-sm"><p className={status === "failed" ? "text-destructive" : undefined}>{label} · {statusText}</p>{issue && <p className="text-xs text-muted-foreground">{issue}</p>}</div>
              {!busy && <Button size="sm" variant="ghost" className="-me-3" disabled={pending !== null} aria-label={`${action} · ${label}`} onClick={() => void act("resend", async () => {
                if (status === "accepted" || status === "review" || status === "unknown") {
                  const ok = await confirm({ title: `Send another ${recipient} confirmation?`, description: "Check the email provider’s history first. This sends a new copy even if a previous email was accepted.", confirmLabel: "Send new copy", cancelLabel: "Keep existing" });
                  if (!ok) return;
                }
                await resendBookingEmails({ bookingId: booking._id, recipient, expectedGeneration: generation, expectedAttempt: attempt, providerChecked: status === "review" || status === "unknown" });
              })}>{action}</Button>}
            </div>;
          })}
        </section>
      ) : null}
      <StayStatusPanel stay={booking} beforeTakePayment={discardNotes} onNoShow={didNotArrive(booking, lateDay) ? () => setDialog("noShow") : undefined}>
        <HeldForGuest until={booking.heldUntil} payingUntil={booking.payingUntil} />
      </StayStatusPanel>

      <div className="-ms-4 flex flex-wrap items-center gap-2 empty:hidden">
        {editable && booking.status === "pending" ? (
          <Button
            variant="ghost"
            onClick={() => act("confirm", () => updateBooking({ bookingId: booking._id, action: "confirm", expectedRevision: booking.revision }), booking.notifyByDefault && booking.guestEmail ? "Confirmed. The guest is emailed." : "Confirmed.")}
            disabled={pending !== null}
          >
            {pending === "confirm" ? <Spinner className="text-current" /> : null}
            Confirm
          </Button>
        ) : null}
        {cancelled ? (
          <Button variant="ghost" onClick={() => setDialog("reopen")} disabled={pending !== null}>
            Reopen
          </Button>
        ) : null}
        {pending === "resend" || pending === "delete" || pending === "copy" || pending === "reference" ? <Spinner label="Working" /> : null}

      </div>

      <BookingFinancials
        booking={booking}
        initialAction={paymentShortcut}
        justBooked={initialAction === "created"}
        villaName={villaName}
        beforeTakePayment={discardNotes}
        orders={
          <BookingOrders
            source={{ bookingId: booking._id }}
            currency={booking.currency}
            closed={cancelled || booking.paymentStatus === "failed"}
            history
          />
        }
      >
      <StaySpaVisits bookingId={booking._id} guestName={booking.guestName} />
      <StayExtras extras={booking.extras ?? []} forOthers={booking.extrasForOthers} complete={booking.spaComplete} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-muted-foreground">{notice}</p> : null}
      {editable && booking.status === "pending" && booking.historical && booking.guestEmail ? (
        <p className="text-xs text-muted-foreground">
          {booking.notifyByDefault ? "Confirming emails the guest." : "Confirming this past stay won’t email the guest."}
        </p>
      ) : null}
      {!editable ? <p className="text-xs text-muted-foreground">Reopen a cancelled booking to change it.</p> : null}

      <dl className="divide-y divide-border border-t border-border">
        <Detail label="Villa">
          {booking.propertyName}
          {booking.propertyStatus !== "active" ? <span className="block text-muted-foreground">Villa is {booking.propertyStatus}</span> : null}
        </Detail>
        <Detail label="Stay">
          {displayDate(booking.checkIn)} → {displayDate(booking.checkOut)}
          <span className="block text-muted-foreground">
            {booking.nights} {booking.nights === 1 ? "night" : "nights"} · {booking.guests}{" "}
            {booking.guests === 1 ? "guest" : "guests"}
          </span>
          {/* One row of words to press, in line with the dates above them. */}
          <span className="-ms-3 -mb-2 flex flex-wrap items-center empty:hidden">
          {stayToday(booking, today) ? (
            <PageLink target={{ visit: visitKey({ kind: "stay", bookingId: booking._id, date: today }) }} off={null}>
              {href => <ButtonLink href={href} variant="ghost" size="sm">Open visit</ButtonLink>}
            </PageLink>
          ) : null}
          {onBookSpa ? (
            <Button size="sm" variant="ghost" disabled={pending !== null} onClick={() => void onBookSpa()}>
              Book spa
            </Button>
          ) : null}
          {editable && booking.stayStatus !== "checked_out" ? (
            <DisabledReason reason={booking.checkoutLive && CHECKOUT_LIVE}>
              <Button size="sm" variant="ghost" disabled={pending !== null || booking.checkoutLive} onClick={() => setDialog("extraNight")}>
                +1 night
              </Button>
            </DisabledReason>
          ) : null}
          {onAnotherVilla && !booking.contactHidden && booking.status !== "cancelled" && booking.checkIn >= today ? (
            <Button size="sm" variant="ghost" className="h-11 max-w-full shrink whitespace-normal" disabled={pending !== null} onClick={() => void onAnotherVilla()}>
              + Another villa, same dates
            </Button>
          ) : null}
          </span>
        </Detail>
        {booking.contactHidden ? <Detail label="Contact"><span className="text-muted-foreground">{CONTACT_NOT_SHOWN}</span></Detail> : <>
        {booking.guestPhone ? <Detail label="Phone"><a className="-my-3 inline-flex min-h-11 max-w-full items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`tel:${booking.guestPhone}`}>{booking.guestPhone}</a></Detail> : null}
        <Detail label="Email">
          {booking.guestEmail ? <a className="-my-3 inline-flex min-h-11 max-w-full items-center rounded underline decoration-muted-foreground/40 underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring" href={`mailto:${booking.guestEmail}`}>{booking.guestEmail}</a> : "—"}
          {booking.guestEmail && booking.guestEmailsOff ? <span className="block text-muted-foreground">Entered without guest emails</span> : null}
        </Detail>
        </>}
        <Detail label="Source">
          {sourceLabel(booking.source)}
          <BookingMarketingSource attribution={booking.marketingAttribution} resultsLink={staffAccess.capabilities.marketing} />
          {booking.source === "admin" ? <span className="mt-1.5 block"><span className="text-[0.8125rem] text-muted-foreground">Booked through</span> <span className="font-medium wrap-anywhere">{throughText(booking.bookedThrough, booking.agentName)}</span></span> : null}
          {hasTrackedLink(booking) ? null : <BookingHeardFrom bookingId={booking._id} heardFrom={booking.heardFrom} />}
        </Detail>
        <Detail label="Created">
          {staffDateTime(booking.createdAt)}
          {booking.createdBy ? <span className="block text-muted-foreground">by {staffLabel(booking.createdBy)}</span> : null}
        </Detail>
        {cancelled && booking.cancelledAt ? (
          <Detail label={booking.noShow ? "No-show" : "Cancelled"}>
            {staffDateTime(booking.cancelledAt)}
            <span className="block text-muted-foreground">
              {booking.cancelledBy ? `by ${staffLabel(booking.cancelledBy)}` : ""}
              {booking.cancelReason ? ` · ${booking.cancelReason}` : ""}
            </span>
            {booking.cancellationException ? (
              <span className="block text-muted-foreground" data-testid="booking-cancellation-exception">
                Policy exception by {staffLabel(booking.cancellationException.by)}: {booking.cancellationException.reason}
              </span>
            ) : null}
          </Detail>
        ) : null}
        <Detail label="Booking terms"><BookingTermsAccepted booking={booking} /></Detail>
        <WhatsappYesRow record={{ bookingId: booking._id }} />
      </dl>

      {staffAccess.capabilities.guestRegistration ? (
        <InlineErrorBoundary resetKey={booking._id} message="Couldn’t load staying guests.">
          <StayingGuests
            key={booking.propertyId}
            target={{ bookingId: booking._id, propertyId: booking.propertyId }}
            villa={booking.propertyName}
            reference={booking.confirmationCode || booking._id}
          />
        </InlineErrorBoundary>
      ) : null}

      <InlineErrorBoundary resetKey={booking._id} message="Couldn't load the messages.">
        <SubjectMessages subjectType="stay" subjectId={booking._id} />
      </InlineErrorBoundary>

      {showCustomer ? (
        <section className="grid gap-2 border-t border-border pt-4">
          <h3 className="text-[0.8125rem] text-muted-foreground">Customer (staying guest)</h3>
          <InlineErrorBoundary resetKey={booking._id} message="Couldn't load this stay's customer. Try again.">
            <BookingGuestCustomer bookingId={booking._id} guest={{ name: booking.guestName, phone: booking.guestPhone, email: booking.guestEmail ?? null }} />
          </InlineErrorBoundary>
        </section>
      ) : null}

      {booking.contactHidden ? null : <div className="grid gap-2 border-t border-border pt-4">
        <Label className="text-[0.8125rem] text-muted-foreground" htmlFor="booking-notes">Notes (staff only)</Label>
        <Textarea
          id="booking-notes"
          value={notes}
          maxLength={2000}
          onChange={(event) => {
            const text = event.target.value;
            // Typed back to the saved note is untouched again, so it follows the next change.
            setDraft((now) => (text === savedNotes ? null : { text, base: now?.base ?? savedNotes }));
            setNotesNotice("");
          }}
          placeholder="Arrival time, requests…"
          aria-keyshortcuts="Control+Enter Meta+Enter"
          onKeyDown={(event) => {
            // Ctrl/⌘ + Enter saves, so a keyboard needn't leave the note for the button; a held key saves once.
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.repeat && notesChanged && !notesClash && pending === null) {
              event.preventDefault();
              void saveNotes();
            }
          }}
          className="min-h-20 field-sizing-content"
        />
        {notesClash ? (
          <div role="alert" className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100">
            <p className="font-medium">Note changed just now</p>
            <p className="whitespace-pre-wrap wrap-anywhere">{savedNotes ? <>Saved: {savedNotes}</> : "The saved note is now empty."}</p>
            <p>Yours is still in the box, not saved.</p>
            <div className="-mx-3 flex flex-wrap">
              {savedNotes ? <Button size="sm" variant="ghost" onClick={() => setDraft({ text: `${savedNotes}\n${draft.text}`, base: savedNotes })}>Keep both</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => setDraft({ text: draft.text, base: savedNotes })}>Keep mine</Button>
              <Button size="sm" variant="ghost" onClick={() => { setDraft(null); setNotesError(""); }}>Use the saved note</Button>
            </div>
          </div>
        ) : notesError ? <p role="alert" className="text-sm text-destructive">{notesError}</p> : null}
        {notesChanged && !notesClash ? (
          <Button size="sm" variant="ghost" className="-ms-3 justify-self-start" disabled={pending !== null} onClick={saveNotes}>
            {pending === "notes" ? <Spinner className="text-current" /> : null}
            Save notes
          </Button>
        ) : null}
        {notesNotice ? <p role="status" className="text-sm text-muted-foreground">{notesNotice}</p> : null}
      </div>}
      </BookingFinancials>

      {dialog === "edit" || dialog === "extraNight" ? <EditBookingDialog booking={booking} properties={properties} checkOut={dialog === "extraNight" ? addDaysIso(booking.checkOut, 1) : undefined} onClose={() => setDialog(null)} /> : null}
      {dialog === "leavingEarly" ? <LeavingEarlyDialog booking={booking} properties={properties} onClose={() => setDialog(null)} /> : null}
      {dialog === "cancel" || dialog === "noShow" ? <CancelStayDialog booking={booking} noShow={dialog === "noShow"} onClose={() => setDialog(null)} /> : null}
      {dialog === "reopen" ? <ReopenBookingDialog booking={booking} onClose={() => setDialog(null)} /> : null}
    </div>
  );
}

export function EditBookingDialog({
  booking,
  properties,
  checkOut = booking.checkOut,
  onClose,
}: {
  booking: BookingDetail;
  properties: AdminProperty[];
  /** Another check-out day already chosen: "+1 night". */
  checkOut?: string;
  onClose: () => void;
}) {
  const editBooking = useMutation(api.bookings.commands.editBooking.editBooking);
  /** The revision this edit was reviewed against; a change made meanwhile is refused, not overwritten. */
  const [original] = useState(booking);
  const [revision] = useState(booking.revision);
  const [propertyId, setPropertyId] = useState<string>(booking.propertyId);
  const [opening] = useState({ checkIn: booking.checkIn, checkOut });
  const [dates, setDates] = useState(opening);
  const [guests, setGuests] = useState(String(booking.guests));
  const [guestName, setGuestName] = useState(booking.guestName);
  const [guestPhone, setGuestPhone] = useState(booking.guestPhone);
  const [guestEmail, setGuestEmail] = useState(booking.guestEmail ?? "");
  const { approve } = useStaffAccess().capabilities;
  const [custom, setCustom] = useState(Boolean(booking.priceOverride));
  /** The custom total as typed; until then it follows the agreed price, or what the stay costs without one. */
  const [typedTotal, setTypedTotal] = useState<string | null>(null);
  const [nightChoice, setNightChoice] = useState<NightChoice>("change");
  /** The added or removed nights' price as typed, for that many nights: other dates ask again. */
  const [typedNights, setTypedNights] = useState<{ nights: number; text: string } | null>(null);
  const [typedReason, setCustomReason] = useState(booking.priceOverride?.reason ?? "");
  const [firstThrough] = useState<Through>({ through: booking.bookedThrough ?? null, agent: booking.agentName ?? "" });
  const [through, setThrough] = useState(firstThrough);
  const throughChanged = through.through !== firstThrough.through || through.agent.trim() !== firstThrough.agent;
  // A price agreed with an agent says so by itself.
  const customReason = typedReason.trim() ? typedReason : agreedWith(through);
  const [villaReason, setVillaReason] = useState("");
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(null);
  // What the guest is written to today; only a change is saved.
  const [language, setLanguage] = useState<MessageLanguage | undefined>(booking.guestLocale);
  const languageChanged = language !== original.guestLocale;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const dirty = languageChanged || throughChanged || propertyId !== original.propertyId || dates.checkIn !== opening.checkIn || dates.checkOut !== opening.checkOut || guests !== String(original.guests) || guestName !== original.guestName || guestPhone !== original.guestPhone || guestEmail !== (original.guestEmail ?? "") || custom !== Boolean(original.priceOverride) || typedTotal !== null || typedNights !== null || nightChoice !== "change" || typedReason !== (original.priceOverride?.reason ?? "") || Boolean(villaReason) || notifyChoice !== null;
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const close = async () => { if (!saving && await confirmDiscard()) onClose(); };

  const historicalStay = dates.checkIn < serverTodayIso();
  // Archived villas are offered only to record a stay that started in the past.
  const villas = properties.filter((p) => p.status === "active" || p._id === booking.propertyId || (historicalStay && p.status === "archived"));
  const property = properties.find((p) => p._id === propertyId);
  const availability = useAdminBookingDates(property?._id, dates, booking._id);
  const { conflicts } = availability;

  const stayChanged =
    propertyId !== booking.propertyId || dates.checkIn !== booking.checkIn || dates.checkOut !== booking.checkOut;
  const nights = nightsBetweenIso(dates.checkIn, dates.checkOut);
  const guestCount = Number(guests);
  // The server prices the edit with the same policy editBooking saves (coupon version, direct
  // fallback). With a custom price on the stay it quotes the price once that's removed.
  const quote = useBookingEditQuote(
    property && nights > 0 && Number.isInteger(guestCount) && guestCount >= 1
      ? {
          bookingId: booking._id,
          propertySlug: property.slug,
          checkIn: dates.checkIn,
          checkOut: dates.checkOut,
          guests: guestCount,
          ...(booking.priceOverride ? { clearPriceOverride: true } : {}),
        }
      : null,
  );
  const moving = useMovingGuests(quote);
  const villaPrice = quote.status === "ready" && quote.quote.currency === booking.currency ? quote.quote.total : booking.total;
  const customTotal = typedTotal ?? amountText(original.priceOverride?.total ?? villaPrice);
  const baseAmount = parseAmount(customTotal);
  // A price agreed for the booked nights says nothing about more or fewer of them, so it is asked, never assumed.
  const nightsChanged = original.priceOverride && custom && nights > 0 ? nights - original.nights : 0;
  const nightsText = typedNights?.nights === nights ? typedNights.text : amountText(agreedNightsPrice(baseAmount ?? 0, original.nights, nightsChanged));
  const nightsAmount = parseAmount(nightsText);
  const customAmount = !nightsChanged || nightChoice === "keep" || baseAmount === null ? baseAmount
    : nightsAmount === null ? null : baseAmount + Math.sign(nightsChanged) * nightsAmount;
  const customProblem = custom && (customAmount === null || customAmount < 0) ? nightsChanged ? "Enter a price for the nights, at most 2 decimals and not more than the stay." : "Enter a price, at most 2 decimals." : custom && !customReason.trim() ? "Add the reason for the custom price." : null;
  const price = bookingEditPrice({
    current: { total: booking.total, currency: booking.currency, promotionCode: bookingPromotion(booking)?.code },
    custom: custom ? customAmount : undefined,
    quote,
  });
  const newTotal = price.kind === "changed" ? price.total : booking.total;
  const sameCurrency = price.kind !== "changed" || price.currency === booking.currency;
  /** Save waits for the quote: staff confirm the price editBooking will actually write, and it refuses any other. */
  const expectedPrice = reviewedPrice(price);
  // A custom total nobody typed yet follows the quote, so it can't be saved while the quote is still on its way.
  // As the server asks: nights a guest in the villa gives up make the stay cheaper.
  const needsApprover = !approve && booking.stayStatus === "checked_in" && propertyId === booking.propertyId && nights < booking.nights && newTotal < booking.total;
  const priceBlocked = !expectedPrice || needsApprover || (custom && !original.priceOverride && typedTotal === null && quote.status === "loading");
  const paid = paidForPreview(booking);
  const balance = paid !== undefined && sameCurrency ? balanceText(newTotal, booking, booking.currency) : null;
  const archivedVilla = stayChanged && property?.status === "archived";
  const priceChanged = custom
    ? customAmount !== booking.priceOverride?.total || customReason.trim() !== (booking.priceOverride?.reason ?? "") || stayChanged
    : Boolean(booking.priceOverride);
  const guestFacing = stayChanged || Number(guests) !== booking.guests || newTotal !== booking.total;
  const notify = notifyChoice ?? notifyDefault({ checkIn: dates.checkIn, guestEmailsOff: booking.guestEmailsOff });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!availability.canSubmit || saving || customProblem || priceBlocked || moving.blocked || (archivedVilla && !villaReason.trim())) return;
    setSaving(true);
    setError("");
    try {
      await editBooking({
        bookingId: booking._id,
        expectedRevision: revision,
        propertyId: propertyId as Id<"properties">,
        checkIn: dates.checkIn,
        checkOut: dates.checkOut,
        guests: Number(guests),
        guestName,
        guestPhone,
        guestEmail: guestEmail.trim() || undefined,
        notifyGuest: notify,
        expectedPrice,
        ...moving.args,
        ...(languageChanged ? { guestLocale: language } : {}),
        ...(throughChanged ? { bookedThrough: through.through, agentName: through.agent } : {}),
        ...(quote.status === "ready" && quote.quote.rangeOffer ? { expectedRangeVersion: quote.quote.rangeOffer.version } : {}),
        ...(priceChanged ? { priceOverride: custom ? { total: customAmount!, reason: customReason } : null } : {}),
        ...(archivedVilla ? { archivedVillaReason: villaReason } : {}),
      });
      onClose();
    } catch (err) {
      setError(errorText(err, "Could not save the booking."));
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open || saving ? undefined : void close())}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-4 overflow-hidden pb-0 max-md:pb-0 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl font-semibold">Edit booking</DialogTitle>
          <DialogDescription>
            {booking.rangeOffer ? "Changing the stay dates issues a new offer using the original nightly terms and credits any funds already received." : "Booked nights keep their price; new nights take today’s. Another villa has its own price."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-col">
          {/* The fields scroll; Save stays in view below them. */}
          {/* A plain div does the scrolling: a fieldset doesn't reliably scroll or clip, so the total stayed out of reach. */}
          <div data-testid="edit-booking-fields" className="relative -mx-6 min-h-0 min-w-0 overflow-y-auto overscroll-contain px-6 pb-4">
          <fieldset disabled={saving} className="grid min-w-0 gap-4 border-0">
          <div className="grid gap-2">
            <Label id="edit-villa-label" htmlFor="edit-villa">Villa</Label>
            <VillaPicker id="edit-villa" labelId="edit-villa-label" properties={villas} value={propertyId} onChange={setPropertyId} disabled={saving} />
          </div>
          {archivedVilla ? (
            <div className="grid gap-2">
              <Label htmlFor="eb-villa-reason">This villa is archived. Why record this past stay in it? (required)</Label>
              <Input id="eb-villa-reason" maxLength={500} value={villaReason} onChange={(e) => setVillaReason(e.target.value)} required />
            </div>
          ) : null}
          <BookingRangePicker
            checkIn={dates.checkIn}
            checkOut={dates.checkOut}
            onChange={setDates}
            isDateDisabled={availability.isDateDisabled}
            unavailableDates={availability.blockedDates}
            onMonthChange={availability.onMonthChange}
            markPastUnavailable
            clearable={false}
          />
          <BookingAvailabilityNotice {...availability} />
          {conflicts ? (
            <>
              <p className="text-sm text-destructive">These dates overlap another booking or block.</p>
              <HeldDates propertyId={propertyId as Id<"properties">} checkIn={dates.checkIn} checkOut={dates.checkOut} excludeBookingId={booking._id} />
            </>
          ) : null}
          {nightsChanged ? (
            <CustomNightsChoice
              changed={nightsChanged}
              base={baseAmount ?? 0}
              currency={booking.currency}
              choice={nightChoice}
              onChoice={setNightChoice}
              amount={nightsText}
              onAmount={(text) => setTypedNights({ nights, text })}
              invalid={nightChoice === "change" && (nightsAmount === null || (customAmount ?? 0) < 0)}
              villaRate={property && property.currency === booking.currency ? calculateDirectQuote(property, 1).directTotal : undefined}
              disabled={saving}
            />
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
            <div className="grid content-start gap-2">
              <Label htmlFor="eb-name">Guest name</Label>
              <Input id="eb-name" value={guestName} onChange={(e) => setGuestName(e.target.value)} required />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="eb-guests">Guests</Label>
              <GuestCountField id="eb-guests" value={guests} max={property ? capacityFor(property, { staff: true }) : undefined} onChange={setGuests} describedBy={property ? "eb-guests-hint" : undefined} />
              {property ? <p id="eb-guests-hint" className="text-xs text-muted-foreground">Max {staffCapacityLabel(property)}</p> : null}
            </div>
          </div>
          {booking.contactHidden ? <p className="text-sm text-muted-foreground">{CONTACT_NOT_SHOWN} Saving keeps them.</p> : <>
          <div className="grid gap-2">
            <Label htmlFor="eb-phone">Phone (optional)</Label>
            <Input id="eb-phone" type="tel" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="eb-email">Email (optional)</Label>
            <Input id="eb-email" type="email" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} />
          </div>
          </>}
          <GuestLanguageField id="eb-language" value={language} onChange={setLanguage} noticed={original.noticedLocale} emails disabled={saving} />
          {booking.source === "admin" ? <BookedThroughField id="eb-through" value={through} onChange={setThrough} disabled={saving} /> : null}

          {!booking.rangeOffer && (approve || booking.priceOverride) && <div className="grid gap-3">
            <label htmlFor="eb-custom" className="flex min-h-11 items-center justify-between text-sm font-medium">
              Custom price
              <Switch id="eb-custom" checked={custom} disabled={saving || !approve} onCheckedChange={setCustom} />
            </label>
            {custom ? (
              <>
                {/* With nights added or taken off, the question beside the dates sets the total. */}
                {nightsChanged ? null : <div className="grid gap-2">
                  <Label htmlFor="eb-custom-total">Stay total ({booking.currency})</Label>
                  <Input id="eb-custom-total" inputMode="decimal" value={customTotal} onChange={(e) => setTypedTotal(e.target.value)} aria-invalid={customAmount === null} />
                  <p className="text-xs text-muted-foreground">
                    {quote.status === "ready"
                      ? `Without a custom price: ${formatMoney(quote.quote.total, quote.quote.currency)}.`
                      : quote.status === "loading"
                        ? "Checking the price without a custom price…"
                        : null}
                  </p>
                </div>}
                <div className="grid gap-2">
                  <Label htmlFor="eb-custom-reason">Reason (required)</Label>
                  <Input id="eb-custom-reason" maxLength={500} value={typedReason} onChange={(e) => setCustomReason(e.target.value)} placeholder={agreedWith(through) || "Negotiated rate, long-stay discount…"} />
                </div>
              </>
            ) : booking.priceOverride ? (
              <p className="text-xs text-muted-foreground">Saving returns this stay to the villa rate.</p>
            ) : null}
          </div>}

          {property ? <MovingGuests id="eb-move-guests" moving={moving} villa={property.name} disabled={saving} /> : null}
          <div className="border-t border-border pt-4 text-sm">
            {property && propertyId !== booking.propertyId ? <p className="mb-1 font-medium">{booking.propertyName} → {property.name}</p> : null}
            {quote.status === "ready" && (quote.quote.rangeOffer || (booking.rangeOffer && !booking.rangeFinal)) ? (
              <StayRangeSummary offer={quote.quote.rangeOffer ?? booking.rangeOffer!} />
            ) : price.kind === "changed" ? (
              <>
                <p className="font-medium">
                  New total {formatMoney(price.total, price.currency)}{" "}
                  <span className="font-normal text-muted-foreground">
                    (was {formatMoney(booking.total, booking.currency)}
                    {price.difference ? `, ${price.difference > 0 ? "+" : "−"}${formatMoney(Math.abs(price.difference), booking.currency)}` : ""})
                  </span>
                </p>
                {price.note ? <p data-testid="edit-price-coupon" className="text-muted-foreground">{price.note}</p> : null}
                <p className="text-muted-foreground">
                  {nights} {nights === 1 ? "night" : "nights"}{!custom && propertyId !== booking.propertyId && property ? ` at ${property.name}’s rate now` : ""}
                </p>
                {!custom && quote.status === "ready" ? <StayNightPrices nights={quote.quote.nights} currency={price.currency} /> : null}
              </>
            ) : price.kind === "loading" ? (
              <p className="flex items-center gap-2 text-muted-foreground" aria-live="polite">
                <Spinner className="text-current" /> Checking the price…
              </p>
            ) : price.kind === "error" ? (
              <p role="alert" className="text-destructive">{price.message}</p>
            ) : price.kind === "idle" ? (
              <p className="text-muted-foreground">Choose the dates and guests to see the price.</p>
            ) : (
              <>
                <p className="text-muted-foreground">Price unchanged: {formatMoney(booking.total, booking.currency)}</p>
                {!custom && stayChanged && quote.status === "ready" ? <StayNightPrices nights={quote.quote.nights} currency={booking.currency} /> : null}
              </>
            )}
            {booking.rangeOffer && paid !== undefined && (stayChanged || !booking.rangeFinal) ? (
              <p className="mt-1 text-muted-foreground">Retained payment credit {formatMoney(paid, booking.currency)}.</p>
            ) : paid !== undefined && (custom || price.kind === "changed" || price.kind === "unchanged") && sameCurrency ? (
              <p className="mt-1 text-muted-foreground">
                Guest paid {formatMoney(paid, booking.currency)}.{" "}
                {balance ? <span className={`font-medium ${balance.tone}`}>{balance.text}</span> : "Fully paid."}
                {balance && newTotal < (paid ?? 0) ? " Record the refund once you give it back." : ""}
              </p>
            ) : null}
            {needsApprover ? <p role="alert" className="mt-1 text-destructive">The guest is checked in, so a lower price needs someone who approves refunds. Ask a manager.</p> : null}
          </div>

          {guestFacing ? (
            <NotifyGuestField id="eb-notify" guestEmail={guestEmail.trim()} hidden={booking.contactHidden} checked={notify} onChange={setNotifyChoice} action="this change" none={null}
              news={{ bookingId: booking._id, message: "changed", ...(booking.contactHidden ? {} : { email: guestEmail, phone: guestPhone }) }} />
          ) : null}

          {customProblem ? <p className={cn("text-sm text-destructive")}>{customProblem}</p> : null}
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          </fieldset>
          </div>
          <DialogFooter className="-mx-6 shrink-0 border-t border-border bg-card px-6 pt-3 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
            <Button type="submit" disabled={saving || !availability.canSubmit || Boolean(customProblem) || priceBlocked || moving.blocked || (archivedVilla && !villaReason.trim())}>
              {saving ? <Spinner className="text-current" /> : null}
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
