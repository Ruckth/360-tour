import { useMutation, useQuery } from "convex/react";
import { InlineErrorBoundary } from "./ErrorBoundary";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { api } from "convex/_generated/api";
import { useForReach, useForToday } from "@/components/admin/customers/use-for-today";
import { TONES } from "@/components/admin/status-tones";
import type { Id } from "convex/_generated/dataModel";
import { ChevronUp, ReceiptText, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatMoney } from "@/shared/format";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { useMediaQuery } from "@/hooks/use-mobile";
import { useCountBump } from "@/hooks/use-count-bump";
import { ApprovalRequestForm, useSendApproval } from "./ApprovalRequest";
import type { Catalog, CatalogItem, CommerceCopy, OrderId } from "./types";
import { StockKeyGuard } from "@/components/stock/scan/StockKeyGuard";
import { useCheckoutActions } from "./checkout-actions";
import { CatalogPane } from "./CatalogPane";
import { CASHIER_MISSING, TOUCH_TARGETS } from "./checkout-ui";
import { CheckoutDialogContent, CheckoutSheetContent } from "./CheckoutLayers";
import { useLoadablePhoto } from "./CheckoutPhoto";
import { CheckoutDraftProvider, useCheckoutDraft, useCheckoutDiscountNotice, useCheckoutDraftOrder, useCheckoutPaymentSubmitting } from "./CheckoutDrafts";
import { OrderPanel, usePayState } from "./OrderPanel";
import { OrderStrip } from "./OrderStrip";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { needsApproval, shownRequest } from "./staff-approvals";
import { useOrderWrites } from "./useOrderWrites";
import { useWaitingTaps, waitingBill } from "./waiting-items";
import { useCommerceCopy } from "./commerce-copy";
import { markJustPaid } from "./just-paid";
import { useCommerceAccess, useOrderMembership, usePayerCredit } from "./pay-desk-backend";
import { useKeptQuery } from "@/shared/convex/kept-queries";

const CheckoutGifts = lazy(() => import("./CheckoutGifts"));
const CheckoutProducts = lazy(() => import("./CheckoutProducts"));
// The scanner's reader and the camera button: not needed for the first sale.
const TillScan = lazy(() => import("./TillScan"));

/**
 * Staff checkout: the order strip on top (order, booking, customer, Orders), the catalog on the
 * left, the order's items on the right (wide screens) or in a bottom sheet behind a floating
 * total (phones). Data comes from the CheckoutBackend in context, so the admin page and the dev
 * preview render the same UI.
 */
export function CheckoutView(props: CheckoutViewProps) {
  // A tapped tile keeps the focus, so a scanner's Enter would press it again: the guard Stock has stops that.
  return <StockKeyGuard enterSubmits><CheckoutDraftProvider>{props.retail ? <RetailCheckoutContent {...props} /> : <CheckoutContent {...props} />}</CheckoutDraftProvider></StockKeyGuard>;
}

/** Where the order is a sheet behind a bottom bar. The same rule as the till-phone variant in app.css. */
const TILL_PHONE = "(width < 48rem), (width < 64rem) and (height < 32rem)";

type CheckoutViewProps = {
  orderId: OrderId | null;
  onOrderChange: (orderId: OrderId | null) => void;
  /** Paid here, or opened already paid/void: replace this page with its receipt. */
  onPaid: (orderId: OrderId) => void;
  /** Shown above the catalog, e.g. a refused `?booking=` link. */
  notice?: string;
  onNoticeRetry?: () => void;
  /** The customer display button; only the admin page has one. */
  customerDisplay?: { orderId: string | null | undefined };
  retail?: boolean;
  ordersFilterScope?: string;
  preferredRetailBranchId?: Id<"branches">;
  /**
   * Checkout's ?customer= payer for the new sale. Nothing is written for it: the write that starts
   * the order links them. Switching orders drops it; staff can clear it.
   */
  pendingPayer?: { customerId: string; onClear: () => void };
  /** Admin search's "Find receipt": Orders opens at the number field, then `onFindStarted` drops the link. */
  findReceipt?: boolean;
  onFindStarted?: () => void;
  /** That search was closed without opening an order. */
  onFindClosed?: () => void;
  /** The order on screen, once the server says it is unpaid; null for any other, and while that isn't known. */
  onUnpaid?: (orderId: OrderId | null) => void;
};

