import { paidOnText } from "./site-guests/paid-on";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
type AdminBooking = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.bookings.admin.listForAdmin>["bookings"][number];
import type { FunctionReturnType } from "convex/server";
import { useState, type ReactNode } from "react";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Button } from "@/components/ui/button";
import { MoreMenu } from "@/components/ui/more-menu";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { StatusBadge } from "./StatusBadge";
import { DisabledReason } from "./DisabledReason";
import { useStaffAccess } from "./staff-access";
import { formatMoney } from "@/shared/format";
import { useStayCheckout } from "./stay-spa";
import { HeldForGuest } from "./HeldForGuest";
import { BookedOnBill } from "./BookedOnBill";
import {
  canBookStaySpa,
  canCancelStay,
  canEditBooking,
  displayDate,
  hotelStatus,
  payLink,
  bookedAhead,
  checkoutDue,
  serverTodayIso,
  statusKey,
} from "./admin-bookings-shared";
import { canLeaveEarly } from "./leaving-early";
import { isAhead, MOST_NIGHTS } from "@/lib/admin/in-hand/nights";

export type QuickTarget = { booking: AdminBooking; rect: { left: number; top: number; width: number; height: number } };
type BookingDetail = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;

/** Each popover button finishes its job: its own dialog, checkout, or the new appointment. */
export type QuickAction =
  | { kind: "pay"; booking: BookingDetail }
  | { kind: "cancel"; booking: BookingDetail }
  | { kind: "leave"; booking: BookingDetail }
  | { kind: "move" | "block" | "bookSpa"; booking: AdminBooking };

const CHECKOUT_LIVE = "Wait for the guest's Stripe checkout to finish or expire.";

/**
 * Popover on a calendar booking chip: Take payment (the stay's balance with its unpaid spa, at
 * checkout), Move, Book spa and Details, and under them one more night; Record payment…, Copy pay link, Copy reference,
 * Leaving early…, Block nights… and Cancel stay sit in ⋯ and open their own dialogs. Results are reported through
 * `onNotice` because the popover closes before the action runs.
 */
