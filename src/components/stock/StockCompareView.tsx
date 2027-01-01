import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { STOCK_BALANCES_PATH, transferHref } from "convex/shared/commerce/stockLinks";
import { EmptyState, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { cn } from "@/lib/utils";
import { unsafeHref } from "@/platform/href";
import { usePageSearchParams, useRouter, useSettledEntry } from "@/platform/navigation";
import { PHONE_LIST } from "./phone-list";
import { formatUnits } from "./purchase-pack";
import { StockCompareCellSheet } from "./StockCompareCellSheet";
import {
  cellIncoming, cellSpare, cellStatuses, STATUS_TONE, suggestedTransferQuantity, type CompareBranch, type CompareCell, type CompareRow,
} from "./stock-compare";
import { CreateTransferSheet } from "./lazy-sheets";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";

/** Smaller than the other Balances lists (the server allows 20): each item reads a cell at every branch. */
const COMPARE_PAGE_SIZE = 20;
/** A Low or Out list fills itself up to this many items before it waits for staff. */
const AUTO_FILL_ITEMS = 10;
/** Pages in a row that may come back with nothing new before the list stops looking by itself. */
const AUTO_EMPTY_PAGES = 3;
/** Pages a Low or Out list (or a search) loads by itself in all, whatever they hold: each stays subscribed. */
const AUTO_TOTAL_PAGES = 5;
type Filter = "all" | "low" | "out";

/** The Balances tab for All branches. */
export function CompareTabLabel() {
  return useTranslations("Commerce.stock.compare")("tab");
}

type CompareBranches = FunctionReturnType<typeof api.commerce.stockCompare.branches>;

/** The All branches view as Balances shows it: the grid, once the branches the viewer reads are known and there are two or more. */
export function StockCompareSection({ compare, onBackToCatalog }: { compare: CompareBranches | undefined; onBackToCatalog: () => void }) {
  const t = useTranslations("Commerce.stock.compare");
  if (compare === undefined) return <SkeletonRows label={t("loading")} rows={5} />;
  if (compare.branches.length < 2) {
    return (
      <Card>
        <EmptyState compact action={<Button type="button" variant="ghost" size="sm" onClick={onBackToCatalog}>{t("backToCatalog")}</Button>}>
          {t("unavailable")}
        </EmptyState>
      </Card>
    );
  }
  return <StockCompareView branches={compare.branches} capped={compare.capped} />;
}

/**
 * Stock › Balances › All branches: one row per item, one column per branch the viewer reads, each cell the units on hand and
 * incoming (open orders plus transfers in transit). The item column stays pinned while the branches scroll sideways. No money.
 * The filter and the search live in the page's URL, so Back from an item returns to the same list.
 */
export function StockCompareView({ branches, capped }: { branches: readonly CompareBranch[]; capped: boolean }) {
  const t = useTranslations("Commerce.stock.compare");
  const router = useRouter();
  const searchParams = usePageSearchParams();
  const filterParam = searchParams.get("filter");
  const filter: Filter = filterParam === "low" || filterParam === "out" ? filterParam : "all";
  const urlSearch = filter === "all" ? searchParams.get("q") ?? "" : "";
  // What staff type shows at once; each edit replaces this entry's URL, which commits a moment later and never feeds back
  // (a commit that lands between two keystrokes would otherwise put the older text back). The URL's search takes over when
  // staff move to another history entry (Back, Forward, a link), and until staff type here.
  const settledEntry = useSettledEntry();
  const [box, setBox] = useState(() => ({ search: urlSearch, entry: settledEntry, typed: false }));
  if (settledEntry !== null && (settledEntry !== box.entry || (!box.typed && box.search !== urlSearch))) {
    setBox({ search: urlSearch, entry: settledEntry, typed: false });
  }
  const search = filter === "all" ? box.search : "";
  const debounced = useDebounced(search.trim(), 200);
  const [opened, setOpened] = useState<{ row: CompareRow; branchId: Id<"branches"> } | null>(null);
  const [transfer, setTransfer] = useState<{ row: CompareRow; originId: Id<"branches">; destinationId: Id<"branches"> } | null>(null);

  const { results, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.stockCompare.balances,
    filter === "all" ? (debounced ? { search: debounced } : {}) : { filter },
    { initialNumItems: COMPARE_PAGE_SIZE },
  );

  // A Low or Out page can come back with nothing in it while later pages still have items. The list keeps looking until
  // it has some, but each subscribed page costs reads on every stock change: after a few pages in a row with nothing new
  // it stops and offers "Keep looking".
  // A list that finds one item every few pages never has three empty pages in a row, so the pages it loads in all are capped too.
  const [lookups, setLookups] = useState({ filter, status, size: 0, empty: 0, pages: 0 });
  if (lookups.filter !== filter) setLookups({ filter, status, size: 0, empty: 0, pages: 0 });
  else if (lookups.status !== status || lookups.size !== results.length) {
    // A page landed (LoadingMore to CanLoadMore) with nothing new in it, or the list grew.
    const grew = results.length > lookups.size;
    const landed = lookups.status === "LoadingMore" && status === "CanLoadMore";
    setLookups({
      filter, status, size: results.length, empty: grew ? 0 : lookups.empty + (landed ? 1 : 0), pages: lookups.pages + (landed ? 1 : 0),
    });
  }
  const searching = filter !== "all" && status === "CanLoadMore" && results.length < AUTO_FILL_ITEMS;
  const stalled = searching && (lookups.empty >= AUTO_EMPTY_PAGES || lookups.pages >= AUTO_TOTAL_PAGES);
  useEffect(() => {
    if (searching && !stalled) loadMore(COMPARE_PAGE_SIZE);
  }, [searching, stalled, results.length, status, loadMore]);

  // The row the sheet shows follows the live list; when the list moves on (the item leaves the filter), the sheet keeps its last row.
  const openRow = opened ? results.find((row) => row.variantId === opened.row.variantId) ?? opened.row : undefined;
  const transitMore = results.some((row) => row.cells.some((cell) => cell.transitMore));
  const loading = status === "LoadingFirstPage" || (searching && !stalled && results.length === 0);

  function replaceParams(nextFilter: Filter, nextSearch: string) {
    const params = new URLSearchParams(searchParams);
    if (nextFilter === "all") params.delete("filter");
    else params.set("filter", nextFilter);
    if (nextFilter === "all" && nextSearch) params.set("q", nextSearch);
    else params.delete("q");
    router.replace(unsafeHref(params.size ? `${STOCK_BALANCES_PATH}?${params}` : STOCK_BALANCES_PATH), { scroll: false, onlyWhileOn: STOCK_BALANCES_PATH });
  }

  function changeSearch(next: string) {
    setBox((current) => ({ ...current, search: next, typed: true }));
    replaceParams("all", next);
  }

  function changeFilter(next: Filter) {
    setBox((current) => ({ ...current, search: "", typed: true }));
    replaceParams(next, "");
  }

  // A link with both a filter and a search: the filter list ignores the search, so the URL drops it to say what the screen shows.
  const ignoredSearch = filter !== "all" && searchParams.has("q");
  useEffect(() => {
    if (settledEntry !== null && ignoredSearch) replaceParams(filter, "");
    // replaceParams only reads what these already say.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settledEntry, ignoredSearch, filter]);

  /** Lets the list look again: with the stall cleared, the effect above asks for the next page. */
  function keepLooking() {
    setLookups((current) => ({ ...current, empty: 0, pages: 0 }));
  }

  function startTransfer(row: CompareRow, originId: Id<"branches">) {
    if (opened) setTransfer({ row, originId, destinationId: opened.branchId });
  }

  const transferDestination = transfer ? branches.find((branch) => branch.branchId === transfer.destinationId) : undefined;
  const transferOrigin = transfer ? branches.find((branch) => branch.branchId === transfer.originId) : undefined;
  const transferCells = transfer && {
    origin: transfer.row.cells.find((cell) => cell.branchId === transfer.originId),
    destination: transfer.row.cells.find((cell) => cell.branchId === transfer.destinationId),
  };

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedTabs
          label={t("filtersLabel")}
          value={filter}
          onValueChange={changeFilter}
          tabs={[
            { value: "all", label: t("filters.all") },
            { value: "low", label: t("filters.low") },
            { value: "out", label: t("filters.out") },
          ]}
        />
        {filter === "all" ? (
          <SearchBox value={search} onChange={changeSearch} label={t("searchLabel")} placeholder={t("searchPlaceholder")} />
        ) : (
          <p className="text-xs text-muted-foreground">{t("reorderNote")}</p>
        )}
      </div>

      {capped ? <Callout tone="info">{t("capped", { count: branches.length })}</Callout> : null}
      {transitMore ? <Callout tone="info">{t("transitMore")}</Callout> : null}

      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {loading ? (
          <SkeletonRows label={t("loading")} rows={6} />
        ) : results.length === 0 ? (
          <EmptyState
            compact
            action={
              stalled ? <Button type="button" variant="ghost" size="sm" onClick={keepLooking}>{t("keepLooking")}</Button>
              : filter === "all" && search ? <Button type="button" variant="ghost" size="sm" onClick={() => changeSearch("")}>{t("clearSearch")}</Button>
              : undefined
            }
          >
            {stalled ? t("emptyMore") : filter === "low" ? t("emptyLow") : filter === "out" ? t("emptyOut") : debounced ? t("emptySearch", { search: debounced }) : t("empty")}
          </EmptyState>
        ) : (
          <div className="overflow-x-auto" data-testid="compare-scroll">
            <table className="w-max min-w-full border-separate border-spacing-0 text-left text-sm">
              <caption className="sr-only">{t("gridLabel")}</caption>
              <thead>
                <tr className="admin-eyebrow bg-muted">
                  <th scope="col" className="sticky left-0 z-20 w-36 min-w-36 border-b border-r border-border bg-muted px-3 py-2 sm:w-64 sm:min-w-64">
                    {t("itemHeading")}
                  </th>
                  {branches.map((branch) => (
                    <th key={branch.branchId} scope="col" className="w-32 min-w-32 max-w-40 border-b border-border px-3 py-2 text-right align-bottom">
                      <span className="block break-words">{branch.name}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {results.map((row) => (
                  <tr key={row.variantId}>
                    <th
                      scope="row"
                      className="sticky left-0 z-10 w-36 min-w-36 border-b border-r border-border bg-card px-3 py-2 text-left align-top font-normal sm:w-64 sm:min-w-64"
                    >
                      <span className="block break-words font-medium leading-tight text-foreground">{row.productName}</span>
                      <span className="mt-0.5 block wrap-anywhere text-xs leading-tight text-muted-foreground">
                        {row.label}
                        {row.sku ? <span className="font-mono"> · {row.sku}</span> : null}
                      </span>
                    </th>
                    {branches.map((branch) => {
                      const cell = row.cells.find((candidate) => candidate.branchId === branch.branchId);
                      return (
                        <td key={branch.branchId} className="border-b border-border p-0 align-top">
                          {cell ? (
                            <CompareCellButton
                              row={row}
                              cell={cell}
                              branchName={branch.name}
                              onOpen={() => setOpened({ row, branchId: branch.branchId })}
                            />
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {status === "CanLoadMore" && results.length > 0 ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" onClick={() => loadMore(COMPARE_PAGE_SIZE)}>{t("loadMore")}</Button>
        </div>
      ) : null}

      {opened && openRow ? (
        <StockCompareCellSheet
          row={openRow}
          branchId={opened.branchId}
          branches={branches}
          onClose={() => setOpened(null)}
          onRequestTransfer={(originId) => startTransfer(openRow, originId)}
        />
      ) : null}

      {transfer && transferDestination && transferOrigin && transferCells?.origin && transferCells.destination ? (
        <CreateTransferSheet
          originId={transfer.originId}
          originName={transferOrigin.name}
          destinations={[{ id: transferDestination.branchId, name: transferDestination.name }]}
          initialLines={[{
            variantId: transfer.row.variantId,
            productName: transfer.row.productName,
            variantLabel: transfer.row.label,
            sku: transfer.row.sku,
            onHand: transferCells.origin.onHand,
            quantityText: String(suggestedTransferQuantity(transferCells.destination, cellSpare(transferCells.origin))),
          }]}
          onClose={() => setTransfer(null)}
          onCreated={(transferId) => {
            // Created: close both sheets first, then open the draft where its sender works.
            flushSync(() => { setTransfer(null); setOpened(null); });
            router.push(unsafeHref(transferHref(transferId, transfer.originId)), { onlyWhileOn: STOCK_BALANCES_PATH });
          }}
        />
      ) : null}
    </div>
  );
}

function CompareCellButton({ row, cell, branchName, onOpen }: { row: CompareRow; cell: CompareCell; branchName: string; onOpen: () => void }) {
  const t = useTranslations("Commerce.stock.compare");
  const statusId = useId();
  const incoming = cellIncoming(cell);
  const statuses = cellStatuses(cell);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("cellLabel", { product: `${row.productName} · ${row.label}`, branch: branchName, onHand: formatUnits(cell.onHand, row), incoming: formatUnits(incoming, row) })}
      // The label replaces the button's contents for a screen reader, so the status badges are read as its description.
      aria-describedby={statuses.length ? statusId : undefined}
      className="grid min-h-14 w-full content-start justify-items-end gap-0.5 px-3 py-2 text-right hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <span
        className={cn(
          "font-mono text-sm font-semibold tabular-nums",
          cell.onHand < 0 ? "text-destructive" : cell.onHand === 0 ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {formatUnits(cell.onHand, row)}
      </span>
      {incoming > 0 || cell.transitMore ? (
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {t(cell.transitMore ? "incomingMore" : "incoming", { count: formatUnits(incoming, row) })}
        </span>
      ) : null}
      {statuses.length ? (
        <span id={statusId} className="flex flex-wrap justify-end gap-1">
          {statuses.map((status) => <StatusBadge key={status} tone={STATUS_TONE[status]} label={t(`status.${status}`)} />)}
        </span>
      ) : null}
    </button>
  );
}
