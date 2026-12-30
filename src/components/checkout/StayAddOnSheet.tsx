import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { CalendarDays, Search, X } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { MAX_QTY, roundMoney } from "convex/shared/orderMath";
import { isRideAddOn, STAY_ADD_ON_CHARGE_UNIT_LABELS, stayAddOnMaxForProperty, stayAddOnQtyOnOrder, stayAddOnQuantity } from "convex/shared/stayAddOns";
import { formatMoney } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Spinner } from "@/components/ui/spinner";
import { CheckoutDialogContent } from "./CheckoutLayers";
import type { CatalogItem, OrderId, OrderLine, StayAddOnCatalogItem, StayReference, TripStay } from "./types";

const NOTE_MAX = 120;

const UNIT_NOUNS: Record<StayAddOnCatalogItem["chargeUnit"], { label: string; one: string; many: string }> = {
  per_stay: { label: "Quantity", one: "item", many: "items" },
  per_night: { label: "Nights", one: "night", many: "nights" },
  per_evening: { label: "Evenings", one: "evening", many: "evenings" },
  per_guest_per_morning: { label: "Guest mornings", one: "guest morning", many: "guest mornings" },
  per_item: { label: "Quantity", one: "item", many: "items" },
};

function StayReferencePicker({
  orderId,
  onSelect,
  onCancel,
}: {
  orderId: OrderId | null;
  onSelect: (stay: StayReference) => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  const stays = useQuery(api.pos.sourceReads.listStayReferences, useForToday({
    ...(orderId ? { orderId } : {}),
    ...(deferred ? { query: deferred } : {}),
  }));
  return (
    <div className="grid gap-2 rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">Link to a stay (optional)</span>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onCancel}>
          Close
        </Button>
      </div>
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Confirmation code, guest name or phone"
          aria-label="Search stays"
          className="h-9 bg-background pl-8 text-sm"
        />
      </div>
      {stays === undefined ? (
        <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
          <Spinner label="Searching stays" className="size-3.5" />
          <span>Searching stays…</span>
        </div>
      ) : stays.length === 0 ? (
        <p className="py-1 text-xs text-muted-foreground">No matching stays found.</p>
      ) : (
        <ul className="grid max-h-40 gap-1 overflow-y-auto">
          {stays.map((stay) => (
            <li key={stay.bookingId}>
              <button
                type="button"
                onClick={() => onSelect(stay)}
                className="grid w-full gap-0.5 rounded-lg border border-border/70 bg-background px-2.5 py-2 text-left text-xs transition hover:border-gold/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-semibold text-foreground">{stay.name} · {stay.guestName}</span>
                <span className="text-muted-foreground [overflow-wrap:anywhere]">
                  {stay.checkIn} → {stay.checkOut} · {stay.nights} {stay.nights === 1 ? "night" : "nights"}
                  {stay.confirmationCode ? ` · ${stay.confirmationCode}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Loads stay add-on units already on other active/paid orders for a stay picked inside the sheet. */
function PickedStayUsage({
  bookingId,
  orderId,
  onLoaded,
}: {
  bookingId: StayReference["bookingId"];
  orderId: OrderId | null;
  onLoaded: (bookingId: StayReference["bookingId"], used: readonly { stayAddOnId: string; qty: number }[]) => void;
}) {
  const used = useQuery(api.pos.sourceReads.stayAddOnUsage, {
    tripBookingId: bookingId,
    ...(orderId ? { excludeOrderId: orderId } : {}),
  });
  useEffect(() => {
    if (used) onLoaded(bookingId, used);
  }, [bookingId, used, onLoaded]);
  return null;
}

/**
 * Quantity sheet for adding a catalogue stay add-on at the desk.
 * Sets quantity locally with the Motion-free QuantityStepper, optionally links a stay reference
 * (`orders.tripBookingId`: a separate bill, owed with the stay until it is paid), and saves once on submit.
 */
export function StayAddOnSheet({
  addOn,
  orderId,
  lines,
  tripStay,
  ownStay,
  tripStayAddOnUsed,
  onAdd,
  onClose,
}: {
  addOn: StayAddOnCatalogItem;
  orderId: OrderId | null;
  lines: readonly OrderLine[];
  tripStay: TripStay | null;
  /** The stay the bill itself is for: nothing to link. */
  ownStay: TripStay | null;
  tripStayAddOnUsed?: readonly { stayAddOnId: string; qty: number }[];
  onAdd: (item: CatalogItem) => void | Promise<string | null | void>;
  onClose: () => void;
}) {
  const id = useId();
  /** What staff set; until then, what the whole stay needs. */
  const [picked, setPicked] = useState<number | null>(null);
  const [ride, setRide] = useState<{ date?: string; time: string; flight: string }>({ time: "", flight: "" });
  const [note, setNote] = useState("");
  const [pickingStay, setPickingStay] = useState(false);
  const [pickedStay, setPickedStay] = useState<StayReference | null>(null);
  const [pickedUsage, setPickedUsage] = useState<{ bookingId: StayReference["bookingId"]; used: readonly { stayAddOnId: string; qty: number }[] } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const handlePickedUsage = useCallback(
    (bookingId: StayReference["bookingId"], used: readonly { stayAddOnId: string; qty: number }[]) => {
      setPickedUsage({ bookingId, used });
    },
    [],
  );

  const activeStay = tripStay ?? pickedStay, stay = activeStay ?? ownStay;
  const needed = stayAddOnQuantity(addOn.chargeUnit, stay), qty = picked ?? needed.qty;
  const isRide = isRideAddOn(addOn.name), rideDate = ride.date ?? stay?.checkIn ?? "";
  const onOrderQty = stayAddOnQtyOnOrder(lines, addOn._id);
  const otherUsageSource =
    activeStay && tripStay && activeStay.bookingId === tripStay.bookingId
      ? tripStayAddOnUsed
      : pickedStay && !tripStay && pickedUsage?.bookingId === pickedStay.bookingId
        ? pickedUsage.used
        : undefined;
  const onOtherOrdersQty = otherUsageSource?.find((entry) => entry.stayAddOnId === addOn._id)?.qty ?? 0;
  const usedQty = onOrderQty + onOtherOrdersQty;
  const maxForStay = stayAddOnMaxForProperty(addOn, activeStay?.propertyId);
  const remaining = maxForStay === null ? MAX_QTY : Math.max(0, Math.min(MAX_QTY, maxForStay - usedQty));
  const clampedQty = remaining > 0 ? Math.min(Math.max(qty, 1), remaining) : 0;
  const lineTotal = roundMoney(addOn.price * clampedQty);

  const unitLabel = STAY_ADD_ON_CHARGE_UNIT_LABELS[addOn.chargeUnit];
  const nouns = UNIT_NOUNS[addOn.chargeUnit];
  const baseLimitMessage =
    maxForStay !== null
      ? activeStay && addOn.limit.kind === "per_property"
        ? `Up to ${maxForStay} in ${activeStay.propertyName}.`
        : `Up to ${maxForStay} for this stay.`
      : `At most ${MAX_QTY} per row.`;
  const limitMessage =
    onOtherOrdersQty > 0 && maxForStay !== null
      ? `${baseLimitMessage} ${onOtherOrdersQty} already on this stay.`
      : baseLimitMessage;

  const subtitleParts = [
    `${formatMoney(addOn.price, addOn.currency)} ${unitLabel}`,
    addOn.vatProfile === "exempt" ? "VAT exempt" : "",
    addOn.requiresConfirmation ? "Desk sale confirms at once" : "",
  ].filter(Boolean);

  const unavailableMessage =
    maxForStay === 0 && activeStay
      ? `${addOn.name} is not offered for ${activeStay.propertyName}.`
      : remaining === 0 && maxForStay !== null
        ? `${activeStay ? `${activeStay.propertyName} already has` : "Already reached"} the maximum of ${maxForStay} for this stay.`
        : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (remaining <= 0 || clampedQty < 1 || submitting) return;
    const trimmed = note.trim();
    setSubmitError("");
    setSubmitting(true);
    try {
      const errorMessage = await onAdd({
        kind: "stay_addon",
        stayAddOnId: addOn._id,
        qty: clampedQty,
        ...(trimmed ? { note: trimmed } : {}),
        ...(isRide ? Object.fromEntries([["date", rideDate], ["time", ride.time], ["flight", ride.flight.trim()]].filter(([, value]) => value)) : {}),
        ...(pickedStay && !tripStay ? { tripBookingId: pickedStay.bookingId } : {}),
      });
      if (typeof errorMessage === "string" && errorMessage) {
        setSubmitError(errorMessage);
        return;
      }
      onClose();
    } catch (err) {
      setSubmitError(errorText(err, "Couldn't add stay add-on. Try again."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <CheckoutDialogContent className="max-h-[calc(100dvh-2rem)] max-w-sm overflow-y-auto overscroll-contain p-[min(1.5rem,7.5vw)]">
        {pickedStay && !tripStay ? (
          <PickedStayUsage bookingId={pickedStay.bookingId} orderId={orderId} onLoaded={handlePickedUsage} />
        ) : null}
        <form onSubmit={(event) => { void submit(event); }} className="@container grid min-w-0 gap-4">
          <DialogHeader className="@max-[14rem]:pt-8">
            <DialogTitle>{addOn.name}</DialogTitle>
            <DialogDescription>{subtitleParts.join(" · ")}</DialogDescription>
          </DialogHeader>

          {addOn.description ? (
            <p className="text-xs text-muted-foreground">{addOn.description}</p>
          ) : null}

          {stay ? (
            <div className="flex items-start justify-between gap-2 rounded-xl border border-border/80 bg-muted/30 p-3 text-xs">
              <div className="min-w-0">
                <p className="font-semibold text-muted-foreground uppercase tracking-wider text-[11px]">For stay</p>
                <p className="font-semibold text-foreground">{stay.name}</p>
                <p className="text-muted-foreground [overflow-wrap:anywhere]">
                  {stay.checkIn} → {stay.checkOut} · {stay.nights} {stay.nights === 1 ? "night" : "nights"}
                  {stay.confirmationCode ? ` · ${stay.confirmationCode}` : ""}
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  Owed with the stay until it is paid.
                </p>
              </div>
              {pickedStay && !tripStay ? (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 shrink-0"
                  aria-label="Remove stay link"
                  onClick={() => { setPickedStay(null); setPicked(null); setSubmitError(""); }}
                >
                  <X aria-hidden className="size-4" />
                </Button>
              ) : null}
            </div>
          ) : pickingStay ? (
            <StayReferencePicker
              orderId={orderId}
              onSelect={(stay) => {
                setPickedStay(stay);
                setPickingStay(false);
                setSubmitError("");
              }}
              onCancel={() => setPickingStay(false)}
            />
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-start gap-2"
              onClick={() => setPickingStay(true)}
            >
              <CalendarDays aria-hidden className="size-4 text-muted-foreground" />
              <span>Link to a stay (optional)</span>
            </Button>
          )}

          {unavailableMessage ? (
            <p role="alert" className="rounded-lg border border-amber-300/70 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200">
              {unavailableMessage}
            </p>
          ) : (
            <div className="flex items-center justify-between gap-3">
              <span className="grid text-sm font-medium">{nouns.label}{needed.count && clampedQty === needed.qty ? <span className="text-xs font-normal text-muted-foreground tabular-nums">{needed.count}</span> : null}</span>
              <QuantityStepper
                value={clampedQty}
                min={1}
                max={remaining}
                onChange={setPicked}
                decreaseLabel={`One fewer ${nouns.one}`}
                increaseLabel={`One more ${nouns.one}`}
                limitMessage={limitMessage}
              />
            </div>
          )}

          {isRide ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-date`} className="text-xs font-medium text-muted-foreground">Day</Label>
                <Input id={`${id}-date`} type="date" className="h-11 min-w-0" value={rideDate} onChange={(e) => setRide({ ...ride, date: e.target.value })} />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-time`} className="text-xs font-medium text-muted-foreground">Time</Label>
                <Input id={`${id}-time`} type="time" className="h-11 min-w-0" value={ride.time} onChange={(e) => setRide({ ...ride, time: e.target.value })} />
              </div>
              <div className="col-span-2 grid min-w-0 gap-1.5">
                <Label htmlFor={`${id}-flight`} className="text-xs font-medium text-muted-foreground">Flight (optional)</Label>
                <Input id={`${id}-flight`} className="h-11" value={ride.flight} maxLength={20} autoCapitalize="characters" autoComplete="off" onChange={(e) => setRide({ ...ride, flight: e.target.value })} />
              </div>
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-note`} className="text-xs font-medium text-muted-foreground">
              Note (optional)
            </Label>
            <Input
              id={`${id}-note`}
              value={note}
              maxLength={NOTE_MAX}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Sat 16 Jan"
            />
          </div>

          <p aria-live="polite" className="text-sm text-muted-foreground">
            {remaining > 0 ? (
              <>
                <span className="font-medium text-foreground font-sans tabular-nums">
                  {clampedQty} × {formatMoney(addOn.price, addOn.currency)} = {formatMoney(lineTotal, addOn.currency)}
                </span>
                {addOn.vatProfile === "exempt" ? " · VAT exempt" : " · VAT 7% included"}
              </>
            ) : (
              "Cannot be added to this stay."
            )}
          </p>

          {submitError ? (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              {submitError}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" className="h-auto min-h-10 whitespace-normal" disabled={submitting} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="h-auto min-h-10 whitespace-normal font-sans tabular-nums"
              disabled={remaining <= 0 || submitting}
            >
              {remaining > 0 ? `Add to order · ${formatMoney(lineTotal, addOn.currency)}` : "Add to order"}
            </Button>
          </DialogFooter>
        </form>
      </CheckoutDialogContent>
    </Dialog>
  );
}