export function BookingQuickActions({
  target,
  villaName,
  onClose,
  onOpenDetails,
  onAction,
  onNotice,
  night,
  children,
}: {
  target: QuickTarget;
  villaName: string;
  onClose: () => void;
  onOpenDetails: () => void;
  onAction: (action: QuickAction) => void;
  onNotice: (notice: { text: string; error?: boolean }) => void;
  /** "1 more night", for a stay that can get longer. */
  night?: ReactNode;
  /** The rest of the party, when there is one. */
  children?: ReactNode;
}) {
  const { booking, rect } = target;
  const detail = useQuery(api.bookings.admin.getForAdmin, useForReach({ bookingId: booking._id }));
  const updateBooking = useMutation(api.bookings.commands.updateBooking.updateBooking);
  const editable = canEditBooking(booking);
  const openCheckout = useStayCheckout();
  const [opening, setOpening] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const status = hotelStatus(statusKey(booking));
  const checkoutLive = Boolean(detail?.checkoutLive);
  const owed = detail && editable && detail.paymentStatus !== "failed" ? detail.money.owed : 0;
  const canPay = owed > 0;
  const due = detail ? checkoutDue(detail) : 0;
  const today = serverTodayIso(), ahead = isAhead(booking, today);
  const { approve, operations } = useStaffAccess().capabilities, canBookSpa = operations && canBookStaySpa(booking);

  async function run(work: () => Promise<unknown>, done: string) {
    onClose();
    try {
      await work();
      onNotice({ text: done });
    } catch (err) {
      onNotice({ text: errorText(err, "Could not update the booking."), error: true });
    }
  }

  async function checkout() {
    if (opening) return;
    setOpening(true);
    setProblems([]);
    try {
      const found = await openCheckout(booking._id);
      if (found.length) setProblems(found);
    } catch (err) {
      setProblems([errorText(err, "Couldn't open checkout for this stay.")]);
    } finally {
      setOpening(false);
    }
  }

  /** The dialogs of Cancel and Leaving early say what happens to the money and to the stay's spa bookings. */
  function end(kind: "cancel" | "leave") {
    if (!detail || checkoutLive) return;
    onClose();
    onAction({ kind, booking: detail });
  }
  function start(kind: "move" | "block" | "bookSpa") {
    onClose();
    onAction({ kind, booking });
  }

  return (
    <Popover open onOpenChange={(open) => (open || opening ? undefined : onClose())}>
      <PopoverAnchor asChild>
        <span aria-hidden className="pointer-events-none fixed" style={rect} />
      </PopoverAnchor>
      <PopoverContent align="start" collisionPadding={8} className="w-80 overflow-visible p-0 font-sans tabular-nums" aria-label={`Booking for ${booking.guestName}`}>
        {/* What is taller than the screen scrolls in here, so the ⋯ menu, which opens from the window itself, isn't cut. */}
        <div className="grid max-h-(--radix-popover-content-available-height) gap-4 overflow-y-auto rounded-xl p-4">
        <div>
          <p className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-foreground">
            {booking.guestName}
            <StatusBadge {...status} />
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {villaName} · {displayDate(booking.checkIn)} → {displayDate(booking.checkOut)} · {booking.nights}{" "}
            {booking.nights === 1 ? "night" : "nights"}{paidOnText(booking) ? ` · ${paidOnText(booking)}` : ""}
          </p>
        </div>
        <HeldForGuest until={booking.heldUntil} payingUntil={booking.payingUntil} />
        <div className="grid gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          {editable && booking.status === "pending" ? (
            <Button
              size="sm"
              variant={due > 0 ? "ghost" : "default"}
              onClick={() =>
                run(() => updateBooking({ bookingId: booking._id, action: "confirm", expectedRevision: booking.revision }), `${booking.guestName}: confirmed.`)
              }
            >
              Confirm
            </Button>
          ) : null}
          {editable && (due > 0 || detail === undefined) ? (
            <DisabledReason reason={checkoutLive && CHECKOUT_LIVE}>
              <Button size="sm" disabled={!detail || checkoutLive || opening} onClick={() => void checkout()}>
                {opening || !detail ? <Spinner className="text-current" /> : null}
                {detail ? `Take payment ${formatMoney(due, booking.currency)}` : "Take payment"}
              </Button>
            </DisabledReason>
          ) : null}
        </div>
        <div className="-mx-1.5 flex flex-wrap items-center">
          {ahead && booking.nights <= MOST_NIGHTS ? <Button size="sm" variant="ghost" className="px-2" onClick={() => start("move")}>Move</Button> : null}
          {canBookSpa ? <Button size="sm" variant="ghost" className="px-2" onClick={() => start("bookSpa")}>Book spa</Button> : null}
          <Button
            size="sm"
            variant="ghost"
            className="px-2"
            onClick={() => {
              onClose();
              onOpenDetails();
            }}
          >
            Details
          </Button>
          <MoreMenu
            label="More stay actions"
            className="ms-auto size-9"
            items={[
              {
                label: "Record payment…",
                hidden: !canPay || !detail,
                disabled: checkoutLive,
                onSelect: () => {
                  if (!detail) return;
                  onClose();
                  onAction({ kind: "pay", booking: detail });
                },
              },
              {
                label: "Copy pay link",
                hidden: !detail?.accessToken,
                onSelect: () => void run(() => navigator.clipboard.writeText(payLink(booking._id, detail!.accessToken!)), "Pay link copied."),
              },
              {
                label: "Copy reference",
                hidden: !booking.confirmationCode,
                onSelect: () => void run(() => navigator.clipboard.writeText(booking.confirmationCode!), `Copied ${booking.confirmationCode}.`),
              },
              { label: "Leaving early…", hidden: !canLeaveEarly(booking, today), disabled: !detail || checkoutLive || !approve, ...(approve ? {} : { description: "Ask someone who approves refunds." }), onSelect: () => end("leave") },
              { label: "Block nights…", description: booking.status === "cancelled" ? "The nights of this stay." : "From the day they leave.", onSelect: () => start("block") },
              { label: "Cancel stay", destructive: true, hidden: !canCancelStay(booking), disabled: !detail || checkoutLive, onSelect: () => end("cancel") },
            ]}
          />
        </div>
        {night ? <div className="-mx-1.5 border-t border-border pt-1.5 empty:hidden">{night}</div> : null}
        </div>
        {editable && detail && due > 0 ? <BookedOnBill visits={bookedAhead(detail)} currency={booking.currency} /> : null}
        {checkoutLive ? <p className="text-xs text-muted-foreground">{CHECKOUT_LIVE}</p> : null}
        {problems.length ? (
          <div role="alert" className="grid gap-1 text-sm text-destructive">
            {problems.map((problem) => <p key={problem}>{problem}</p>)}
            <Button size="sm" variant="ghost" className="-ms-3 justify-self-start" onClick={() => { onClose(); onOpenDetails(); }}>
              Open the stay
            </Button>
          </div>
        ) : null}
        {children}
        </div>
      </PopoverContent>
    </Popover>
  );
}
