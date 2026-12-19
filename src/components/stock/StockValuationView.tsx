import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CostMethod } from "convex/shared/commerce/stockCost";
import { Lock } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { useState } from "react";
import { EmptyState, pluralize, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatStrip } from "@/components/ui/stat";
import { formatNumber } from "@/shared/format";
import { formatDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { CostQualityFlag } from "./CostQualityFlag";
import { formatPackQuantity, formatStockCost, formatUnits, formatValuationUnitCost } from "./purchase-pack";
import { parseStockError, STOCK_PAGE_SIZE } from "./stock-format";
import { StockLossesView } from "./StockLossesView";
import { StockMarginsView, type Period } from "./StockMarginsView";
import { ValuationNeedsCost, type ValuationScope } from "./ValuationNeedsCost";
import { ValuationNotStarted } from "./ValuationStart";

type Overview = Extract<FunctionReturnType<typeof api.commerce.stockValuation.overview>, { canRead: true }>;
type ItemRow = FunctionReturnType<typeof api.commerce.stockValuation.listItems>["page"][number];
type Flag = "all" | "needsCost" | "belowZero";
type View = "items" | "needsCost";
type Section = "value" | "margins" | "losses";

const SEARCH_MAX = 100;

/**
 * The method's dates always carry their year ("18 Dec 2026"): they matter across years for the books. In the
 * reader's language (the Thai calendar in Thai); English keeps the admin's day-month-year.
 */
function useFullDate() {
  const locale = useLocale();
  return (ms: number) => formatDate(ms, locale === "en" ? {} : { locale });
}

/** A flag's units, or "used up" when its only rows are estimates already used up but still in the average. */
const flagUnits = (quantity: number, row: ItemRow) => quantity > 0 ? formatUnits(quantity, row) : "used up";

function CostFlags({ row }: { row: ItemRow }) {
  if (row.quantity >= 0 && !row.missingRows && !row.estimatedRows) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {row.quantity < 0 ? <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-medium text-red-800 dark:text-red-300">Below zero</span> : null}
      {row.missingRows > 0 ? <CostQualityFlag quality="missing" detail={flagUnits(row.missingQty, row)} /> : null}
      {row.estimatedRows > 0 ? <CostQualityFlag quality="estimated" detail={flagUnits(row.estimatedQty, row)} /> : null}
    </span>
  );
}

export function StockValuationView() {
  const t = useTranslations("Commerce.stock.valuation");
  const { current: branch } = useAdminBranch();
  const overview = useQuery(api.commerce.stockValuation.overview, branch ? { branchId: branch.id } : "skip");
  const { notice, show, clear } = useNotice();
  const fullDate = useFullDate();

  if (!branch) return null;
  if (overview === undefined) return <SkeletonRows label="Loading stock valuation" rows={4} />;
  if (!overview.canRead) {
    return (
      <Callout tone="warning" title="Cost access required">
        Stock costs at {branch.name} are for the owner, buyers and stock leads. Ask an owner if you need them.
      </Callout>
    );
  }
  const valued = overview.backfill?.state === "done";

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 className="font-serif text-xl font-semibold text-foreground">Valuation</h2>
          {overview.method && overview.since !== null ? (
            <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
              <Lock aria-hidden className="size-3.5 shrink-0" />
              <span>
                <span className="sr-only">{t("locked")} </span>
                {t(valued ? "sinceValued" : "since", { method: t(`methods.${overview.method}`), date: fullDate(overview.since) })}
              </span>
            </p>
          ) : null}
        </div>
      </div>
      {overview.method ? (
        <StartedValuation overview={overview} branchId={branch.id} branchName={branch.name} notify={show} />
      ) : (
        <ValuationNotStarted isOwner={overview.isOwner} settingsRevision={overview.settingsRevision} onStarted={(message) => show(message, "success")} />
      )}
    </div>
  );
}

