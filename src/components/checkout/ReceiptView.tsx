import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useForReach } from "@/components/admin/customers/use-for-today";
import { Check, Plus, Printer, X } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { formatMoney } from "@/shared/format";
import { canOpenCustomers, canOpenResortDesk, linkAllowed, type StaffAccessView } from "@/components/admin/admin-access";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoTip } from "@/components/ui/info-tip";
import { MoreMenu } from "@/components/ui/more-menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useCanShare } from "@/hooks/use-can-share";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { printOnlyCss } from "@/lib/print-only-css";
import { useStoredState } from "@/lib/use-stored-state";
import { changeDue, formatReceiptNumber, isLineVatExempt, lineCouponDiscount, lineGross, lineMemberDiscount, linePrice, lineStaffDiscount, roundMoney } from "convex/shared/orderMath";
import { safeStayAddOnReceiptDetail } from "convex/shared/stayAddOns";
import { cn } from "@/lib/utils";
import { OrderApprovalStatus } from "./ApprovalRequest";
import { ReservationActions } from "./RangePickups";
import type { CommerceCopy, OrderId, OrderView } from "./types";
import { RefundForm } from "./RefundForm";
import { LazyReturnItemsSheet, ReplacementVouchers, ReturnInProgressNotice, ReturnItemsAction } from "./ReturnItemsEntry";
import { sessionPaid } from "convex/shared/commerce/returns";
import { hasLineRefunds, refundElsewhere, refundedSatang, satangMoney } from "./refunds";
import { TONES } from "@/components/admin/status-tones";
import type { Id } from "convex/_generated/dataModel";
import { CorrectPayment, LinkedRefunds, VoidPanel } from "./PaymentRecord";
import { ReceiptHistory } from "./FinancialHistory";
import { PaidSeller } from "./SellerSheet";
import { useBillCommission } from "./CommissionAside";
import { InlineErrorBoundary } from "./ErrorBoundary";
import { isSellerLine } from "convex/shared/staffPay/lines";
import { staffDateTime, formatResort } from "@/shared/format/dates";
import { CASHIER_MISSING, TENDER_LABELS, TOUCH_TARGETS, couponLabel, maskReceiptCodes, receiptBookings, receiptCommerce, receiptName, receiptSchedule, receiptText, receiptTripStayReference } from "./checkout-ui";
import { VatWithVisits } from "./VatNotes";
import { ReceiptLeft } from "./ReceiptLeft";
import { CommerceReceiptRow, CommerceReceiptStatus, GoodwillTotals, NotTaxInvoice, RowHistory, ShareCopyBridge, VoucherTenderRows } from "./ReceiptCommerce";
import { LineLink, linkTarget, useCanLink } from "./AfterPayment";
import { takeJustPaid } from "./just-paid";
import { useCommerceAccess } from "./pay-desk-backend";
import { StockCheckNotice } from "./PayStockBox";
import { TabTitle } from "@/lib/react/use-tab-title";
import { bookingPath } from "@/components/admin/customers/customer-stays";
import { customerPath } from "@/components/admin/customers/customer-ui";
import { staffCalendarHref } from "@/lib/staff-links";
import Link from "@/platform/link";
import { type AppHref } from "@/platform/href";

// Only managers and the owner, with staff pay on, ever need it.
const ReceiptCommission = lazy(() => import("./ReceiptCommission").then((module) => ({ default: module.ReceiptCommission })));
// Only the hotel desk, on the bill of a stay.
const ReceiptCheckOut = lazy(() => import("./ReceiptCheckOut").then((module) => ({ default: module.ReceiptCheckOut })));

type Paper = "58" | "80";
/** Paper width is a per-device setting: each till has one printer. */
export const RECEIPT_PAPER_KEY = "pos-receipt-paper";
type Task = "correct" | "void";

/** A cashier can't open an earlier day's receipt: they send its link to someone who can. */
function CopyForManager() {
  const [said, setSaid] = useState("");
  return <>
    <Button variant="outline" onClick={() => void navigator.clipboard.writeText(window.location.href).then(() => setSaid("Copied. Send it to a manager."), () => setSaid("Couldn’t copy. Read the number to a manager."))}>Copy link for a manager</Button>
    <p role="status" className="text-sm text-muted-foreground empty:hidden">{said}</p>
  </>;
}

const PX_PER_MM = 96 / 25.4;
/** Extra paper after the receipt, so rounding never spills it onto a second page. */
const PAGE_SLACK_MM = 2;

/** The printed receipt's box, at the paper's width. Shared by print and by the on-screen measurement. */
const printBox = (paper: Paper) => `width: ${paper}mm !important; max-width: none !important; margin: 0 !important; padding: 3mm !important;
  border: 0 !important; font-size: ${paper === "58" ? 10 : 11.5}px !important;`;

/** Small rows (VAT, discounts, coupon shares) scale with the paper's base size, not the screen's rem. */
const smallPrint = "font-size: 0.9em !important; line-height: 1.35 !important;";

/*
 * Browsers accept a page size only as two lengths (or a named size); "58mm auto" is dropped. So the
 * page is the paper's width by the receipt's own length, measured at that width with print styles.
 * When printing, only the receipt is printed (printOnlyCss).
 */
