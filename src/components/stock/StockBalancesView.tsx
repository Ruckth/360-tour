import { useConvex, useQueries, useQuery, type RequestForQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import {
  ArrowRight,
  CheckCircle2,
  PackageCheck,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  X,
} from "lucide-react";
import { flushSync } from "react-dom";
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import {
  EmptyState,
  SearchBox,
  SelectCheckbox,
  SkeletonRows,
  useDebounced,
  useSelection,
} from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { TONES } from "@/components/admin/status-tones";
import { Button, ButtonLink } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MoreMenu } from "@/components/ui/more-menu";
import { Spinner } from "@/components/ui/spinner";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast, useToast } from "@/components/ui/toast";
import { formatNumber } from "@/shared/format";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { closeAddressPanel } from "@/platform/address-panel";
import { usePageSearchParams, useRouter, useSettledEntry } from "@/platform/navigation";
import { COMPARE_VIEW, LOW_STOCK_VIEW, STOCK_BALANCES_PATH } from "convex/shared/commerce/stockLinks";
import { withSearch } from "@/platform/href";
import { countsToReviewHref, readStockJobParams } from "./job-links";
import { newRequestLine } from "./purchase-request-lines";
import { stockLotHref, STOCK_MAX_LINES, STOCK_PAGE_SIZE, stripSearchParams } from "./stock-format";
import { StockBalanceRow, type BalanceRow } from "./StockBalanceRow";
import { CompareTabLabel, StockCompareSection } from "./StockCompareView";
import { StockBinPanel, type BinRelocation } from "./StockBinPanel";
import { useResolvedStockVariants } from "./StockFormGuard";
import { LotsBoundary, ExpiredLotsSection } from "./ExpiredLotsCard";
import { StockLastMovements } from "./StockLastMovements";
import { useItemsInOpenCount, type CountPosted } from "./StockOpenCount";
import { isItemCode } from "./scan/item-code";
import { PHONE_LIST } from "./phone-list";
import { NoBarcodeMatch } from "./scan/NoBarcodeMatch";
import { ScanButton } from "./scan/ScanButton";
import { useLatest } from "./scan/use-latest";
import { useScanTarget, type ScanDoubt } from "./scan/use-scan-target";
import { useFilledList } from "./use-filled-list";
import { useChangeUndo, useStockUndo } from "./use-stock-undo";
import { useMayReadStock } from "./use-may-read-stock";
import { BranchStockAccessSheet, ExpiredLotsReviewSheet, LowStockOrderSheet, MovementInspectSheet, nearby, OpeningStockSheet, OrderEditorSheet, ReceiveDeliverySheet, ReorderPointDialog, RequestEditorSheet, StockLevelsList, StockAdjustSheet, StockCountMode, StockCountSheet, useWarmOnTouch, whenOpened } from "./lazy-sheets";
import { useKeepAfterClose, useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";

type BatchSession = {
  kind: "countMode" | "count" | "opening";
  batch: BalanceRow[];
  remaining: BalanceRow[];
  batchNumber: number;
  totalBatches: number;
  scopeLabel: string;
  /** Opened by a link: the list behind it has never shown its On hand, and waits until the count is done. */
  fromLink?: boolean;
};

/** What a link asked this page to open. It waits for the branch it was opened on, then is used once. */
type RouteAction = { branchId: Id<"branches"> | null } & (
  | { kind: "receive" | "count" | "writeOff" | "scan"; variantId: Id<"productVariants"> }
  | { kind: "countList" | "expired" }
);
const ONE_SHOT_PARAMS = ["receiveVariantId", "countVariantId", "writeOffVariantId", "job"] as const;

function readRouteAction(params: URLSearchParams, branchId: Id<"branches"> | null): RouteAction | null {
  const { job, writeOffVariantId } = readStockJobParams(params);
  const receive = params.get("receiveVariantId") as Id<"productVariants"> | null;
  const count = params.get("countVariantId") as Id<"productVariants"> | null;
  if (receive) return { kind: "receive", variantId: receive, branchId };
  if (count) return { kind: "count", variantId: count, branchId };
  if (writeOffVariantId) return { kind: "writeOff", variantId: writeOffVariantId, branchId };
  if (job === "expired") return { kind: "expired", branchId };
  return job === "count" && params.get("view") === "recount" ? { kind: "countList", branchId } : null;
}

type BalanceView = "catalog" | "low-stock" | "recount" | typeof COMPARE_VIEW;

/** Opening stock is cut into batches here. A count takes every row and cuts its own, after leaving out what it can't post. */
function createBatchSession(kind: BatchSession["kind"], rows: BalanceRow[], scopeLabel: string, batchNumber = 1): BatchSession | null {
  const countable = rows.filter((row) => !row.lotTracked);
  // The count sheet keeps lot-tracked rows to say where they are counted.
  const source = kind === "countMode" ? countable : rows;
  if (source.length === 0) return null;
  const lines = kind === "opening" ? rows.length : countable.length;
  return {
    kind,
    batch: kind === "opening" ? source.slice(0, STOCK_MAX_LINES) : source,
    remaining: kind === "opening" ? source.slice(STOCK_MAX_LINES) : [],
    batchNumber,
    totalBatches: batchNumber - 1 + Math.max(1, Math.ceil(lines / STOCK_MAX_LINES)),
    scopeLabel,
  };
}

export function StockBalancesView() {
  const t = useTranslations("Commerce.stock.balances.view");
  const { current: branch, branches } = useAdminBranch();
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

  const debouncedSearch = useDebounced(search.trim(), 200);
  /** Low stock › Set reorder points: a box beside every item, in place of the lists. */
  const [settingLevels, setSettingLevels] = useState(false);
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
  const [adjustTarget, setAdjustTarget] = useState<{ row: BalanceRow; direction: "remove" | "add" } | null>(null);
  const [reorderTarget, setReorderTarget] = useState<BalanceRow | null>(null);
  const [movementsTarget, setMovementsTarget] = useState<BalanceRow | null>(null);
  // Undoing it would take stock below zero: staff correct it by hand.
  const [correctingId, setCorrectingId] = useState<Id<"stockMovements"> | null>(null);
  const [requestRows, setRequestRows] = useState<BalanceRow[] | null>(null);
  const [orderRows, setOrderRows] = useState<BalanceRow[] | null>(null);
  // A saved request isn't on order yet, so this visit remembers what it asked for, by branch and item.
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set());
  const [receivePrefillItems, setReceivePrefillItems] = useState<BalanceRow[] | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [expansionRedirectId, setExpansionRedirectId] = useState<Id<"productVariants"> | null>(null);
  const [expiredReviewBranch, setExpiredReviewBranch] = useState<Id<"branches"> | null>(null);

  // Consumed one-shot route prefill flags (stripped from URL with replace so Back doesn't reopen)
  const routeFlagKey = ONE_SHOT_PARAMS.map((name) => searchParams.get(name) ?? "").join("|").replace(/^\|+$/, "");
  const [pendingRouteAction, setPendingRouteAction] = useState<RouteAction | null>(() => readRouteAction(searchParams, branch?.id ?? null));
  const [consumedRouteFlagKey, setConsumedRouteFlagKey] = useState(routeFlagKey);

  const toast = useToast();

  const access = useKeptQuery(api.commerce.stock.access, branch ? { branchId: branch.id } : "skip");

  // Asked alongside `access` for someone whose account names this branch, so the rows don't wait for two answers.
  const mayRead = useMayReadStock(branch?.id, access);
  const counting = useKeptQuery(api.commerce.stock.recountSummary, branch && mayRead ? { branchId: branch.id } : "skip");
  const recountCount = counting?.recountCount ?? 0;

  // A count box must take focus inside the tap for a phone to raise its keyboard, so these don't wait for a touch.
  useWarmOnTouch(access?.receiver === true, StockCountSheet, StockCountMode);
  const tScan = useTranslations("Commerce.stock.scan");
  const convex = useConvex();
  const lookups = useLatest();
  /** The last scan here. `matches`: how many items the code is, null while looking. */
  const [lastScan, setLastScan] = useState<{ branchId: Id<"branches">; code: string; matches: number | "failed" | null; doubt?: ScanDoubt; searched?: boolean } | null>(null);

  /**
   * A scan filters the list to its item and, when it is just one that can be counted here, opens that count. One typed
   * into the search box with no end key (`searched`) only searches: the rows stay where they are.
   */
  function scanned(code: string, doubt?: ScanDoubt, searched = false) {
    if (!branch || !access?.read) return;
    const branchId = branch.id;
    // What is typed next must not go into the box the scan left.
    if (!searched) {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      // No button to near: the scan itself is what comes before the count it opens.
      if (access.receiver) void StockCountSheet.preload();
    }
    setPendingRouteAction(null);
    setLastScan({ branchId, code, matches: null, searched });
    replaceFilters("catalog", code);
    void lookups.run(() => convex.query(api.commerce.stockScan.find, { branchId, code })).then((answer) => {
      if (!answer) return;
      if ("error" in answer) return setLastScan({ branchId, code, matches: "failed", searched });
      const [first] = answer.value;
      if (answer.value.length === 1 && !searched) setPendingRouteAction({ kind: "scan", variantId: first.variantId, branchId });
      setLastScan({ branchId, code, matches: answer.value.length, doubt, searched });
    });
  }
  const scan = useScanTarget({
    onScan: (code, { doubt, searched }) => scanned(code, doubt, searched),
    known: async (code) => (branch ? isItemCode(convex, branch.id, code) : false),
    onIgnored: (doubt) => toast.fail(doubt ? tScan("doubt", { box: doubt.box, number: doubt.now }) : tScan("closeFirst")),
  });
  const scanNote = lastScan && lastScan.branchId === branch?.id && view === "catalog" && lastScan.code === search ? lastScan : null;

  const undoStock = useStockUndo({ lead: access?.lead ?? false, onNeedsCorrection: setCorrectingId });
  const undoChange = useChangeUndo();

  // The branches this person reads, for All branches: the tab shows only with two or more.
  const compare = useKeptQuery(api.commerce.stockCompare.branches, branch && mayRead ? {} : "skip");
  const canCompare = (compare?.branches.length ?? 0) >= 2;

  // A draft or an open request is already getting these, though neither counts as On order.
  const waiting = useKeptQuery(api.commerce.purchasingShortcuts.waitingItems,
    branch && access?.directOrder && view === LOW_STOCK_VIEW ? { branchId: branch.id } : "skip");

  // Asked with the rows, which wait for both answers: the expired card and the All branches tab sit above them, and
  // arriving later would push a row down from under a tap. A failed read is settled too; the card says so itself.
  const lotsBranch = branch && mayRead && view !== COMPARE_VIEW ? branch.id : null;
  const lotsRequest = useMemo((): RequestForQueries => (lotsBranch
    ? { expired: { query: api.commerce.stockLots.expiredLotsReview, args: { branchId: lotsBranch } } } : {}), [lotsBranch]);
  const expiredLots = useQueries(lotsRequest);
  useKeepAfterClose(api.commerce.stockLots.expiredLotsReview, [lotsBranch ? { branchId: lotsBranch } : "skip"]);
  const aboveRowsLoading = lotsBranch !== null && (expiredLots.expired === undefined || compare === undefined);

  const { results, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.stock.listBalances,
    branch && mayRead && view !== COMPARE_VIEW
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
  // Low stock is filtered after paging, so a page can come back short; a recount link wants a whole sheet of items.
  const fillingCount = view === "recount" && pendingRouteAction?.kind === "countList" && access?.receiver === true;
  // The sheet's 50 are items it can post: lot-tracked ones and ones in an open count don't fill it.
  const linkRows = useMemo(() => (fillingCount ? results.filter((row) => !row.lotTracked) : []), [fillingCount, results]);
  const linkHeld = useItemsInOpenCount(branch?.id ?? null, linkRows);
  const filled = useFilledList({
    active: view === LOW_STOCK_VIEW || fillingCount, listKey: `${branch?.id ?? ""}|${view}|${debouncedSearch}`,
    target: fillingCount ? STOCK_MAX_LINES : STOCK_PAGE_SIZE,
    count: fillingCount ? linkRows.filter((row) => !linkHeld.held.has(row.variantId)).length : results.length, status, loadMore,
  });

  // Guarded render sync for a link that arrives while this page is already open
  if (consumedRouteFlagKey !== routeFlagKey) {
    setConsumedRouteFlagKey(routeFlagKey);
    if (routeFlagKey) {
      setExpansionRedirectId(null);
      setPendingRouteAction(readRouteAction(searchParams, branch?.id ?? null));
    }
  }

  // Once the router has settled on this page, its URL catches up: with an edit owed from while staff were
  // leaving, and without a prefill flag consumed below (only after the selected branch resolves the item).
  // Built from the latest committed URL: with nothing owed, only the flags go and everything else stays as
  // it is. While staff are on their way elsewhere it waits: Back to this entry settles the router here again.
  const flagUsed = Boolean(routeFlagKey) && !pendingRouteAction;
  const settledHref = stripSearchParams(STOCK_BALANCES_PATH, box.owed ? pageParams(box.owed) : searchParams, flagUsed ? ONE_SHOT_PARAMS : []);
  useEffect(() => {
    if (settledEntry === null) return;
    if (flagUsed && expansionRedirectId) router.replace(stockLotHref(expansionRedirectId, currentBalancesHref), { onlyWhileOn: STOCK_BALANCES_PATH });
    else if (flagUsed || box.owed) closeAddressPanel(router, settledHref, { onlyWhileOn: STOCK_BALANCES_PATH });
  }, [box.owed, currentBalancesHref, expansionRedirectId, flagUsed, router, settledEntry, settledHref]);

  if (branch && pendingRouteAction) {
    if (pendingRouteAction.branchId === null) {
      setPendingRouteAction({ ...pendingRouteAction, branchId: branch.id });
    } else if (pendingRouteAction.branchId !== branch.id) {
      setPendingRouteAction(null);
    }
  }

  const prefillVariantId = pendingRouteAction && "variantId" in pendingRouteAction ? pendingRouteAction.variantId : null;
  const prefillVariantIds = useMemo(() => (prefillVariantId ? [prefillVariantId] : []), [prefillVariantId]);
  const { items: resolvedRouteItems, loading: routePrefillLoading } = useResolvedStockVariants(
    branch?.id ?? null,
    prefillVariantIds,
    {
      enabled: Boolean(branch && access?.read && pendingRouteAction?.branchId === branch.id),
      includeRecountFallback: pendingRouteAction?.kind === "count",
    },
  );

  if (pendingRouteAction && branch && pendingRouteAction.branchId === branch.id && access !== undefined) {
    const refuse = (message?: string) => {
      setPendingRouteAction(null);
      if (message) toast.fail(message);
    };
    const { kind } = pendingRouteAction;
    if (!access.read) refuse();
    else if (kind === "receive" && !access.receiver) refuse(t("receiverOnly"));
    else if (kind === "writeOff" && !access.lead) refuse(t("leadOnly"));
    else if (kind === "expired") {
      if (access.lead) setExpiredReviewBranch(branch.id);
      refuse(access.lead ? undefined : t("expiredLead"));
    } else if (kind === "countList") {
      // People who can't post a quick count read who can, above the list.
      if (view !== "recount" || !access.receiver) refuse();
      else if (status !== "LoadingFirstPage" && !filled.looking && !linkHeld.loading) {
        setPendingRouteAction(null);
        const session = createBatchSession("count", results, "Needs recount");
        if (session) setBatchSession({ ...session, fromLink: true });
      }
    } else if (!routePrefillLoading) {
      const item = resolvedRouteItems[0];
      const name = item ? `${item.productName} · ${item.label}` : "";
      if (kind === "scan") {
        // Lots are counted on their own screen, and only receivers count here: the list shows the item either way.
        setPendingRouteAction(null);
        const session = item && access.receiver && !item.lotTracked
          ? createBatchSession(item.hasBalance ? "count" : "opening", [item], "Single item")
          : null;
        if (session) setBatchSession({ ...session, fromLink: true });
      } else if (!item) refuse("That item could not be prefilled — it may be archived or unavailable for this branch.");
      else if (item.lotTracked && kind !== "receive") {
        // Lots are counted and written off lot by lot, by leads.
        if (access.lead) setExpansionRedirectId(item.variantId);
        refuse(access.lead ? undefined : t("lotLead", { item: name }));
      } else if (kind === "writeOff") {
        if (item.onHand > 0) setAdjustTarget({ row: item, direction: "remove" });
        refuse(item.onHand > 0 ? undefined : t("nothingToWriteOff", { item: name }));
      } else if (kind === "count") {
        if (access.receiver) setBatchSession(createBatchSession("count", [item], "Linked item"));
        refuse(access.receiver ? undefined : t("receiverOnly"));
      } else {
        setPendingRouteAction(null);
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
  // What an open round holds isn't counted here, so it isn't in the number on "Count all". Asked before the tap, it is
  // also known as the count opens.
  const visibleHeld = useItemsInOpenCount(branch?.id ?? null, view === "recount" && access?.receiver ? countableVisibleRows : []);
  // A longer list is looked up afresh: until that answers, the button's number keeps this branch's last held items out,
  // so it doesn't jump. Only the number: what a sheet may show waits for its own lookup.
  const [lastHeld, setLastHeld] = useState({ branchId: branch?.id, held: visibleHeld.held });
  if (!visibleHeld.loading && (lastHeld.held !== visibleHeld.held || lastHeld.branchId !== branch?.id)) {
    setLastHeld({ branchId: branch?.id, held: visibleHeld.held });
  }
  const notCounted = visibleHeld.loading && lastHeld.branchId === branch?.id ? lastHeld.held : visibleHeld.held;
  const countAllSize = countableVisibleRows.filter((row) => !notCounted.has(row.variantId)).length;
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
  // The page takes its scans from the start, and does nothing with one until the roles are known.
  if (access === undefined) return <>{scan.marker}<SkeletonRows label="Loading stock balances" rows={5} /></>;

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

  const nameOf = (row: { productName: string; label: string }) => `${row.productName} · ${row.label}`;
  const requests = access.requester;
  // Units already on open orders count: an item they cover isn't requested twice.
  const shortRows = view === LOW_STOCK_VIEW ? results.filter((row) => row.onHand + row.onOrder <= (row.reorderPoint ?? 0)) : [];
  const unasked = shortRows.filter((row) => !asked.has(`${branch.id}:${row.variantId}`));
  const askedCount = shortRows.length - unasked.length;
  const requestAll = unasked.slice(0, STOCK_MAX_LINES);
  const moreLow = status !== "Exhausted" || unasked.length > requestAll.length;
  const nothingLeft = askedCount > 0 && requestAll.length === 0;
  const covered = view === LOW_STOCK_VIEW ? results.length - shortRows.length : 0;
  const waitingFor = new Map((waiting ?? []).map((row) => [row.variantId, row]));
  const held = shortRows.filter((row) => waitingFor.has(row.variantId));
  // Nothing is offered until it is known what is already on its way.
  const orderable = waiting === undefined ? [] : shortRows.filter((row) => !waitingFor.has(row.variantId));
  const orderAll = orderable.slice(0, STOCK_MAX_LINES);
  const moreToOrder = status !== "Exhausted" || orderable.length > orderAll.length;
  const requestedHref = (requestId: string | undefined) =>
    requestId === undefined ? undefined : `/admin/stock/purchasing/requests/${requestId}?returnTo=${encodedReturnTo}` as const;

  function countedMessage({ lines }: CountPosted, rows: readonly BalanceRow[]) {
    const [line] = lines;
    const row = rows.find((candidate) => candidate.variantId === line?.variantId);
    if (lines.length !== 1 || !row) return t("counted", { count: lines.length });
    return line.before === line.after ? t("confirmed", { item: nameOf(row), quantity: formatNumber(line.after) })
      : t("set", { item: nameOf(row), before: formatNumber(line.before), after: formatNumber(line.after) });
  }

  function completeBatch(session: BatchSession, successMessage: string, rest: BalanceRow[]) {
    setBatchSession(null);
    selection.clear();
    toast.show(successMessage);
    setNextBatchPrompt(createBatchSession(session.kind, rest, session.scopeLabel, session.batchNumber + 1));
  }

  if (settingLevels && access.lead) {
    return <StockLevelsList key={branch.id} branchId={branch.id} onClose={() => {
      setSettingLevels(false);
      requestAnimationFrame(() => document.getElementById("set-levels")?.focus());
    }} />;
  }

  return (
    <div className={cn("grid gap-3 sm:gap-4", selection.selectedKeys.length > 0 && "max-lg:pb-32")}>
      {scan.marker}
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
                Start batch {nextBatchPrompt.batchNumber} ({Math.min(nextBatchPrompt.batch.length, STOCK_MAX_LINES)} of {nextBatchPrompt.batch.length + nextBatchPrompt.remaining.length} remaining)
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
              // One filled button a view: Low stock's is ordering, Needs recount's is counting.
              variant={view === "catalog" ? "default" : "ghost"}
              {...nearby(ReceiveDeliverySheet)} onClick={() => startPurchasingAction("receive", [])}
            >
              <PackageCheck aria-hidden className="size-4" />
              Receive
            </Button>
          ) : null}
          {access.requester ? (
            <Button
              type="button"
              variant="ghost"
              className="h-auto min-h-10 max-w-full whitespace-normal max-sm:min-h-11"
              {...nearby(RequestEditorSheet)} onClick={() => startPurchasingAction("request", [])}
            >
              <ShoppingCart aria-hidden className="size-4" />
              Request stock
            </Button>
          ) : null}
          {access.canManageGrants ? (
            <Button type="button" variant="ghost" size="sm" className="size-11 sm:w-auto" title="Branch stock access" {...nearby(BranchStockAccessSheet)} onClick={() => setSettingsOpen(true)}>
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
            <Button type="button" size="sm" {...nearby(BranchStockAccessSheet)} onClick={() => setSettingsOpen(true)}>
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
              <ExpiredLotsSection branchId={branch.id} reviewNear={nearby(ExpiredLotsReviewSheet)} onReview={() => setExpiredReviewBranch(branch.id)} />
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
                      {recountCount > 0 ? (
                        <span
                          className={cn(
                            "inline-flex min-w-5 items-center justify-center rounded-full border px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none",
                            TONES.warning.bg,
                            TONES.warning.text,
                            TONES.warning.border,
                          )}
                        >
                          {recountCount > 100 ? "100+" : recountCount}
                        </span>
                      ) : null}
                    </>
                  ),
                },
                ...(canCompare ? [{ value: COMPARE_VIEW as BalanceView, label: <CompareTabLabel /> }] : []),
              ]}
            />
            {view === COMPARE_VIEW ? null : view === "catalog" ? (
              <div className="flex min-w-[min(100%,14rem)] flex-1 items-center gap-2" data-scan-find="search">
                <SearchBox
                  value={search}
                  onChange={(value) => { lookups.cancel(); setLastScan(null); replaceFilters("catalog", value); }}
                  label="Search catalog by name or SKU"
                  className="min-w-0!"
                  placeholder="Name or SKU…"
                />
                <ScanButton onCode={scanned} />
              </div>
            ) : view === "recount" && access.receiver && (results.length > 0 || status === "LoadingFirstPage") ? (
              <p className="text-xs text-muted-foreground">
                Post a verified count to clear each flag.
              </p>
            ) : null}
            {view === "recount" && access.receiver && countAllSize > 0 ? (
              <Button type="button" size="sm" className="hidden lg:inline-flex" {...nearby(StockCountSheet)} onClick={() => openBatch("count", countableVisibleRows, activeScopeLabel)}>
                {t(status === "Exhausted" ? "countAll" : "countThese", { count: countAllSize })}
              </Button>
            ) : null}
            {access.directOrder && orderAll.length > 0 && !filled.looking ? (
              <Button type="button" size="sm" className="min-h-11 lg:min-h-9" {...nearby(LowStockOrderSheet)} onClick={() => setOrderRows([...orderAll, ...held].slice(0, STOCK_MAX_LINES))}>
                <ShoppingCart aria-hidden className="size-4" />
                {t(moreToOrder ? "orderThese" : "orderLow", { count: orderAll.length })}
              </Button>
            ) : null}
            {requests && requestAll.length > 0 && !filled.looking ? (
              <Button type="button" size="sm" variant={access.directOrder ? "ghost" : "default"} className="min-h-11 lg:min-h-9" {...nearby(RequestEditorSheet)} onClick={() => setRequestRows(requestAll)}>
                <ShoppingCart aria-hidden className="size-4" />
                {t(askedCount > 0 ? "requestNext" : moreLow ? "requestThese" : "requestAll", { count: requestAll.length })}
              </Button>
            ) : null}
            {access.lead && view === LOW_STOCK_VIEW ? (
              <Button id="set-levels" type="button" size="sm" variant="ghost" className="min-h-11 lg:min-h-9" {...nearby(StockLevelsList)} onClick={() => { selection.clear(); setMobileSelectMode(false); setSettingLevels(true); }}>
                Set reorder points
              </Button>
            ) : null}
            <div className={cn("flex flex-wrap items-center gap-2 lg:hidden", view === COMPARE_VIEW && "hidden")}>
              {access.receiver && countableVisibleRows.length > 0 ? (
                <Button
                  type="button"
                  variant={view === "recount" ? "default" : "ghost"}
                  size="sm"
                  className="min-h-11"
                  {...nearby(StockCountMode)} onClick={() => openBatch("countMode", countableVisibleRows, activeScopeLabel)}
                >
                  <Smartphone aria-hidden className="size-4" />
                  Count mode
                </Button>
              ) : null}
              <Button
                type="button"
                aria-pressed={mobileSelectMode}
                variant={mobileSelectMode ? "secondary" : "ghost"}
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

          {!filled.looking && results.length > 0 && view === LOW_STOCK_VIEW && ((requests && (moreLow || nothingLeft || covered > 0)) || held.length > 0) ? (
            <p className="text-xs text-muted-foreground">
              {[
                requests && moreLow && requestAll.length > 0 ? t("requestMore", { count: requestAll.length }) : "",
                requests && nothingLeft ? t("requestedAll", { count: askedCount }) : "",
                requests && covered > 0 ? t("covered", { count: covered }) : "",
                held.length > 0 ? t("held", { count: held.length }) : "",
              ].filter(Boolean).join(" ")}
            </p>
          ) : null}
          {view === "recount" && results.length > 0 && !access.receiver ? (
            <Callout tone="info" role="status" title={t("whoCounts")}
              action={access.lead ? <ButtonLink href={countsToReviewHref()} size="sm" variant="ghost" className="min-h-11 sm:min-h-9">{t("openCounts")}</ButtonLink> : undefined}>
              {t(access.lead ? "whoCountsLead" : "whoCountsAsk")}
            </Callout>
          ) : view === "recount" && !access.lead && results.some((row) => row.lotTracked) ? (
            <p className="text-xs text-muted-foreground">{t("lotsLead")}</p>
          ) : null}

          {selection.selectedKeys.length > 0 ? (
            <StickyActionBar
              position="fixed"
              role="toolbar"
              aria-label={selectedRows.length === 1 ? "Actions for selected item" : "Actions for selected items"}
              data-admin-bottom-bar="lg"
              className="gap-1 px-3 py-1.5 max-sm:flex-nowrap sm:inset-x-auto sm:right-4 sm:bottom-[calc(var(--admin-tab-bar,0px)+0.5rem)] lg:sticky lg:inset-auto lg:top-(--strip) lg:gap-2 lg:px-4"
            >
              <span className="mr-auto text-sm font-medium">{selectedRows.length} selected</span>
              {selectedOnOrderTotal > 0 ? <span className="text-xs text-muted-foreground max-lg:sr-only">({selectedOnOrderTotal} already on order)</span> : null}
              {access.receiver && allSelectedNeverStocked ? (
                <Button size="sm" className="max-sm:min-h-11" {...nearby(OpeningStockSheet)} onClick={() => openBatch("opening", selectedRows, "Selected items")}>
                  <span className="hidden sm:inline">Record opening stock ({selectedRows.length})</span>
                  <span className="sm:hidden">Opening stock</span>
                </Button>
              ) : access.receiver && selectedUntrackedRows.length > 0 ? (
                <Button size="sm" className="max-sm:min-h-11" {...nearby(StockCountSheet)} onClick={() => openBatch("count", selectedRows, "Selected items")}>
                  {selectedTrackedRows.length > 0 ? "Count untracked" : "Count selected"}
                </Button>
              ) : access.receiver && selectedTrackedRows.length > 0 ? (
                <ButtonLink size="sm" className="max-sm:min-h-11" href={stockLotHref(selectedTrackedRows[0].variantId, currentBalancesHref)}>
                  {!access.lead ? t("viewLots") : selectedTrackedRows.length === 1 ? "Open lots" : "Open first item’s lots"}
                </ButtonLink>
              ) : null}
              {access.receiver ? <Button variant="ghost" size="sm" className="hidden sm:inline-flex" {...nearby(ReceiveDeliverySheet)} onClick={() => startPurchasingAction("receive", selectedRows)}>Receive {selectedRows.length}</Button> : null}
              {access.requester ? <Button variant="ghost" size="sm" className={access.receiver ? "hidden sm:inline-flex" : "max-sm:min-h-11"} {...nearby(RequestEditorSheet)} onClick={() => startPurchasingAction("request", selectedRows)}>Request {selectedRows.length}</Button> : null}
              {access.directOrder ? <Button variant="ghost" size="sm" className={access.receiver || access.requester ? "hidden sm:inline-flex" : "max-sm:min-h-11"} {...nearby(OrderEditorSheet)} onClick={() => startPurchasingAction("order", selectedRows)}>Create order</Button> : null}
              <MoreMenu label="More stock actions" className="shrink-0 sm:hidden"
                onOpen={whenOpened(access.receiver && ReceiveDeliverySheet, access.requester && RequestEditorSheet, access.directOrder && OrderEditorSheet)} items={[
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
          <Card className={cn("@container/balances overflow-hidden", PHONE_LIST)}>
            {(access.receiver || access.lead) && selectedTrackedRows.length > 0 && !allSelectedNeverStocked ? (
              <div className="border-b border-border bg-muted/20 px-4 py-3">
                <Callout tone="info" role="status" title={access.lead ? "Lot-tracked items use per-lot counting" : t("lotsLead")}>
                  <p className="text-xs">
                    {!access.lead ? t("lotsLeadHint") : access.receiver && selectedUntrackedRows.length > 0
                      ? `Bulk Count applies only to the ${selectedUntrackedRows.length} untracked ${selectedUntrackedRows.length === 1 ? "item" : "items"}. Open lot view to count each lot-tracked item:`
                      : "Lot-tracked items must be counted per lot in Transfers & Lots:"}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {selectedTrackedRows.map((row) => (
                      <ButtonLink
                        key={row.variantId}
                        href={stockLotHref(row.variantId, currentBalancesHref)}
                        size="sm"
                        variant="ghost"
                      >
                        {access.lead ? "Open lots" : t("viewLots")}: {row.productName} · {row.label}
                      </ButtonLink>
                    ))}
                  </div>
                </Callout>
              </div>
            ) : null}

            {scanNote && scanNote.matches !== null && scanNote.matches !== 1 ? (
              <div role="status" className="border-b border-border bg-muted/40 px-4 py-3 text-sm" data-testid="stock-scan-note">
                {scanNote.matches === "failed" ? <p className="text-destructive">{tScan("lookupFailed")}</p>
                  : scanNote.matches === 0 ? <NoBarcodeMatch branchId={branch.id} code={scanNote.code} doubt={scanNote.doubt} onAdded={() => scanned(scanNote.code)} />
                  : <p>{tScan("pickOne", { count: scanNote.matches })}</p>}
              </div>
            ) : null}

            {/* Nothing with an On hand shows while a scan is on its way to a count, which may be a blind one. */}
            {status === "LoadingFirstPage" || aboveRowsLoading || (filled.looking && results.length === 0) || fillingCount || batchSession?.fromLink
              || (scanNote?.matches === null && !scanNote.searched) || pendingRouteAction?.kind === "scan" ? (
              <SkeletonRows label="Loading stock balances" rows={6} />
            ) : results.length === 0 ? (
              scanNote ? null :
              view === "recount" ? (
                <div className="grid justify-items-center gap-2 px-4 py-8 text-center">
                  <span className={cn("grid size-10 place-items-center rounded-full border", TONES.success.bg, TONES.success.border, TONES.success.text)}>
                    <CheckCircle2 aria-hidden className="size-5" />
                  </span>
                  <p className="text-sm font-medium text-foreground">
                    0 items need a recount at {branch.name}
                  </p>
                  {counting?.lastVerifiedCountAt ? (
                    <p className="text-xs text-muted-foreground">
                      Last verified count: {staffDateTime(counting.lastVerifiedCountAt)}
                    </p>
                  ) : null}
                  <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => replaceFilters("catalog")}>
                    View full catalog
                  </Button>
                </div>
              ) : view === LOW_STOCK_VIEW ? (
                <EmptyState compact action={filled.paused ? <Button type="button" variant="ghost" size="sm" onClick={filled.more}>{t("keepLooking")}</Button> : undefined}>
                  {status === "Exhausted" ? `No items are at or below their reorder point at ${branch.name}.` : t("noneYet")}
                </EmptyState>
              ) : (
                <EmptyState compact
                  action={
                    search ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => replaceFilters("catalog")}>
                        Clear search
                      </Button>
                    ) : (
                      <ButtonLink href="/admin/stock/products" variant="ghost" size="sm">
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
              <>
              {/* Phone rows have no column heads: this one says what the numbers are. Each number's button says it too. */}
              <p aria-hidden className="border-b border-border py-1.5 pr-14 text-right text-xs text-muted-foreground @max-[17rem]/balances:hidden @2xl/balances:hidden">On hand</p>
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
                      canTransfer={branches.length > 1}
                      lowView={view === LOW_STOCK_VIEW}
                      requestedHref={requestedHref(waitingFor.get(row.variantId)?.requestId)}
                      onOpenAdjust={(direction) => setAdjustTarget({ row, direction })}
                      onOpenReorder={() => setReorderTarget(row)}
                      onOpenMovements={() => setMovementsTarget(row)}
                      onOpenBin={() => setBinTarget({ branchId: branch.id, row })}
                      onPurchasingAction={(action) => (action === "request" ? setRequestRows([row]) : startPurchasingAction(action, [row]))}
                      onNavigate={(href) => router.push(href)}
                    />
                  ))}
                </tbody>
              </table>
              </>
            )}
          </Card>
          )}

          {filled.looking ? (
            <p role="status" className="flex items-center justify-center gap-2 py-2 text-sm text-muted-foreground">
              <Spinner aria-hidden className="size-4" />
              {t("looking")}
            </p>
          ) : status === "CanLoadMore" && view !== COMPARE_VIEW && (view !== LOW_STOCK_VIEW || results.length > 0) ? (
            <div className="flex justify-center">
              <Button type="button" variant="ghost" onClick={() => (view === LOW_STOCK_VIEW ? filled.more() : loadMore(STOCK_PAGE_SIZE))}>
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

      {orderRows ? (
        <LowStockOrderSheet branchId={branch.id} items={orderRows} canAddSupplier={access.buyer} returnTo={currentBalancesHref} onClose={() => setOrderRows(null)} />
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
          lead={access.lead}
          returnTo={currentBalancesHref}
          hasMore={batchSession.fromLink && status === "CanLoadMore"}
          onClose={() => setBatchSession(null)}
          onSuccess={(posted, rest) => completeBatch(batchSession, countedMessage(posted, batchSession.batch), rest)}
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
            remainingCount: Math.max(0, batchSession.batch.length - STOCK_MAX_LINES),
          }}
          onClose={() => setBatchSession(null)}
          onSuccess={(posted, rest) => completeBatch(batchSession, countedMessage(posted, batchSession.batch), rest)}
        />
      ) : null}

      {adjustTarget ? (
        <StockAdjustSheet
          branchId={branch.id}
          branchName={branch.name}
          item={adjustTarget.row}
          direction={adjustTarget.direction}
          liveItem={results.find((row) => row.variantId === adjustTarget.row.variantId)}
          returnTo={currentBalancesHref}
          onClose={() => setAdjustTarget(null)}
          onSuccess={({ operationId, kind, quantity, before, after }) => {
            setAdjustTarget(null);
            toast.show(
              t(adjustTarget.direction === "remove" ? "wroteOff" : "addedBack", {
                item: nameOf(adjustTarget.row), quantity: formatNumber(quantity), before: formatNumber(before), after: formatNumber(after),
              }),
              undoStock({ branchId: branch.id, kind, operationId, lineCount: 1 }),
            );
          }}
        />
      ) : null}

      {reorderTarget ? (
        <ReorderPointDialog
          branchId={branch.id}
          item={reorderTarget}
          liveItem={results.find((row) => row.variantId === reorderTarget.variantId)}
          onClose={() => setReorderTarget(null)}
          onSaved={({ after, restore }) => {
            setReorderTarget(null);
            toast.show(
              after === undefined ? t("reorderCleared", { item: nameOf(reorderTarget) }) : t("reorderSet", { item: nameOf(reorderTarget), quantity: formatNumber(after) }),
              restore ? undoChange(restore) : undefined,
            );
          }}
        />
      ) : null}

      {movementsTarget ? (
        <StockLastMovements
          branchId={branch.id}
          item={results.find((row) => row.variantId === movementsTarget.variantId) ?? movementsTarget}
          returnTo={currentBalancesHref}
          onClose={() => setMovementsTarget(null)}
        />
      ) : null}

      {correctingId ? (
        <MovementInspectSheet
          key={correctingId}
          branchId={branch.id}
          movementId={correctingId}
          initialMode="correct"
          access={access}
          reportContext={null}
          returnTo={currentBalancesHref}
          onClose={() => setCorrectingId(null)}
          onSuccess={(message) => {
            setCorrectingId(null);
            toast.show(message);
          }}
        />
      ) : null}

      {requestRows ? (
        <RequestEditorSheet
          branchId={branch.id}
          branchName={branch.name}
          canSetReorderPoint={access.lead}
          initialLines={requestRows.map(newRequestLine)}
          onClose={() => setRequestRows(null)}
          onSaved={(requestId, { warning }, variantIds = []) => {
            setRequestRows(null);
            setAsked((current) => new Set([...current, ...variantIds.map((id) => `${branch.id}:${id}`)]));
            const saved = t("requested");
            toast.show(warning ? `${saved} ${warning}` : saved, {
              label: t("openRequest"),
              icon: ArrowRight,
              run: () => router.push(`/admin/stock/purchasing/requests/${requestId}?returnTo=${encodedReturnTo}`),
            });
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
          onSuccess={() => completeBatch(batchSession, "Opening stock recorded.", batchSession.remaining)}
        />
      ) : null}

      {expiredReviewBranch === branch.id ? (
        <ExpiredLotsReviewSheet branchId={branch.id} branchName={branch.name} onClose={() => setExpiredReviewBranch(null)} onPosted={toast.dismiss} />
      ) : null}

      {settingsOpen && access.canManageGrants ? (
        <BranchStockAccessSheet
          branchId={branch.id}
          branchName={branch.name}
          onClose={() => setSettingsOpen(false)}
          onSaved={(msg) => toast.show(msg)}
        />
      ) : null}
      <Toast {...toast} />
    </div>
  );
}
