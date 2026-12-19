import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import {
  CheckCircle2,
  PackageCheck,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  X,
} from "lucide-react";
import { flushSync } from "react-dom";
import { useEffect, useMemo, useState } from "react";
import {
  EmptyState,
  SearchBox,
  SelectCheckbox,
  SkeletonRows,
  useDebounced,
  useSelection,
} from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { TONES } from "@/components/admin/status-tones";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MoreMenu } from "@/components/ui/more-menu";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { usePageSearchParams, useRouter, useSettledEntry } from "@/platform/navigation";
import { COMPARE_VIEW, LOW_STOCK_VIEW, STOCK_BALANCES_PATH } from "convex/shared/commerce/stockLinks";
import { withSearch } from "@/platform/href";
import { ReceiveDeliverySheet } from "./ReceiveDeliverySheet";
import { stockLotHref, STOCK_MAX_LINES, STOCK_PAGE_SIZE, stripSearchParams } from "./stock-format";
import { StockBalanceRow, type BalanceRow } from "./StockBalanceRow";
import { CompareTabLabel, StockCompareSection } from "./StockCompareView";
import {
  BranchStockAccessSheet,
  OpeningStockSheet,
  StockAdjustSheet,
  StockCountSheet,
} from "./StockBalanceSheets";
import { StockCountMode } from "./StockCountMode";
import { StockBinPanel, type BinRelocation } from "./StockBinPanel";
import { useResolvedStockVariants } from "./StockFormGuard";
import { LotsBoundary, ExpiredLotsSection } from "./ExpiredLotsCard";
import { ExpiredLotsReviewSheet } from "./ExpiredLotsReviewSheet";

type BatchSession = {
  kind: "countMode" | "count" | "opening";
  batch: BalanceRow[];
  remaining: BalanceRow[];
  batchNumber: number;
  totalBatches: number;
  scopeLabel: string;
};

type BalanceView = "catalog" | "low-stock" | "recount" | typeof COMPARE_VIEW;

function createBatchSession(kind: BatchSession["kind"], rows: BalanceRow[], scopeLabel: string, batchNumber = 1, totalBatches?: number): BatchSession | null {
  const source = kind === "countMode" ? rows.filter((row) => !row.lotTracked) : rows;
  if (source.length === 0) return null;
  const total = totalBatches ?? Math.max(1, Math.ceil(source.length / STOCK_MAX_LINES));
  return {
    kind,
    batch: source.slice(0, STOCK_MAX_LINES),
    remaining: source.slice(STOCK_MAX_LINES),
    batchNumber,
    totalBatches: total,
    scopeLabel,
  };
}