function printCss(paper: Paper, lengthMm: number) {
  return `${printOnlyCss(".pos-receipt", { page: `size: ${paper}mm ${lengthMm}mm; margin: 0;`, box: printBox(paper), extra: `.pos-receipt .text-xs { ${smallPrint} }` })}
    .pos-receipt[data-print-measure] { ${printBox(paper)} }
    .pos-receipt[data-print-measure] [data-screen-only] { display: none !important; }
    .pos-receipt[data-print-measure] .text-xs { ${smallPrint} }
  `;
}

type BillSources = Pick<OrderView, "source"> & Partial<Pick<OrderView, "sources">>;
const billSources = (view: BillSources) => view.sources?.length ? view.sources : view.source ? [view.source] : [];
/** The stays this bill is for. */
const billStays = (view: BillSources) =>
  billSources(view).flatMap((ref) => ref.kind === "booking" ? [ref.id as Id<"bookings">] : []);

/** The records this bill leads to (466), as far as this person may open them. */
function billLinks(view: OrderView, access: StaffAccessView) {
  const active = view.links.filter((link) => link.status === "active");
  const stays = [...billStays(view), ...billSources(view).flatMap((ref) => ref.stayId ?? []), ...view.lines.flatMap((line) => line.bookingId ?? []), ...active.flatMap((link) => (link.kind === "booking" ? [link.target.id] : []))];
  const massages = [...view.lines.flatMap((line) => line.appointmentId ?? []), ...active.flatMap((link) => (link.kind === "appointment" ? [link.target.id] : []))];
  const named = (label: string, ids: string[], href: (id: string) => AppHref) =>
    [...new Set(ids)].map((id, index, all) => ({ label: all.length > 1 ? `${label} ${index + 1}` : label, href: href(id) }));
  const guest = view.customer && view.customer.name !== "Deleted customer" && canOpenCustomers(access) ? [{ label: "Guest", href: customerPath(view.customer._id) }] : [];
  return [
    ...guest,
    ...[...named("Stay", stays, bookingPath), ...named("Massage", massages, (id) => staffCalendarHref({ appointmentId: id }))].filter((link) => linkAllowed(link.href, access)),
  ];
}

/** Cash handed over, from the tenders that record what was received (the ones that give change). */
export const cashReceived = (tenders: readonly { amount: number; received?: number }[]) =>
  roundMoney(tenders.reduce((sum, tender) => sum + (tender.received ?? 0), 0));

const receiptMedia = () => window.matchMedia("(width < 640px)");
const subscribeReceiptViewport = (changed: () => void) => {
  const media = receiptMedia();
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
};
const receiptViewport = () => receiptMedia().matches ? "phone" : "wide";
const serverReceiptViewport = () => "pending";

/**
 * Receipt after payment. The toolbar is Print · New sale; Share, the paper width (remembered on
 * this device), Correct payment and Void… sit in ⋯, and while one of those is open the toolbar is
 * just its Close (History steps aside too). Refund and Link sit in a separate Items card, and
 * one closed History holds every ledger. The printed receipt never changes.
 */
