import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { STOCK_EXPIRY_WINDOWS, stockExpiryWindow, type StockExpiryWindow } from "convex/shared/commerce/stock";
import { flushSync } from "react-dom";
import { ArrowRightLeft, ArrowLeft, Filter, Layers, Plus, Send } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { PHONE_LIST } from "./phone-list";
import list from "./StockRecordList.module.css";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import {
  Callout,
  ChoiceGroup,
  EditorSheet,
  NumberField,
} from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import type { Tone } from "@/components/admin/status-tones";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ReasonField } from "@/components/ui/reason-field";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Toast, useToast } from "@/components/ui/toast";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { closeAddressPanel } from "@/platform/address-panel";
import type { AppHref } from "@/platform/href";
import { useRouter, useSearchParams } from "@/platform/navigation";
import {
  createOperationKey,
  parseStockError,
  parseWholeQuantity,
  STOCK_PAGE_SIZE,
  stockReturnLabel,
} from "./stock-format";
import { sanitizeStockReturnTo } from "./stock-return";
import { useResolvedStockVariants, useStockDirtyGuard } from "./StockFormGuard";
import { lotCodeText } from "./ExpiredLotsCard";
import { LotDetailPanel } from "./StockLotDetailPanel";
import { LotFind, type FoundLot } from "./StockLotFind";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { DISCARD_CHANGES, hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { readStockJobParams } from "./job-links";
import { FixExpirySheet, type LotLabel } from "./StockLotCorrection";
import { PostWarning } from "./PostWarning";
import { SHORTAGE_REASONS, SHORTAGES, receiptFields, useShortageReasonText, useTransferReceipt, type MissingCause, type TransferDetail } from "./use-transfer-receipt";
import { useOpeningGuard } from "./use-opening-guard";
import { useStockUndo } from "./use-stock-undo";
import { useMayReadStock } from "./use-may-read-stock";
import { CreateTransferSheet, ItemFilterPicker, MovementInspectSheet, nearby } from "./lazy-sheets";
import { SheetScanCheck } from "./scan/SheetScanCheck";
import { arrivingArgs, askOutgoing } from "./ask-stock-pages";
import { firstPage } from "@/shared/convex/first-page";
import { useAskBeforePage, useKeepAfterClose, useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";

type TransferState = FunctionReturnType<typeof api.commerce.stockExpansion.listTransfers>["page"][number]["state"];

type TransferLine = TransferDetail["lines"][number];

function transferItem(line: TransferLine | undefined) {
  return line ? [line.productName, line.label, line.sku].filter(Boolean).join(" · ") || "Item" : "Item";
}

const TRANSFER_STATE_META: Record<TransferState, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  inTransit: { label: "In transit", tone: "info" },
  received: { label: "Received", tone: "success" },
  short: { label: "Closed short", tone: "warning" },
  cancelled: { label: "Cancelled", tone: "muted" },
};

type TransferDirection = "origin" | "destination";
type TransferFilter = TransferState | "all";

function TransferStatusFilter({ state, onChange }: { state: TransferFilter; onChange: (value: TransferFilter) => void }) {
  return (
    <Select value={state} onValueChange={(value) => onChange(value as TransferFilter)}>
      <SelectTrigger aria-label="Transfer status" className="w-full sm:w-44"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="all">All statuses</SelectItem>
        {Object.entries(TRANSFER_STATE_META).map(([value, meta]) => <SelectItem key={value} value={value}>{meta.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function StockExpansionView() {
  const { current: branch, branches } = useAdminBranch();
  const toast = useToast();
  const transferCopy = useTranslations("Commerce.stock.transfers");
  const router = useRouter();
  const searchParams = useSearchParams();
  const variantIdParam = searchParams.get("variantId") as Id<"productVariants"> | null;
  const lotIdParam = searchParams.get("lotId");
  const activeTransferId = searchParams.get("transferId");
  const returnTo = sanitizeStockReturnTo(searchParams.get("returnTo"));
  const viewParam = searchParams.get("view");
  // The branch expiry list's window, kept in the URL (Next 30 days when absent) so a link opens it on one window.
  const expiryWindow = stockExpiryWindow(searchParams.get("expiry")) ?? "month";
  const tab = viewParam === "transfers" || viewParam === "lots" || viewParam === "holds"
    ? viewParam : !activeTransferId && variantIdParam ? "lots" : "transfers";
  const { newTransferVariantId } = readStockJobParams(searchParams);
  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  // The list opens on Incoming when something is on its way here and the person can receive or close it. Decided once
  // per branch, so receiving the last one doesn't switch the list; a direction in the URL always wins.
  const [arriving, setArriving] = useState<{ branchId: Id<"branches">; incoming: boolean } | null>(null);
  const listNamed = searchParams.has("direction") || searchParams.has("status");
  // Asked alongside `access` for someone with a role here; the answer only counts once `access` says they can act on it.
  const mayRead = useMayReadStock(branch?.id, access);
  const mayReceive = access ? access.receiver || access.lead : mayRead;
  const askArriving = Boolean(branch && mayReceive && tab === "transfers" && !listNamed && !activeTransferId &&
    !newTransferVariantId && arriving?.branchId !== branch.id);
  // The Incoming list itself, and Outgoing beside it: whichever the answer says to show is there already.
  const { results: arrivingTransfers, status: arrivingStatus } = usePaginatedQuery(api.commerce.stockExpansion.listTransfers,
    branch && askArriving ? arrivingArgs(branch.id) : "skip", { initialNumItems: STOCK_PAGE_SIZE });
  // The next visit asks it again first, though this one has moved on from it.
  useKeepAfterClose(api.commerce.stockExpansion.listTransfers, [branch && mayReceive && !listNamed && tab === "transfers" ? firstPage(arrivingArgs(branch.id), STOCK_PAGE_SIZE) : "skip"]);
  const askEarly = useAskBeforePage();
  const outgoingFor = askArriving && mayRead ? branch?.id : undefined;
  useEffect(() => {
    if (outgoingFor) askOutgoing(askEarly(), outgoingFor);
  }, [askEarly, outgoingFor]);
  if (branch && askArriving && access && arrivingStatus !== "LoadingFirstPage") setArriving({ branchId: branch.id, incoming: arrivingTransfers.length > 0 });
  const incomingFirst = arriving !== null && arriving.branchId === branch?.id && arriving.incoming;
  const direction: TransferDirection = searchParams.get("direction") === "destination" || (!listNamed && incomingFirst) ? "destination" : "origin";
  const state = !listNamed && incomingFirst ? "inTransit"
    : (Object.keys(TRANSFER_STATE_META) as TransferState[]).find(value => value === searchParams.get("status")) ?? "all";
  const [createOriginId, setCreateOriginId] = useState<Id<"branches"> | null>(null);
  const [lotPickerOpen, setLotPickerOpen] = useState(false);
  /** The lot picked in the code search, so the lot panel can select it even when it has no units left. */
  const [foundLot, setFoundLot] = useState<{ lotId: string; code: string; again: number } | null>(null);
  const confirm = useConfirm();
  /** The item a link starts a new transfer with. */
  const [startItem, setStartItem] = useState<{ branchId: Id<"branches">; variantId: Id<"productVariants"> } | null>(null);
  const [correctingMovementId, setCorrectingMovementId] = useState<Id<"stockMovements"> | null>(null);
  const undoStock = useStockUndo({ lead: access?.lead === true, onNeedsCorrection: setCorrectingMovementId });

  function searchHref(values: Record<string, string | null>): AppHref {
    const params = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    return params.size ? `/admin/stock/expansion?${params}` : "/admin/stock/expansion";
  }
  function updateSearch(values: Record<string, string | null>, options: { ignoreBlocker?: boolean; onlyWhileOn?: string } = {}) {
    router.replace(searchHref(values), { scroll: false, ...options });
  }
  function setActiveTransferId(id: Id<"stockTransfers"> | null) {
    updateSearch({ transferId: id });
  }
  /** Outgoing is the plain URL, unless this list would open on Incoming. */
  const directionParam = (value: TransferDirection) => (value === "destination" || incomingFirst ? value : null);
  function setDirection(value: TransferDirection) {
    updateSearch({ direction: directionParam(value), status: value === "destination" ? "inTransit" : null });
  }
  function setState(value: TransferFilter) {
    updateSearch({ direction: directionParam(direction), status: value === "all" ? null : value });
  }
  function openLots(id: Id<"productVariants">) {
    updateSearch({ variantId: id, lotId: null, view: "lots" });
  }

  /**
   * Opens the lot picked in the code search and selects it. When the URL already names it, no navigation happens, so
   * typed work is asked about here and the panel starts again.
   */
  async function pickLot(lot: FoundLot) {
    const again = lot.lotId === lotIdParam && lot.variantId === variantIdParam;
    if (again && hasDirtyUnsavedGuard() && !await confirm(DISCARD_CHANGES)) return;
    setFoundLot((last) => ({ lotId: lot.lotId, code: lot.code, again: (last?.again ?? 0) + Number(again) }));
    if (!again) updateSearch({ variantId: lot.variantId, lotId: lot.lotId, view: "lots" });
  }

  // A link to a new transfer opens it once: the item moves into state and leaves the URL.
  const canStartTransfer = access?.requester === true && branches.some((b) => b.id !== branch?.id && b.state === "active");
  if (newTransferVariantId && branch && canStartTransfer && startItem?.variantId !== newTransferVariantId) {
    setStartItem({ branchId: branch.id, variantId: newTransferVariantId });
    setCreateOriginId(branch.id);
  }
  const jobRead = Boolean(newTransferVariantId && access);
  useEffect(() => {
    if (jobRead) closeAddressPanel(router, searchHref({ newTransferVariantId: null }), { onlyWhileOn: "/admin/stock/expansion" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per link
  }, [jobRead]);
  const startIds = useMemo(() => (startItem ? [startItem.variantId] : []), [startItem]);
  const { items: startItems, loading: startLoading } = useResolvedStockVariants(startItem?.branchId ?? null, startIds, { enabled: startItem !== null });

  const urlVariantIds = useMemo(
    () => (variantIdParam ? [variantIdParam] : []),
    [variantIdParam],
  );
  const { items: resolvedUrlVariants, loading: urlVariantLoading } = useResolvedStockVariants(
    branch?.id ?? null,
    urlVariantIds,
    {
      enabled: Boolean(access?.read),
      includeRecountFallback: true,
    },
  );
  const selectedLotVariant = resolvedUrlVariants[0];
  const urlVariantMissing = variantIdParam && !urlVariantLoading && !selectedLotVariant;

  const { results: transfers, status: transferStatus, loadMore } = useKeptPaginatedQuery(
    api.commerce.stockExpansion.listTransfers,
    branch && mayRead && tab === "transfers" && !askArriving ? { branchId: branch.id, direction, state: state === "all" ? undefined : state } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  if (createOriginId && createOriginId !== branch?.id) setCreateOriginId(null);
  if (startItem && startItem.branchId !== branch?.id) setStartItem(null);

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label="Loading transfers and lots" rows={4} />;
  if (!access.read) {
    return (
      <Callout tone="warning" title="Stock access required">
        You do not have a stock role for {branch.name}. Ask an owner to grant branch stock access.
      </Callout>
    );
  }

  const otherBranches = branches.filter((b) => b.id !== branch.id && b.state === "active");

  return (
    <div className="grid gap-5">
      <Toast {...toast} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-serif text-xl font-semibold text-foreground">Transfers & Lots</h2>
        </div>
        {returnTo ? <ButtonLink href={returnTo} variant="ghost" size="sm"><ArrowLeft aria-hidden className="size-4" />Back to {stockReturnLabel(returnTo, "Stock")}</ButtonLink> : null}
        {tab === "transfers" && access.requester && otherBranches.length > 0 ? (
          <Button type="button" {...nearby(CreateTransferSheet)} onClick={() => setCreateOriginId(branch.id)}>
            <ArrowRightLeft aria-hidden className="size-4" />
            New transfer
          </Button>
        ) : null}
      </div>

      <SegmentedTabs
        id="stock-expansion"
        label="Inventory expansion views"
        value={tab}
        onValueChange={(next) => updateSearch({ view: next })}
        tabs={[
          { value: "transfers", label: "Transfers" },
          { value: "lots", label: "Lots" },
          { value: "holds", label: "Holds" },
        ]}
      />

      {tab === "transfers" ? (
        <div {...tabPanelProps("stock-expansion", "transfers")} className="grid gap-4">
          <div className="hidden flex-wrap items-center justify-between gap-2 sm:flex">
            <SegmentedTabs
              label="Transfer direction"
              value={direction}
              onValueChange={setDirection}
              tabs={[
                { value: "origin", label: "Outgoing" },
                { value: "destination", label: "Incoming" },
              ]}
            />
            <TransferStatusFilter state={state} onChange={setState} />
          </div>
          <div className="flex items-center justify-between gap-2 sm:hidden">
            <p className="min-w-0 text-xs text-muted-foreground" role="status">
              {direction === "origin" ? "Outgoing" : "Incoming"} · {state === "all" ? "All statuses" : TRANSFER_STATE_META[state].label}
            </p>
            <Sheet>
              <SheetTrigger asChild>
                <Button type="button" variant="secondary" size="sm" className="min-h-11">
                  <Filter aria-hidden className="size-4" />Filters
                </Button>
              </SheetTrigger>
              <SheetContent side="bottom" className="gap-4 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <SheetHeader>
                  <SheetTitle>Transfer filters</SheetTitle>
                  <SheetDescription className="sr-only">Direction and status</SheetDescription>
                </SheetHeader>
                <Select value={direction} onValueChange={(value) => setDirection(value as TransferDirection)}>
                  <SelectTrigger aria-label="Transfer direction" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="origin">Outgoing</SelectItem>
                    <SelectItem value="destination">Incoming</SelectItem>
                  </SelectContent>
                </Select>
                <TransferStatusFilter state={state} onChange={setState} />
                <SheetClose asChild><Button type="button" className="min-h-11">Done</Button></SheetClose>
              </SheetContent>
            </Sheet>
          </div>

          <Card className={cn("overflow-hidden", PHONE_LIST, list.frame)}>
            {askArriving || transferStatus === "LoadingFirstPage" ? (
              <SkeletonRows label="Loading branch transfers" rows={4} />
            ) : transfers.length === 0 ? (
              <EmptyState compact
                action={
                  direction === "origin" && access.requester && otherBranches.length > 0 ? (
                    <Button type="button" variant="ghost" size="sm" {...nearby(CreateTransferSheet)} onClick={() => setCreateOriginId(branch.id)}>
                      <Plus aria-hidden className="size-4" />
                      Create transfer draft
                    </Button>
                  ) : null
                }
              >
                {state !== "all"
                  ? `No ${direction === "origin" ? "outgoing" : "incoming"} transfers match ${TRANSFER_STATE_META[state].label.toLowerCase()} at ${branch.name}.`
                  : direction === "origin"
                    ? `No outgoing transfers from ${branch.name} yet.`
                    : `No incoming transfers to ${branch.name} yet.`}
              </EmptyState>
            ) : (
              <table role="table" className={list.table}>
                <thead className="admin-eyebrow">
                  <tr>
                    <th scope="col">
                      {direction === "origin" ? "Destination" : "Origin"}
                    </th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                    <th scope="col">Sent</th>
                    <th scope="col" className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {transfers.map((transfer) => (
                    <tr key={transfer._id} className={list.rowWithActions}>
                      <td
                        data-label={direction === "origin" ? "Destination" : "Origin"}
                        className="font-medium text-foreground"
                      >
                        <p>{transfer.otherBranch || "Branch"}</p>
                        <p className="font-mono text-xs text-muted-foreground">{transfer.reference}</p>
                      </td>
                      <td data-label="Status">
                        <StatusBadge {...TRANSFER_STATE_META[transfer.state]} />
                      </td>
                      <td data-label="Created" className="text-xs tabular-nums text-muted-foreground">
                        {staffDateTime(transfer.createdAt)}
                      </td>
                      <td data-label="Sent" className="text-xs tabular-nums text-muted-foreground">
                        {transfer.sentAt ? staffDateTime(transfer.sentAt) : "—"}
                      </td>
                      <td className="lg:text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                         
                          onClick={() => setActiveTransferId(transfer._id)}
                        >
                          {direction === "destination" && transfer.state === "inTransit" && access.receiver ? transferCopy("receive") : "Open"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>

          {transferStatus === "CanLoadMore" ? (
            <div className="flex justify-center">
              <Button type="button" variant="ghost" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
                Load more transfers
              </Button>
            </div>
          ) : null}
        </div>
      ) : tab === "lots" ? (
        <div {...tabPanelProps("stock-expansion", "lots")} className="grid gap-4">
          <LotFind key={branch.id} branchId={branch.id} onPick={(lot) => void pickLot(lot)} />
          <div className="flex items-center justify-between gap-2 border-y border-border py-2">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {selectedLotVariant
                  ? `${selectedLotVariant.productName} · ${selectedLotVariant.label}${selectedLotVariant.sku ? ` (${selectedLotVariant.sku})` : ""}`
                  : urlVariantLoading
                    ? `Loading selected item for ${branch.name}…`
                    : "Select an item to see its lots and expiry"}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" {...nearby(ItemFilterPicker)} onClick={() => setLotPickerOpen(true)}>
              <Layers aria-hidden className="hidden size-4 sm:block" />
              {selectedLotVariant ? "Change item" : "Select item"}
            </Button>
          </div>

          {urlVariantLoading && !selectedLotVariant ? (
            <SkeletonRows label="Loading selected lot item" rows={3} />
          ) : urlVariantMissing ? (
            <Callout tone="warning" title="Selected item unavailable">
              That stock item could not be loaded for {branch.name} — it may be archived or unavailable. Choose another item above.
            </Callout>
          ) : selectedLotVariant ? (
            <>
            <SellsFirstHint branchId={branch.id} variantId={selectedLotVariant.variantId} />
            <LotDetailPanel
              key={`${branch.id}:${selectedLotVariant.variantId}:${lotIdParam ?? ""}:${foundLot?.again ?? 0}`}
              branchId={branch.id}
              branchName={branch.name}
              variant={selectedLotVariant}
              requestedLotId={lotIdParam}
              requestedLotCode={foundLot && foundLot.lotId === lotIdParam ? foundLot.code : undefined}
              onSuccess={(msg, writtenOff) => toast.show(msg, writtenOff
                ? undoStock({ branchId: branch.id, kind: "write_off", operationId: writtenOff.operationId, lineCount: 1 }) : undefined)}
            />
            </>
          ) : null}
          <BranchExpiry
            key={`${branch.id}:${variantIdParam ?? ""}`}
            branchId={branch.id}
            initiallyOpen={!variantIdParam}
            window={expiryWindow}
            onWindowChange={(next) => updateSearch({ expiry: next === "month" ? null : next })}
            onSelect={openLots}
            onSaved={toast.show}
          />
        </div>
      ) : (
        <div {...tabPanelProps("stock-expansion", "holds")} className="grid gap-4">
          <Callout
            tone="info"
            title="Held supplier deliveries are in Purchasing"
            action={
              <ButtonLink href="/admin/stock/purchasing?tab=holds" size="sm" variant="ghost" className="h-auto min-h-9 max-w-full whitespace-normal py-1">
                Review held deliveries
              </ButtonLink>
            }
          >
            The reservations below hold stock you already have.
          </Callout>
          <BranchReservations branchId={branch.id} />
        </div>
      )}

      {lotPickerOpen ? <ItemFilterPicker
        branchId={branch.id}
        title="Select item for lot & hold balances"
        onSelect={(item) => {
          openLots(item.variantId);
        }}
        onClose={() => setLotPickerOpen(false)}
      /> : null}

      {createOriginId === branch.id && !(startItem && startLoading) ? (
        <CreateTransferSheet
          key={startItem?.variantId ?? "new"}
          initialLines={startItems.slice(0, 1).map((item) => ({
            variantId: item.variantId, productName: item.productName, variantLabel: item.label, sku: item.sku, onHand: item.onHand, quantityText: "1",
          }))}
          originId={branch.id}
          originName={branch.name}
          archivedItem={startItem !== null && startItems.length === 0}
          destinations={otherBranches}
          onClose={() => { setCreateOriginId(null); setStartItem(null); }}
          onCreated={(transferId, sent) => {
            // Created: the sheet closes first, so only other unsaved work asks, and a transfer that
            // finishes after staff left this page doesn't move them.
            flushSync(() => { setCreateOriginId(null); setStartItem(null); });
            // Sent: back to the outgoing list, where it is in transit. A draft opens, as there is more to do.
            updateSearch(sent ? { direction: directionParam("origin"), status: null } : { transferId }, { onlyWhileOn: "/admin/stock/expansion" });
            toast.show(sent ? transferCopy("sent", sent) : "Transfer draft created.");
          }}
        />
      ) : null}

      {activeTransferId ? (
        <TransferDetailSheet
          key={`${branch.id}:${activeTransferId}`}
          branchId={branch.id}
          transferId={activeTransferId}
          destinations={otherBranches}
          access={access}
          // The transfer sheet asks before it closes.
          onClose={() => closeAddressPanel(router, searchHref({ transferId: null }), { ignoreBlocker: true })}
          onSuccess={(msg) => toast.show(msg)}
        />
      ) : null}
      {correctingMovementId ? <MovementInspectSheet
        branchId={branch.id}
        movementId={correctingMovementId}
        access={access}
        reportContext={null}
        initialMode="correct"
        onClose={() => setCorrectingMovementId(null)}
        onSuccess={(msg) => { setCorrectingMovementId(null); toast.show(msg); }}
      /> : null}
    </div>
  );
}

/** The shelf line above an item's lots: the lot the till sells next. Shares the lot panel's subscription. */
function SellsFirstHint({ branchId, variantId }: { branchId: Id<"branches">; variantId: Id<"productVariants"> }) {
  const t = useTranslations("Commerce.stock.lots.expiry");
  const balances = useQuery(api.commerce.stockExpansion.lotBalances, { branchId, variantId });
  const lot = balances?.lots.find((row) => row.lotId === balances.sellsFirst);
  if (!lot) return null;
  return <Callout tone="info">{t("shelfHint", { code: lot.code ?? t("lot") })}</Callout>;
}

const expiryCount = (count: number | undefined) => (count === undefined ? "" : count > 100 ? "100+" : String(count));

export function BranchExpiry({ branchId, initiallyOpen, window: expiryWindow, onWindowChange, onSelect, onSaved }: {
  branchId: Id<"branches">;
  initiallyOpen: boolean;
  /** The window shown, from the page's `expiry` param. */
  window: StockExpiryWindow;
  onWindowChange: (window: StockExpiryWindow) => void;
  onSelect: (id: Id<"productVariants">) => void;
  /** Says what a corrected date did. */
  onSaved: (message: string) => void;
}) {
  const t = useTranslations("Commerce.stock.lots.expiry");
  const lots = useTranslations("Commerce.stock.lots");
  const [fixing, setFixing] = useState<LotLabel | null>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const counts = useQuery(api.commerce.stockExpansion.branchExpiryCounts, open ? { branchId } : "skip");
  const { results, status, loadMore } = usePaginatedQuery(api.commerce.stockExpansion.branchExpiry,
    open ? { branchId, window: expiryWindow } : "skip", { initialNumItems: STOCK_PAGE_SIZE });
  return (
    <div className="border-y border-border">
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer py-2.5 text-sm font-semibold pointer-coarse:min-h-11 pointer-coarse:content-center">{t("title")}</summary>
        <div className="grid gap-3 pb-3">
          <SegmentedTabs
            id="lot-expiry"
            label={t("tabsLabel")}
            value={expiryWindow}
            onValueChange={onWindowChange}
            controls="lot-expiry-list"
            tabs={STOCK_EXPIRY_WINDOWS.map((value) => ({
              value,
              label: <>{t(`tabs.${value}`)} <span className="tabular-nums text-muted-foreground">{expiryCount(counts?.[value])}</span></>,
            }))}
          />
          <div id="lot-expiry-list">
            {status === "LoadingFirstPage" ? <SkeletonRows label={t("loading")} rows={2} /> :
              !results.length ? <EmptyState compact>{t("empty")}</EmptyState> :
                <ul className="divide-y divide-border">
                  {results.map((lot) => (
                    <li key={lot._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <div>
                        <p className="font-medium">{[lot.name, lot.label, lot.sku].filter(Boolean).join(" · ") || t("item")}</p>
                        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                          <span>
                            {lotCodeText(lots, lot) ?? t("lot")} · {t("onHand", { count: lot.onHand })}
                            {lot.unidentified ? null : <> · {t(lot.expired ? "expiredOn" : "expiresOn", { date: staffDate(lot.expiresAt) })}</>}
                          </span>
                          {lot.sellsFirst ? <StatusBadge tone="success" label={t("sellsFirst")} /> : null}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {counts?.canCorrect && lot.code && !lot.unidentified ? (
                          <Button type="button" variant="ghost" size="sm" aria-label={lots("fixDateFor", { code: lot.code })}
                            onClick={() => setFixing({ lotId: lot.lotId, code: lot.code ?? "", productName: lot.name, label: lot.label })}>{lots("fixDate")}</Button>
                        ) : null}
                        <Button type="button" variant="ghost" size="sm" onClick={() => onSelect(lot.variantId)}>{t("viewLots")}</Button>
                      </div>
                    </li>
                  ))}
                </ul>}
          </div>
          {status === "CanLoadMore" ? <Button type="button" variant="ghost" onClick={() => loadMore(STOCK_PAGE_SIZE)}>{t("loadMore")}</Button> : null}
        </div>
      </details>
      {fixing ? (
        <FixExpirySheet branchId={branchId} lot={fixing} likelyTypedWrong={false} onClose={() => setFixing(null)}
          onSaved={({ sellsAgain }) => {
            setFixing(null);
            onSaved(lots(sellsAgain ? "fix.doneSells" : "off.dateFixed", { code: fixing.code }));
          }} />
      ) : null}
    </div>
  );
}

function BranchReservations({ branchId }: { branchId: Id<"branches"> }) {
  const { results, status, loadMore } = usePaginatedQuery(api.commerce.stockExpansion.branchReservations, { branchId }, { initialNumItems: STOCK_PAGE_SIZE });
  return (
    <section className="grid gap-2">
      <h3 className="text-sm font-semibold">Active stock reservations</h3>
      {status === "LoadingFirstPage" ? <SkeletonRows label="Loading reservations" rows={2} /> :
        !results.length ? <EmptyState compact>No active reservations at this branch.</EmptyState> :
          <ul className="divide-y divide-border">
            {results.map((row) => (
              <li key={row._id} className="grid gap-1 py-2 text-sm sm:grid-cols-2">
                <p className="font-medium">{[row.name, row.label, row.sku].filter(Boolean).join(" · ") || "Item"}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-muted-foreground">{row.checkout ? "Checkout hold" : "Stock hold"} · {row.quantity} units · Expires {staffDateTime(row.expiresAt)}</p>
                  {row.orderId ? <ButtonLink variant="ghost" size="sm" href={`/admin/checkout?order=${encodeURIComponent(row.orderId)}`}>Open order</ButtonLink> : null}
                </div>
              </li>
            ))}
          </ul>}
      {status === "CanLoadMore" ? <Button type="button" variant="ghost" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more reservations</Button> : null}
    </section>
  );
}

function TransferDetailSheet({
  branchId,
  transferId,
  destinations,
  access,
  onClose,
  onSuccess,
}: {
  branchId: Id<"branches">;
  transferId: string;
  destinations: readonly { id: Id<"branches">; name: string }[];
  access: FunctionReturnType<typeof api.commerce.stock.access>;
  onClose: () => void;
  onSuccess: (msg: string) => void;
}) {
  const detail = useQuery(api.commerce.stockExpansion.transferDetail, { branchId, transferId });
  const {
    results: pagedEvents,
    status: eventsStatus,
    loadMore: loadMoreEvents,
  } = usePaginatedQuery(api.commerce.stockExpansion.transferEvents, detail ? { branchId, transferId: detail.transfer._id } : "skip", { initialNumItems: 10 });
  const ask = useConfirm();
  const sendTransfer = useMutation(api.commerce.stockExpansion.sendTransfer);
  const closeShort = useMutation(api.commerce.stockExpansion.closeTransferShort);
  const cancelTransfer = useMutation(api.commerce.stockExpansion.cancelTransfer);

  const t = useTranslations("Commerce.stock.transfers");
  const shortageText = useShortageReasonText();
  const [shortReason, setShortReason] = useState("");
  const [pendingShort, setPendingShort] = useState<{ payload: string; requestId: string } | null>(null);
  const retryClosedShort = detail?.transfer.state === "short" && detail.permissions.closeShort && pendingShort !== null;
  const [shortReview, setShortReview] = useState<{ lineId: Id<"stockTransferLines">; quantity: number }[] | null>(null);
  const [editing, setEditing] = useState<TransferDetail | null>(null);
  const [movementId, setMovementId] = useState<Id<"stockMovements"> | null>(null);
  const remainingLines = detail?.lines.filter((line) => line.received < line.quantity)
    .map((line) => ({ lineId: line._id, quantity: line.quantity - line.received })) ?? [];
  const reviewChanged = shortReview && JSON.stringify(shortReview) !== JSON.stringify(remainingLines);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const receipt = useTransferReceipt({
    branchId, detail, ask, onError: setError,
    onPosted: (message, done) => {
      onSuccess(message);
      if (done) onClose();
    },
  });

  const isDirty =
    receipt.dirty ||
    (shortReview !== null && shortReason.trim() !== "");
  const { requestClose } = useStockDirtyGuard(isDirty, onClose, busy || receipt.busy);
  // It opens ready to receive or send: the second tap of a double tap does neither.
  const justOpened = useOpeningGuard(Boolean(detail));

  async function copyTransferLink() {
    setError("");
    try {
      await navigator.clipboard.writeText(window.location.href);
      onSuccess("Transfer link copied.");
    } catch {
      setError("Could not copy the transfer link. Copy it from the address bar.");
    }
  }

  async function handleSend() {
    if (!detail) return;
    const units = detail.lines.reduce((sum, line) => sum + line.quantity, 0);
    const ok = await ask({
      title: "Send this transfer and deduct stock?",
      description: `${detail.origin ?? "Origin"} → ${detail.destination ?? "Destination"} · ${detail.lines.length} ${detail.lines.length === 1 ? "line" : "lines"} · ${units} ${units === 1 ? "unit" : "units"}`,
      confirmLabel: "Send transfer",
      destructive: true,
    });
    if (!ok) return;
    setError("");
    setBusy(true);
    try {
      await sendTransfer({ transferId: detail.transfer._id, revision: detail.transfer.revision });
      onSuccess("Transfer sent and marked in transit.");
    } catch (cause) {
      setError(parseStockError(cause, "Could not send transfer.").message);
    } finally {
      setBusy(false);
    }
  }

  async function handleCancel() {
    if (!detail) return;
    const ok = await ask({
      title: "Cancel this draft transfer?",
      description: "Draft transfers have not deducted stock.",
      confirmLabel: "Cancel transfer",
      destructive: true,
    });
    if (!ok) return;
    setError("");
    setBusy(true);
    try {
      await cancelTransfer({ transferId: detail.transfer._id, requestId: createOperationKey("transfer-cancel") });
      onSuccess("Transfer cancelled.");
      onClose();
    } catch (cause) {
      setError(parseStockError(cause, "Could not cancel transfer.").message);
      setBusy(false);
    }
  }

  async function handleCloseShort(event: FormEvent) {
    event.preventDefault();
    if (!detail || !shortReview || busy) return;
    const typed = shortReason.trim();
    const quick = SHORTAGES.find((key) => t(`shortage.${key}`) === typed);
    const reason = quick ? SHORTAGE_REASONS[quick] : typed;
    if (!reason) {
      setError("Enter a shortage reason before closing short.");
      return;
    }
    const payload = JSON.stringify([reason, shortReview.map(line => [line.lineId, line.quantity]).sort()]);
    const matchingRequest = pendingShort?.payload === payload ? pendingShort : null;
    if ((detail.transfer.state !== "inTransit" || reviewChanged) && !(retryClosedShort && matchingRequest)) return;
    const operation = matchingRequest ?? { payload, requestId: createOperationKey("transfer-short") };
    setPendingShort(operation);
    setBusy(true);
    setError("");
    try {
      await closeShort({ branchId, transferId: detail.transfer._id, requestId: operation.requestId, reviewed: shortReview, reason });
      setPendingShort(null);
      setShortReview(null);
      onSuccess("Transfer closed short with shortage recorded.");
    } catch (cause) {
      setError(parseStockError(cause, "Could not close transfer short.").message);
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return <CreateTransferSheet
      originId={branchId}
      originName={editing.origin ?? "Origin"}
      destinations={destinations}
      draft={editing}
      onClose={() => setEditing(null)}
      onCreated={() => { setEditing(null); onSuccess("Transfer draft updated."); }}
    />;
  }

  return (
    <>
    <EditorSheet
      open
      wide
      onClose={requestClose}
      header={
        <>
          <SheetTitle>{detail?.transfer.reference ?? "Branch transfer"}</SheetTitle>
          <SheetDescription>
            {detail ? (
              <>
                {detail.origin ?? "Origin"} → {detail.destination ?? "Destination"}
                <span className="mt-0.5 block tabular-nums">
                  {detail.lines.reduce((total, line) => total + line.quantity, 0)} units
                  {detail.transfer.state !== "draft" ? ` · ${detail.lines.reduce((total, line) => total + line.received, 0)} received` : ""}
                </span>
              </>
            ) : "Loading transfer…"}
          </SheetDescription>
        </>
      }
    >
      {detail === undefined ? (
        <div className="p-6"><SkeletonRows label="Loading transfer details" rows={4} /></div>
      ) : detail === null ? (
        <div className="p-6"><Callout tone="warning" title="Transfer unavailable">
          This transfer could not be found for the selected branch.
        </Callout></div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto px-5 py-5 sm:px-6">
            <SheetScanCheck branchId={branchId} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusBadge {...TRANSFER_STATE_META[detail.transfer.state]} />
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => void copyTransferLink()}>
                  Copy link
                </Button>
                {detail.transfer.state === "draft" && detail.permissions.send ? (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(detail)}>
                    Edit draft
                  </Button>
                ) : null}
                {detail.transfer.state === "draft" && detail.permissions.send ? (
                  <Button type="button" size="sm" disabled={busy} onClick={() => { if (!justOpened()) void handleSend(); }}>
                    <Send aria-hidden className="size-4" />
                    Send transfer
                  </Button>
                ) : null}
                {detail.transfer.state === "draft" && detail.permissions.cancel ? (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void handleCancel()}>
                    Cancel draft
                  </Button>
                ) : null}
                {detail.transfer.state === "inTransit" && detail.permissions.closeShort ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => setShortReview(shortReview ? null : remainingLines)}
                  >
                    Close short
                  </Button>
                ) : null}
              </div>
            </div>

            {detail.transfer.note ? (
              <Callout tone="info" title="Dispatch note"><p className="whitespace-pre-wrap break-words">{detail.transfer.note}</p></Callout>
            ) : null}
            {detail.transfer.shortageReason ? (
              <Callout tone="warning" title="Shortage recorded">
                {shortageText(detail.transfer.shortageReason)}
              </Callout>
            ) : null}

            {shortReview ? (
              <form onSubmit={handleCloseShort} className="grid gap-3 rounded-lg bg-muted/60 p-3.5">
                <p className="text-sm font-semibold">Outstanding units to close short</p>
                <ul className="grid gap-1 text-sm">
                  {shortReview.map((line) => <li key={line.lineId}>{transferItem(detail.lines.find((item) => item._id === line.lineId))} · {line.quantity}</li>)}
                </ul>
                {reviewChanged && !retryClosedShort ? <Callout tone="warning" title="Outstanding quantities changed"
                  action={<Button type="button" variant="ghost" onClick={() => setShortReview(remainingLines)}>Review latest quantities</Button>}>
                  Review the quantities after the latest receipt.
                </Callout> : null}
                <ReasonField
                  id="short-reason"
                  label="Shortage reason"
                  value={shortReason}
                  disabled={retryClosedShort || busy}
                  onChange={setShortReason}
                  chips={SHORTAGES.map((key) => t(`shortage.${key}`))}
                  placeholder="Describe missing or damaged units in transit"
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" size="sm" onClick={() => { setShortReview(null); setPendingShort(null); }}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="destructive" size="sm" disabled={busy || (!retryClosedShort && (detail.transfer.state !== "inTransit" || Boolean(reviewChanged) || remainingLines.length === 0))}>
                    {retryClosedShort ? "Verify recorded shortage" : "Confirm close short"}
                  </Button>
                </div>
              </form>
            ) : null}

            <form id="transfer-receipt" noValidate onSubmit={(event) => (justOpened() ? event.preventDefault() : void receipt.submit(event))} className="grid gap-3">
              <h3 className="text-sm font-semibold text-foreground">Transfer lines</h3>
              <ul className="grid divide-y divide-border border-y border-border">
                {detail.lines.map((line) => {
                  const remaining = line.quantity - line.received;

                  return (
                    <li key={line._id} className="grid gap-2 py-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium text-foreground">
                            {line.productName ?? "Item"} · {line.label ?? ""}
                          </p>
                          {line.sku ? <p className="font-mono text-xs text-muted-foreground">{line.sku}</p> : null}
                        </div>
                        <span className="font-mono text-xs tabular-nums text-muted-foreground">
                          Sent {line.quantity} · Received {line.received} · Remaining{" "}
                          <strong className="text-foreground">{remaining}</strong>
                        </span>
                      </div>
                      {line.onHand !== undefined ? <p className="text-xs text-muted-foreground">
                        On hand {line.onHand} · Dispatchable {line.sellable}
                        {line.sellable !== undefined && line.quantity > line.sellable ? " · Requested quantity exceeds stock available after holds and expiry." : ""}
                      </p> : null}
                      {receiptFields(line).map((field) => {
                        const raw = receipt.value(field.id, field.remaining);
                        const checked = parseWholeQuantity(raw, { allowZero: true, max: Math.max(0, field.remaining) });
                        const invalid = receipt.showErrors && !receipt.verifying && (!checked.ok || checked.value === undefined || field.remaining <= 0);
                        const canReceive = receipt.shown && (field.remaining > 0 || raw !== "");
                        return canReceive ? (
                          <div key={field.id} className="grid gap-1.5 sm:max-w-xs">
                            <Label htmlFor={`tr-recv-${field.id}`}>{field.label} (max {field.remaining})</Label>
                            <NumberField
                              id={`tr-recv-${field.id}`}
                              value={raw}
                              placeholder={String(field.remaining)}
                              readOnly={receipt.verifying}
                              aria-invalid={invalid || undefined}
                              aria-describedby={invalid ? `tr-error-${field.id}` : undefined}
                              onChange={(event) => receipt.setValue(field.id, event.target.value)}
                            />
                            {invalid ? <p role="alert" id={`tr-error-${field.id}`} className="text-xs text-destructive">
                              {line.productName} {line.label} · {field.remaining > 0 ? t("range", { max: field.remaining }) : "Already fully received. Clear this quantity."}
                            </p> : null}
                          </div>
                        ) : field.lotId ? <p key={field.id} className="text-xs text-muted-foreground">{field.label} · {field.remaining} remaining</p> : null;
                      })}
                    </li>
                  );
                })}
              </ul>
              {receipt.missingUnits > 0 ? receipt.canClose ? (
                <ChoiceGroup<MissingCause | "">
                  name="transfer-missing"
                  label={t("missing", { count: receipt.missingUnits })}
                  value={receipt.cause}
                  onChange={(cause) => { receipt.setCause(cause); setError(""); }}
                  columns="grid-cols-2"
                  options={(["open", ...SHORTAGES] as const).map((value) => ({ value, label: t(`cause.${value}`) }))}
                />
              ) : <p role="status" className="text-sm text-muted-foreground">{t("staysOpen", { count: receipt.missingUnits })}</p> : null}
            </form>

            {pagedEvents.length > 0 ? (
              <section aria-label="Transfer events" className="grid gap-2">
                <h3 className="text-sm font-semibold text-foreground">Transfer history</h3>
                <ol className="divide-y divide-border border-y border-border">
                  {pagedEvents.map((ev) => (
                    <li key={ev._id} className="grid gap-0.5 p-3 text-xs">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium capitalize text-foreground">{ev.kind}</span>
                        <span className="tabular-nums text-muted-foreground">{staffDateTime(ev.createdAt)}</span>
                      </div>
                      <p className="text-muted-foreground">
                        {ev.actor}{ev.actingBranchId === detail.transfer.originId ? ` · ${detail.origin ?? "Origin"}` : ev.actingBranchId === detail.transfer.destinationId ? ` · ${detail.destination ?? "Destination"}` : ""}
                      </p>
                      {ev.reason ? <p className="text-muted-foreground">{shortageText(ev.reason)}</p> : null}
                      {(ev.kind === "short" ? ev.shortages ?? [] : ev.receipts).map((evidence) => {
                        const item = detail.lines.find((line) => line._id === evidence.lineId);
                        return <div key={evidence.lineId} className="mt-1 grid gap-1">
                          <p>{transferItem(item)} · {evidence.quantity} {ev.kind === "short" ? "short" : "received"}</p>
                          {evidence.allocations.map((lot) => <p key={lot.lotId} className="text-muted-foreground">
                            {item?.lots.find((entry) => entry.lotId === lot.lotId)?.code ?? lot.lotId} · {lot.quantity}
                          </p>)}
                          {ev.actingBranchId === branchId ? <button type="button" className="w-fit underline pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center" {...nearby(MovementInspectSheet)} onClick={() => setMovementId(evidence.movementId)}>
                            View stock movement
                          </button> : null}
                        </div>;
                      })}
                    </li>
                  ))}
                </ol>
                {eventsStatus === "CanLoadMore" ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => loadMoreEvents(10)}>
                    Load earlier transfer events
                  </Button>
                ) : null}
              </section>
            ) : null}
          </div>
          <div className="grid gap-2 border-t border-border px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
            {error ? <p role="alert" className="text-sm font-medium text-destructive">{error}</p> : null}
            {shortReview ? receipt.doubt && <PostWarning>{receipt.doubt}</PostWarning>
              : receipt.shown && receipt.warning ? <PostWarning>{receipt.warning}</PostWarning> : null}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" variant="ghost" onClick={requestClose}>
                Close
              </Button>
              {receipt.shown && !shortReview ? (
                <Button type="submit" form="transfer-receipt" className="flex-1 sm:flex-none" disabled={busy || receipt.busy}>
                  {receipt.submitLabel}
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </EditorSheet>
      {movementId ? <MovementInspectSheet
        branchId={branchId}
        movementId={movementId}
        access={access}
        reportContext={null}
        onClose={() => setMovementId(null)}
        onSuccess={onSuccess}
      /> : null}
    </>
  );
}