function StartedValuation({ overview, branchId, branchName, notify }: {
  overview: Overview; branchId: Id<"branches">; branchName: string; notify: (message: string, tone: "success" | "danger") => void;
}) {
  const t = useTranslations("Commerce.stock.valuation.sections");
  const [allBranches, setAllBranches] = useState(false);
  const [section, setSection] = useState<Section>("value");
  const [view, setView] = useState<View>("items");
  // The reports' period and month stay put across tab and branch switches.
  const [period, setPeriod] = useState<Period>("thisMonth");
  const [lossMonth, setLossMonth] = useState<string | null>(null);
  const showNeedsCost = () => { setSection("value"); setView("needsCost"); };
  const scope: ValuationScope = { branchId, ...(allBranches && overview.isOwner ? { allBranches: true } : {}) };
  const everywhere = Boolean(scope.allBranches);
  const totals = useQuery(api.commerce.stockValuation.totals, section === "value" ? scope : "skip");
  const backfill = overview.backfill;

  return (
    <div className="grid gap-4">
      {backfill?.stopped ? (
        <BackfillStopped variantsDone={backfill.variantsDone} isOwner={overview.isOwner} notify={notify} />
      ) : backfill && backfill.state !== "done" ? (
        <Callout tone="info" title="Valuing existing stock">
          {pluralize(backfill.variantsDone, "item")} valued so far. Totals fill in as it runs.
        </Callout>
      ) : null}
      {backfill?.oversized ? (
        <Callout tone="info" title="Some items start without a cost">
          <span className="grid justify-items-start gap-2">
            <span>
              {pluralize(backfill.oversized, "item")} had a history the app couldn&apos;t replay, so their stock starts with no cost. Enter their cost
              under Needs a cost.
            </span>
            {section !== "value" || view !== "needsCost" ? (
              <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={showNeedsCost}>Show Needs a cost</Button>
            ) : null}
          </span>
        </Callout>
      ) : null}
      {overview.pendingChange ? (
        <Callout tone="info" title="Method change approved">
          <MethodChange to={overview.pendingChange.to} effectiveAt={overview.pendingChange.effectiveAt} />
        </Callout>
      ) : null}

      {overview.isOwner ? (
        <SegmentedTabs
          id="valuation-scope"
          label="Branches"
          value={everywhere ? "all" : "branch"}
          onValueChange={(value) => setAllBranches(value === "all")}
          controls="valuation-scope-content"
          tabs={[{ value: "branch" as const, label: branchName }, { value: "all" as const, label: "All branches" }]}
        />
      ) : null}

      <div id="valuation-scope-content" className="grid gap-4">
        <SegmentedTabs
          id="valuation-section"
          label={t("label")}
          value={section}
          onValueChange={setSection}
          tabs={[{ value: "value" as const, label: t("value") }, { value: "margins" as const, label: t("margins") }, { value: "losses" as const, label: t("losses") }]}
        />
        {section === "margins" ? (
          <StockMarginsView scope={scope} period={period} onPeriodChange={setPeriod} onShowNeedsCost={showNeedsCost} isOwner={overview.isOwner} notify={notify} />
        ) : null}
        {section === "losses" ? <StockLossesView scope={scope} month={lossMonth} onMonthChange={setLossMonth} onShowNeedsCost={showNeedsCost} /> : null}
        {section === "value" ? (
          <div {...tabPanelProps("valuation-section", "value")} className="grid gap-4">
            <StatStrip
              items={[
                { label: "Stock value", value: totals ? formatStockCost(totals.value) : "…", info: "What the units on hand cost, by the company's method." },
                { label: "Items in stock", value: totals ? formatNumber(totals.items) : "…" },
                ...(everywhere ? [{ label: "In transit", value: totals ? formatStockCost(totals.inTransit?.value ?? 0) : "…" }] : []),
                {
                  label: "Items needing a cost", value: <span className={cn(totals?.needsCost && "text-amber-700 dark:text-amber-300")}>{totals ? formatNumber(totals.needsCost) : "…"}</span>,
                  info: "Items with units whose cost is estimated or missing.",
                },
                {
                  label: "Items below zero", value: <span className={cn(totals?.belowZero && "text-red-700 dark:text-red-300")}>{totals ? formatNumber(totals.belowZero) : "…"}</span>,
                  info: "Items with more units sold or used than recorded in stock. They take their cost from the next delivery.",
                },
              ]}
            />
            {totals?.partial ? (
              <Callout tone="warning" title="Totals are incomplete">
                {everywhere
                  ? `There are more than ${formatNumber(totals.limit)} items across branches, so these totals count the first ${formatNumber(totals.limit)}. Choose one branch for its exact total.`
                  : `This branch has more than ${formatNumber(totals.limit)} items, so these totals count the first ${formatNumber(totals.limit)}.`}
              </Callout>
            ) : null}

            <SegmentedTabs
              id="valuation-view"
              label="Valuation views"
              variant="pill"
              value={view}
              onValueChange={setView}
              tabs={[{ value: "items" as const, label: "Items" }, { value: "needsCost" as const, label: "Needs a cost" }]}
            />
            {view === "items"
              ? <ItemList key={JSON.stringify(scope)} scope={scope} showBranch={everywhere} />
              : <ValuationNeedsCost key={JSON.stringify(scope)} scope={scope} showBranch={everywhere} onSaved={(message) => notify(message, "success")} />}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function MethodChange({ to, effectiveAt }: { to: CostMethod; effectiveAt: number }) {
  const t = useTranslations("Commerce.stock.valuation");
  const fullDate = useFullDate();
  return <>Changes to {t(`methods.${to}`)} on {fullDate(effectiveAt)}.</>;
}

/** The backfill's run failed: what that means for the totals, and the owner's Resume. */
function BackfillStopped({ variantsDone, isOwner, notify }: { variantsDone: number; isOwner: boolean; notify: (message: string, tone: "success" | "danger") => void }) {
  const t = useTranslations("Commerce.stock.valuation.stopped");
  const resume = useMutation(api.commerce.stockValuation.resume);
  const [busy, setBusy] = useState(false);

  async function onResume() {
    setBusy(true);
    try {
      await resume({});
      notify(t("resumed"), "success");
    } catch (cause) {
      notify(parseStockError(cause, t("failed")).message, "danger");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Callout tone="warning" title={t("title")}>
      <span className="grid justify-items-start gap-2">
        <span>{t("body", { count: variantsDone })}</span>
        {isOwner ? <Button type="button" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => void onResume()}>{t("resume")}</Button> : null}
      </span>
    </Callout>
  );
}

function ItemList({ scope, showBranch }: { scope: ValuationScope; showBranch: boolean }) {
  const [search, setSearch] = useState("");
  const [flag, setFlag] = useState<Flag>("all");
  const term = useDebounced(search.trim(), 200);
  const { results, status, loadMore } = usePaginatedQuery(
    api.commerce.stockValuation.listItems,
    { ...scope, ...(term ? { search: term } : {}), ...(flag !== "all" ? { flag } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  const filtered = Boolean(term || flag !== "all");
  const clearFilters = () => {
    setSearch("");
    setFlag("all");
  };

  return (
    <div {...tabPanelProps("valuation-view", "items")} className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label="Search items by name or SKU" placeholder="Item or SKU" maxLength={SEARCH_MAX} className="sm:max-w-72" />
        <Select value={flag} onValueChange={(value) => setFlag(value as Flag)}>
          <SelectTrigger aria-label="Filter by cost" className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All items</SelectItem>
            <SelectItem value="needsCost">Needs a cost</SelectItem>
            <SelectItem value="belowZero">Below zero</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card className="overflow-hidden">
        {status === "LoadingFirstPage" ? (
          <SkeletonRows label="Loading valued items" rows={5} />
        ) : results.length === 0 ? (
          <EmptyState compact action={filtered ? <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={clearFilters}>Clear filters</Button> : undefined}>
            {status === "CanLoadMore" ? "No matches on this page. Load more to keep looking." : filtered ? "No items match." : "No valued stock yet."}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y lg:hidden">
              {results.map((row) => (
                <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  <span className="text-right font-mono text-sm font-semibold tabular-nums">{formatStockCost(row.value)}</span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {[showBranch ? row.branchName : null, formatPackQuantity(row.quantity, row)].filter(Boolean).join(" · ")}
                  </span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">{formatValuationUnitCost(row.value, row.quantity, row)}</span>
                  <span className="col-span-2"><CostFlags row={row} /></span>
                </li>
              ))}
            </ul>
            <table className="hidden w-full table-fixed text-left text-sm lg:table">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  {["Item", ...(showBranch ? ["Branch"] : []), "On hand", "Unit cost", "Value", "Flags"].map((label) => (
                    <th key={label} scope="col" className={cn("whitespace-nowrap px-3 py-2", label === "Item" && "w-[28%]", label === "Value" && "text-right")}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {results.map((row) => <ItemTableRow key={row.id} row={row} showBranch={showBranch} />)}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {status === "CanLoadMore" ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" className="max-sm:h-11" onClick={() => loadMore(STOCK_PAGE_SIZE)}>Load more items</Button>
        </div>
      ) : null}
    </div>
  );
}

function ItemTableRow({ row, showBranch }: { row: ItemRow; showBranch: boolean }) {
  return (
    <tr>
      <td className="px-3 py-2">
        <span className="block font-medium wrap-anywhere">{row.itemLabel}</span>
        {row.sku ? <span className="block font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
      </td>
      {showBranch ? <td className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere">{row.branchName}</td> : null}
      <td className="px-3 py-2 text-xs"><span className="line-clamp-2 wrap-anywhere">{formatPackQuantity(row.quantity, row)}</span></td>
      <td className="px-3 py-2 text-xs text-muted-foreground"><span className="line-clamp-2 wrap-anywhere">{formatValuationUnitCost(row.value, row.quantity, row)}</span></td>
      <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums">{formatStockCost(row.value)}</td>
      <td className="px-3 py-2"><CostFlags row={row} /></td>
    </tr>
  );
}