export function ReceiptView({ orderId, onNewSale, onOpenOrder }: { orderId: OrderId; onNewSale: () => void; onOpenOrder: (orderId: OrderId) => void }) {
  const loaded = useQuery(api.pos.orders.getOrder, useForReach({ orderId }));
  // Makes this device a till here too, as the checkout workspace does, so a return on it is kept under that till.
  useCommerceAccess();
  // A voucher code typed into a name never prints in full (maskReceiptCodes).
  const view = useMemo(() => loaded && maskReceiptCodes(loaded), [loaded]);
  const business = useQuery(api.settings.settings.publicProfile, {})?.businessName ?? "";
  const access = useStaffAccess();
  const cashier = access.role === "cashier";
  const canLink = useCanLink();
  const approvals = useQuery(api.pos.staffApprovals.forOrder, view ? { orderId: view.order._id } : "skip");
  // Staff pay, managers and the owner only (nothing while the switch is off).
  const { commission, probe: commissionProbe } = useBillCommission(view?.order._id, view?.sellerEnabled);
  const [storedPaper, setStoredPaper] = useStoredState(RECEIPT_PAPER_KEY, "80");
  const paper: Paper = storedPaper === "58" ? "58" : "80";
  const [notice, setNotice] = useState("");
  const [manualShare, setManualShare] = useState<{ orderId: OrderId; text: string } | null>(null);
  // A finished return's notice, for the receipt it finished on: a late answer for another one never shows here.
  const [completedReturn, setCompletedReturn] = useState<{ orderId: OrderId; message: string } | null>(null);
  const completedNotice = completedReturn?.orderId === orderId ? completedReturn.message : null;
  const canShare = useCanShare();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  // Just paid here: the button that took the money is gone, so the focus goes to the heading, which reads out the total
  // and the change with it.
  const ids = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = Boolean(view);
  useEffect(() => {
    if (shown && headingRef.current && takeJustPaid(orderId)) headingRef.current.focus({ preventScroll: true });
  }, [shown, orderId]);
  // The line whose refund form is open; one at a time.
  const [returningSession, setReturningSession] = useState(false);
  const [refunding, setRefunding] = useState<Id<"orderLines"> | null>(null);
  const [refundDirty, setRefundDirty] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);
  const [taskDirty, setTaskDirty] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(refundDirty || taskDirty);
  // What a finished refund or request said, under its line.
  const [lineNotes, setLineNotes] = useState<Record<string, string>>({});
  // Correct payment or Void…, opened from ⋯; the toolbar's Close ends it.
  const [task, setTask] = useState<Task | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const receiptRef = useRef<HTMLElement>(null);
  // Commerce copy for Share, set only while a commerce receipt is shown (ShareCopyBridge).
  const shareCopy = useRef<CommerceCopy | null>(null);
  const viewport = useSyncExternalStore(subscribeReceiptViewport, receiptViewport, serverReceiptViewport);
  const phone = viewport === "phone";
  const printPreview = useRef<{ element: HTMLDetailsElement; open: boolean } | null>(null);
  // Starts as an A4 length until the receipt has been measured.
  const [pageLengthMm, setPageLengthMm] = useState(297);

  // The receipt's printed length: its height with the print box applied, read before the browser paints.
  const measure = useCallback(() => {
    const receipt = receiptRef.current;
    // A folded phone preview is measured when printing starts (beforePrint opens it first). Opening
    // and closing it here, around a forced layout, can leave Chromium painting it empty when staff
    // then open it: the chevron turns and no receipt shows.
    if (!receipt || receipt.closest("details")?.open === false) return;
    receipt.setAttribute("data-print-measure", "");
    const height = receipt.getBoundingClientRect().height;
    receipt.removeAttribute("data-print-measure");
    setPageLengthMm(Math.ceil(height / PX_PER_MM) + PAGE_SLACK_MM);
  }, []);
  useLayoutEffect(measure, [measure, paper, view, business, viewport]);
  // Native closed details hide their contents even in print on older browsers. Open the
  // disclosure before measuring/printing, then restore exactly how the cashier left it.
  const beforePrint = useCallback(() => {
    const preview = receiptRef.current?.closest("details");
    if (preview && !printPreview.current) {
      printPreview.current = { element: preview, open: preview.open };
      preview.open = true;
    }
    flushSync(measure);
  }, [measure]);
  const afterPrint = useCallback(() => {
    if (!printPreview.current) return;
    printPreview.current.element.open = printPreview.current.open;
    printPreview.current = null;
  }, []);
  useEffect(() => {
    // Also handles browser print emulation and engines that signal print media separately.
    const media = window.matchMedia("print");
    const onMedia = () => { if (media.matches) beforePrint(); else afterPrint(); };
    window.addEventListener("beforeprint", beforePrint);
    window.addEventListener("afterprint", afterPrint);
    media.addEventListener("change", onMedia);
    return () => {
      window.removeEventListener("beforeprint", beforePrint);
      window.removeEventListener("afterprint", afterPrint);
      media.removeEventListener("change", onMedia);
      afterPrint();
    };
  }, [beforePrint, afterPrint]);
  // Another order: nothing from the last one stays open.
  const [shownOrderId, setShownOrderId] = useState(orderId);
  if (shownOrderId !== orderId) {
    setShownOrderId(orderId);
    setTask(null); setTaskDirty(false); setRefunding(null); setRefundDirty(false); setRefundBusy(false); setLineNotes({}); setNotice(""); setCompletedReturn(null);
  }

  if (view === undefined) return <div className="grid flex-1 place-items-center p-10"><Spinner label="Loading receipt" className="size-6" /></div>;
  // Cashiers open today's receipts only; older ones come back as missing once a prior-day return finishes.
  if (view === null) {
    if (completedNotice) {
      return (
        <div role="status" data-testid="receipt-return-completed" className="grid flex-1 place-items-center gap-3 p-10 text-center">
          <p className="text-base font-semibold text-emerald-800 dark:text-emerald-300">{completedNotice}</p>
          <Button onClick={onNewSale}><Plus aria-hidden className="size-4" /> New sale</Button>
        </div>
      );
    }
    return <div className="grid justify-items-center gap-3 p-10 text-center">
      <p className="max-w-sm text-sm text-pretty text-muted-foreground">{cashier ? CASHIER_MISSING : "Receipt not found."}</p>
      {cashier ? <CopyForManager /> : null}
      <Button variant="outline" onClick={onNewSale}>Back to checkout</Button>
      {access.capabilities.checkout ? <p className="text-sm text-muted-foreground">In checkout, open Orders to search by order or receipt number.</p> : null}
    </div>;
  }
  if (view.order.state === "unpaid" || view.order.state === "discarded") {
    return (
      <div className="grid flex-1 place-items-center gap-3 p-10 text-center">
        <p className="text-sm text-muted-foreground">{view.order.title} {view.order.state === "discarded" ? "was discarded. Restore it from Orders before editing or payment." : "isn’t paid yet."}</p>
        <Button onClick={() => onOpenOrder(orderId)}>Open the order</Button>
      </div>
    );
  }

  const { order, lines, payments, totals } = view;
  const isVoid = order.status === "void";
  const customerName = receiptName(view);
  const bookings = receiptBookings(view);
  const tripStayRef = receiptTripStayReference(view);
  const change = changeDue(payments);
  const coupon = couponLabel(view);
  const member = totals.member ?? 0;
  const staffDiscount = roundMoney(totals.discount - totals.coupon - member);
  // POS line refunds, in satang. Past the history limit the totals are lower bounds, so none are shown.
  const truncated = Boolean(view.refundHistoryTruncated);
  const refunded = truncated ? 0 : refundedSatang(view);
  const net = totals.total - refunded;
  const paid = order.status === "paid";
  const commissionLines = new Map(commission?.lines.map((row) => [row.lineId as string, row]));
  const waiting = approvals?.some((r) => r.status === "pending") ?? false;
  // A cashier who must ask can't send a second request while one waits.
  const refundLocked = !access.capabilities.approve && access.cashierRules.refund === "manager" && waiting;
  const refundsRecorded = hasLineRefunds(view);
  const sessionUsed = lines.some(sessionPaid);
  const sessionRow = lines.find(sessionPaid)?._id ?? null;
  const shownTask = paid ? task : null;
  // Products, packages, vouchers, session cover or goodwill: null for every receipt from before commerce.
  const commerce = receiptCommerce(view);

  /** Focus the notice once it renders, or the ⋯ / a fallback control. */
  function focusAfter(target: HTMLElement | null | undefined) {
    (target ?? toolbarRef.current?.querySelector<HTMLElement>('[aria-label="More receipt actions"]'))?.focus();
  }

  function say(message: string) {
    flushSync(() => setNotice(message));
    noticeRef.current?.focus();
  }

  /** Closes the form. Cancel returns focus to the line's Refund; a finished refund or request shows, focused, under its line. */
  function closeRefund(lineId: Id<"orderLines">, message?: string) {
    flushSync(() => {
      setRefunding(null);
      setRefundDirty(false);
      setRefundBusy(false);
      if (message) setLineNotes((notes) => ({ ...notes, [lineId]: message }));
    });
    const note = document.querySelector<HTMLElement>(`[data-line-note="${lineId}"]`);
    const trigger = document.querySelector<HTMLElement>(`[data-refund-trigger="${lineId}"]`);
    (message ? note ?? trigger : trigger)?.focus();
  }

  function openTask(next: Task) {
    setNotice("");
    setTask(next);
  }

  async function closeTask(message?: string) {
    // The toolbar's Close waits for a running write; a finished one closes with its result.
    if (taskBusy && !message) return;
    // Only the task's own edits prompt here; an open refund draft stays mounted and keeps its own guard.
    if (!message && taskDirty && !(await confirmDiscard())) return;
    flushSync(() => {
      setTask(null);
      setTaskBusy(false);
      setTaskDirty(false);
      if (message) setNotice(message);
    });
    focusAfter(message ? noticeRef.current : null);
  }

  function choosePaper(next: Paper) {
    setStoredPaper(next);
    say(`Prints on ${next} mm paper · remembered on this device`);
  }

  // Share opens the system sheet where there is one; anywhere else (or if it fails) it copies.
  async function share() {
    setNotice("");
    setManualShare(null);
    const text = receiptText(view!, business, shareCopy.current ?? undefined);
    if (canShare) {
      try {
        await navigator.share({ title: `Receipt ${formatReceiptNumber(order.receiptNumber ?? 0)}`, text });
        return;
      } catch (err) {
        // Closing the share sheet is not a failure, and nothing is copied.
        if ((err as Error).name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Receipt copied.");
    } catch {
      setManualShare({ orderId, text });
      setNotice("Copy the receipt text below.");
    }
  }

  const stays = canOpenResortDesk(access, "bookings") ? billStays(view) : [];
  const receiptNumber = formatReceiptNumber(order.receiptNumber ?? 0);
  const leadsTo = billLinks(view, access);
  const paidWith = [...new Set([...payments.map((payment) => payment.method === "promptpay" ? "PromptPay" : TENDER_LABELS[payment.method].short.toLowerCase()), ...(commerce?.voucherTenders.length ? ["voucher"] : []), ...(view.creditPayments?.length ? ["credit"] : [])])].join(" + ");

  return (
    <div
      data-testid="receipt-view"
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Escape" && !event.defaultPrevented && shownTask && !taskBusy) {
          event.preventDefault();
          event.stopPropagation();
          void closeTask();
        }
      }}
      className={cn(
        "grid min-w-0 flex-1 content-start gap-x-8 gap-y-3 px-4 py-3 sm:gap-y-5 sm:py-5 sm:px-6 lg:grid-cols-[24rem_minmax(0,1fr)] lg:px-8 lg:py-6 xl:mx-auto xl:w-full xl:max-w-6xl",
        TOUCH_TARGETS,
      )}
    >
      <style>{printCss(paper, pageLengthMm)}</style>

      {/* What this receipt is, and the toolbar, before anything else. */}
      <header className="flex flex-wrap items-end justify-between gap-3 lg:col-span-2 print:hidden">
        <div className="min-w-0">
          <TabTitle record={order.receiptNumber === undefined ? null : receiptNumber} />
          <h2 ref={headingRef} tabIndex={-1} aria-describedby={`${ids}-total ${ids}-change`} className="flex flex-wrap items-center gap-2 rounded font-serif text-2xl font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Receipt {receiptNumber}
            {paid && view.fullyRefunded ? (
              <span data-testid="receipt-status" className={cn("rounded-full px-2 py-0.5 text-xs font-medium tracking-normal", TONES.muted.bg, TONES.muted.text)}>Refunded</span>
            ) : paid && refunded > 0 ? (
              <span data-testid="receipt-status" className="rounded-full bg-muted px-2 py-0.5 font-sans text-xs font-medium">Partly refunded · {satangMoney(refunded, order.currency)}</span>
            ) : paid ? <span data-testid="receipt-status" className="inline-flex h-6 items-center gap-1 rounded-full bg-emerald-50 px-2.5 font-sans text-[13px] font-medium tracking-normal text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300"><Check aria-hidden className="size-3.5" />Paid</span> : null}
          </h2>
          <p id={`${ids}-total`} className="mt-0.5 text-sm text-muted-foreground">
            {order.title} · <span className="font-medium text-foreground font-sans tabular-nums">{formatMoney(totals.total)}</span> · {isVoid ? "Void" : `Paid${paidWith ? ` by ${paidWith}` : ""}`}
            {!isVoid && view.paymentRecord.tendersAmended ? " · corrected" : ""}
          </p>
          {leadsTo.length ? (
            <nav aria-label="On this bill" className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
              {leadsTo.map((link) => <Link key={link.href} href={link.href} preload={false} className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground">{link.label}</Link>)}
            </nav>
          ) : null}
          {/* On a phone the receipt preview starts folded, so the change to hand back shows here too. */}
          {change && !isVoid ? (
            <p id={`${ids}-change`} data-testid="receipt-change" className="mt-1 text-sm text-muted-foreground">
              Cash received <span className="font-sans tabular-nums">{formatMoney(cashReceived(payments))}</span> · Change due <span className="font-semibold text-foreground font-sans tabular-nums">{formatMoney(change)}</span>
            </p>
          ) : null}
          {notice ? <p ref={noticeRef} tabIndex={-1} role="status" className="mt-1 rounded text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">{notice}</p> : null}
        </div>
        <div ref={toolbarRef} role="toolbar" aria-label="Receipt actions" className="flex flex-wrap items-center gap-1.5 max-sm:w-full sm:gap-2">
          {/* While Correct payment or Void… is open, the toolbar is only its Close. */}
          {shownTask ? null : (
            <>
              <Button variant="outline" className="px-2 sm:px-4" aria-label="Print" onClick={() => { beforePrint(); window.print(); }} aria-describedby="receipt-print-help"><Printer aria-hidden className="size-4" /><span>Print<span className="max-sm:sr-only"> · {paper} mm</span></span></Button>
              <span id="receipt-print-help" className="sr-only">Prints {paper} mm wide, as long as the receipt.</span>
              {/* On a phone this is a bar of its own at the bottom, by the thumb. */}
              <div data-testid="receipt-new-sale" data-admin-bottom-bar="sm" className="contents max-sm:fixed max-sm:inset-x-0 max-sm:bottom-[var(--admin-tab-bar,0px)] max-sm:z-20 max-sm:flex max-sm:border-t max-sm:border-border max-sm:bg-card max-sm:px-4 max-sm:pt-3 max-sm:pb-[max(0.75rem,calc(env(safe-area-inset-bottom)-var(--admin-tab-bar,0px)))]">
                <Button className="px-3 max-sm:h-12 max-sm:flex-1 sm:px-4" disabled={refundBusy} onClick={() => { void confirmDiscard().then((discard) => { if (discard) onNewSale(); }); }}><Plus aria-hidden className="size-4" /> New sale</Button>
              </div>
            </>
          )}
          {shownTask ? (
            <Button variant="ghost" disabled={taskBusy} onClick={() => closeTask()} aria-label={`Close ${shownTask === "correct" ? "Correct payment" : "Void"}`}>
              <X aria-hidden className="size-4" /> Close
            </Button>
          ) : (
            <MoreMenu
              label="More receipt actions"
              items={[
                { label: "Share", onSelect: () => void share() },
                { label: paper === "58" ? "Use 80 mm paper" : "Use 58 mm paper", onSelect: () => choosePaper(paper === "58" ? "80" : "58") },
                { label: "Correct payment", onSelect: () => openTask("correct"), hidden: !paid },
                // pos.voidOrder and voidUnreceivedOrder refuse a receipt with refunds (ORDER_HAS_REFUNDS).
                // A visit a session paid for (GIVE_SESSION_BACK) can't be voided: Return items gives the session back.
                { label: "Return items · give the session back", onSelect: () => setReturningSession(true), hidden: !paid || refundsRecorded || !sessionUsed },
                { label: refundsRecorded ? "Void… · not after a refund" : "Void…", onSelect: () => openTask("void"), destructive: true, disabled: refundsRecorded, hidden: !paid || (sessionUsed && !refundsRecorded) },
              ]}
            />
          )}
        </div>
      </header>
      {paid && !shownTask && stays.length && access.capabilities.bookings ? (
        <div className="grid gap-2 lg:col-span-2 print:hidden">
          <InlineErrorBoundary resetKey={orderId} message="Couldn’t load the stay on this bill.">
            <Suspense fallback={null}>{stays.map((id) => <ReceiptCheckOut key={id} bookingId={id} />)}</Suspense>
          </InlineErrorBoundary>
        </div>
      ) : null}
      {manualShare?.orderId === orderId ? <Textarea aria-label="Receipt text" className="col-span-full min-h-40 p-3 print:hidden" readOnly value={manualShare.text} onFocus={(event) => event.currentTarget.select()} /> : null}

      <div className={cn("grid w-full min-w-0 content-start justify-items-center gap-3 lg:sticky lg:top-6 lg:justify-items-start lg:self-start", shownTask && "max-sm:hidden")}>
        <Disclosure label="Receipt preview" open={!phone} className={cn("receipt-preview sm:[&>summary]:hidden print:[&>summary]:hidden", viewport === "pending" && "max-sm:[&>div:not(:has([data-print-measure]))]:hidden")} contentClassName="flex justify-center pb-0 lg:justify-start">
        <article ref={receiptRef} data-sentence-budget="ignore" className="pos-receipt relative w-full min-w-0 max-w-sm rounded-xl border border-border bg-card p-4 sm:p-5 font-mono text-[13px] leading-snug [overflow-wrap:anywhere] shadow-sm" aria-label="Receipt">
          {isVoid ? (
            <p className="mb-3 rounded border-2 border-destructive px-2 py-1 text-center font-bold tracking-widest text-destructive uppercase">
              Void · {order.voidReason}
            </p>
          ) : null}
          <header className="text-center">
            <p className="text-base font-bold">{business}</p>
            <p>Receipt {formatReceiptNumber(order.receiptNumber ?? 0)}</p>
            <p className="text-xs">{order.title}</p>
            <p className="text-xs">Issued {order.paidAt ? formatResort(order.paidAt, "d MMM yyyy, HH:mm") : ""}</p>
            {customerName ? <p className="text-xs">Customer: {customerName}</p> : null}
            {bookings ? <p className="text-xs [overflow-wrap:anywhere]">{bookings}</p> : null}
            {tripStayRef ? <p className="text-xs [overflow-wrap:anywhere]" data-testid="receipt-for-stay">For stay {tripStayRef}</p> : null}
          </header>
          <hr className="my-3 border-dashed border-border" />
          <ul className="space-y-2">
            {lines.map((line) => {
              const extras = commerce?.rows.get(line._id);
              if (extras) return <CommerceReceiptRow key={line._id} line={line} extras={extras} coupon={coupon} truncated={truncated} />;
              const lineRefunded = truncated ? 0 : line.refundedAmountSatang ?? 0;
              const exempt = isLineVatExempt(line);
              const safeDetail = line.kind === "stay_addon" ? safeStayAddOnReceiptDetail(line.detail) : "";
              const metaParts = [
                line.staffName,
                line.qty > 1 ? `${formatMoney(linePrice(line))} each` : "",
                safeDetail,
                exempt ? "VAT exempt" : "",
              ].filter(Boolean);
              return (
              <li key={line._id}>
                <div className="flex justify-between gap-2">
                  <span className="min-w-0">
                    {line.name}{line.qty > 1 ? ` ×${line.qty}` : ""}

                  </span>
                  <span className="shrink-0 font-sans tabular-nums">{formatMoney(lineGross(line))}</span>
                </div>
                {metaParts.length ? (
                  <p className="text-xs opacity-70">{metaParts.join(" · ")}</p>
                ) : null}
                {/* As paid: the row's planned date and time, frozen with it. Later links don't rewrite the receipt. */}
                {line.kind === "service" && receiptSchedule(line.schedule) ? <p className="text-xs opacity-70">{receiptSchedule(line.schedule)}</p> : null}
                {lineStaffDiscount(line) ? (
                  <div className="flex justify-between gap-2 text-xs opacity-70">
                    <span>Discount</span>
                    <span className="font-sans tabular-nums">{formatMoney(-lineStaffDiscount(line))}</span>
                  </div>
                ) : null}
                {lineMemberDiscount(line) ? (
                  <div className="flex justify-between gap-2 text-xs opacity-70" data-testid="receipt-line-member">
                    <span>Member discount</span>
                    <span className="font-sans tabular-nums">{formatMoney(-lineMemberDiscount(line))}</span>
                  </div>
                ) : null}
                {line.couponDiscount && lineCouponDiscount(line) ? (
                  <div className="flex justify-between gap-2 text-xs opacity-70" data-testid="receipt-line-coupon">
                    <span className="min-w-0">{coupon}</span>
                    <span className="shrink-0 font-sans tabular-nums">{formatMoney(-lineCouponDiscount(line))}</span>
                  </div>
                ) : null}
                {lineRefunded ? (
                  <div className="flex justify-between gap-2 text-xs" data-testid="receipt-line-refunded">
                    <span>Refunded</span>
                    <span className="font-sans tabular-nums">{satangMoney(-lineRefunded, line.currency)}</span>
                  </div>
                ) : null}
              </li>
              );
            })}
          </ul>
          {truncated ? <p data-screen-only="" className="mt-2 font-sans text-xs text-muted-foreground print:hidden">Too many refunds to total here. See History.</p> : null}
          <hr className="my-3 border-dashed border-border" />
          <dl className="space-y-1">
            {commerce?.goodwill ? <GoodwillTotals subtotal={totals.subtotal} discount={totals.discount} coupon={totals.coupon} couponLabel={coupon} goodwill={commerce.goodwill} member={member} /> : totals.coupon || member ? (
              <>
                <div className="flex justify-between gap-2"><dt>Subtotal</dt><dd className="font-sans tabular-nums">{formatMoney(totals.subtotal)}</dd></div>
                {staffDiscount ? <div className="flex justify-between gap-2"><dt>Discounts</dt><dd className="font-sans tabular-nums">{formatMoney(-staffDiscount)}</dd></div> : null}
                {member ? <div className="flex justify-between gap-2"><dt>Member discount</dt><dd className="font-sans tabular-nums">{formatMoney(-member)}</dd></div> : null}
                {totals.coupon ? <div className="flex justify-between gap-2" data-testid="receipt-coupon-total"><dt className="min-w-0">{coupon}</dt><dd className="shrink-0 font-sans tabular-nums">{formatMoney(-totals.coupon)}</dd></div> : null}
              </>
            ) : null}
            <div className="flex justify-between font-bold"><dt>Total</dt><dd className="font-sans tabular-nums">{formatMoney(totals.total)}</dd></div>
            {commerce?.voucherSaleOnly ? <NotTaxInvoice /> : (
              <>
                {!totals.vatExempt || totals.vat > 0 ? (
                  <div className="flex justify-between text-xs"><dt>VAT 7% included</dt><dd className="font-sans tabular-nums">{formatMoney(totals.vat)}</dd></div>
                ) : null}
                {totals.vatLater ? <VatWithVisits /> : null}
                {totals.vatExempt ? (
                  <div className="flex justify-between text-xs" data-testid="receipt-vat-exempt"><dt>VAT exempt</dt><dd className="font-sans tabular-nums">{formatMoney(totals.vatExempt)}</dd></div>
                ) : null}
              </>
            )}
            {totals.deposit ? <div className="flex justify-between"><dt>Paid in advance</dt><dd className="font-sans tabular-nums">{formatMoney(-totals.deposit)}</dd></div> : null}
            {payments.map((payment) => (
              <div key={payment._id} className="flex justify-between">
                <dt>{TENDER_LABELS[payment.method].long}</dt>
                <dd className="font-sans tabular-nums">{formatMoney(payment.received ?? payment.amount)}</dd>
              </div>
            ))}
            {commerce?.voucherTenders.length ? <VoucherTenderRows tenders={commerce.voucherTenders} /> : null}
            {(view.creditPayments ?? []).map((credit) => (
              <div key={credit._id} className="flex justify-between" data-testid="receipt-credit-tender">
                <dt>Prepaid credit</dt>
                <dd className="font-sans tabular-nums">{formatMoney(credit.amount)}</dd>
              </div>
            ))}
            {change ? <div className="flex justify-between"><dt>Change</dt><dd className="font-sans tabular-nums">{formatMoney(change)}</dd></div> : null}
            {refunded ? (
              <>
                <div className="flex justify-between" data-testid="receipt-refunded"><dt>Refunded</dt><dd className="font-sans tabular-nums">{satangMoney(-refunded, order.currency)}</dd></div>
                <div className="flex justify-between font-bold" data-testid="receipt-net"><dt>Net</dt><dd className="font-sans tabular-nums">{formatMoney(net, order.currency)}</dd></div>
              </>
            ) : null}
          </dl>
          <ReceiptLeft tenders={commerce?.voucherTenders} packages={view.packagesLeft} />
          {totals.coupon ? (
            <p className="mt-3 border-t border-dashed border-border pt-2 text-center text-xs">You saved {formatMoney(totals.coupon)} with <span className="whitespace-nowrap">{view.promotion?.code ?? "a coupon"}</span></p>
          ) : null}
          <p className="mt-4 text-center text-xs">Thank you</p>
        </article>
        </Disclosure>
      </div>

      <div
        data-testid="receipt-side"
        className="grid min-w-0 content-start gap-4 print:hidden"
      >
        {isVoid ? (
          <div className="grid gap-1 text-sm text-muted-foreground" data-testid="receipt-void-status">
            <p>Voided by {order.voidedBy}{order.voidedAt ? ` on ${staffDateTime(order.voidedAt)}` : ""} · order and receipt numbers stay on record</p>
            {view.paymentRecord.voidUnreceived ? <p>Entered by mistake · no money was received, no refund sent</p> : null}
          </div>
        ) : null}
        {commissionProbe}
        {paid ? <StockCheckNotice orderId={order._id} /> : null}
        <OrderApprovalStatus requests={approvals} lines={lines} decide />
        {commerce ? <ShareCopyBridge copyRef={shareCopy} /> : null}
        <CommerceReceiptStatus orderId={order._id} />
        <ReturnInProgressNotice view={view} onCompleted={(message) => setCompletedReturn({ orderId: order._id, message })} />
        <ReplacementVouchers view={view} />
        {returningSession ? <LazyReturnItemsSheet view={view} lineId={sessionRow} onClose={() => setReturningSession(false)} onCompleted={(message) => setCompletedReturn({ orderId: order._id, message })} /> : null}
        {shownTask === "correct" ? <CorrectPayment key={`${order._id}:correct`} view={view} onDone={closeTask} onBusyChange={setTaskBusy} onDraftChange={setTaskDirty} /> : null}
        {shownTask === "void" ? <VoidPanel key={`${order._id}:void`} view={view} waiting={waiting} onDone={closeTask} onBusyChange={setTaskBusy} onDraftChange={setTaskDirty} /> : null}
        <Card role="region" aria-label="Items" data-testid="receipt-items" className={cn("overflow-hidden", shownTask && "hidden")}>
          <h3 className="border-b border-border bg-card px-4 py-3 sm:px-5 sm:py-4 text-base font-semibold">Items</h3>
          <ul className="divide-y divide-border">
            {lines.map((line) => {
              const refundable = paid && !truncated && (line.remainingRefundableSatang ?? 0) > 0;
              // A commerce receipt's visits go through Return items; only room stays point to their booking.
              const routed = paid && line.net > 0 ? refundElsewhere(view, line) : null;
              const elsewhere = routed === "appointment" && view.commerce ? null : routed;
              const showRefund = refundable && refunding === null;
              const linkable = paid && Boolean(linkTarget(line)) && (canLink || view.links.some((l) => l.lineId === line._id && l.status === "active"));
              const note = lineNotes[line._id];
              const unscheduled = line.kind === "service" && !line.schedule?.date && !line.startAt && !view.links.some((l) => l.lineId === line._id && l.status === "active");
              return <li key={line._id} className="scroll-mt-[calc(var(--admin-top,3.5rem)+0.5rem)] px-4 py-3 sm:px-5 sm:py-4">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[15px] font-medium">{line.name}{line.qty > 1 ? ` ×${line.qty}` : ""}</p>
                  <p className="shrink-0 text-[15px] font-medium font-sans tabular-nums">{formatMoney(line.net)}</p>
                </div>
                {view.sellerEnabled && isSellerLine(line) ? <PaidSeller view={view} line={line} canChange={paid && access.capabilities.approve} /> : null}
                {commissionLines.get(line._id) ? (
                  // A failed load leaves the receipt without its commission, never without its lines.
                  <InlineErrorBoundary message="" renderFallback={() => null}>
                    <Suspense fallback={null}><ReceiptCommission line={line} bill={commissionLines.get(line._id)!} editable={paid} /></Suspense>
                  </InlineErrorBoundary>
                ) : null}
                {commerce && commerce.rows.has(line._id) ? <RowHistory line={line} extras={commerce.rows.get(line._id)!} receipt={commerce} slips={paid} /> : null}
                {paid && line.retailRange && line.retailRangeState === "reserved" ? <div className="mt-3 grid gap-2 text-sm">
                  <p>{line.detail}</p>
                  <ReservationActions branchId={line.retailRange.branchId}
                    row={{ id: line._id, range: line.retailRange.offer, quantity: line.qty, canQuote: Boolean(line.pickupCanQuote), pickupExpiresAt: line.pickupExpiresAt ?? null }}
                    onOpenOrder={async id => { if (id !== orderId) onOpenOrder(id); return true; }} />
                </div> : null}
                {unscheduled ? <span className="mt-1 inline-flex rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 dark:bg-amber-400/10 dark:text-amber-300">Not scheduled</span> : null}
                {elsewhere ? <span className="ml-2"><InfoTip label={`Refunding ${line.name}`}>{elsewhere === "booking" ? "Refund this on the booking." : "Refund this on the appointment."}</InfoTip></span> : null}
                {note ? (
                  <p data-screen-only="" data-line-note={line._id} tabIndex={-1} role="status" className="mt-1 flex items-start gap-1.5 rounded font-sans text-xs font-medium text-emerald-800 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-emerald-300 print:hidden">
                    <Check aria-hidden className="mt-px size-3.5 shrink-0" /> {note}
                  </p>
                ) : null}
                {/* An open form stays until closed, even if this line was just refunded in full. */}
                {paid && refunding === line._id ? (
                  <RefundForm view={view} line={line} waiting={waiting} onDraftChange={setRefundDirty} onBusyChange={setRefundBusy} onCancel={() => { void confirmDiscard().then((discard) => { if (discard) closeRefund(line._id); }); }} onDone={(message) => closeRefund(line._id, message)} />
                ) : showRefund || linkable ? (
                  <div data-screen-only="" className="mt-1 flex flex-wrap items-center gap-2 font-sans print:hidden">
                    {linkable ? <LineLink view={view} line={line} /> : null}
                    {showRefund ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-refund-trigger={line._id}
                        aria-label={`Refund ${line.name}`}
                        disabled={refundLocked}
                        onClick={() => { setNotice(""); setRefunding(line._id); }}
                        className="h-11 px-3 font-sans text-sm text-foreground"
                      >
                        Refund
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {paid ? <ReturnItemsAction view={view} line={line} onCompleted={(message) => setCompletedReturn({ orderId: order._id, message })} /> : null}
              </li>;
            })}
          </ul>
        </Card>
        <LinkedRefunds view={view} />
        {/* Cashiers work the till: the paged ledgers are for managers and owners. */}
        {/* Out of sight while a task is open, but kept mounted: it reopens as it was, with the task's result. */}
        {cashier ? null : <ReceiptHistory view={view} className={shownTask ? "hidden" : undefined} />}
      </div>
    </div>
  );
}
