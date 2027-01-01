import { MAX_TRANSFER_LINES } from "convex/shared/commerce/caps";
import { purchaseValue } from "convex/shared/commerce/stock";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowLeft, ArrowRightLeft, ExternalLink, Flag, PackagePlus, Pencil, RotateCcw, Undo2 } from "lucide-react";
import { flushSync } from "react-dom";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { PHONE_LIST } from "./phone-list";
import { PurchasingForm } from "./PurchasingForm";
import { PostWarning } from "./PostWarning";
import { useKeptPost } from "./use-kept-post";
import { STOCK_TABLE } from "./stock-table";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import {
  Callout,
  EditorSheet,
  NoticeBar,
  useNotice,
} from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { useRouter, useSearchParams } from "@/platform/navigation";
import type { AppHref } from "@/platform/href";
import type { StockLineDraft } from "./stock-types";
import { PurchaseEventHistory } from "./PurchaseEventHistory";
import { formatMoney } from "@/shared/format";
import {
  CORRECTION_REASON_CHIPS,
  createOperationKey,
  HOLD_STATUS_META,
  invoiceVariance,
  parseStockError,
  PROBLEM_STATUS_META,
  RECEIPT_KIND_META,
  rejectReasonLabel,
  returnOutcomeLabel,
  stockDetailHref,
  stockReturnLabel,
} from "./stock-format";
import { sanitizeStockReturnTo } from "./stock-return";
import { formatPackQuantity, formatUnitCost } from "./purchase-pack";
import { StockStaleBanner, useStockDirtyGuard } from "./StockFormGuard";
import { transferHref } from "./job-links";
import { CorrectReceiptLineSheet, CreateTransferSheet, nearby, OrderEditorSheet, ReceiveDeliverySheet, ReturnToSupplierSheet, ReverseReturnSheet } from "./lazy-sheets";
import { TabTitle } from "@/lib/react/use-tab-title";

type ReceiptDetailResult = FunctionReturnType<typeof api.commerce.purchasing.receipt>;
type ReceiptRow = ReceiptDetailResult["receipt"];
type ReceiptLineRow = ReceiptDetailResult["lines"][number];
type AdjustmentRow = FunctionReturnType<typeof api.commerce.purchasing.receiptAdjustments>["page"][number];

