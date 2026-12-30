import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ArrowLeft, Filter, PackageCheck, Plus, X } from "lucide-react";
import { flushSync } from "react-dom";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import { EmptyState, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import list from "./StockRecordList.module.css";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { withSearch } from "@/platform/href";
import Link from "@/platform/link";
import { useRouter, useSearchParams } from "@/platform/navigation";
import { HeldGoodsPanel } from "./HeldGoodsPanel";
import { newRequestLine } from "./purchase-request-lines";
import { RequestReorderPoint } from "./RequestReorderPoint";
import { SheetScanCheck } from "./scan/SheetScanCheck";
import { awaitsDelivery, ReceiveRowAction, RequestJobSheet, RequestRowAction, requestRowAction, type RequestJob } from "./PurchasingRowActions";
import { PURCHASING_HUB_PATH, purchasingDetailHref, validatePurchasingSearch } from "./purchasing-location";
import { opensPlain, rememberedTab, rememberTab, startingTab } from "./purchasing-start";
import { formatMoney } from "@/shared/format";
import {
  ORDER_STATUS_META,
  parseVariantIdsParam,
  RECEIPT_KIND_META,
  REQUEST_STATUS_META,
  STOCK_PAGE_SIZE,
  stockReturnLabel,
} from "./stock-format";
import type { StockLineDraft } from "./stock-types";
import { useResolvedStockVariants } from "./StockFormGuard";
import { SupplierPickerField, SuppliersManagementPanel } from "./SupplierPicker";

import { ageLabel, itemSummaryLabel, relativeDate, URGENCY_CLASS } from "./purchasing-display";
import { useMayReadStock } from "./use-may-read-stock";
import { ItemFilterPicker, nearby, OrderEditorSheet, ReceiveDeliverySheet, RequestEditorSheet } from "./lazy-sheets";
import { firstPage } from "@/shared/convex/first-page";
import { askPurchasingLists, suppliersArgs } from "./ask-stock-pages";
import { useAskBeforePage, useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";

type HoldRow = FunctionReturnType<typeof api.commerce.purchasing.holds>["page"][number];
type OrderRow = FunctionReturnType<typeof api.commerce.purchasing.orders>["page"][number];

type PendingPurchasingAutoOpen = {
  action: "request" | "order" | "receive";
  variantIds: Id<"productVariants">[];
  branchId: Id<"branches"> | null;
};

function resolveAutoOpenFromParams(
  tabParam: string | null,
  openNew: boolean,
  openReceive: boolean,
  variantsRaw: string | null,
  branchId: Id<"branches"> | null,
): PendingPurchasingAutoOpen | null {
  const variantIds = parseVariantIdsParam(variantsRaw) as Id<"productVariants">[];
  if (openReceive) return { action: "receive", variantIds, branchId };
  if (openNew && tabParam === "requests") return { action: "request", variantIds, branchId };
  if (openNew && tabParam === "orders") return { action: "order", variantIds, branchId };
  return null;
}

/**
 * A request link (the morning stock digest's LINE message goes to all staff) opened by someone who can't raise
 * requests: a buyer who may order directly here gets a new order for the same items instead.
 */
const requestOpensOrder = (access: { requester: boolean; directOrder: boolean }) => !access.requester && access.directOrder;

/** A populated list that may scroll sideways for extreme values is a labelled, keyboard-focusable region. */
const scrollRegion = (label: string) => ({ role: "region", "aria-label": label, tabIndex: 0 }) as const;

export function StockPurchasingHubView() {
  const { current: branch } = useAdminBranch();
  const t = useTranslations("Commerce.stock.purchasing");
  const router = useRouter();
  // The router's location, not the page's own: the reference fields are inputs driven by the URL, which
  // would lag behind typing until each write commits. URL writes from effects pass onlyWhileOn.
  const searchParams = useSearchParams();
  const today = resortTodayIso();
  const linked = validatePurchasingSearch(Object.fromEntries(searchParams));
  // A link without a tab opens where this person has work. The URL then says so, so Back and links return to it.
  const plain = opensPlain(linked);
  const [remembered, setRemembered] = useState(rememberedTab);
  const jobs = useKeptQuery(api.commerce.stockToday.summary, branch && plain && remembered?.day !== today ? { branchId: branch.id, today } : "skip");
  const start = plain ? startingTab(remembered, today, jobs) : undefined;
  const opening = plain && !start;
  const queue = start ? { ...linked, ...start } : linked;
  const startSearch = start ? withSearch(PURCHASING_HUB_PATH, new URLSearchParams({ ...start, ...(linked.returnTo ? { returnTo: linked.returnTo } : {}) })) : undefined;
  useEffect(() => {
    if (startSearch) router.replace(startSearch, { scroll: false, onlyWhileOn: PURCHASING_HUB_PATH });
  }, [startSearch, router]);
  const tabParam = queue.tab ?? null;
  const tab = queue.tab ?? "orders";
  const openNewFromParam = queue.new === "1";
  const openReceiveFromParam = queue.receive === "1";
  const variantsParam = queue.variants ?? null;
  const returnTo = queue.returnTo ?? null;
  const purchaseReference = queue.reference ?? "";
  const receiptReference = queue.receiptReference ?? "";
  // The fields follow the URL key by key; the searches start once typing pauses. A link's reference searches at once.
  const purchaseTerm = useDebounced(purchaseReference);
  const receiptTerm = useDebounced(receiptReference);
  // A reference typed but not searched yet: "nothing found" would be about the one before.
  const purchaseAhead = purchaseReference.trim() !== purchaseTerm.trim();
  const receiptAhead = receiptReference.trim() !== receiptTerm.trim();

  function updateSearch(values: Partial<Record<keyof typeof queue, string | undefined>>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    router.replace(next.size ? `${PURCHASING_HUB_PATH}?${next}` : PURCHASING_HUB_PATH, { scroll: false });
  }
  const detailHref = (path: `${"requests" | "orders" | "receipts"}/${string}`) => purchasingDetailHref(`${PURCHASING_HUB_PATH}/${path}`, searchParams);

  const { notice, show, clear } = useNotice();
  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");
  const branchWideRequests = Boolean(access?.approver || access?.buyer || access?.lead);
  // Orders, receipts and suppliers are asked alongside `access`. The default list of requests waits for it: which one
  // that is depends on the role. The other lists of requests anyone who reads stock may see are not held back.
  const mayRead = useMayReadStock(branch?.id, access);
  const askEarly = useAskBeforePage();
  const askFor = mayRead ? branch?.id : undefined;
  const fallback = remembered?.tab ?? "orders";
  useEffect(() => {
    // Which queue has work is still on its way: its list comes with the answer, not after it.
    if (askFor && opening && access) askPurchasingLists(askEarly(), askFor, access, fallback, today);
  }, [askEarly, askFor, opening, access, fallback, today]);
  const suppliersFor = tab === "suppliers" && !access ? askFor : undefined;
  useEffect(() => {
    if (suppliersFor) askEarly()(api.commerce.purchasing.suppliers, firstPage(suppliersArgs(suppliersFor), STOCK_PAGE_SIZE));
  }, [askEarly, suppliersFor]);

  const requestFilter = queue.requestFilter ?? "default";
  const reqFilterMode = !branchWideRequests && (requestFilter === "approved" || requestFilter === "fully_ordered" || requestFilter === "all" || requestFilter === "awaiting_approval")
    ? "default" : requestFilter;
  const anyonesRequests = ["mine", "needs_changes", "draft", "declined", "closed"].includes(reqFilterMode);
  const orderFilterMode = queue.orderFilter ?? (queue.variantId ? "item" : "open");
  const orderItemOpenOnly = queue.allItemOrders !== "1";
  const holdStatusFilter = queue.holdStatus ?? "open";

  const [reqItemPickerOpen, setReqItemPickerOpen] = useState(false);
  const [orderItemPickerOpen, setOrderItemPickerOpen] = useState(false);

  // One-shot auto-open intent consumed from URL params (stripped with replace so Back doesn't reopen)
  const [pendingAutoOpen, setPendingAutoOpen] = useState<PendingPurchasingAutoOpen | null>(() =>
    resolveAutoOpenFromParams(tabParam, openNewFromParam, openReceiveFromParam, variantsParam, branch?.id ?? null),
  );
  const [consumedAutoOpenKey, setConsumedAutoOpenKey] = useState(() =>
    openNewFromParam || openReceiveFromParam || variantsParam
      ? `${tabParam ?? ""}|${openNewFromParam ? "1" : "0"}|${openReceiveFromParam ? "1" : "0"}|${variantsParam ?? ""}`
      : "",
  );

  // Sheets + resolved prefill lines
  const [newRequestOpen, setNewRequestOpen] = useState(false);
  const [newRequestPrefill, setNewRequestPrefill] = useState<StockLineDraft[]>([]);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [newOrderPrefill, setNewOrderPrefill] = useState<StockLineDraft[]>([]);
  const [newOrderForHold, setNewOrderForHold] = useState<HoldRow | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [receivingOrder, setReceivingOrder] = useState<OrderRow | null>(null);
  const [requestJob, setRequestJob] = useState<RequestJob | null>(null);
  const [receivePrefill, setReceivePrefill] = useState<{
    lines: StockLineDraft[];
    variantIds: Id<"productVariants">[];
  }>({ lines: [], variantIds: [] });

  // Guarded render sync for newly arriving new / receive / variants flags
  const autoOpenKey =
    openNewFromParam || openReceiveFromParam || variantsParam
      ? `${tabParam ?? ""}|${openNewFromParam ? "1" : "0"}|${openReceiveFromParam ? "1" : "0"}|${variantsParam ?? ""}`
      : "";
  if (autoOpenKey && consumedAutoOpenKey !== autoOpenKey) {
    setConsumedAutoOpenKey(autoOpenKey);
    const next = resolveAutoOpenFromParams(
      tabParam,
      openNewFromParam,
      openReceiveFromParam,
      variantsParam,
      branch?.id ?? null,
    );
    if (next) setPendingAutoOpen(next);
  }

  // Strip one-shot flags from history with router.replace so Back doesn't reopen. A request link that opens as an
  // order moves to Orders in the same write, so the two can't race; which it is is known once access loads.
  const linkAction = resolveAutoOpenFromParams(tabParam, openNewFromParam, openReceiveFromParam, variantsParam, null)?.action;
  const accessPending = linkAction === "request" && branch !== null && access === undefined;
  const linkOpensOrder = linkAction === "request" && access !== undefined && requestOpensOrder(access);
  useEffect(() => {
    if ((!openNewFromParam && !openReceiveFromParam && !variantsParam) || accessPending) return;
    const next = new URLSearchParams(searchParams);
    for (const flag of ["new", "receive", "variants"]) next.delete(flag);
    // The page under the sheet stays put: without a tab it would open wherever this person has work.
    if (linkOpensOrder || !next.has("tab")) next.set("tab", "orders");
    router.replace(withSearch(PURCHASING_HUB_PATH, next), { onlyWhileOn: PURCHASING_HUB_PATH });
  }, [openNewFromParam, openReceiveFromParam, variantsParam, accessPending, linkOpensOrder, router, searchParams]);

  // Drop pending auto-open if branch switched before resolving
  if (branch && pendingAutoOpen?.branchId && pendingAutoOpen.branchId !== branch.id) {
    setPendingAutoOpen(null);
  }

  // Resolve variant prefills from authorized backend `selectedBalances`
  const prefillIds = useMemo(() => pendingAutoOpen?.variantIds ?? [], [pendingAutoOpen]);
  const {
    items: resolvedPrefillItems,
    missingIds: missingPrefillIds,
    loading: prefillLoading,
  } = useResolvedStockVariants(branch?.id ?? null, prefillIds, {
    enabled: Boolean(branch && access?.read && pendingAutoOpen && prefillIds.length > 0),
    includeReorderPoint: pendingAutoOpen?.action === "request",
  });

  const rawVariant = tab === "requests" && reqFilterMode === "item" ? queue.requestVariantId
    : tab === "orders" && orderFilterMode === "item" ? queue.variantId : undefined;
  const rawSupplier = (tab === "orders" || tab === "receipts") && orderFilterMode === "supplier" ? queue.supplierId : undefined;
  const filter = useQuery(
    api.commerce.purchasing.queueFilter,
    branch && mayRead && (rawVariant || rawSupplier)
      ? { branchId: branch.id, variant: rawVariant, supplier: rawSupplier }
      : "skip",
  );
  const filterPending = Boolean((rawVariant || rawSupplier) && filter === undefined);
  const filterVariantId = filter?.variantId;
  const filterVariantIds = filterVariantId ? [filterVariantId] : [];
  const { items: resolvedFilterVariants } = useResolvedStockVariants(branch?.id ?? null, filterVariantIds, {
    enabled: Boolean(access?.read),
    includeReorderPoint: tab === "requests" && access?.lead === true,
  });
  const filterVariant = resolvedFilterVariants[0];
  const filterItemLabel = filterVariant ? `${filterVariant.productName} · ${filterVariant.label}`
    : filterVariantId ? "Selected item" : "Pick item…";

  // Open the requested sheet once access + prefill variants have resolved
  if (pendingAutoOpen && branch && access !== undefined) {
    if (!access.read) {
      setPendingAutoOpen(null);
    } else if (!(pendingAutoOpen.variantIds.length > 0 && prefillLoading)) {
      setPendingAutoOpen(null);
      const action = pendingAutoOpen.action === "request" && requestOpensOrder(access) ? "order" : pendingAutoOpen.action;
      if (action === "request" && !access.requester) {
        show(
          `Starting a purchase request at ${branch.name} needs Requester access. Ask the owner to add it, or pass the list to someone who has it.`,
          "danger",
        );
      } else if (action === "order" && !access.directOrder) {
        show("Direct purchase order access is required for this branch.", "danger");
      } else if (action === "receive" && !access.receiver) {
        show("Receiver access is required to receive deliveries.", "danger");
      } else {
        if (missingPrefillIds.length > 0) {
          show(
            `${missingPrefillIds.length} selected ${missingPrefillIds.length === 1 ? "item was" : "items were"} skipped (archived or unavailable in ${branch.name}).`,
            "danger",
          );
        }
        if (action === "request") {
          setNewRequestPrefill(
            resolvedPrefillItems.map(newRequestLine),
          );
          setNewRequestOpen(true);
        } else if (action === "order") {
          setNewOrderForHold(null);
          setNewOrderPrefill(
            resolvedPrefillItems.map((item) => ({
              variantId: item.variantId,
              productName: item.productName,
              variantLabel: item.label,
              sku: item.sku,
              onHand: item.onHand,
              onOrder: item.onOrder, pack: item.purchasePack, stockUnit: item.stockUnit,
              quantityText: "1",
              unitCostText: "",
            })),
          );
          setNewOrderOpen(true);
        } else {
          setReceivePrefill({
            lines: resolvedPrefillItems.map((item) => ({
              variantId: item.variantId,
              productName: item.productName,
              variantLabel: item.label,
              sku: item.sku,
              onHand: item.onHand,
              onOrder: item.onOrder, pack: item.purchasePack, stockUnit: item.stockUnit,
              lotTracked: item.lotTracked,
              quantityText: "",
              unitCostText: "",
            })),
            variantIds: resolvedPrefillItems.map((item) => item.variantId),
          });
          setReceiveOpen(true);
        }
      }
    }
  }

  const requestCounts = useKeptQuery(api.commerce.purchasing.myRequestCountsAt,
    branch && mayRead && tab === "requests" ? { branchId: branch.id } : "skip");
  const changesCount = requestCounts?.needsChanges;
  const changesLabel = changesCount === undefined ? "" : changesCount >= 100 ? " (100+)" : ` (${changesCount})`;
  const resolvedRequestView = (() => {
    if (reqFilterMode === "item" && filterVariantId) return { kind: "item" as const, variantId: filterVariantId };
    if (reqFilterMode === "mine") return { kind: "mine" as const };
    if (reqFilterMode === "needs_changes" || reqFilterMode === "draft" || reqFilterMode === "declined" || reqFilterMode === "closed") {
      return { kind: "mineStatus" as const, status: reqFilterMode };
    }
    if (reqFilterMode === "awaiting_approval") return { kind: "approvalQueue" as const };
    if (reqFilterMode === "approved" || reqFilterMode === "fully_ordered") return { kind: "approved" as const, fullyOrdered: reqFilterMode === "fully_ordered" };
    if (reqFilterMode === "all") return { kind: "all" as const };
    // Default: Needs approval for approvers, My requests for staff
    return access?.approver
      ? { kind: "approvalQueue" as const }
      : { kind: "mine" as const };
  })();

  const resolvedOrderView = (() => {
    if (orderFilterMode === "supplier" && filter?.supplier) {
      return { kind: "supplier" as const, supplierId: filter.supplier.id };
    }
    if (orderFilterMode === "item" && filterVariantId) {
      return { kind: "item" as const, variantId: filterVariantId, openOnly: orderItemOpenOnly };
    }
    if (orderFilterMode === "draft") return { kind: "phase" as const, phase: "draft" as const };
    if (orderFilterMode === "closed") return { kind: "phase" as const, phase: "closed" as const };
    if (orderFilterMode === "due") return { kind: "due" as const, today };
    if (orderFilterMode === "overdue") return { kind: "overdue" as const };
    if (orderFilterMode === "due_soon") return { kind: "dueSoon" as const };
    if (orderFilterMode === "awaiting_approval" || orderFilterMode === "received" || orderFilterMode === "closed_short" || orderFilterMode === "cancelled") {
      return { kind: "status" as const, status: orderFilterMode };
    }
    return { kind: "phase" as const, phase: "open" as const };
  })();

  const searchingPurchases = (tab === "requests" || tab === "orders") && purchaseTerm.trim() !== "";
  const {
    results: requestRows,
    status: reqStatus,
    loadMore: loadMoreRequests,
  } = useKeptPaginatedQuery(
    api.commerce.purchasing.requests,
    branch && (access ? access.read : mayRead && anyonesRequests) && !opening && tab === "requests" && !searchingPurchases && !filterPending ? { branchId: branch.id, view: resolvedRequestView } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  const {
    results: orderRows,
    status: orderStatus,
    loadMore: loadMoreOrders,
  } = useKeptPaginatedQuery(
    api.commerce.purchasing.orders,
    branch && mayRead && !opening && tab === "orders" && !searchingPurchases && !filterPending ? { branchId: branch.id, view: resolvedOrderView } : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  const purchaseMatch = useQuery(
    api.commerce.purchasing.purchaseReference,
    branch && mayRead && searchingPurchases ? { branchId: branch.id, reference: purchaseTerm } : "skip",
  );
  const receiptExceptions = queue.receiptFilter === "exceptions" && !rawSupplier;
  const receiptSearchArgs = branch && mayRead && tab === "receipts" && (!rawSupplier || filter?.supplier)
    ? { branchId: branch.id, supplierId: rawSupplier ? filter?.supplier?.id : undefined, ...(receiptExceptions ? { exceptionsOnly: true } : {}) } : null;
  const searchingReceipts = !rawSupplier && !receiptExceptions && receiptTerm.trim() !== "";
  const receiptList = useKeptPaginatedQuery(
    api.commerce.purchasing.receipts,
    receiptSearchArgs
      ? { ...receiptSearchArgs, match: searchingReceipts ? { kind: "delivery", reference: receiptTerm } : undefined }
      : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const receiptByReference = useKeptPaginatedQuery(
    api.commerce.purchasing.receipts,
    receiptSearchArgs && searchingReceipts
      ? { ...receiptSearchArgs, match: { kind: "receipt", reference: receiptTerm } }
      : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const receiptRows = [...new Map([...receiptByReference.results, ...receiptList.results].map(row => [row._id, row])).values()];
  const receiptsLoading = Boolean(rawSupplier && filterPending) || receiptList.status === "LoadingFirstPage" || (searchingReceipts && receiptByReference.status === "LoadingFirstPage");

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label="Loading purchasing" rows={5} />;
  if (!access.read) {
    return (
      <Callout tone="warning" title="Stock access required">
        You do not have a stock role for {branch.name}. Ask an owner to grant branch purchasing access.
      </Callout>
    );
  }

  // The action column shows only when a row on screen has something for this person to do.
  const requestActions = requestRows.some((request) => requestRowAction(request, access));
  const orderActions = access.receiver && orderRows.some(awaitsDelivery);

  return (
    <div className="grid gap-3">
      <NoticeBar notice={notice} onClose={clear} />

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          {returnTo ? (
            <ButtonLink href={returnTo} variant="ghost" size="sm" className="-ml-2 mb-1">
              <ArrowLeft aria-hidden className="size-4" />
              Back to {stockReturnLabel(returnTo, "Balances")}
            </ButtonLink>
          ) : null}
          <h2 className="font-serif text-xl font-semibold text-foreground">Purchasing</h2>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {access.receiver ? (
            <Button
              type="button"
              size="sm"
              variant={tab === "receipts" ? "default" : "ghost"}
              {...nearby(ReceiveDeliverySheet)}
              onClick={() => {
                setReceivePrefill({ lines: [], variantIds: [] });
                setReceiveOpen(true);
              }}
            >
              <PackageCheck aria-hidden className="hidden size-4 sm:inline" />
              <span className="sm:hidden">Receive</span><span className="max-sm:hidden">Receive delivery</span>
            </Button>
          ) : null}
          {access.requester ? (
            <Button
              type="button"
              size="sm"
              variant={tab === "requests" ? "default" : "ghost"}
              {...nearby(RequestEditorSheet)}
              onClick={() => {
                setNewRequestPrefill([]);
                setNewRequestOpen(true);
              }}
            >
              <Plus aria-hidden className="hidden size-4 sm:inline" />
              Request stock
            </Button>
          ) : null}
          {access.directOrder ? (
            <Button
              type="button"
              size="sm"
              variant={tab === "orders" ? "default" : "ghost"}
              {...nearby(OrderEditorSheet)}
              onClick={() => {
                setNewOrderForHold(null);
                setNewOrderPrefill([]);
                setNewOrderOpen(true);
              }}
            >
              <Plus aria-hidden className="hidden size-4 sm:inline" />
              Create order
            </Button>
          ) : null}
        </div>
      </div>

      <SegmentedTabs
        id="purchasing-hub"
        label="Purchasing sections"
        value={tab}
        onValueChange={(next) => {
          rememberTab(next, today);
          setRemembered({ tab: next, day: today });
          updateSearch({ tab: next });
        }}
        tabs={[
          { value: "requests", label: "Requests" },
          { value: "orders", label: "Orders" },
          { value: "receipts", label: "Receipts" },
          { value: "holds", label: "Held goods" },
          { value: "suppliers", label: "Suppliers" },
        ]}
      />

      {opening ? (
        <div {...tabPanelProps("purchasing-hub", tab)}>
          <SkeletonRows label={t("opening")} rows={5} />
        </div>
      ) : (tab === "requests" || tab === "orders") ? (
        // One panel holds the search, the queue filters and the results; the search keeps its position so typing never remounts it.
        <div {...tabPanelProps("purchasing-hub", tab)} className="grid gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Label className="block w-full sm:w-72">
              <span className="sr-only">PO or request reference</span>
              <Input type="search" value={purchaseReference} maxLength={64} placeholder="PO or request reference"
                onChange={(event) => updateSearch({ reference: event.target.value })} />
            </Label>
            {searchingPurchases ? null : tab === "requests" ? (
              <div className="flex flex-wrap items-center gap-3">
                <Select
                  value={reqFilterMode}
                  onValueChange={(v) => updateSearch({ requestFilter: v })}
                >
                  <SelectTrigger aria-label="Request filter" className="w-full sm:w-64">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default">
                      {access.approver ? "Needs approval (default)" : "My requests (default)"}
                    </SelectItem>
                    <SelectItem value="mine">My requests</SelectItem>
                    <SelectItem value="needs_changes">Needs my changes{changesLabel}</SelectItem>
                    <SelectItem value="draft">My drafts</SelectItem>
                    <SelectItem value="declined">My declined requests</SelectItem>
                    <SelectItem value="closed">My closed requests</SelectItem>
                    {access.approver || access.buyer || access.lead ? (
                      <>
                        <SelectItem value="awaiting_approval">Needs approval</SelectItem>
                        <SelectItem value="approved">Approved</SelectItem>
                        <SelectItem value="fully_ordered">Fully ordered</SelectItem>
                        <SelectItem value="all">All branch requests</SelectItem>
                      </>
                    ) : null}
                    <SelectItem value="item">Filter by item</SelectItem>
                  </SelectContent>
                </Select>

                {reqFilterMode === "item" ? (
                  <div className="flex items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setReqItemPickerOpen(true)} {...nearby(ItemFilterPicker)}>
                      <Filter aria-hidden className="size-4" />
                      {filterItemLabel}
                    </Button>
                    {queue.requestVariantId ? (
                      <Button type="button" variant="ghost" size="icon" aria-label="Clear item filter" onClick={() => updateSearch({ requestVariantId: undefined })}>
                        <X aria-hidden className="size-4" />
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Select
                  value={orderFilterMode}
                  onValueChange={(v) => updateSearch({ orderFilter: v })}
                >
                  <SelectTrigger aria-label="Order filter" className="w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="open">Open orders</SelectItem>
                    <SelectItem value="due">{t("dueFilter")}</SelectItem>
                    <SelectItem value="overdue">Overdue</SelectItem>
                    <SelectItem value="due_soon">Due this week</SelectItem>
                    <SelectItem value="awaiting_approval">Awaiting approval</SelectItem>
                    <SelectItem value="draft">Draft orders</SelectItem>
                    <SelectItem value="received">Received</SelectItem>
                    <SelectItem value="closed_short">Closed short</SelectItem>
                    <SelectItem value="cancelled">Cancelled</SelectItem>
                    {orderFilterMode === "closed" ? <SelectItem value="closed">Received & closed (all)</SelectItem> : null}
                    <SelectItem value="supplier">Filter by supplier</SelectItem>
                    <SelectItem value="item">Filter by item</SelectItem>
                  </SelectContent>
                </Select>

                {orderFilterMode === "supplier" ? (
                  <div className="w-64">
                    <SupplierPickerField
                      branchId={branch.id}
                      value={filter?.supplier?.id ?? null}
                      selectedName={filter?.supplier?.name}
                      onChange={(supplier) => updateSearch({ supplierId: supplier?.id })}
                    />
                  </div>
                ) : null}

                {orderFilterMode === "item" ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => setOrderItemPickerOpen(true)} {...nearby(ItemFilterPicker)}>
                      <Filter aria-hidden className="size-4" />
                      {filterItemLabel}
                    </Button>
                    <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground pointer-coarse:min-h-11">
                      <input
                        type="checkbox"
                        checked={orderItemOpenOnly}
                        onChange={(event) => updateSearch({ allItemOrders: event.target.checked ? undefined : "1" })}
                        className="size-4 accent-foreground"
                      />
                      Open orders only
                    </label>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {searchingPurchases ? (
            <div>
            <Card className="overflow-hidden">
              {purchaseMatch === undefined || (purchaseAhead && purchaseMatch.requests.length === 0 && purchaseMatch.orders.length === 0) ? (
                <SkeletonRows label="Looking up purchase reference" rows={1} />
              ) : purchaseMatch.requests.length === 0 && purchaseMatch.orders.length === 0 ? (
                <EmptyState compact>No matching purchase documents at {branch.name}.</EmptyState>
              ) : (
                <ul className="divide-y divide-border">
                  {purchaseMatch.requests.map((request) => (
                    <li key={request._id} className="flex flex-wrap items-center gap-2 px-4 py-1.5">
                      <Link className="inline-flex min-h-11 items-center font-mono underline underline-offset-4" href={detailHref(`requests/${request._id}`)}>
                        {request.reference}
                      </Link>
                      <span className="min-w-0 text-sm wrap-anywhere">{request.requesterLabel}</span>
                      <StatusBadge {...(request.status === "approved" && request.fullyOrdered ? { ...REQUEST_STATUS_META.approved, label: "Fully ordered" } : REQUEST_STATUS_META[request.status])} />
                    </li>
                  ))}
                  {purchaseMatch.orders.map((order) => (
                    <li key={order._id} className="flex flex-wrap items-center gap-3 px-4 py-1.5">
                      <Link className="inline-flex min-h-11 items-center font-mono underline underline-offset-4" href={detailHref(`orders/${order._id}`)}>
                        {order.reference}
                      </Link>
                      <span className="min-w-0 text-sm wrap-anywhere">{order.supplier.name}</span>
                      <StatusBadge {...ORDER_STATUS_META[order.status]} />
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        ) : tab === "requests" ? (
            <div className="grid gap-4">

            {reqFilterMode === "item" && access.lead && filterVariant ? (
              <>
                <RequestReorderPoint key={`${branch.id}:${filterVariant.variantId}`} branchId={branch.id} row={filterVariant}
                  onSaved={(quantity) => show(quantity === undefined ? "Reorder point cleared." : `Reorder point saved at ${quantity}.`, "success")} />
                {/* On the page here, with no sheet to check its box for it. */}
                <SheetScanCheck branchId={branch.id} page />
              </>
            ) : null}

            <Card {...(!filterPending && requestRows.length > 0 ? scrollRegion("Purchase requests") : {})} className={cn("overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", list.frame, requestActions && list.withActions)}>
              {filterPending || reqStatus === "LoadingFirstPage" ? (
                <SkeletonRows label="Loading purchase requests" rows={5} />
              ) : requestRows.length === 0 ? (
                <EmptyState compact
                  action={
                    access.requester ? (
                      <Button type="button" size="sm" {...nearby(RequestEditorSheet)} onClick={() => setNewRequestOpen(true)}>
                        New purchase request
                      </Button>
                    ) : null
                  }
                >
                  No purchase requests match this view.
                </EmptyState>
              ) : (
                <table role="table" className={list.table}>
                  <thead className="admin-eyebrow">
                    <tr>
                      <th scope="col">Reference</th>
                      <th scope="col">Status</th>
                      <th scope="col">Requester</th>
                      <th scope="col">Need by</th>
                      <th scope="col">Items</th>
                      {requestActions ? <th scope="col"><span className="sr-only">{t("actions")}</span></th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {requestRows.map((req) => {
                      const due = relativeDate(req.needBy);
                      return (
                        <tr key={req._id}>
                          <td data-label="Reference">
                            <Link
                              href={detailHref(`requests/${req._id}`)}
                              className="inline-flex min-h-11 items-center font-mono text-sm font-semibold text-foreground underline decoration-border underline-offset-4 hover:decoration-current"
                            >
                              {req.reference}
                            </Link>
                          </td>
                          <td data-label="Status" className={list.corner}>
                            <StatusBadge {...(req.status === "approved" && req.fullyOrdered ? { ...REQUEST_STATUS_META.approved, label: "Fully ordered" } : REQUEST_STATUS_META[req.status])} />
                          </td>
                          <td data-label="Requester" className="text-xs text-muted-foreground">
                            {req.requesterLabel}
                            {req.mine ? " (you)" : ""}
                            {req.submittedAt ? <span className="block">Submitted {ageLabel(req.submittedAt)}</span> : null}
                          </td>
                          <td data-label="Need by" className="text-xs tabular-nums text-muted-foreground">
                            {req.needBy ? <time dateTime={req.needBy} title={req.needBy} className={URGENCY_CLASS[due.urgency]}>{due.label}</time> : "—"}
                          </td>
                          <td data-label="Items" className="break-words text-xs">
                            {itemSummaryLabel(req.itemSummary, req.lineCount)}
                          </td>
                          {requestActions ? (
                            <td className={cn("text-right empty:hidden", list.wide)}>
                              <RequestRowAction request={req} access={access} job={requestJob} onStart={setRequestJob} />
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </Card>

            {reqStatus === "CanLoadMore" ? (
              <div className="flex justify-center">
                <Button type="button" variant="outline" onClick={() => loadMoreRequests(STOCK_PAGE_SIZE)}>
                  Load more requests
                </Button>
              </div>
            ) : null}
          </div>
          ) : (
            <div className="grid gap-4">

            <Card {...(!filterPending && orderRows.length > 0 ? scrollRegion("Purchase orders") : {})} className={cn("overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", list.frame, orderActions && list.withActions)}>
              {filterPending || orderStatus === "LoadingFirstPage" ? (
                <SkeletonRows label="Loading purchase orders" rows={5} />
              ) : orderRows.length === 0 ? (
                <EmptyState compact>No purchase orders match this view.</EmptyState>
              ) : (
                <table role="table" className={list.table}>
                  <thead className="admin-eyebrow">
                    <tr>
                      <th scope="col">Reference</th>
                      <th scope="col">Supplier</th>
                      <th scope="col">Status</th>
                      <th scope="col">Expected</th>
                      <th scope="col" className="text-right">Due / Ordered</th>
                      <th scope="col" className="text-right">Total</th>
                      {orderActions ? <th scope="col"><span className="sr-only">{t("actions")}</span></th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {orderRows.map((po) => (
                      <tr key={po._id}>
                        <td data-label="Reference">
                          <Link
                            href={detailHref(`orders/${po._id}`)}
                            className="inline-flex min-h-11 items-center whitespace-nowrap font-mono text-xs font-semibold text-foreground underline decoration-border underline-offset-4 hover:decoration-current"
                          >
                            {po.reference}
                          </Link>
                        </td>
                        <td data-label="Supplier" className={cn("text-sm", list.words)}>
                          {po.supplier.name}
                        </td>
                        <td data-label="Status" className={list.corner}>
                          <StatusBadge {...ORDER_STATUS_META[po.status]} />
                        </td>
                        <td data-label="Expected" className="text-xs tabular-nums text-muted-foreground">
                          <ExpectedCell expectedDate={po.expectedDate} open={po.phase === "open"} />
                        </td>
                        <td data-label="Due / Ordered" className="font-mono text-xs tabular-nums text-right">
                          <strong className="text-foreground">{po.dueUnits}</strong> / {po.orderedUnits}
                          {po.openLineCount > 0 ? <span className="block font-sans text-muted-foreground">{po.openLineCount} open {po.openLineCount === 1 ? "line" : "lines"}</span> : null}
                        </td>
                        {/* Amounts never break; the "Unreceived value" label wraps on its own and phone cards give the total the full width. */}
                        <td data-label="Total" className={cn("font-mono text-xs tabular-nums text-right", list.wide)}>
                          <span className="whitespace-nowrap">{po.totalCost ? formatMoney(po.totalCost) : "—"}</span>
                          {po.phase === "open" && po.outstandingValue !== undefined && po.outstandingValue > 0 ? (
                            <span className="block text-muted-foreground"><span className="font-sans">Unreceived value </span><span className="whitespace-nowrap">{formatMoney(po.outstandingValue)}</span></span>
                          ) : null}
                          {(po.unpricedLines ?? 0) > 0 ? (
                            <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 font-sans text-[11px] font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                              Price missing
                            </span>
                          ) : null}
                        </td>
                        {orderActions ? (
                          <td className={cn("text-right empty:hidden", list.wide)}>
                            <ReceiveRowAction order={po} onReceive={() => setReceivingOrder(po)} />
                          </td>
                        ) : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>

            {orderStatus === "CanLoadMore" ? (
              <div className="flex justify-center">
                <Button type="button" variant="outline" onClick={() => loadMoreOrders(STOCK_PAGE_SIZE)}>
                  Load more orders
                </Button>
              </div>
            ) : null}
          </div>
          )}
        </div>
      ) : tab === "receipts" ? (
        <div {...tabPanelProps("purchasing-hub", "receipts")} className="grid gap-4">
          {rawSupplier ? (
            <div className="flex items-center gap-2">
              <span>Supplier · {filter?.supplier?.name ?? "Unknown supplier"}</span>
              <Button variant="outline" size="sm" onClick={() => updateSearch({ supplierId: undefined })}>Clear supplier</Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-3">
              <Select value={queue.receiptFilter ?? "all"} onValueChange={(v) => updateSearch({ receiptFilter: v === "all" ? undefined : v })}>
                <SelectTrigger aria-label="Receipt filter" className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All receipts</SelectItem>
                  <SelectItem value="exceptions">Has rejections or holds</SelectItem>
                </SelectContent>
              </Select>
              {receiptExceptions ? null : (
                <Label className="grid max-w-sm gap-1.5">
                  Receipt or delivery reference
                  <Input type="search" value={receiptReference} maxLength={64}
                    onChange={(event) => updateSearch({ receiptReference: event.target.value })} />
                </Label>
              )}
            </div>
          )}
          <Card className="overflow-hidden">
            {receiptsLoading || (receiptAhead && !rawSupplier && !receiptExceptions && receiptRows.length === 0) ? (
              <SkeletonRows label="Loading posted receipts" rows={5} />
            ) : receiptRows.length === 0 ? (
              <EmptyState compact>{rawSupplier ? "No posted receipts for this supplier at this branch." : searchingReceipts ? "No receipts match this reference." : `No posted receipts at ${branch.name}.`}</EmptyState>
            ) : (
              <ul className="divide-y divide-border">
                {receiptRows.map((receipt) => (
                  <li key={receipt._id} className="flex flex-wrap items-start justify-between gap-2 p-4">
                    <div className="grid gap-1">
                      <Link className="inline-flex w-fit items-center font-mono font-semibold underline-offset-4 hover:underline pointer-coarse:min-h-11" href={detailHref(`receipts/${receipt._id}`)}>
                        {receipt.reference}
                      </Link>
                      <span className="text-sm">
                        {receipt.supplier?.name ?? "No supplier"}{receipt.deliveryReference ? ` · ${receipt.deliveryReference}` : ""}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground">
                        <span title="Accepted">A {receipt.acceptedUnits}</span>
                        {" · "}
                        <span title="Rejected" className={receipt.rejectedUnits > 0 ? "text-destructive" : undefined}>R {receipt.rejectedUnits}</span>
                        {" · "}
                        <span title="Held" className={receipt.heldUnits > 0 ? "text-amber-700 dark:text-amber-400" : undefined}>H {receipt.heldUnits}</span>
                        {receipt.orderId ? (
                          <>
                            {" · "}
                            <Link className="underline underline-offset-4 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center" href={detailHref(`orders/${receipt.orderId}`)}>
                              {receipt.orderReference ?? "Order"}
                            </Link>
                          </>
                        ) : null}
                      </span>
                    </div>
                    <div className="grid gap-1 text-xs text-muted-foreground">
                      <StatusBadge {...RECEIPT_KIND_META[receipt.kind]} />
                      <span>{staffDateTime(receipt.createdAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {receiptList.status === "CanLoadMore" || receiptList.status === "LoadingMore" ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" disabled={receiptList.status === "LoadingMore"}
                onClick={() => receiptList.loadMore(STOCK_PAGE_SIZE)}>
                {receiptList.status === "LoadingMore" ? "Loading receipts…" : "Load more receipts"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : tab === "holds" ? (
        <div {...tabPanelProps("purchasing-hub", "holds")}>
          <HeldGoodsPanel
            branch={branch}
            access={access}
            status={holdStatusFilter}
            onStatusChange={(status) => updateSearch({ holdStatus: status })}
            detailHref={detailHref}
            onCreateLinkedOrder={(hold) => {
              setNewOrderForHold(hold);
              setNewOrderOpen(true);
            }}
            onNotice={(message) => show(message, "success")}
          />
        </div>
      ) : (
        <div {...tabPanelProps("purchasing-hub", "suppliers")}>
          <SuppliersManagementPanel branchId={branch.id} canEdit={access.buyer} />
        </div>
      )}

      {reqItemPickerOpen ? (
        <ItemFilterPicker
          branchId={branch.id}
          title="Filter requests by item"
          onClose={() => setReqItemPickerOpen(false)}
          onSelect={(item) => updateSearch({ requestFilter: "item", requestVariantId: item.variantId })}
        />
      ) : null}

      {orderItemPickerOpen ? (
        <ItemFilterPicker
          branchId={branch.id}
          title="Filter orders by item"
          onClose={() => setOrderItemPickerOpen(false)}
          onSelect={(item) => updateSearch({ orderFilter: "item", variantId: item.variantId })}
        />
      ) : null}

      {newRequestOpen ? (
        <RequestEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canSetReorderPoint={access.lead}
          initialLines={newRequestPrefill}
          onClose={() => {
            setNewRequestOpen(false);
            setNewRequestPrefill([]);
          }}
          onSaved={(requestId) => {
            // Saved: the sheet closes first, so only other unsaved work asks, and a save that
            // finishes after staff left this page doesn't move them.
            flushSync(() => {
              setNewRequestOpen(false);
              setNewRequestPrefill([]);
            });
            router.push(detailHref(`requests/${requestId}`), { onlyWhileOn: PURCHASING_HUB_PATH });
          }}
        />
      ) : null}

      {newOrderOpen ? (
        <OrderEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canAddSupplier={access.buyer}
          initialLines={newOrderPrefill}
          forHold={newOrderForHold ?? undefined}
          onClose={() => {
            setNewOrderOpen(false);
            setNewOrderForHold(null);
            setNewOrderPrefill([]);
          }}
          onSaved={(orderId) => {
            flushSync(() => {
              setNewOrderOpen(false);
              setNewOrderForHold(null);
              setNewOrderPrefill([]);
            });
            router.push(detailHref(`orders/${orderId}`), { onlyWhileOn: PURCHASING_HUB_PATH });
          }}
        />
      ) : null}

      {requestJob ? (
        <RequestJobSheet
          key={`${requestJob.action}:${requestJob.requestId}`}
          job={requestJob}
          branch={branch}
          onClose={() => setRequestJob(null)}
          onUnavailable={(message) => {
            setRequestJob(null);
            show(message, "danger");
          }}
          onApproved={(message) => {
            setRequestJob(null);
            show(message, "success");
          }}
          onOrdered={(orderId) => {
            flushSync(() => setRequestJob(null));
            router.push(detailHref(`orders/${orderId}`), { onlyWhileOn: PURCHASING_HUB_PATH });
          }}
        />
      ) : null}

      {receivingOrder ? (
        // From its row: the next delivery is one tap away on the same list, so posting stays here.
        <ReceiveDeliverySheet
          branchId={branch.id}
          branchName={branch.name}
          initialOrderId={receivingOrder._id}
          allowDirectReceipt={access.directReceipt}
          canAddSupplier={access.buyer}
          onClose={() => setReceivingOrder(null)}
          onPosted={(_, { quantity }) => {
            const { reference } = receivingOrder;
            setReceivingOrder(null);
            show(quantity ? t("receive.done", { quantity, reference }) : t("receive.doneNone", { reference }), "success");
          }}
        />
      ) : null}

      {receiveOpen ? (
        <ReceiveDeliverySheet
          branchId={branch.id}
          branchName={branch.name}
          allowDirectReceipt={access.directReceipt}
          canAddSupplier={access.buyer}
          initialLines={receivePrefill.lines}
          prefillVariantIds={receivePrefill.variantIds}
          onClose={() => {
            setReceiveOpen(false);
            setReceivePrefill({ lines: [], variantIds: [] });
          }}
          onPosted={(receiptId) => {
            flushSync(() => {
              setReceiveOpen(false);
              setReceivePrefill({ lines: [], variantIds: [] });
            });
            router.push(detailHref(`receipts/${receiptId}`), { onlyWhileOn: PURCHASING_HUB_PATH });
          }}
        />
      ) : null}

    </div>
  );
}

/** Expected date with its distance from resort today; open orders past it show an Overdue badge. */
function ExpectedCell({ expectedDate, open }: { expectedDate?: string; open: boolean }) {
  if (!expectedDate) return <>—</>;
  const relative = relativeDate(expectedDate);
  return (
    <span className="grid gap-0.5">
      <time dateTime={expectedDate}>{staffDate(resortMidnight(expectedDate))}</time>
      {open ? (
        relative.urgency === "overdue" ? (
          <span className="inline-block w-fit rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
            Overdue {-(relative.days ?? 0)} d
          </span>
        ) : (
          <span className={URGENCY_CLASS[relative.urgency]}>{relative.label}</span>
        )
      ) : null}
    </span>
  );
}
