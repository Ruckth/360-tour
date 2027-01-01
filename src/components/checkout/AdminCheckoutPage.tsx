import { useHeldAuth } from "@/lib/react/held-session";
import type { Id } from "convex/_generated/dataModel";
import { closeAddressPanel } from "@/platform/address-panel";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { useShowOrderOnDisplay } from "@/components/admin/useShowOrderOnDisplay";
import type { OrderId } from "@/components/checkout/types";
import { useCheckoutActions } from "@/components/checkout/checkout-actions";
import { orderPath, parseCheckoutSource, receiptPath } from "@/components/checkout/checkout-source";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { ComeBackToBill, GIVE_UP_MS, OpeningBill } from "@/components/checkout/ComeBackToBill";
import { forgetBill, heldTabKey, keepBill, keptBill, subscribeKept } from "@/components/checkout/kept-bill";
import { RefundsToPay } from "@/components/checkout/RefundsToPay";
import { BackToCustomer } from "@/components/checkout/BackToCustomer";
import { useCheckoutTiming } from "@/components/checkout/timing-gate";
import { errorText } from "@/shared/format/errors";

const LOST = "The bill you were on didn’t open. Look for it under Orders before you ring it up again.";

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

  // The bill this tab was on didn't come back: said over the new order until another one is opened.
  const [lost, setLost] = useState(false);
  const onOrderChange = useCallback((orderId: OrderId | null) => {
    // New order, by hand: Checkout starts clean, and stays so.
    if (!orderId) forgetBill();
    setLost(false);
    router.replace(orderId ? orderPath(orderId) : "/admin/checkout");
  }, [router]);
  // Paying, or opening an order that is already paid, moves on to the receipt in place: the paid
  // order's checkout URL would only redirect again, so Back from the receipt must not land there.
  const onPaid = useCallback((orderId: OrderId) => {
    forgetBill(orderId);
    router.replace(receiptPath(orderId));
  }, [router]);

  // The bill this tab was on (kept-bill.ts): plain Checkout comes back to it. Kept once it is known to be unpaid, so a
  // look at a receipt or a discarded order changes nothing.
  const opensOrder = source.kind === "order" ? (source.id as OrderId) : null;
  const [unpaid, setUnpaid] = useState<OrderId | null>(null);
  const keeps = opensOrder !== null && opensOrder === unpaid ? opensOrder : null;
  useEffect(() => (keeps && userId && sessionId ? keepBill(keeps, { userId, sessionId }) : undefined), [keeps, userId, sessionId]);
  // A new sale for one customer is a new order too.
  const forCustomer = source.kind === "customer";
  useEffect(() => { if (forCustomer) forgetBill(); }, [forCustomer]);
  // Find receipt stays open over whatever bill was here; the bill is back once it closes.
  const [finding, setFinding] = useState(findReceipt);
  if (findReceipt ? !finding : finding && source.kind !== "new") setFinding(findReceipt);
  const onFindClosed = useCallback(() => setFinding(false), []);
  const kept = useSyncExternalStore(subscribeKept, () => (source.kind === "new" && userId && sessionId ? keptBill({ userId, sessionId }) : null), () => null) as OrderId | null;
  const tabKey = useSyncExternalStore(subscribeKept, heldTabKey, () => null);
  // The bill still on screen here, after a tap on Checkout itself: it never left, so nothing is asked and nothing is lost.
  const [last, setLast] = useState(opensOrder);
  if (source.kind !== "new" && last !== opensOrder) setLast(opensOrder);
  const stays = kept !== null && kept === last;
  // So do Refunds to pay and the payout opened from it. Nothing is rung up beneath them, so the bill stays the one kept.
  const refunds = params.get("refunds") === "1";
  const [refunding, setRefunding] = useState(false);
  const closeRefunds = useCallback(() => { if (refunds) closeAddressPanel(router, "/admin/checkout"); }, [refunds, router]);
  const beneath = kept !== null && !stays && (refunds || refunding);
  const noList = beneath && !refunding;
  useEffect(() => {
    if (!noList) return;
    const timer = setTimeout(closeRefunds, GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [noList, closeRefunds]);
  const returns = kept !== null && !findReceipt && !finding && !refunds && !refunding;
  useEffect(() => { if (stays && returns) router.replace(orderPath(kept), { onlyWhileOn: "/admin/checkout" }); }, [stays, returns, kept, router]);
  const onLost = useCallback(() => { setLost(true); forgetBill(); }, []);
  const orderId = opensOrder ?? (stays ? kept : null);
  const linkFailed = openError?.target === target;
  // While a booking link or the kept bill is still opening, the display keeps what it shows (no welcome flash).
  const shownOrder = (target && !linkFailed) || (kept && !stays) ? undefined : orderId;
  const display = useShowOrderOnDisplay(shownOrder);

  if (returns && !stays) return <ComeBackToBill key={kept} orderId={kept} tabKey={tabKey} onGone={forgetBill} onLost={onLost} />;
  return (
    <>
      <BackToCustomer orderId={orderId} />
      {/* Between sales only: never above an order somebody is ringing up. */}
      {source.kind === "new" ? <RefundsToPay open={refunds} onClose={closeRefunds} onShown={setRefunding} /> : null}
      {beneath ? <OpeningBill /> : <CheckoutView
        retail
        ordersFilterScope={ordersFilterScope}
        preferredRetailBranchId={workingBranch?.id}
        orderId={orderId}
        onOrderChange={onOrderChange}
        onPaid={onPaid}
        onUnpaid={setUnpaid}
        onNoticeRetry={linkFailed ? () => {
          opened.current = null;
          setOpenError(null);
          setRetry((value) => value + 1);
        } : display.error && !lost ? display.retry : undefined}
        notice={source.kind === "invalid" ? source.reason : linkFailed ? openError.message : lost && !orderId ? LOST : (display.error ?? undefined)}
        customerDisplay={{ orderId: shownOrder }}
        findReceipt={findReceipt}
        onFindStarted={onFindStarted}
        onFindClosed={onFindClosed}
        // ?customer=: the new sale's payer, linked by its first item; nothing is written before that.
        pendingPayer={source.kind === "customer" ? { customerId: source.id, onClear: () => router.replace("/admin/checkout") } : undefined}
      />}
    </>
  );
}