export function SupplierReceiptDetailView({ receiptId }: { receiptId: string }) {
  const t = useTranslations("Commerce.stock.purchasing.receipt");
  const transferT = useTranslations("Commerce.stock.transfers");
  const { current: branch, branches, select: selectBranch } = useAdminBranch();
  const router = useRouter();
  const searchParams = useSearchParams();
  const focusMovement = searchParams.get("focusMovement");
  const returnTo = sanitizeStockReturnTo(searchParams.get("returnTo"));
  const { notice, show, clear } = useNotice();

  const id = receiptId as Id<"supplierReceipts">;
  const detail = useQuery(api.commerce.purchasing.receipt, { receiptId: id });
  const [tab, setTab] = useState<"overview" | "history">("overview");
  const adjustmentPage = usePaginatedQuery(api.commerce.purchasing.receiptAdjustments,
    detail && tab === "overview" ? { receiptId: id } : "skip", { initialNumItems: 25 });
  const adjustments = adjustmentPage.results;

  const { results: events, status: historyStatus, loadMore: loadMoreHistory } = usePaginatedQuery(
    api.commerce.purchasing.history,
    detail && tab === "history"
      ? { branchId: detail.receipt.branchId, entity: "receipt", entityId: detail.receipt._id }
      : "skip",
    { initialNumItems: 20 },
  );

  const [editMetaOpen, setEditMetaOpen] = useState(false);
  const [correctingLineId, setCorrectingLineId] = useState<Id<"supplierReceiptLines"> | null>(null);
  const [returningLineId, setReturningLineId] = useState<Id<"supplierReceiptLines"> | null>(null);
  const [reportingLine, setReportingLine] = useState<ReceiptLineRow | null>(null);
  const [reversingAdjustment, setReversingAdjustment] = useState<AdjustmentRow | null>(null);
  const [followUpAdjustment, setFollowUpAdjustment] = useState<AdjustmentRow | null>(null);
  const [receivingMissing, setReceivingMissing] = useState(false);
  /** What the transfer sheet opened with: its own draft changes what is left, and must not change the sheet. */
  const [sendingOnward, setSendingOnward] = useState<{ initialLines: StockLineDraft[]; leftOut: string[]; archived: string[] } | null>(null);
  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const [replacementReturn, setReplacementReturn] = useState<Pick<AdjustmentRow, "_id" | "variantId" | "item" | "quantity"> | null>(null);
  // What of this delivery is already on its way to another branch, and which of its items can still be.
  const deliveredIds = access?.requester && detail && detail.receipt.branchId === branch?.id
    ? [...new Set(detail.lines.filter((line) => line.eligible > 0).map((line) => line.variantId))] : [];
  const onwardRows = useQuery(api.commerce.stockExpansion.onwardFromReceipt,
    branch && deliveredIds.length ? { branchId: branch.id, receiptId: id, variantIds: deliveredIds } : "skip");
  const actionOpener = useRef<HTMLElement | null>(null);
  const resumeActionFocus = useRef(false);
  const receiptHeading = useRef<HTMLHeadingElement>(null);

  const focusedLine = detail?.receipt.branchId === branch?.id && focusMovement
    ? detail?.lines.find(line => line.movementId === focusMovement)
    : undefined;
  const focusedLineId = focusedLine?._id;
  useEffect(() => {
    if (tab !== "overview" || !focusedLineId) return;
    const target = document.getElementById(`receipt-stock-line-${focusedLineId}`);
    target?.focus();
  }, [focusedLineId, tab]);

  if (!branch) return null;
  if (detail === undefined) return <SkeletonRows label="Loading supplier receipt" rows={5} />;

  const { receipt, lines, holds, permissions, sourceOrderDueUnits } = detail;

  if (receipt.branchId !== branch.id) {
    const targetBranch = branches.find((b) => b.id === receipt.branchId);
    return (
      <Callout
        tone="warning"
        title="Different branch selected"
        action={
          <div className="flex flex-wrap gap-2">
            {targetBranch ? (
              <Button type="button" size="sm" onClick={() => void selectBranch(targetBranch.id)}>
                Switch to {targetBranch.name}
              </Button>
            ) : null}
            <ButtonLink href={returnTo ?? "/admin/stock/purchasing?tab=receipts"} variant={targetBranch ? "ghost" : "default"} size="sm">
              Back to {stockReturnLabel(returnTo, "Purchasing")}
            </ButtonLink>
          </div>
        }
      >
        This supplier receipt ({receipt.reference}) belongs to {targetBranch ? targetBranch.name : "another branch"}. Switch to its branch to inspect or adjust it.
      </Callout>
    );
  }

  const correctingLine = correctingLineId ? lines.find((l) => l._id === correctingLineId) ?? null : null;
  const returningLine = returningLineId ? lines.find((l) => l._id === returningLineId) ?? null : null;
  const defaultBackHref: AppHref = receipt.orderId
    ? `/admin/stock/purchasing/orders/${receipt.orderId}`
    : "/admin/stock/purchasing?tab=receipts";
  const defaultBackLabel = receipt.orderId ? (receipt.orderReference ? `Order ${receipt.orderReference}` : "Order") : "Receipts";
  const receiptPath: AppHref = `/admin/stock/purchasing/receipts/${receipt._id}`;
  const currentReceiptHref = stockDetailHref(receiptPath, returnTo);
  const sourceOrderHref = returnTo?.split("?")[0] === defaultBackHref ? returnTo : stockDetailHref(defaultBackHref, currentReceiptHref);
  // Cost columns and the receipt total are for buyers and stock leads; the server omits them for everyone else.
  const seeCost = permissions.buyer || permissions.lead;
  const variance = invoiceVariance(receipt.invoiceTotal, receipt.acceptedValue);
  const otherBranches = branches.filter((b) => b.id !== branch.id && b.state === "active");
  // What this delivery put on the shelf, less corrections and returns, one line per item.
  const delivered = new Map<Id<"productVariants">, { line: ReceiptLineRow; units: number }>();
  for (const line of lines) {
    if (line.eligible > 0) delivered.set(line.variantId, { line, units: line.eligible + (delivered.get(line.variantId)?.units ?? 0) });
  }
  // Less what is already on a transfer from this delivery; an archived item can't be on one.
  const sentOn = new Map((onwardRows ?? []).map((row) => [row.variantId, row]));
  const all = [...delivered.values()].map(({ line, units }) => {
    const { sent = 0, active = true } = sentOn.get(line.variantId) ?? {};
    return { line, units: Math.max(0, units - sent), sent: Math.min(units, sent), active, name: `${line.item.productName} · ${line.item.variantLabel}` };
  });
  const sentUnits = all.reduce((sum, item) => sum + item.sent, 0);
  const onward = all.filter((item) => item.active && item.units > 0);
  const archived = all.filter((item) => !item.active && item.units > 0).map((item) => item.name);
  const offersOnward = access?.requester === true && otherBranches.length > 0 && onwardRows !== undefined;

  function openAdjustment(opener: HTMLElement, open: () => void) {
    actionOpener.current = opener;
    resumeActionFocus.current = false;
    open();
  }

  function closeAdjustment(close: () => void) {
    resumeActionFocus.current = true;
    close();
  }

  function restoreAdjustmentFocus(event: Event) {
    if (!actionOpener.current) return;
    event.preventDefault();
    if (!resumeActionFocus.current) return;
    const opener = actionOpener.current;
    actionOpener.current = null;
    resumeActionFocus.current = false;
    (opener.isConnected ? opener : receiptHeading.current)?.focus();
  }

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <ButtonLink
              href={returnTo ?? defaultBackHref}
              variant="ghost"
              size="sm"
              className="-ml-2"
            >
              <ArrowLeft aria-hidden className="size-4" />
              {returnTo ? stockReturnLabel(returnTo, defaultBackLabel) : defaultBackLabel}
            </ButtonLink>
            <span className="text-xs text-muted-foreground">· {branch.name}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 ref={receiptHeading} tabIndex={-1} className="font-mono text-xl font-semibold text-foreground">{receipt.reference}</h2>
            <TabTitle record={receipt.reference} />
            <StatusBadge {...RECEIPT_KIND_META[receipt.kind]} />
          </div>
          <p className="text-xs text-muted-foreground">
            {receipt.supplier?.name ? `${receipt.supplier.name} · ` : ""}
            {receipt.deliveryReference ? `Delivery ref ${receipt.deliveryReference} · ` : ""}
            Posted by {receipt.actorLabel} · {staffDateTime(receipt.createdAt)}
          </p>
          <dl aria-label="Receipt quantities" className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <div className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">Accepted</dt><dd className="font-semibold tabular-nums">{receipt.acceptedUnits}</dd></div>
            <div className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">Rejected</dt><dd className="font-semibold tabular-nums">{receipt.rejectedUnits}</dd></div>
            {receipt.heldUnits > 0 ? <div className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">Held</dt><dd className="font-semibold tabular-nums">{receipt.heldUnits}</dd></div> : null}
            {receipt.orderId ? <div className="flex items-baseline gap-1.5"><dt className="text-muted-foreground">Order due now</dt><dd className="font-semibold tabular-nums">{sourceOrderDueUnits ?? "Unavailable"}</dd></div> : null}
          </dl>
          {receipt.orderId ? (
            <Link href={sourceOrderHref} className="flex min-h-11 w-fit items-center text-sm font-medium underline underline-offset-4 sm:min-h-7">
              {receipt.orderReference ? `Source order ${receipt.orderReference}` : "Source order"}
            </Link>
          ) : null}
          {seeCost && (receipt.acceptedValue !== undefined || receipt.invoiceTotal !== undefined) ? (
            <p className="text-sm tabular-nums text-foreground">
              Receipt total <strong>{formatMoney(receipt.acceptedValue ?? 0)}</strong>
              {receipt.invoiceTotal !== undefined ? <> · Invoice <strong>{formatMoney(receipt.invoiceTotal)}</strong></> : null}
            </p>
          ) : null}
          {receipt.overDeliveredUnits ? (
            <p className="text-xs text-muted-foreground">
              Includes {receipt.overDeliveredUnits} over-delivered {receipt.overDeliveredUnits === 1 ? "unit" : "units"} accepted within the branch tolerance.
            </p>
          ) : null}
        </div>

        {offersOnward && (sentUnits > 0 || (!onward.length && archived.length > 0)) ? (
          <p className="text-xs text-muted-foreground">
            {[
              sentUnits > 0 ? `${sentUnits} ${sentUnits === 1 ? "unit from this delivery is" : "units from this delivery are"} already on a transfer.` : "",
              !onward.length && archived.length > 0 ? `Archived, so it can’t be sent on: ${archived.join(", ")}.` : "",
            ].filter(Boolean).join(" ")}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {permissions.receiver && (receipt.orderId || permissions.directReceipt) && lines.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" {...nearby(ReceiveDeliverySheet)} onClick={() => setReceivingMissing(true)}>
              <PackagePlus aria-hidden className="size-3.5" />
              Receive missing units
            </Button>
          ) : null}
          {offersOnward && onward.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" {...nearby(CreateTransferSheet)} onClick={() => setSendingOnward({
              initialLines: onward.slice(0, MAX_TRANSFER_LINES).map(({ line, units }) => ({
                variantId: line.variantId, productName: line.item.productName, variantLabel: line.item.variantLabel, sku: line.item.sku,
                quantityText: String(units),
              })),
              leftOut: onward.slice(MAX_TRANSFER_LINES).map((item) => item.name),
              archived,
            })}>
              <ArrowRightLeft aria-hidden className="size-3.5" />
              Send to another branch
            </Button>
          ) : null}
          {permissions.receiver ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditMetaOpen(true)}>
              <Pencil aria-hidden className="size-3.5" />
              Edit ref / note
            </Button>
          ) : null}
          <ButtonLink
            href={`/admin/stock/activity?returnTo=${encodeURIComponent(currentReceiptHref)}`}
            variant="ghost"
            size="sm"
          >
            <ExternalLink aria-hidden className="size-3.5" />
            Activity
          </ButtonLink>
        </div>
      </div>

      {seeCost && variance?.flagged ? (
        <Callout tone="warning" title="Invoice differs from the order price">
          The invoice is {formatMoney(Math.abs(variance.difference))} {variance.difference > 0 ? "above" : "below"} the accepted value at order cost. Check the supplier price before paying. Stock is not affected.
        </Callout>
      ) : null}

      {receipt.undercountOf ? (
        <p className="text-sm text-muted-foreground">
          Missing units from <Link className="text-foreground underline underline-offset-4" href={`/admin/stock/purchasing/receipts/${receipt.undercountOf}`}>
            {receipt.undercountOfReference ?? "the original receipt"}
          </Link>
        </p>
      ) : null}

      {receipt.reason || receipt.note ? (
        <div className="grid gap-1 text-sm text-muted-foreground">
          {receipt.reason ? (
            <p>
              <strong className="text-foreground">Reason:</strong> {receipt.reason}
            </p>
          ) : null}
          {receipt.note ? (
            <p>
              <strong className="text-foreground">Note:</strong> {receipt.note}
            </p>
          ) : null}
        </div>
      ) : null}

      <SegmentedTabs
        id="receipt-detail"
        label="Supplier receipt tabs"
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: "overview", label: "Overview" },
          { value: "history", label: "History" },
        ]}
      />

      {tab === "overview" ? (
        <div {...tabPanelProps("receipt-detail", "overview")} className="grid gap-5">
          <Card className={cn("overflow-hidden", PHONE_LIST)}>
            <table className={STOCK_TABLE.table}>
              <thead className={STOCK_TABLE.head}>
                <tr>
                  <th scope="col" className={STOCK_TABLE.th}>Item</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Accepted</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Rejected</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Corrected / Returned</th>
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Eligible</th>
                  {seeCost ? <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Unit cost</th> : null}
                  {seeCost ? <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Line value</th> : null}
                  <th scope="col" className={cn(STOCK_TABLE.th, "text-right")}>Actions</th>
                </tr>
              </thead>
              <tbody className={STOCK_TABLE.body}>
                {lines.map((line) => (
                  <tr key={line._id} id={`receipt-stock-line-${line._id}`} tabIndex={focusedLine?._id === line._id ? -1 : undefined}
                    className={cn(STOCK_TABLE.row, focusedLine?._id === line._id && "bg-muted/50")}>
                    <td data-label="Item" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled)}>
                      <span className="block font-medium text-foreground">{line.item.productName}</span>
                      <span className="text-xs text-muted-foreground">
                        {line.item.variantLabel}
                        {line.item.sku ? ` · ${line.item.sku}` : ""}
                      </span>
                      {line.rejectReason || line.rejectReasonCode ? (
                        <span className="mt-0.5 block text-xs text-destructive">
                          Rejected: {[rejectReasonLabel(line.rejectReasonCode), line.rejectReason].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                      {line.movementId ? (
                        <Link href={`/admin/stock/activity?${new URLSearchParams({ movementId: line.movementId, variantId: line.variantId, returnTo: stockDetailHref(`/admin/stock/purchasing/receipts/${receipt._id}?focusMovement=${line.movementId}`, returnTo) })}`} className="flex min-h-11 w-fit items-center text-xs font-medium underline underline-offset-4 sm:min-h-7">
                          Stock movement
                        </Link>
                      ) : null}
                    </td>
                    <td data-label="Accepted" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right")}>
                      {formatPackQuantity(line.accepted, line)}
                    </td>
                    <td data-label="Rejected" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right", line.rejected === 0 && "max-lg:hidden")}>
                      {formatPackQuantity(line.rejected, line)}
                    </td>
                    <td data-label="Corrected / Returned" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono text-xs tabular-nums lg:text-right", line.corrected === 0 && line.returned === 0 && "max-lg:hidden")}>
                      {formatPackQuantity(line.corrected, line)} / {formatPackQuantity(line.returned, line)}
                    </td>
                    <td data-label="Eligible" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono font-semibold tabular-nums lg:text-right")}>
                      {formatPackQuantity(line.eligible, line)}
                    </td>
                    {seeCost ? (
                      <td data-label="Unit cost" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right")}>
                        {line.unitCost === undefined ? "—" : formatUnitCost(line.unitCost, line)}
                      </td>
                    ) : null}
                    {seeCost ? (
                      <td data-label="Line value" className={cn(STOCK_TABLE.cell, STOCK_TABLE.labelled, "font-mono tabular-nums lg:text-right")}>
                        {line.unitCost === undefined ? "—" : formatMoney(purchaseValue(line.accepted, line).value)}
                      </td>
                    ) : null}
                    <td className={cn(STOCK_TABLE.cell, "lg:text-right")}>
                      {permissions.lead && line.eligible > 0 ? (
                        <div className="flex flex-wrap gap-1.5 lg:justify-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            {...nearby(CorrectReceiptLineSheet)} onClick={event => openAdjustment(event.currentTarget, () => setCorrectingLineId(line._id))}
                            title="We counted or posted wrong"
                          >
                            <RotateCcw aria-hidden className="size-3.5" />
                            Correct qty
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            {...nearby(ReturnToSupplierSheet)} onClick={event => openAdjustment(event.currentTarget, () => setReturningLineId(line._id))}
                            title="Goods go back to the supplier"
                          >
                            <Undo2 aria-hidden className="size-3.5" />
                            Return
                          </Button>
                        </div>
                      ) : line.movementId ? (
                        <div className="flex flex-wrap gap-1.5 lg:justify-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setReportingLine(line)}
                          >
                            <Flag aria-hidden className="size-3.5" />
                            Report a problem
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {permissions.lead && lines.some((line) => line.eligible > 0) ? (
              <p className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">{t("correctOrReturn")}</p>
            ) : null}
          </Card>

          {adjustmentPage.status === "LoadingFirstPage" ? <SkeletonRows rows={2} label="Loading receipt adjustments" /> : null}
          {adjustments.length > 0 ? (
            <section aria-label="Corrections and supplier returns" className="grid gap-3">
              <h3 className="text-sm font-semibold text-foreground">
                Corrections & supplier returns ({adjustments.length})
              </h3>
              <Card className={cn("overflow-hidden", PHONE_LIST)}>
                <ul className="divide-y divide-border">
                  {adjustments.map((adj) => (
                    <li key={adj._id} className="flex flex-wrap items-start justify-between gap-3 p-4">
                      <div className="grid gap-1 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusBadge
                            tone={adj.kind === "supplier_return" ? "danger" : adj.kind === "return_reversal" ? "info" : "accent"}
                            label={
                              adj.kind === "supplier_return"
                                ? "Supplier return"
                                : adj.kind === "return_reversal"
                                  ? "Return reversal"
                                  : "Quantity correction"
                            }
                          />
                          <span className="font-medium text-foreground">
                            {adj.item.productName} · {adj.item.variantLabel} (qty {adj.quantity})
                          </span>
                        </div>
                        <p className="text-foreground">{adj.reason}</p>
                        <p className="text-muted-foreground">
                          {adj.actorLabel} · {staffDateTime(adj.createdAt)}
                          {adj.supplierReference ? ` · Supplier ref ${adj.supplierReference}` : ""}
                          {adj.returnOutcome ? ` · ${returnOutcomeLabel(adj.returnOutcome)}` : ""}
                          {adj.negativeOverride ? ` · Negative override (counted ${adj.countedOnHand})` : ""}
                        </p>
                        {adj.followUpReceiptId ? (
                          <p>
                            Follow-up receipt:{" "}
                            <Link
                              href={`/admin/stock/purchasing/receipts/${adj.followUpReceiptId}`}
                              className="font-mono underline underline-offset-4"
                            >
                              Open linked receipt
                            </Link>
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {adj.kind === "correction" && !adj.followUpReceiptId && permissions.receiver ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setFollowUpAdjustment(adj)}
                          >
                            <PackagePlus aria-hidden className="size-3.5" />
                            Receive correct item
                          </Button>
                        ) : null}
                        {adj.kind === "supplier_return" &&
                        adj.quantity > adj.reversedQuantity &&
                        permissions.lead ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            {...nearby(ReverseReturnSheet)} onClick={event => openAdjustment(event.currentTarget, () => setReversingAdjustment(adj))}
                          >
                            Reverse return
                          </Button>
                        ) : null}
                        {adj.kind === "supplier_return" && adj.replacement?.activeReference ? (
                          <span className="text-xs text-muted-foreground">Replacement {adj.replacement.activeReference} open</span>
                        ) : null}
                        {adj.kind === "supplier_return" && (adj.replacement?.remaining ?? 0) > 0 && !adj.replacement?.activeReference && permissions.directOrder ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            {...nearby(OrderEditorSheet)} onClick={() => setReplacementReturn({ ...adj, quantity: adj.replacement?.remaining ?? 0 })}
                          >
                            Replacement order
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </Card>
              {adjustmentPage.status !== "Exhausted" ? (
                <Button type="button" variant="ghost" size="sm" className="justify-self-start"
                  disabled={adjustmentPage.status !== "CanLoadMore"} onClick={() => adjustmentPage.loadMore(25)}>
                  Load more adjustments
                </Button>
              ) : null}
            </section>
          ) : null}

          {holds.length > 0 ? (
            <section aria-label="Held goods on receipt" className="grid gap-3">
              <h3 className="text-sm font-semibold text-foreground">Held goods ({holds.length})</h3>
              <Card className={cn("overflow-hidden", PHONE_LIST)}>
                <ul className="divide-y divide-border">
                  {holds.map((hold) => (
                    <li key={hold._id} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                      <div>
                        <p className="font-medium text-foreground">
                          {hold.item.productName} · {hold.item.variantLabel} (qty {hold.quantity})
                        </p>
                        <p className="text-muted-foreground">{hold.reason}</p>
                      </div>
                      <StatusBadge {...HOLD_STATUS_META[hold.status]} />
                    </li>
                  ))}
                </ul>
              </Card>
            </section>
          ) : null}
        </div>
      ) : (
        <div {...tabPanelProps("receipt-detail", "history")}>
          <div>
            <PurchaseEventHistory
              events={events}
              loading={historyStatus === "LoadingFirstPage"}
              hasMore={historyStatus === "CanLoadMore"}
              loadingMore={historyStatus === "LoadingMore"}
              onLoadMore={() => loadMoreHistory(20)}
            />
          </div>
        </div>
      )}

      {editMetaOpen ? (
        <EditReceiptDetailsSheet
          receipt={receipt}
          onClose={() => setEditMetaOpen(false)}
          onSaved={() => {
            setEditMetaOpen(false);
            show("Receipt details updated.", "success");
          }}
        />
      ) : null}

      {correctingLine ? (
        <CorrectReceiptLineSheet
          branchId={receipt.branchId}
          line={correctingLine}
          onClose={() => closeAdjustment(() => setCorrectingLineId(null))}
          onCloseAutoFocus={restoreAdjustmentFocus}
          onSwitchToReturn={() => {
            setCorrectingLineId(null);
            setReturningLineId(correctingLine._id);
          }}
          onDone={(resolvedReport) => {
            closeAdjustment(() => setCorrectingLineId(null));
            show(
              resolvedReport
                ? "Receipt quantity correction posted and reconciliation report resolved."
                : "Receipt quantity correction posted.",
              "success",
            );
          }}
        />
      ) : null}

      {returningLine ? (
        <ReturnToSupplierSheet
          branchId={receipt.branchId}
          line={returningLine}
          onClose={() => closeAdjustment(() => setReturningLineId(null))}
          onCloseAutoFocus={restoreAdjustmentFocus}
          onDone={({ adjustmentId, outcome, quantity }) => {
            if (outcome === "replacement_expected" && permissions.directOrder) {
              setReturningLineId(null);
              show("Supplier return posted. Create the replacement order.", "success");
              setReplacementReturn({ _id: adjustmentId, variantId: returningLine.variantId, item: returningLine.item, quantity });
              return;
            }
            closeAdjustment(() => setReturningLineId(null));
            show(
              outcome === "replacement_expected"
                ? "Supplier return posted. Ask a buyer to raise the replacement order from this receipt."
                : "Supplier return posted.",
              "success",
            );
          }}
        />
      ) : null}

      {reportingLine && reportingLine.movementId ? (
        <ReportReceiptLineProblemSheet
          branchId={receipt.branchId}
          receiptReference={receipt.reference}
          line={reportingLine}
          movementId={reportingLine.movementId}
          onClose={() => setReportingLine(null)}
          onSubmitted={() => {
            setReportingLine(null);
            show("Problem reported to branch stock lead.", "success");
          }}
        />
      ) : null}

      {reversingAdjustment ? (
        <ReverseReturnSheet
          branchId={receipt.branchId}
          adjustment={reversingAdjustment}
          onClose={() => closeAdjustment(() => setReversingAdjustment(null))}
          onCloseAutoFocus={restoreAdjustmentFocus}
          onDone={() => {
            closeAdjustment(() => setReversingAdjustment(null));
            show("Supplier return reversed.", "success");
          }}
        />
      ) : null}

      {followUpAdjustment || receivingMissing ? (
        <ReceiveDeliverySheet
          branchId={branch.id}
          branchName={branch.name}
          initialOrderId={receivingMissing ? receipt.orderId : undefined}
          initialMode={receivingMissing ? (receipt.orderId ? "po" : "direct") : permissions.directReceipt ? "direct" : "po"}
          initialSupplier={
            receipt.supplierId && receipt.supplier
              ? { id: receipt.supplierId, name: receipt.supplier.name }
              : undefined
          }
          allowDirectReceipt={permissions.directReceipt}
          canAddSupplier={permissions.buyer}
          followUp={followUpAdjustment ? { adjustmentId: followUpAdjustment._id, quantity: followUpAdjustment.quantity } : undefined}
          undercount={receivingMissing ? { receiptId: receipt._id } : undefined}
          initialLines={receivingMissing && !receipt.orderId && lines.length === 1 ? lines.map(line => ({
            variantId: line.variantId, productName: line.item.productName, variantLabel: line.item.variantLabel, sku: line.item.sku,
            quantityText: "", unitCostText: "",
          })) : undefined}
          onClose={() => {
            setFollowUpAdjustment(null);
            setReceivingMissing(false);
          }}
          onPosted={(newReceiptId) => {
            // Posted: the sheet closes first, so only other unsaved work asks, and a post that
            // finishes after staff left this receipt doesn't move them.
            flushSync(() => {
              setFollowUpAdjustment(null);
              setReceivingMissing(false);
            });
            router.push(`/admin/stock/purchasing/receipts/${newReceiptId}?returnTo=${encodeURIComponent(currentReceiptHref)}`, { onlyWhileOn: receiptPath });
          }}
        />
      ) : null}

      {replacementReturn ? (
        <OrderEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canAddSupplier={permissions.buyer}
          replacesReturnId={replacementReturn._id}
          initialSupplier={
            receipt.supplierId && receipt.supplier
              ? { id: receipt.supplierId, name: receipt.supplier.name }
              : undefined
          }
          initialLines={[
            {
              variantId: replacementReturn.variantId,
              productName: replacementReturn.item.productName,
              variantLabel: replacementReturn.item.variantLabel,
              sku: replacementReturn.item.sku,
              quantityText: String(replacementReturn.quantity),
              unitCostText: "",
            },
          ]}
          onClose={() => setReplacementReturn(null)}
          onSaved={(orderId) => {
            flushSync(() => setReplacementReturn(null));
            router.push(`/admin/stock/purchasing/orders/${orderId}?returnTo=${encodeURIComponent(currentReceiptHref)}`, { onlyWhileOn: receiptPath });
          }}
        />
      ) : null}

      {sendingOnward ? (
        <CreateTransferSheet
          originId={branch.id}
          originName={branch.name}
          destinations={otherBranches}
          initialLines={sendingOnward.initialLines}
          leftOut={sendingOnward.leftOut}
          archived={sendingOnward.archived}
          fromReceiptId={receipt._id}
          onClose={() => setSendingOnward(null)}
          onCreated={(transferId, sent) => {
            flushSync(() => setSendingOnward(null));
            // Sent: stay on the delivery. A draft opens, as there is more to do.
            if (sent) show(transferT("sent", sent), "success");
            else router.push(transferHref(transferId), { onlyWhileOn: receiptPath });
          }}
        />
      ) : null}
    </div>
  );
}

function EditReceiptDetailsSheet({
  receipt,
  onClose,
  onSaved,
}: {
  receipt: ReceiptRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const updateReceipt = useMutation(api.commerce.purchasing.updateReceipt);
  const [reviewedRevision, setReviewedRevision] = useState(receipt.revision);
  const [initialRef] = useState(receipt.deliveryReference ?? "");
  const [initialNote] = useState(receipt.note ?? "");
  const [deliveryReference, setDeliveryReference] = useState(initialRef);
  const [note, setNote] = useState(initialNote);
  const [duplicateConflict, setDuplicateConflict] = useState<{
    receiptId: Id<"supplierReceipts">;
    reference: string;
  } | null>(null);
  const [dupReason, setDupReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [opKey, setOpKey] = useState(() => createOperationKey("gr-edit"));

  const isDirty = deliveryReference !== initialRef || note !== initialNote || dupReason.trim() !== "";
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, saving);
  const isStale = receipt.revision !== reviewedRevision;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (isStale) {
      setError("This receipt changed while editing. Review the updated receipt above before saving.");
      return;
    }
    setSaving(true);
    try {
      await updateReceipt({
        receiptId: receipt._id,
        expectedRevision: reviewedRevision,
        deliveryReference: deliveryReference.trim() || undefined,
        note: note.trim() || undefined,
        ...(duplicateConflict && dupReason.trim()
          ? { confirmDuplicate: { receiptId: duplicateConflict.receiptId, reason: dupReason.trim() } }
          : {}),
        operationKey: opKey,
      });
      onSaved();
    } catch (cause) {
      setError(parseStockError(cause, "Could not update receipt.").message);
      if (cause && typeof cause === "object" && "data" in cause) {
        const data = (cause as { data?: Record<string, unknown> }).data;
        if (data?.code === "DUPLICATE_DELIVERY" && typeof data.receiptId === "string") {
          setDuplicateConflict({
            receiptId: data.receiptId as Id<"supplierReceipts">,
            reference: typeof data.reference === "string" ? data.reference : data.receiptId,
          });
        }
      }
      setOpKey(createOperationKey("gr-edit"));
      setSaving(false);
    }
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>Edit {receipt.reference}</SheetTitle>
          <SheetDescription>Update delivery reference or note. Changes are logged in History.</SheetDescription>
        </>
      }
    >
      <PurchasingForm onSubmit={handleSubmit} onCancel={requestClose} saving={saving} error={error} submitLabel="Save changes">
        {isStale ? (
          <StockStaleBanner
            title="Receipt changed while editing"
            description={`This receipt moved from revision ${reviewedRevision} to ${receipt.revision}. Your typed edits are preserved — review the latest revision before saving.`}
            actionLabel="Review updated receipt"
            onReview={() => {
              setReviewedRevision(receipt.revision);
              setError("");
              setOpKey(createOperationKey("gr-edit"));
            }}
          />
        ) : null}
        <div className="grid gap-1.5">
          <Label htmlFor="edit-gr-ref">Delivery reference</Label>
          <Input
            id="edit-gr-ref"
            value={deliveryReference}
            onChange={(e) => {
              setDeliveryReference(e.target.value);
              setDuplicateConflict(null);
            }}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="edit-gr-note">Note</Label>
          <Input id="edit-gr-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {duplicateConflict ? (
          <Callout tone="warning" title={`Matches prior receipt ${duplicateConflict.reference}`}>
            <div className="grid gap-1.5">
              <Label htmlFor="edit-gr-dup">Confirm separate delivery reason</Label>
              <Input id="edit-gr-dup" value={dupReason} onChange={(e) => setDupReason(e.target.value)} />
            </div>
          </Callout>
        ) : null}
      </PurchasingForm>
    </EditorSheet>
  );
}

function ReportReceiptLineProblemSheet({
  branchId,
  receiptReference,
  line,
  movementId,
  onClose,
  onSubmitted,
}: {
  branchId: Id<"branches">;
  receiptReference: string;
  line: ReceiptLineRow;
  movementId: Id<"stockMovements">;
  onClose: () => void;
  onSubmitted: () => void;
}) {
  const reportProblem = useMutation(api.commerce.stock.reportProblem);
  const movement = useQuery(api.commerce.stock.getMovement, { branchId, movementId });
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const posting = useKeptPost({ prefix: "gr-report", entry: [reason], saving, setSaving });

  const { requestClose } = useStockDirtyGuard(reason.trim() !== "", onClose, saving);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (posting.resend()) return;
    if (!reason.trim()) {
      setError("Describe the problem so the branch stock lead can review it.");
      document.getElementById("gr-report-reason")?.focus();
      return;
    }
    const args = { branchId, movementId, reason: reason.trim() };
    await posting.send({
      post: (operationKey) => reportProblem({ ...args, operationKey }),
      done: onSubmitted,
      refused: (cause) => setError(parseStockError(cause, "Could not submit problem report. Try again.").message),
    });
  }

  return (
    <EditorSheet
      open
      onClose={requestClose}
      header={
        <>
          <SheetTitle>Report a problem · {receiptReference}</SheetTitle>
          <SheetDescription>
            {line.item.productName} · {line.item.variantLabel} · Accepted {formatPackQuantity(line.accepted, line)}
          </SheetDescription>
        </>
      }
    >
      <PurchasingForm onSubmit={handleSubmit} onCancel={requestClose} saving={saving} error={error} submitLabel="Submit report"
        footerSummary={posting.warning ? <PostWarning>{posting.warning}</PostWarning> : undefined}>
        {movement?.reports.length ? (
          <ul className="grid gap-2 text-sm" aria-label="Your earlier reports for this line">
            {movement.reports.map(report => (
              <li key={report._id} className="flex flex-wrap items-center gap-2">
                <StatusBadge {...PROBLEM_STATUS_META[report.status]} />
                {report.resolution ? <span>{report.resolution}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        <Callout tone="info" title="Flag for stock lead review">
          This opens a report in <strong>Activity › Needs review</strong> linked to this receipt line’s stock movement.
        </Callout>
        <ReasonField
          id="gr-report-reason"
          label="What looks wrong?"
          value={reason}
          onChange={setReason}
          chips={CORRECTION_REASON_CHIPS}
          placeholder="Describe the quantity, SKU, or delivery discrepancy…"
        />
      </PurchasingForm>
    </EditorSheet>
  );
}