function RetailCheckoutContent(props: CheckoutViewProps) {
  const copy = useCommerceCopy();
  return <CheckoutContent {...props} retailLabels={{ products: copy.t("kinds.products"), loading: copy.t("retail.loading"), gifts: copy.t("tabs.packagesGifts") }} refusalCopy={copy} />;
}

function CheckoutContent({
  orderId,
  onOrderChange,
  onPaid,
  notice,
  onNoticeRetry,
  customerDisplay,
  retailLabels,
  refusalCopy,
  preferredRetailBranchId,
  ordersFilterScope,
  pendingPayer,
  findReceipt,
  onFindStarted,
  onFindClosed,
  onUnpaid,
}: CheckoutViewProps & { retailLabels?: { products: string; loading: string; gifts: string }; refusalCopy?: CommerceCopy }) {
  const { confirmDiscard } = useCheckoutDraft();
  const { discountNotice, setDiscountNotice } = useCheckoutDiscountNotice();
  const commerceAccess = useCommerceAccess();
  const catalog = useCatalog();
  const view = useQuery(api.pos.orders.getOrder, useForReach(orderId ? { orderId, view: "checkout" as const } : "skip"));
  const actions = useCheckoutActions();
  const payerKey = orderId === null ? pendingPayer?.customerId ?? null : null;
  // Side reads never throw here: a failure must not replace the till and the order on it.
  const preview = useQueryStatus(api.pos.customers.payerPreview, useForToday(payerKey ? { customerId: payerKey } : "skip"));
  // Said in the strip like any payer who can't be linked, and never blocks selling.
  const payerPreview = !payerKey ? null : preview.status === "error"
    ? { customerId: null, name: null, problem: "Couldn't load this customer. Reload the page to link them." }
    : preview.data;
  // Only a payer who can be linked is sent; a refused one is shown in the strip and never blocks selling.
  // While the payer is checked, controls that would start the order are disabled and run refuses such writes.
  const payerLoading = payerKey !== null && payerPreview === undefined;
  const payer = { key: payerKey, customerId: payerPreview?.customerId ?? undefined, loading: payerLoading };
  const pendingMembershipPayer = orderId === null ? payer.customerId : undefined;
  const resortDate = useResortBusinessDate();
  const membership = useOrderMembership(view?.order.status === "draft" ? orderId : null, pendingMembershipPayer, resortDate);
  const canStartMembershipSale = Boolean(membership?.plans.length);
  const creditEnabled = commerceAccess?.canSell.credit;
  const creditOrder = creditEnabled && view?.order.state === "unpaid" && view.order.customerId ? orderId : null;
  const quote = usePayerCredit(creditOrder, preferredRetailBranchId);
  const payerCredit = quote?.customerId === view?.order.customerId ? quote : null;
  const topUp = creditOrder && payerCredit && !payerCredit.merging && !view?.paymentAttempt
    ? { customerId: payerCredit.customerId, branchId: payerCredit.branchId }
    : creditEnabled && !orderId && payer.customerId ? { customerId: payer.customerId, branchId: preferredRetailBranchId } : undefined;
  const emptyOrderAction = canStartMembershipSale
    ? topUp ? "Membership and credit" : "Sell a membership"
    : "Add credit for this guest";
  const { paymentSubmitting, paymentSaving, paymentWaiting } = useCheckoutPaymentSubmitting();
  const [shownError, setShownError] = useState<{ message: string; code?: string }>({ message: "" });
  const error = shownError.message;
  const setError = useCallback((message: string, code?: string) => setShownError((now) => now.message === message && now.code === code ? now : { message, code }), []);
  // "Resolve the payment in progress" is about that payment: it goes when the payment does.
  const paying = Boolean(view?.paymentAttempt);
  const [wasPaying, setWasPaying] = useState(paying);
  if (wasPaying !== paying) {
    setWasPaying(paying);
    if (!paying && shownError.code === "payment_in_progress") setShownError({ message: "" });
  }
  const [earlierError, setEarlierError] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const narrow = useMediaQuery(TILL_PHONE);
  // The phone bar can open the cash panel or top-up form directly.
  const [payOnOpen, setPayOnOpen] = useState<"cash" | "topUp" | undefined>();
  const { run, switchTo, busy, saleId, started } = useOrderWrites(orderId, onOrderChange, setError, setEarlierError, payer, refusalCopy);
  // Taps show on the bill at once; the amounts wait for the server's answer.
  const { taps, track } = useWaitingTaps(saleId, orderId !== null && view !== undefined);
  const waiting = useMemo(() => waitingBill(view?.lines ?? [], taps, catalog), [view?.lines, taps, catalog]);
  const reviewLocked = useRef(false);
  useEffect(() => { reviewLocked.current = paymentSubmitting || busy; }, [paymentSubmitting, busy]);
  const access = useStaffAccess();
  const cashier = access.role === "cashier";
  const asks = !access.capabilities.approve, customNeedsManager = asks && access.cashierRules.customPrice === "manager";
  // A cashier's custom item that needs a manager: asked for, not added.
  const [askItem, setAskItem] = useState<{ name: string; price: number } | null>(null);
  const send = useSendApproval();

  const add = useCallback((item: CatalogItem): Promise<string | null> => {
    if (customNeedsManager && item.kind === "extra") {
      // Opened directly (not through run, which would clear an earlier failed save's error), with
      // run's own guard: nothing opens while the payer is still being checked. It belongs to this
      // sale and resets on saleId.
      if (!payerLoading) setAskItem({ name: item.name, price: item.price });
      return Promise.resolve(null);
    }
    let ask: { name: string; price: number } | null = null;
    let failure: string | null = null;
    const saving = run(async (id, payerArgs) => {
      try {
        return await actions.addItem({ orderId: id, item, ...payerArgs });
      } catch (err) {
        if (!asks || item.kind !== "extra" || !needsApproval(err)) {
          if (item.kind === "stay_addon") {
            failure = errorText(err, "Couldn't add stay add-on. Try again.");
            return null;
          }
          throw err;
        }
        ask = { name: item.name, price: item.price };
        return null;
      }
    // A late "needs approval" opens the prompt only if its sale is still on screen, never on the next sale.
    // Stay add-ons display refusals inline in their sheet; other catalog taps show page-level refusals (e.g. pending payer).
    }, () => { if (ask) setAskItem(ask); }, item.kind === "stay_addon" ? (message) => { failure = message; } : undefined);
    if (item.kind !== "stay_addon") track({ add: item }, saving.then((saved) => saved && !ask));
    return saving.then(() => failure);
  }, [run, track, actions, asks, customNeedsManager, payerLoading]);
  // A custom-item request belongs to its sale: a new sale (useOrderWrites' saleId) clears it.
  const [askSale, setAskSale] = useState(saleId);
  if (askSale !== saleId) {
    setAskSale(saleId);
    setAskItem(null);
  }

  /** Sends the custom item request, starting an empty order first if there is none yet. */
  async function requestItem(item: { name: string; price: number }, reason: string) {
    let failed: string | null = null;
    await run(async (id, payerArgs) => {
      let target = id;
      if (!target) {
        try {
          target = (await actions.createOrder(payerArgs)).orderId;
        } catch (err) {
          failed = errorText(err, "Couldn’t start an order. Try again.");
          return null;
        }
      }
      failed = await send(target, { kind: "customPrice", action: "addCustomItem", name: item.name, price: item.price }, reason);
      return { orderId: target };
    // Refused before it ran (the payer is still loading): said in this dialog, not also on the page.
    }, () => { if (!failed) setAskItem(null); }, (message) => { failed = message; });
    return failed;
  }

  // A bill with only tapped items is set aside when it is left, and said, with a way to take it back.
  const leaveBill = useMutation(api.pos.commands.discardOrder.leaveBill);
  const keepBill = useMutation(api.pos.commands.discardOrder.keepBill);
  const [left, setLeft] = useState<{ orderId: OrderId; title: string }>();

  const changeOrder = useCallback(
    async (next: OrderId | null, canChange: () => boolean = () => true) => {
      if (!await confirmDiscard() || !canChange()) return false;
      setSheetOpen(false);
      setPayOnOpen(undefined);
      // A failed write belongs to the order it was made on; the next order starts without its banner.
      setError("");
      setLeft(undefined);
      // Queued behind the taps still saving, so it judges the bill they made.
      if (orderId && orderId !== next && started.current.has(orderId)) void run(async () => {
        const title = await leaveBill({ orderId });
        if (title) setLeft({ orderId, title });
      });
      switchTo(next);
      return true;
    },
    [switchTo, confirmDiscard, setError, orderId, started, run, leaveBill],
  );

  const unpayable = view && view.order.state !== "unpaid" ? "This bill can’t take items." : null;
  const scanBlocked = () => paymentSubmitting || view?.paymentAttempt || document.querySelector("[data-pay-open]") ? "Finish the payment before scanning items." : unpayable;
  const tillScan = (camera: boolean) => commerceAccess?.canSell.products ? (
    <Suspense fallback={null}>
      <TillScan camera={camera} branches={commerceAccess.branches} branchId={view?.order.stockBranchId ?? view?.order.creditBranchId ?? preferredRetailBranchId} blocked={scanBlocked} run={run} onSay={setError} />
    </Suspense>
  ) : null;

  // Paying and then seeing the order turn paid both lead to the receipt; go there once.
  const shownReceipt = useRef<OrderId | null>(null);
  const toReceipt = useCallback(
    (id: OrderId) => {
      if (shownReceipt.current === id) return;
      shownReceipt.current = id;
      onPaid(id);
    },
    [onPaid],
  );

  const missing = orderId !== null && view === null;
  const title = view?.order.title ?? (orderId && view === undefined ? "Loading order…" : "New order");
  const lines = view?.lines ?? [];
  const count = lines.reduce((n, line) => n + line.qty, waiting.count);
  // While an order loads, its count isn't known yet: neither the bar nor the tiles bump from it.
  const linesLoading = orderId !== null && view === undefined;
  const countBump = useCountBump<HTMLSpanElement>(linesLoading ? null : saleId, count);
  const settled = view && (view.order.state === "paid" || view.order.state === "void");
  const due = view?.totals.due ?? 0;
  // The phone bar offers exact cash once the order could be paid with it.
  const { cannotPay, approvals, approvalsFailed, now } = usePayState(missing ? null : view);
  useCheckoutDraftOrder(orderId, view, approvals);
  const request = shownRequest(approvals, now);
  const requestLabel = request?.status === "pending" ? "Request waiting" : "Request update";
  // Not while a change is still saving: the panel would open on an order about to change.
  // With a gift voucher on the bill the cash amount is not the whole due: the order panel shows it.
  const quickCash = !cannotPay && !view?.order.enteredVouchers?.length && !membership?.stale && !membership?.merging && !busy && due > 0 && view?.order.state !== "discarded";

  // A paid or void order opened by link goes straight to its receipt. One that was open here has just been paid.
  const wasOpen = useRef<OrderId | null>(null);
  useEffect(() => {
    if (!view) return;
    if (!settled) wasOpen.current = view.order._id;
    else {
      if (view.order.state === "paid" && wasOpen.current === view.order._id) markJustPaid(view.order._id);
      toReceipt(view.order._id);
    }
  }, [settled, view, toReceipt]);

  const unpaid = view?.order.state === "unpaid" ? view.order._id : null;
  useEffect(() => { onUnpaid?.(unpaid); }, [onUnpaid, unpaid]);

  // Rotation closes a clean phone sheet. A dirty editor stays visible until staff agree to
  // discard it; CSS must not hide that sheet (and leave its overlay trapping focus).
  useEffect(() => {
    const phone = window.matchMedia(TILL_PHONE);
    const onChange = () => {
      if (!phone.matches && sheetOpen && !paymentSaving.current) {
        void confirmDiscard().then((discard) => {
          if (!discard) return;
          setSheetOpen(false);
          setPayOnOpen(undefined);
        });
      }
    };
    phone.addEventListener("change", onChange);
    return () => phone.removeEventListener("change", onChange);
  }, [confirmDiscard, sheetOpen, paymentSaving]);

  /** The order sheet's ×, Escape, a press outside it and the browser's Back. */
  async function closeSheet() {
    if (paymentSaving.current) return;
    if (!await confirmDiscard()) return;
    setSheetOpen(false);
    setPayOnOpen(undefined);
  }

  /** While a part waits for its answer, only the answer (or Back) leaves it: not a tap beside the sheet, nor Escape. */
  const keepWaitingPart = (event: Event) => {
    // Back asks with an Escape of its own that was never pressed on anything (panel-root.tsx). It is meant: the payment
    // stays out, and the bill shows the same instruction when it is opened again.
    if (paymentWaiting.current && event.target) event.preventDefault();
  };

  const discountAlert = discountNotice ? (
    <div role="alert" className={cn("flex flex-wrap items-center gap-2 border-b px-4 py-3 text-sm", TONES.warning.bg, TONES.warning.border, TONES.warning.text)}>
      <span className="flex-1 basis-40">{discountNotice.message}</span>
      <button type="button" disabled={paymentSubmitting || busy} className="min-h-11 rounded px-2 font-medium underline disabled:opacity-50" onClick={() => {
        void (async () => {
          if (reviewLocked.current) return;
          // Only switch sales when the notice is for another order; reviewing the open order keeps its own error and state.
          const ready = discountNotice.orderId === orderId ? await confirmDiscard() : await changeOrder(discountNotice.orderId, () => !reviewLocked.current);
          if (!ready || reviewLocked.current) return;
          setPayOnOpen(undefined);
          if (narrow) setSheetOpen(true);
          setDiscountNotice(current => current === discountNotice ? { ...current, review: true } : current);
        })();
      }}>Review discount</button>
      <button type="button" disabled={paymentSubmitting || busy} aria-label="Dismiss discount notice" className="grid size-11 place-items-center rounded disabled:opacity-50" onClick={() => setDiscountNotice(null)}><X aria-hidden className="size-4" /></button>
    </div>
  ) : null;

  // Keyed by order, so opening another order starts from its rows, never a payment begun on the last one.
  const panel = (onClose?: () => void, initialPay?: "cash" | "topUp") => (
    <OrderPanel
      key={orderId ?? `new-${saleId}`}
      view={missing ? null : view} title={title} catalog={catalog} run={run} busy={busy} waitingBill={waiting} onTap={track}
      branchId={preferredRetailBranchId} payerCredit={payerCredit} pendingMembershipPayer={pendingMembershipPayer} membership={membership} topUp={topUp} openTopUp={initialPay === "topUp"}
      onPaid={(id) => { markJustPaid(id); toReceipt(id); }} onClose={onClose} initialPay={initialPay === "cash" ? initialPay : undefined}
      discountNotice={discountAlert} onOpenOrder={(id) => { void changeOrder(id); }}
    />
  );

  // Danger-tone colours: red text on the red tint stays ≥4.5:1 (destructive/10 was 3.8:1).
  const alert = (message: string) => (
    <div role="alert" className="flex items-start gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700 sm:px-6 dark:border-red-400/30 dark:bg-red-400/15 dark:text-red-300">
      <span className="flex-1 self-center">{message}</span>
      {!error && !earlierError && onNoticeRetry ? (
        <button type="button" onClick={onNoticeRetry} className="shrink-0 rounded px-2 py-1 font-medium underline">Try again</button>
      ) : null}
      {error || earlierError ? (
        <button type="button" onClick={() => { if (error) setError(""); else setEarlierError(""); }} aria-label="Dismiss" className="grid shrink-0 place-items-center rounded p-0.5 hover:bg-red-100 dark:hover:bg-red-400/20">
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
  const message = error || earlierError || notice || (missing ? (cashier ? CASHIER_MISSING : "That order link is invalid or the order no longer exists. Start a new order or choose one from Orders.") : approvalsFailed ? "Manager requests couldn't load. Reload to see them." : "");

  return (
    <div className={cn("relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto bg-background", TOUCH_TARGETS)}>
      {discountNotice && discountNotice.orderId !== orderId ? <InlineErrorBoundary message="" resetKey={discountNotice.orderId} renderFallback={() => null}><DiscountNoticeTarget orderId={discountNotice.orderId} /></InlineErrorBoundary> : null}
      <Backdrop src={catalog?.rooms.find((room) => room.imageUrl)?.imageUrl} />
      <OrderStrip key={ordersFilterScope} findReceipt={findReceipt} onFindStarted={onFindStarted} onFindClosed={onFindClosed} ordersFilterScope={ordersFilterScope} view={missing ? null : view} title={title} run={run} onOrderChange={changeOrder} canStartNew={orderId !== null || Boolean(notice)} customerDisplay={customerDisplay} saleId={saleId} payer={pendingPayer && orderId === null ? { preview: payerPreview ?? undefined, loading: payerLoading, onClear: pendingPayer.onClear } : undefined} />
      {message ? alert(message) : null}
      {left ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 border-b border-border/70 px-4 py-1 text-sm text-muted-foreground sm:px-6">
          <span className="min-w-0 flex-1">{left.title} wasn’t kept: only items were on it.</span>
          <button type="button" className="min-h-11 rounded px-2 font-medium text-foreground underline" onClick={() => {
            const { orderId } = left;
            setLeft(undefined);
            void run(() => keepBill({ orderId }));
          }}>Keep it</button>
          <button type="button" aria-label="Dismiss" className="grid size-11 place-items-center rounded" onClick={() => setLeft(undefined)}><X aria-hidden className="size-4" /></button>
        </div>
      ) : null}
      {narrow && !sheetOpen ? discountAlert : null}
      <div className="flex min-h-0 flex-1">
        {view?.order.state === "discarded" ? narrow && !sheetOpen ? panel() : <div className="min-w-0 flex-1 p-6"><h2 className="font-serif text-2xl">Discarded order</h2><p className="mt-3 text-sm text-muted-foreground">This order is read only. Review its items in the order panel before restoring it.</p></div> : <CatalogPane catalog={catalog} lines={lines} waiting={waiting.tiles} linesLoading={linesLoading} onAdd={add} orderId={orderId} tripStay={view?.tripStay ?? null} ownStay={view?.ownStay} tripStayAddOnUsed={view?.tripStayAddOnUsed} disabled={payerLoading} saleId={saleId} customNeedsManager={customNeedsManager} scan={retailLabels ? tillScan(true) : null} products={retailLabels && commerceAccess?.canSell.products ? { label: retailLabels.products, content: <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{retailLabels.loading}</p>}><CheckoutProducts branches={commerceAccess.branches} onOpenOrder={changeOrder} preferredBranchId={preferredRetailBranchId} orderBranchId={view?.order.stockBranchId ?? view?.order.creditBranchId} busy={busy || paymentSubmitting || Boolean(orderId && !view)} run={run} /></Suspense> } : undefined}
          gifts={retailLabels && commerceAccess && (commerceAccess.canSell.vouchers || commerceAccess.canSell.sessionPackages || commerceAccess.canSell.mixedPackages) ? { label: retailLabels.gifts, content: <Suspense fallback={<Spinner label={retailLabels.gifts} />}><CheckoutGifts canSell={commerceAccess.canSell} branchId={preferredRetailBranchId} guest={orderId ? view?.customer?.name ?? null : payerPreview?.name ?? null} order={view?.order ?? null} busy={busy || paymentSubmitting || payerLoading || Boolean(orderId && !view)} run={run} /></Suspense> } : undefined} className="min-w-0 flex-1" />}
        {/* An inset glass panel, wider on bigger screens; the catalog's columns adapt to what is left.
            Without backdrop-filter it stays nearly opaque, so the photo behind never thins the text. */}
        {!narrow && !sheetOpen ? <aside
          aria-label="Order"
          className="mt-1 mr-4 mb-4 hidden max-h-full w-[44%] lg:w-[420px] shrink-0 overflow-hidden rounded-2xl border border-border/80 bg-card/95 shadow-xl shadow-navy/10 backdrop-blur-xl supports-[backdrop-filter:blur(1px)]:bg-card/80 till-side:flex till-side:flex-col xl:w-[440px] 2xl:w-[480px] dark:shadow-black/30"
        >
          {panel()}
        </aside> : null}
      </div>

      <Dialog open={askItem !== null} onOpenChange={(open) => { if (!open) setAskItem(null); }}>
        <CheckoutDialogContent className="max-w-sm" showCloseButton={false}>
          <DialogTitle className="sr-only">Ask a manager</DialogTitle>
          {askItem ? (
            <ApprovalRequestForm
              className="border-0 bg-transparent p-0 dark:bg-transparent"
              what={`${askItem.name} · ${formatMoney(askItem.price)}`}
              onCancel={() => setAskItem(null)}
              onSend={(reason) => requestItem(askItem, reason)}
            />
          ) : null}
        </CheckoutDialogContent>
      </Dialog>

      {/* The pill is the sheet's trigger, so closing the sheet puts focus back on it. Once the
          order can be paid, Cash ฿X beside it opens the sheet on the cash panel, prefilled; its
          Confirm is still the one that takes the money. */}
      <Sheet open={sheetOpen} onOpenChange={(open) => { if (open) setSheetOpen(true); else void closeSheet(); }}>
        <div data-admin-bottom-bar="till" className={cn("fixed inset-x-4 bottom-[calc(1rem+max(var(--admin-tab-bar,0px),env(safe-area-inset-bottom)))] z-30 flex min-h-14 flex-wrap items-stretch gap-1 rounded-2xl p-1 till-side:hidden", count ? "bg-primary text-primary-foreground shadow-xl shadow-navy/25 dark:shadow-black/40" : "border border-border bg-card text-foreground shadow-sm")}>
          {count || request || topUp || canStartMembershipSale ? <SheetTrigger asChild>
            <button
              type="button"
              // Starts with the visible text, so voice control can say what it sees (WCAG 2.5.3).
              onClick={() => setPayOnOpen(!count && !request && topUp && !canStartMembershipSale ? "topUp" : undefined)}
              aria-label={count ? `View order ${count} ${count === 1 ? "item" : "items"}${quickCash ? ` · ${title}` : taps.length ? ` · ${title}, total updating` : ` ${formatMoney(due)} · ${title}, due`} · open the order` : request ? `${requestLabel} · View · open the order` : emptyOrderAction}
              // With large text, Cash (or the total) goes on a line of its own instead of covering "View order".
              className={cn("flex flex-1 items-center gap-2 rounded-xl py-2 pr-2 pl-3 text-left focus-visible:outline-2 focus-visible:outline-ring min-[400px]:gap-3 min-[400px]:px-4", quickCash ? "min-w-[6.75rem]" : "min-w-0 flex-wrap")}
            >
              <ReceiptText aria-hidden className="size-5 shrink-0" />
              {/* "View order" never truncates; a long total shrinks the Cash amount instead. */}
              <span className={cn("flex-1 leading-tight", count && !quickCash ? "min-w-fit" : "min-w-0")}>
                <span className={cn("block text-sm font-semibold", count ? "whitespace-nowrap" : "truncate")}>{count ? "View order" : request ? `${requestLabel} · View` : emptyOrderAction}</span>{" "}
                {/* Bumps once when the count goes up, growing from its left edge. */}
                {count ? <span ref={countBump} className="block origin-left truncate text-xs opacity-80">{`${count} ${count === 1 ? "item" : "items"}`}</span> : null}{" "}
              </span>
              {/* The amount for this count isn't known until the server answers. */}
              {count && taps.length ? <Spinner label="Updating the total" className="text-current" /> : count && !quickCash ? <span className={cn("shrink-0 leading-none font-semibold font-sans whitespace-nowrap tabular-nums", cashAmountSize(formatMoney(due), "text-2xl"))}>{formatMoney(due)}</span> : null}
              <ChevronUp aria-hidden className="size-5 shrink-0" />
            </button>
          </SheetTrigger> : <p className="flex flex-1 items-center justify-center gap-2 px-4 py-2 text-sm text-muted-foreground"><ReceiptText aria-hidden className="size-5 shrink-0" />No items yet</p>}
          {quickCash ? (
            <button
              type="button"
              data-testid="bar-cash"
              onClick={() => { setPayOnOpen("cash"); setSheetOpen(true); }}
              className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5 rounded-xl bg-primary-foreground px-3 text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring min-[400px]:px-4"
            >
              <span className="text-sm font-semibold">Cash</span>
              <span className={cn("leading-none font-semibold font-sans whitespace-nowrap tabular-nums", cashAmountSize(formatMoney(due)))}>{formatMoney(due)}</span>
            </button>
          ) : null}
        </div>
        <CheckoutSheetContent side="bottom" showCloseButton={false} onInteractOutside={keepWaitingPart} onEscapeKeyDown={keepWaitingPart} className="h-auto max-h-[94dvh] gap-0 rounded-t-2xl border-border/80 bg-card p-0">
          <div aria-hidden className="mx-auto mt-2 h-1.5 w-12 shrink-0 rounded-full bg-muted-foreground/30" />
          <SheetTitle className="sr-only">{title}</SheetTitle>
          <SheetDescription className="sr-only">Items, totals and payment</SheetDescription>
          {/* The page banner sits under the sheet's overlay, so errors repeat here. */}
          {error || earlierError ? alert(error || earlierError) : null}
          {retailLabels ? tillScan(false) : null}
          {panel(() => { void closeSheet(); }, payOnOpen)}
        </CheckoutSheetContent>
      </Sheet>
    </div>
  );
}

/** The bar amount's type size: a long total (฿155,386.60) steps down so "View order" keeps its room. */
export function cashAmountSize(amount: string, base = "text-xl") {
  return amount.length > 11 ? "text-base" : amount.length > 8 ? "text-lg" : base;
}

/**
 * The resort's own first villa photo, blurred and muted behind the panes, under a wash of the
 * theme's background so text keeps its contrast in light and dark. Purely decorative and static;
 * without a photo, only the plain background shows.
 */
function Backdrop({ src }: { src?: string }) {
  const photo = useLoadablePhoto(src);
  return (
    <div aria-hidden data-checkout-backdrop="" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
      {photo.src ? (
        // eslint-disable-next-line react-app/no-raw-img -- decorative, any host
        <img src={photo.src} alt="" decoding="async" onError={photo.onError} className="absolute inset-0 size-full scale-110 object-cover opacity-30 blur-3xl saturate-50 dark:opacity-40" />
      ) : null}
      <div className="absolute inset-0 bg-linear-to-b from-background via-background/80 via-40% to-background/70" />
    </div>
  );
}

/** The till's catalog: items and the "frequent" ranking (pos.catalog, refreshed every 15 minutes); undefined until both load. */
export function useCatalog(): Catalog | undefined {
  const items = useKeptQuery(api.pos.catalog.stableCatalog, {});
  const ranking = useKeptQuery(api.pos.catalog.recentCatalogRanking, {});
  return useMemo(() => (items === undefined || ranking === undefined ? undefined : { ...items, frequent: ranking }), [items, ranking]);
}

/** A late refusal can belong to another order; validate it without moving the cashier there. */
function DiscountNoticeTarget({ orderId }: { orderId: OrderId }) {
  const view = useQuery(api.pos.orders.getOrder, useForReach({ orderId, view: "checkout" as const }));
  const approvals = useQuery(api.pos.staffApprovals.forOrder, { orderId });
  useCheckoutDraftOrder(orderId, view, approvals);
  return null;
}
