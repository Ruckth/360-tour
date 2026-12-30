import { useHeldAuth } from "@/lib/react/held-session";
import type { Id } from "convex/_generated/dataModel";
import { closeAddressPanel } from "@/platform/address-panel";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useShowOrderOnDisplay } from "@/components/admin/useShowOrderOnDisplay";
import type { OrderId } from "@/components/checkout/types";
import { useCheckoutActions } from "@/components/checkout/checkout-actions";
import { orderPath, parseCheckoutSource, receiptPath } from "@/components/checkout/checkout-source";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { RefundsToPay } from "@/components/checkout/RefundsToPay";
import { BackToCustomer } from "@/components/checkout/BackToCustomer";
import { useCheckoutTiming } from "@/components/checkout/timing-gate";
import { errorText } from "@/shared/format/errors";

export default function AdminCheckoutPage() {
  // ?timing=1: the staff-only speed readout (p95 per checkout action on this device).
  const timing = useCheckoutTiming();
  return (
    <>
      {timing.timed(<CheckoutPage />)}
      {timing.readout}
    </>
  );
}

function CheckoutPage() {
  const router = useRouter();
  const { current: workingBranch } = useAdminBranch();
  const { sessionId, userId } = useHeldAuth();
  const ordersFilterScope = sessionId && userId ? JSON.stringify([sessionId, userId, workingBranch?.id ?? null]) : undefined;
  const params = useSearchParams();
  const source = parseCheckoutSource(params);
  // ?find=receipt (admin search) opens Orders at the number field, once.
  const findReceipt = params.get("find") === "receipt";
  const onFindStarted = useCallback(() => router.replace("/admin/checkout", { ignoreBlocker: true, onlyWhileOn: "/admin/checkout" }), [router]);
  const { openOrderFor } = useCheckoutActions();
  // The refused link's message, shown only while that link is the page's URL.
  const [openError, setOpenError] = useState<{ target: string; message: string } | null>(null);
  const opened = useRef<{ target: string } | null>(null);
  const [retry, setRetry] = useState(0);

  // ?booking= / ?appointment=: open (or reuse) its order, then switch the URL to ?order=. If the
  // cashier opens another order meanwhile (the URL changes) or leaves the page, the late result is dropped.
  // `params` is the router's location, so the order follows the page's own writes at once; leaving
  // clears `target`, and onlyWhileOn drops a result that lands after the router has left.
  const target = source.kind === "booking" || source.kind === "appointment" ? `${source.kind}:${source.id}` : null;
  useEffect(() => {
    if (!target) {
      opened.current = null;
      return;
    }
    if (opened.current?.target === target) return;
    const attempt = { target };
    opened.current = attempt;
    const [kind, id] = target.split(":");
    openOrderFor(kind === "booking" ? { bookingId: id as Id<"bookings"> } : { appointmentId: id as Id<"appointments"> }).then(
      ({ orderId }) => opened.current === attempt && router.replace(orderPath(orderId), { onlyWhileOn: "/admin/checkout" }),
      (err: unknown) => opened.current === attempt && setOpenError({ target, message: errorText(err, "Couldn't open that booking at checkout.") }),
    );
  }, [target, openOrderFor, router, retry]);
  useEffect(() => () => { opened.current = null; }, []);

  const onOrderChange = useCallback(
    (orderId: OrderId | null) => router.replace(orderId ? orderPath(orderId) : "/admin/checkout"),
    [router],
  );
  // Paying, or opening an order that is already paid, moves on to the receipt in place: the paid
  // order's checkout URL would only redirect again, so Back from the receipt must not land there.
  const onPaid = useCallback((orderId: OrderId) => router.replace(receiptPath(orderId)), [router]);
  const orderId = source.kind === "order" ? (source.id as OrderId) : null;
  const linkFailed = openError?.target === target;
  // While a booking link is still opening its order, the display keeps what it shows (no welcome flash).
  const shownOrder = target && !linkFailed ? undefined : orderId;
  const display = useShowOrderOnDisplay(shownOrder);

  return (
    <>
      <BackToCustomer orderId={orderId} />
      {/* Between sales only: never above an order somebody is ringing up. */}
      {source.kind === "new" ? <RefundsToPay open={params.get("refunds") === "1"} onClose={() => { if (params.get("refunds")) closeAddressPanel(router, "/admin/checkout"); }} /> : null}
      <CheckoutView
        retail
        ordersFilterScope={ordersFilterScope}
        preferredRetailBranchId={workingBranch?.id}
        orderId={orderId}
        onOrderChange={onOrderChange}
        onPaid={onPaid}
        onNoticeRetry={linkFailed ? () => {
          opened.current = null;
          setOpenError(null);
          setRetry((value) => value + 1);
        } : display.error ? display.retry : undefined}
        notice={source.kind === "invalid" ? source.reason : linkFailed ? openError.message : (display.error ?? undefined)}
        customerDisplay={{ orderId: shownOrder }}
        findReceipt={findReceipt}
        onFindStarted={onFindStarted}
        // ?customer=: the new sale's payer, linked by its first item; nothing is written before that.
        pendingPayer={source.kind === "customer" ? { customerId: source.id, onClear: () => router.replace("/admin/checkout") } : undefined}
      />
    </>
  );
}