export function StockBalancesView() {
  const { current: branch } = useAdminBranch();
  const router = useRouter();
  // This page's own URL: a navigation to another page that has started doesn't empty its filters.
  const searchParams = usePageSearchParams();
  const viewParam = searchParams.get("view");
  const view = viewParam === "recount" || viewParam === LOW_STOCK_VIEW || viewParam === COMPARE_VIEW ? viewParam : "catalog";
  const urlSearch = view === "catalog" ? searchParams.get("q") ?? "" : "";
  // The search box and the filtering follow what staff type here; each edit replaces this entry's URL,
  // which commits a moment later and never feeds back. The URL's search takes over when staff move to
  // another history entry (Back, Forward, a link), and until staff type here (a branch change's cleanup
  // replaces the entry this page has just remounted on). `owed` is the view of an edit made while staff
  // were leaving, which `onlyWhileOn` dropped: it is written once the router settles back on this entry.
  const settledEntry = useSettledEntry();
  const [box, setBox] = useState(() => ({ search: urlSearch, entry: settledEntry, typed: false, owed: null as BalanceView | null }));
  if (settledEntry !== null) {
    if (settledEntry !== box.entry || (!box.typed && box.search !== urlSearch)) {
      setBox({ search: urlSearch, entry: settledEntry, typed: false, owed: null });
    } else if (box.owed === view && box.search === urlSearch) {
      // The owed edit has landed, or the URL already said the same.
      setBox({ ...box, owed: null });
    }
  }
  const search = box.search;
  const receiveVariantParam = searchParams.get("receiveVariantId") as Id<"productVariants"> | null;
  const countVariantParam = searchParams.get("countVariantId") as Id<"productVariants"> | null;

  const debouncedSearch = useDebounced(search.trim(), 200);
  const [mobileSelectMode, setMobileSelectMode] = useState(false);
  const returnParams = new URLSearchParams();
  if (view !== "catalog") returnParams.set("view", view);
  else if (search.trim()) returnParams.set("q", search.trim());
  const currentBalancesHref = withSearch(STOCK_BALANCES_PATH, returnParams);
  const encodedReturnTo = encodeURIComponent(currentBalancesHref);

  /** This page's URL: the committed one, with the search staff see now (and `view`, if given). */
  function pageParams(nextView = view, nextSearch = search) {
    const params = new URLSearchParams(searchParams);
    if (nextView !== "catalog") params.set("view", nextView);
    else params.delete("view");
    if (nextView === "catalog" && nextSearch) params.set("q", nextSearch);
    else params.delete("q");
    // All branches keeps its own filter in the URL; no other view reads it.
    params.delete("filter");
    return params;
  }

  function replaceFilters(nextView: BalanceView, nextSearch = "") {
    // Dropped while staff are on their way to another page: it would replace that page's entry and pull
    // the router back. The edit stays on screen and is owed to the URL (see below).
    const leaving = router.latestLocation().pathname !== STOCK_BALANCES_PATH;
    setBox((current) => ({ ...current, search: nextView === "catalog" ? nextSearch : "", typed: true, owed: leaving ? nextView : null }));
    const params = pageParams(nextView, nextSearch);
    router.replace(params.size ? `${STOCK_BALANCES_PATH}?${params}` : STOCK_BALANCES_PATH, { scroll: false, onlyWhileOn: STOCK_BALANCES_PATH });
  }

  // Active sheets (ordered targets frozen into batchSession at launch, capped at STOCK_MAX_LINES)
  const [pendingRelocations, setPendingRelocations] = useState<Record<string, BinRelocation>>({});
  const [binTarget, setBinTarget] = useState<{ branchId: Id<"branches">; row: BalanceRow } | null>(null);
  const [batchSession, setBatchSession] = useState<BatchSession | null>(null);
  const [nextBatchPrompt, setNextBatchPrompt] = useState<BatchSession | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<BalanceRow | null>(null);
  const [receivePrefillItems, setReceivePrefillItems] = useState<BalanceRow[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expansionRedirectId, setExpansionRedirectId] = useState<Id<"productVariants"> | null>(null);
  const [expiredReviewBranch, setExpiredReviewBranch] = useState<Id<"branches"> | null>(null);

  // Consumed one-shot route prefill flags (stripped from URL with replace so Back doesn't reopen)
  const [pendingRouteAction, setPendingRouteAction] = useState<{
    kind: "receive" | "count";
    variantId: Id<"productVariants">;
    branchId: Id<"branches"> | null;
  } | null>(() =>
    receiveVariantParam
      ? { kind: "receive", variantId: receiveVariantParam, branchId: branch?.id ?? null }
      : countVariantParam
        ? { kind: "count", variantId: countVariantParam, branchId: branch?.id ?? null }
        : null,
  );
  const [consumedRouteFlagKey, setConsumedRouteFlagKey] = useState(() =>
    receiveVariantParam || countVariantParam ? `${receiveVariantParam ?? ""}|${countVariantParam ?? ""}` : "",
  );

  const { notice, show, clear } = useNotice();

  const access = useQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");

  // The branches this person reads, for All branches: the tab shows only with two or more.
  const compare = useQuery(api.commerce.stockCompare.branches, branch && access?.read ? {} : "skip");
  const canCompare = (compare?.branches.length ?? 0) >= 2;

  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stock.listBalances,
    branch && access?.read && view !== COMPARE_VIEW
      ? {
          branchId: branch.id,
          includeReorderPoint: true,
          ...(view === "recount"
            ? { recountOnly: true }
            : view === "low-stock"
              ? { lowOnly: true }
              : debouncedSearch
                ? { search: debouncedSearch }
                : {}),
        }
      : "skip",
    { initialNumItems: STOCK_PAGE_SIZE },
  );

  // Guarded render sync for newly arriving receiveVariantId / countVariantId route flags
  const routeFlagKey =
    receiveVariantParam || countVariantParam ? `${receiveVariantParam ?? ""}|${countVariantParam ?? ""}` : "";
  if (consumedRouteFlagKey !== routeFlagKey) {
    setConsumedRouteFlagKey(routeFlagKey);
    setExpansionRedirectId(null);
    if (receiveVariantParam) {
      setPendingRouteAction({ kind: "receive", variantId: receiveVariantParam, branchId: branch?.id ?? null });
    } else if (countVariantParam) {
      setPendingRouteAction({ kind: "count", variantId: countVariantParam, branchId: branch?.id ?? null });
    }
  }

  // Once the router has settled on this page, its URL catches up: with an edit owed from while staff were
  // leaving, and without a prefill flag consumed below (only after the selected branch resolves the item).
  // Built from the latest committed URL: with nothing owed, only the flags go and everything else stays as
  // it is. While staff are on their way elsewhere it waits: Back to this entry settles the router here again.
  const flagUsed = Boolean(routeFlagKey) && !pendingRouteAction;
  const settledHref = stripSearchParams(STOCK_BALANCES_PATH, box.owed ? pageParams(box.owed) : searchParams, flagUsed ? ["receiveVariantId", "countVariantId"] : []);
  useEffect(() => {
    if (settledEntry === null) return;
    if (flagUsed && expansionRedirectId) router.replace(stockLotHref(expansionRedirectId, currentBalancesHref), { onlyWhileOn: STOCK_BALANCES_PATH });
    else if (flagUsed || box.owed) router.replace(settledHref, { scroll: false, onlyWhileOn: STOCK_BALANCES_PATH });
  }, [box.owed, currentBalancesHref, expansionRedirectId, flagUsed, router, settledEntry, settledHref]);

  if (branch && pendingRouteAction) {
    if (pendingRouteAction.branchId === null) {
      setPendingRouteAction({ ...pendingRouteAction, branchId: branch.id });
    } else if (pendingRouteAction.branchId !== branch.id) {
      setPendingRouteAction(null);
    }
  }

  const prefillVariantIds = useMemo(
    () => (pendingRouteAction ? [pendingRouteAction.variantId] : []),
    [pendingRouteAction],
  );
  const { items: resolvedRouteItems, loading: routePrefillLoading } = useResolvedStockVariants(
    branch?.id ?? null,
    prefillVariantIds,
    {
      enabled: Boolean(branch && access?.read && pendingRouteAction?.branchId === branch.id),
      includeRecountFallback: pendingRouteAction?.kind === "count",
    },
  );

  if (pendingRouteAction && branch && pendingRouteAction.branchId === branch.id && access !== undefined) {
    if (!access.read) {
      setPendingRouteAction(null);
    } else if (pendingRouteAction.kind === "receive" && !access.receiver) {
      setPendingRouteAction(null);
      show("Receiver / Counter access is required for that stock action.", "danger");
    } else if (!routePrefillLoading) {
      const item = resolvedRouteItems[0];
      setPendingRouteAction(null);
      if (!item) {
        show("That item could not be prefilled — it may be archived or unavailable for this branch.", "danger");
      } else if (pendingRouteAction.kind === "count") {
        if (item.lotTracked) {
          if (!access.lead && !access.receiver) {
            show("Stock lead access is required to count lot-tracked items.", "danger");
          } else {
            setExpansionRedirectId(item.variantId);
          }
        } else if (!access.receiver) {
          show("Receiver / Counter access is required for that stock action.", "danger");
        } else {
          setBatchSession(createBatchSession("count", [item], "Linked item"));
        }
      } else {
        setReceivePrefillItems([item]);
      }
    }
  }

  const visibleKeys = useMemo(() => results.map((row) => row.variantId), [results]);
  const selection = useSelection(visibleKeys);
  const selectedRows = useMemo(
    () => results.filter((row) => selection.isSelected(row.variantId)),
    [results, selection],
  );
  const selectedTrackedRows = useMemo(
    () => selectedRows.filter((row) => row.lotTracked),
    [selectedRows],
  );
  const selectedUntrackedRows = useMemo(
    () => selectedRows.filter((row) => !row.lotTracked),
    [selectedRows],
  );
  const allSelectedNeverStocked = useMemo(
    () => selectedRows.length > 0 && selectedRows.every((row) => !row.hasBalance),
    [selectedRows],
  );
  const countableVisibleRows = useMemo(
    () => results.filter((row) => !row.lotTracked),
    [results],
  );
  const selectedIncoming = useQuery(
    api.commerce.purchasing.incoming,
    branch && access?.read && selectedRows.length > 0
      ? { branchId: branch.id, variantIds: selectedRows.map((row) => row.variantId) }
      : "skip",
  );
  const selectedOnOrderTotal = useMemo(
    () => (selectedIncoming ?? []).reduce((sum, row) => sum + row.quantity, 0),
    [selectedIncoming],
  );

  if (!branch) return null;
  if (access === undefined) return <SkeletonRows label="Loading stock balances" rows={5} />;

  if (!access.read && !access.canManageGrants) {
    return (
      <Callout tone="warning" title="Stock access required">
        You do not have a stock role for {branch.name}. Ask an owner to grant Requester, Approver, Buyer, Receiver/Counter, or Stock lead access.
      </Callout>
    );
  }

  function startPurchasingAction(action: "request" | "order" | "receive", rows: BalanceRow[]) {
    const ids = rows.map((row) => row.variantId).join(",");
    const variantQuery = ids ? `&variants=${encodeURIComponent(ids)}` : "";
    const returnQuery = `&returnTo=${encodedReturnTo}`;
    if (action === "request") {
      router.push(`/admin/stock/purchasing?tab=requests&new=1${variantQuery}${returnQuery}`);
    } else if (action === "order") {
      router.push(`/admin/stock/purchasing?tab=orders&new=1${variantQuery}${returnQuery}`);
    } else {
      router.push(`/admin/stock/purchasing?tab=orders&receive=1${variantQuery}${returnQuery}`);
    }
  }

  const activeScopeLabel =
    view === "recount"
      ? "Needs recount"
      : view === "low-stock"
        ? "Low stock"
        : debouncedSearch
          ? `Search “${debouncedSearch}”`
          : "Visible catalog";

  function openBatch(kind: BatchSession["kind"], rows: BalanceRow[], scopeLabel: string) {
    const session = createBatchSession(kind, rows, scopeLabel);
    if (!session) return;
    setNextBatchPrompt(null);
    setBatchSession(session);
  }

  function completeBatch(session: BatchSession, successMessage: string) {
    setBatchSession(null);
    selection.clear();
    show(successMessage, "success");
    if (session.remaining.length > 0) {
      setNextBatchPrompt(
        createBatchSession(
          session.kind,
          session.remaining,
          session.scopeLabel,
          session.batchNumber + 1,
          session.totalBatches,
        ),
      );
    } else {
      setNextBatchPrompt(null);
    }
  }

  return (
    <div className={cn("grid gap-3 sm:gap-4", selection.selectedKeys.length > 0 && "max-lg:pb-32")}>
      <NoticeBar notice={notice} onClose={clear} />
      {nextBatchPrompt ? (
        <Callout
          tone="info"
          role="status"
          title={`Batch ${nextBatchPrompt.batchNumber - 1} of ${nextBatchPrompt.totalBatches} posted`}
          action={
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setBatchSession(nextBatchPrompt);
                  setNextBatchPrompt(null);
                }}
              >
                Start batch {nextBatchPrompt.batchNumber} ({nextBatchPrompt.batch.length} of {nextBatchPrompt.batch.length + nextBatchPrompt.remaining.length} remaining)
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setNextBatchPrompt(null)}>
                Dismiss
              </Button>
            </div>
          }
        >
          {nextBatchPrompt.scopeLabel} had more than {STOCK_MAX_LINES} items, so it was split into {nextBatchPrompt.totalBatches} batches.
        </Callout>
      ) : null}
      {binTarget?.branchId === branch.id ? <StockBinPanel
        key={`${branch.id}:${binTarget.row.variantId}`} branchId={branch.id}
        variantId={binTarget.row.variantId} label={`${binTarget.row.productName} · ${binTarget.row.label}`}
        pendingRelocation={pendingRelocations[binTarget.row.variantId + ":" + branch.id]}
        onPendingRelocation={(change) => {
          const scope = binTarget.row.variantId + ":" + branch.id;
          setPendingRelocations(current => {
            if (change) return { ...current, [scope]: change };
            const next = { ...current };
            delete next[scope];
            return next;
          });
        }}
        onClose={() => setBinTarget(null)} /> : null}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div>
          <h2 className="font-serif text-xl font-semibold text-foreground">Balances</h2>
        </div>

        {/* These act on the working branch, so they stay out of the view that compares every branch. */}
        <div className={cn("flex flex-wrap items-center gap-2", view === COMPARE_VIEW && "hidden")}>
          {access.receiver ? (
            <Button
              type="button"
              onClick={() => startPurchasingAction("receive", [])}
            >
              <PackageCheck aria-hidden className="size-4" />
              Receive
            </Button>
          ) : null}
          {access.requester ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => startPurchasingAction("request", [])}
            >
              <ShoppingCart aria-hidden className="size-4" />
              Request stock
            </Button>
          ) : null}
          {access.canManageGrants ? (
            <Button type="button" variant="ghost" size="sm" className="size-11 sm:w-auto" title="Branch stock access" onClick={() => setSettingsOpen(true)}>
              <ShieldCheck aria-hidden className="size-4" />
              <span className="sr-only sm:not-sr-only">Branch stock access</span>
            </Button>
          ) : null}
        </div>
      </div>

      {!access.read && access.canManageGrants ? (
        <Callout
          tone="info"
          title="You have no stock role here yet"
          action={
            <Button type="button" size="sm" onClick={() => setSettingsOpen(true)}>
              Configure grants
            </Button>
          }
        >
          Give yourself or your staff a stock role to start.
        </Callout>
      ) : (
        <>
          {access.read && view !== COMPARE_VIEW ? (
            <LotsBoundary resetKey={branch.id}>
              <ExpiredLotsSection branchId={branch.id} onReview={() => setExpiredReviewBranch(branch.id)} />
            </LotsBoundary>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedTabs
              label="Balance views"
              value={view}
              onValueChange={(next) => {
                replaceFilters(next);
                selection.clear();
              }}
              tabs={[
                { value: "catalog", label: "Catalog" },
                { value: "low-stock", label: "Low stock" },
                {
                  value: "recount",
                  label: (
                    <>
                      <span>Needs recount</span>
                      {(access.recountCount ?? 0) > 0 ? (
                        <span
                          className={cn(
                            "inline-flex min-w-5 items-center justify-center rounded-full border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none",
                            TONES.warning.bg,
                            TONES.warning.text,
                            TONES.warning.border,
                          )}
                        >
                          {(access.recountCount ?? 0) > 100 ? "100+" : access.recountCount}
                        </span>
                      ) : null}
                    </>
                  ),
                },
                ...(canCompare ? [{ value: COMPARE_VIEW as BalanceView, label: <CompareTabLabel /> }] : []),
              ]}
            />
            {view === COMPARE_VIEW ? null : view === "catalog" ? (
              <SearchBox
                value={search}
                onChange={(value) => replaceFilters("catalog", value)}
                label="Search catalog by name or SKU"
                placeholder="Search item name or SKU…"
              />
            ) : view === "recount" && (results.length > 0 || status === "LoadingFirstPage") ? (
              <p className="text-xs text-muted-foreground">
                Post a verified count to clear each flag.
              </p>
            ) : null}
            <div className={cn("flex items-center gap-2 lg:hidden", view === COMPARE_VIEW && "hidden")}>
              {access.receiver && countableVisibleRows.length > 0 ? (
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  className="min-h-11"
                  onClick={() => openBatch("countMode", countableVisibleRows, activeScopeLabel)}
                >
                  <Smartphone aria-hidden className="size-4" />
                  Count mode
                </Button>
              ) : null}
              <Button
                type="button"
                aria-pressed={mobileSelectMode}
                variant={mobileSelectMode ? "secondary" : "outline"}
                size="sm"
                className="min-h-11"
                onClick={() => {
                  setMobileSelectMode((current) => {
                    if (current) selection.clear();
                    return !current;
                  });
                }}
              >
                {mobileSelectMode ? "Done selecting" : "Select"}
              </Button>
            </div>
          </div>

          {selection.selectedKeys.length > 0 ? (
            <StickyActionBar
              position="fixed"
              role="toolbar"
              aria-label={selectedRows.length === 1 ? "Actions for selected item" : "Actions for selected items"}
              data-admin-bottom-bar="lg"
              className="gap-1 px-3 py-1.5 max-sm:flex-nowrap sm:inset-x-auto sm:right-4 sm:bottom-[calc(var(--admin-tab-bar,0px)+0.5rem)] lg:sticky lg:inset-auto lg:top-0 lg:gap-2 lg:px-4"
            >
              <span className="mr-auto text-sm font-medium">{selectedRows.length} selected</span>
              {selectedOnOrderTotal > 0 ? <span className="text-xs text-muted-foreground max-lg:sr-only">({selectedOnOrderTotal} already on order)</span> : null}
              {access.receiver && allSelectedNeverStocked ? (
                <Button size="sm" className="max-sm:min-h-11" onClick={() => openBatch("opening", selectedRows, "Selected items")}>
                  <span className="hidden sm:inline">Record opening stock ({selectedRows.length})</span>
                  <span className="sm:hidden">Opening stock</span>
                </Button>
              ) : access.receiver && selectedUntrackedRows.length > 0 ? (
                <Button size="sm" className="max-sm:min-h-11" onClick={() => openBatch("count", selectedRows, "Selected items")}>
                  {selectedTrackedRows.length > 0 ? "Count untracked" : "Count selected"}
                </Button>
              ) : access.receiver && selectedTrackedRows.length > 0 ? (
                <ButtonLink size="sm" className="max-sm:min-h-11" href={stockLotHref(selectedTrackedRows[0].variantId, currentBalancesHref)}>
                  {selectedTrackedRows.length === 1 ? "Open lots" : "Open first item’s lots"}
                </ButtonLink>
              ) : null}
              {access.receiver ? <Button variant="outline" size="sm" className="hidden sm:inline-flex" onClick={() => startPurchasingAction("receive", selectedRows)}>Receive {selectedRows.length}</Button> : null}
              {access.requester ? <Button variant="outline" size="sm" className={access.receiver ? "hidden sm:inline-flex" : "max-sm:min-h-11"} onClick={() => startPurchasingAction("request", selectedRows)}>Request {selectedRows.length}</Button> : null}
              {access.directOrder ? <Button variant="outline" size="sm" className={access.receiver || access.requester ? "hidden sm:inline-flex" : "max-sm:min-h-11"} onClick={() => startPurchasingAction("order", selectedRows)}>Create order</Button> : null}
              <MoreMenu label="More stock actions" className="shrink-0 sm:hidden" items={[
                { label: `Receive ${selectedRows.length}`, hidden: !access.receiver, onSelect: () => startPurchasingAction("receive", selectedRows) },
                { label: `Request ${selectedRows.length}`, hidden: !access.requester || !access.receiver, onSelect: () => startPurchasingAction("request", selectedRows) },
                { label: "Create order", hidden: !access.directOrder || (!access.receiver && !access.requester), onSelect: () => startPurchasingAction("order", selectedRows) },
              ]} />
              <Button size="icon" variant="ghost" aria-label="Clear selection" title="Clear selection" className="size-11 shrink-0" onClick={() => {
                selection.clear();
                setMobileSelectMode(false);
              }}>
                <X aria-hidden className="size-4" />
              </Button>
            </StickyActionBar>
          ) : null}

          {view === COMPARE_VIEW ? (
            <StockCompareSection compare={compare} onBackToCatalog={() => replaceFilters("catalog")} />
          ) : (
          <Card className="@container/balances overflow-hidden">
            {(access.receiver || access.lead) && selectedTrackedRows.length > 0 && !allSelectedNeverStocked ? (
              <div className="border-b border-border bg-muted/20 px-4 py-3">
                <Callout tone="info" role="status" title="Lot-tracked items use per-lot counting">
                  <p className="text-xs">
                    {access.receiver && selectedUntrackedRows.length > 0
                      ? `Bulk Count applies only to the ${selectedUntrackedRows.length} untracked ${selectedUntrackedRows.length === 1 ? "item" : "items"}. Open lot view to count each lot-tracked item:`
                      : "Lot-tracked items must be counted per lot in Transfers & Lots:"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selectedTrackedRows.map((row) => (
                      <ButtonLink
                        key={row.variantId}
                        href={stockLotHref(row.variantId, currentBalancesHref)}
                        size="sm"
                        variant="outline"
                      >
                        Open lots: {row.productName} · {row.label}
                      </ButtonLink>
                    ))}
                  </div>
                </Callout>
              </div>
            ) : null}

            {status === "LoadingFirstPage" ? (
              <SkeletonRows label="Loading stock balances" rows={6} />
            ) : results.length === 0 ? (
              view === "recount" ? (
                <div className="grid justify-items-center gap-2 px-4 py-8 text-center">
                  <span className={cn("grid size-10 place-items-center rounded-full border", TONES.success.bg, TONES.success.border, TONES.success.text)}>
                    <CheckCircle2 aria-hidden className="size-5" />
                  </span>
                  <p className="text-sm font-medium text-foreground">
                    0 items need a recount at {branch.name}
                  </p>
                  {access.lastVerifiedCountAt ? (
                    <p className="text-xs text-muted-foreground">
                      Last verified count: {staffDateTime(access.lastVerifiedCountAt)}
                    </p>
                  ) : null}
                  <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => replaceFilters("catalog")}>
                    View full catalog
                  </Button>
                </div>
              ) : view === LOW_STOCK_VIEW ? (
                <EmptyState compact>
                  {status === "Exhausted" ? `No items are at or below their reorder point at ${branch.name}.` : "No items at or below their reorder point on the loaded pages."}
                </EmptyState>
              ) : (
                <EmptyState compact
                  action={
                    search ? (
                      <Button type="button" variant="outline" size="sm" onClick={() => replaceFilters("catalog")}>
                        Clear search
                      </Button>
                    ) : (
                      <ButtonLink href="/admin/stock/products" variant="outline" size="sm">
                        Set up products
                      </ButtonLink>
                    )
                  }
                >
                  {debouncedSearch
                    ? `No active items match “${debouncedSearch}”.`
                    : "No active products in the catalog yet."}
                </EmptyState>
              )
            ) : (
              <table className="block w-full text-left text-sm @2xl/balances:table">
                <thead className="admin-eyebrow hidden border-b border-border bg-muted/40 @2xl/balances:table-header-group">
                  <tr>
                    <th scope="col" className="w-10 px-2 py-2">
                      <SelectCheckbox
                        checked={selection.allSelected}
                        indeterminate={selection.someSelected}
                        onChange={selection.toggleAll}
                        label="Select all visible items"
                        className="@2xl/balances:size-8 pointer-coarse:size-11"
                      />
                    </th>
                    <th scope="col" className="px-3 py-2">Item & SKU</th>
                    <th scope="col" className="px-3 py-2 text-right">On hand</th>
                    <th scope="col" className="px-3 py-2 text-right">On order</th>
                    <th scope="col" className="hidden px-3 py-2 @3xl/balances:table-cell">Status</th>
                    <th scope="col" className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="block @2xl/balances:table-row-group">
                  {results.map((row) => (
                    <StockBalanceRow
                      key={row.variantId}
                      row={row}
                      checked={selection.isSelected(row.variantId)}
                      mobileSelectMode={mobileSelectMode}
                      returnTo={currentBalancesHref}
                      access={access}
                      onToggleSelect={() => selection.toggle(row.variantId)}
                      onOpenOpening={() => openBatch("opening", [row], "Single item")}
                      onOpenCount={() => openBatch("count", [row], "Single item")}
                      onOpenAdjust={() => setAdjustTarget(row)}
                      onOpenBin={() => setBinTarget({ branchId: branch.id, row })}
                      onPurchasingAction={(action) => startPurchasingAction(action, [row])}
                      onNavigate={(href) => router.push(href)}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          )}

          {status === "CanLoadMore" && view !== COMPARE_VIEW ? (
            <div className="flex justify-center">
              <Button type="button" variant="outline" onClick={() => loadMore(STOCK_PAGE_SIZE)}>
                Load more items
              </Button>
            </div>
          ) : null}
        </>
      )}

      {receivePrefillItems ? (
        <ReceiveDeliverySheet
          branchId={branch.id}
          branchName={branch.name}
          allowDirectReceipt={access.directReceipt}
          canAddSupplier={access.buyer}
          initialMode="direct"
          prefillVariantIds={receivePrefillItems.map((item) => item.variantId)}
          initialLines={receivePrefillItems.map((item) => ({
            variantId: item.variantId,
            productName: item.productName,
            variantLabel: item.label,
            sku: item.sku,
            onHand: item.onHand,
            onOrder: item.onOrder, pack: item.purchasePack, stockUnit: item.stockUnit,
            lotTracked: item.lotTracked,
            quantityText: "",
            unitCostText: "",
          }))}
          onClose={() => setReceivePrefillItems(null)}
          onPosted={(receiptId) => {
            // Posted: the sheet closes first, so only other unsaved work asks, and a post that
            // finishes after staff left this page doesn't move them.
            flushSync(() => setReceivePrefillItems(null));
            router.push(`/admin/stock/purchasing/receipts/${receiptId}?returnTo=${encodedReturnTo}`, { onlyWhileOn: STOCK_BALANCES_PATH });
          }}
        />
      ) : null}

      {batchSession?.kind === "count" ? (
        <StockCountSheet
          key={`count-${batchSession.batchNumber}-${batchSession.batch.map((r) => r.variantId).join(",")}`}
          branchId={branch.id}
          branchName={branch.name}
          items={batchSession.batch}
          liveItems={results}
          staffKey={access.actorEmail}
          scopeLabel={
            batchSession.totalBatches > 1
              ? `${batchSession.scopeLabel} · Batch ${batchSession.batchNumber}/${batchSession.totalBatches}`
              : undefined
          }
          onClose={() => setBatchSession(null)}
          onSuccess={() => completeBatch(batchSession, "Stock count posted and recorded in Activity.")}
        />
      ) : null}

      {batchSession?.kind === "countMode" ? (
        <StockCountMode
          key={`countMode-${batchSession.batchNumber}-${batchSession.batch.map((r) => r.variantId).join(",")}`}
          branchId={branch.id}
          branchName={branch.name}
          items={batchSession.batch}
          liveItems={results}
          staffKey={access.actorEmail}
          scopeLabel={batchSession.scopeLabel}
          batchInfo={{
            batchNumber: batchSession.batchNumber,
            totalBatches: batchSession.totalBatches,
            remainingCount: batchSession.remaining.length,
          }}
          onClose={() => setBatchSession(null)}
          onSuccess={(count) =>
            completeBatch(batchSession, `Stock count posted for ${count} ${count === 1 ? "item" : "items"}.`)
          }
        />
      ) : null}

      {adjustTarget ? (
        <StockAdjustSheet
          branchId={branch.id}
          branchName={branch.name}
          item={adjustTarget}
          liveItem={results.find((row) => row.variantId === adjustTarget.variantId)}
          onClose={() => setAdjustTarget(null)}
          onSuccess={() => {
            setAdjustTarget(null);
            show("Stock adjustment posted.", "success");
          }}
        />
      ) : null}

      {batchSession?.kind === "opening" ? (
        <OpeningStockSheet
          key={`opening-${batchSession.batchNumber}-${batchSession.batch.map((r) => r.variantId).join(",")}`}
          branchId={branch.id}
          branchName={branch.name}
          items={batchSession.batch}
          liveItems={results}
          scopeLabel={
            batchSession.totalBatches > 1
              ? `${batchSession.scopeLabel} · Batch ${batchSession.batchNumber}/${batchSession.totalBatches}`
              : undefined
          }
          onRedirectToCount={(row) => openBatch("count", [row], "Redirected from opening")}
          onClose={() => setBatchSession(null)}
          onSuccess={() => completeBatch(batchSession, "Opening stock recorded.")}
        />
      ) : null}

      {expiredReviewBranch === branch.id ? (
        <ExpiredLotsReviewSheet branchId={branch.id} branchName={branch.name} onClose={() => setExpiredReviewBranch(null)} />
      ) : null}

      {settingsOpen && access.canManageGrants ? (
        <BranchStockAccessSheet
          branchId={branch.id}
          branchName={branch.name}
          onClose={() => setSettingsOpen(false)}
          onSaved={(msg) => show(msg, "success")}
        />
      ) : null}
    </div>
  );
}
