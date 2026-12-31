import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CostMethod } from "convex/shared/commerce/stockCost";
import { Lock } from "lucide-react";
import { useLocale, useTranslations } from "use-intl";
import { useState, useEffect } from "react";
import { EmptyState, SearchBox, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { useAdminBranch } from "@/components/admin/branch/branch-context";
import { Callout, NoticeBar, useNotice } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InfoTip } from "@/components/ui/info-tip";
import { shiftMonth } from "convex/shared/calendar";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { formatNumber } from "@/shared/format";
import { formatMonthSpan, staffDate, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { CostQualityFlag } from "./CostQualityFlag";
import { PHONE_LIST } from "./phone-list";
import { useFilledList } from "./use-filled-list";
import { formatPackQuantity, formatStockCost, formatUnits, formatValuationUnitCost } from "./purchase-pack";
import { parseStockError, STOCK_PAGE_SIZE } from "./stock-format";
import { useFullDate, useStockWords, type StockWords } from "./stock-words";
import { LOSS_MONTHS_SHOWN, StockLossesView } from "./StockLossesView";
import { StockUsedView } from "./StockUsedView";
import { PERIODS, StockMarginsView, type Period } from "./StockMarginsView";
import { ValuationFigures } from "./ValuationFigures";
import { ValuationMonthEnd } from "./ValuationMonthEnd";
import { useMonthEnd, useValuationTotals, type ValuationTotals } from "./valuation-totals";
import { ValuationNeedsCost, type ValuationScope } from "./ValuationNeedsCost";
import { ValuationNotStarted } from "./ValuationStart";
import { askValuation } from "./ask-stock-pages";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useMayReadCosts } from "./use-may-read-stock";
import { useAskBeforePage, useKeptPaginatedQuery, useKeptQuery } from "@/shared/convex/kept-queries";

type Overview = Extract<FunctionReturnType<typeof api.commerce.stockValuation.overview>, { canRead: true }>;
type ItemRow = FunctionReturnType<typeof api.commerce.stockValuation.listItems>["page"][number];
type Flag = "all" | "needsCost" | "belowZero" | "idle";
type View = "items" | "needsCost";
type Section = "value" | "margins" | "losses" | "used";

const SEARCH_MAX = 100;
const VALUATION_PATH = "/admin/stock/valuation";

/** `month`: the past month the figures show (null: this month). `search` and `flag` filter the item list. */
type Place = { section: Section; view: View; allBranches: boolean; period: Period; month: string | null; search: string; flag: Flag };

/**
 * The tab, scope and period live in the URL, so a link or Back opens the same report. Defaults stay out of it, and a
 * value that isn't one of the choices reads as the default.
 */
function useValuationPlace(): [Place, (next: Partial<Place>) => void] {
  const router = useRouter();
  const params = usePageSearchParams();
  const thisMonth = useResortBusinessDate().slice(0, 7);
  const section = params.get("section");
  const month = params.get("month");
  const flag = params.get("show");
  const place: Place = {
    section: section === "margins" || section === "losses" || section === "used" ? section : "value",
    view: params.get("view") === "needs-cost" ? "needsCost" : "items",
    allBranches: params.get("scope") === "all",
    period: PERIODS.find((value) => value === params.get("period")) ?? "thisMonth",
    month: month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month < thisMonth && month > shiftMonth(thisMonth, -LOSS_MONTHS_SHOWN) ? month : null,
    search: (params.get("q") ?? "").slice(0, SEARCH_MAX),
    flag: flag === "needsCost" || flag === "belowZero" || flag === "idle" ? flag : "all",
  };
  return [place, (next) => {
    const to = { ...place, ...next };
    const written = new URLSearchParams(params);
    const values = {
      section: to.section === "value" ? null : to.section, view: to.view === "needsCost" ? "needs-cost" : null, scope: to.allBranches ? "all" : null,
      period: to.period === "thisMonth" ? null : to.period, month: to.month === thisMonth ? null : to.month,
      q: to.search || null, show: to.flag === "all" ? null : to.flag,
    };
    for (const [name, value] of Object.entries(values)) {
      if (value === null) written.delete(name);
      else written.set(name, value);
    }
    router.replace(written.size ? `${VALUATION_PATH}?${written}` : VALUATION_PATH, { scroll: false, onlyWhileOn: VALUATION_PATH });
  }];
}

function CostFlags({ row, words }: { row: ItemRow; words: StockWords }) {
  const t = useTranslations("Commerce.stock.valuation.items");
  if (row.quantity >= 0 && !row.missingRows && !row.estimatedRows) return null;
  // A flag's units, or "used up" when its only rows are estimates already used up but still in the average.
  const flagUnits = (quantity: number) => quantity > 0 ? formatUnits(quantity, row, false, words) : t("usedUp");
  return (
    <span className="inline-flex flex-wrap gap-1">
      {row.quantity < 0 ? <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs font-medium text-red-800 dark:text-red-300">{t("filters.belowZero")}</span> : null}
      {row.missingRows > 0 ? <CostQualityFlag quality="missing" detail={flagUnits(row.missingQty)} /> : null}
      {row.estimatedRows > 0 ? <CostQualityFlag quality="estimated" detail={flagUnits(row.estimatedQty)} /> : null}
    </span>
  );
}

export function StockValuationView() {
  const t = useTranslations("Commerce.stock.valuation");
  const { current: branch } = useAdminBranch();
  const overview = useKeptQuery(api.commerce.stockValuation.overview, branch ? { branchId: branch.id } : "skip");
  const { notice, show, clear } = useNotice();
  const fullDate = useFullDate();
  // Someone who reads costs here gets the totals and the list with the overview instead of after it.
  const [{ section, view, allBranches, month, search, flag }] = useValuationPlace();
  const { role } = useStaffAccess();
  const mayRead = useMayReadCosts(branch?.id);
  const askEarly = useAskBeforePage();
  const askFor = mayRead && overview === undefined ? branch?.id : undefined;
  const everywhere = allBranches && role === "owner", items = section === "value" && view === "items" && !month, term = search.trim();
  useEffect(() => {
    if (askFor) askValuation(askEarly(), { branchId: askFor, ...(everywhere ? { allBranches: true } : {}) },
      items ? { ...(term ? { search: term } : {}), ...(flag !== "all" ? { flag } : {}) } : null);
  }, [askEarly, askFor, everywhere, items, term, flag]);

  if (!branch) return null;
  if (overview === undefined) return <SkeletonRows label={t("loading")} rows={4} />;
  if (!overview.canRead) {
    return <Callout tone="warning" title={t("noAccess.title")}>{t("noAccess.body", { branch: branch.name })}</Callout>;
  }
  const valued = overview.backfill?.state === "done";

  return (
    <div className="grid gap-5">
      <NoticeBar notice={notice} onClose={clear} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 className="font-serif text-xl font-semibold text-foreground">{t("title")}</h2>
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
        <ValuationNotStarted branchId={branch.id} isOwner={overview.isOwner} settingsRevision={overview.settingsRevision} onStarted={(message) => show(message, "success")} />
      )}
    </div>
  );
}

function StartedValuation({ overview, branchId, branchName, notify }: {
  overview: Overview; branchId: Id<"branches">; branchName: string; notify: (message: string, tone: "success" | "danger") => void;
}) {
  const t = useTranslations("Commerce.stock.valuation");
  const flags = useTranslations("Commerce.stock.costQuality");
  // The reports' period and month stay put across tab and branch switches.
  const [place, go] = useValuationPlace();
  const { section, view, allBranches, period, month } = place;
  const showNeedsCost = () => go({ section: "value", view: "needsCost" });
  const scope: ValuationScope = { branchId, ...(allBranches && overview.isOwner ? { allBranches: true } : {}) };
  const everywhere = Boolean(scope.allBranches);
  const backfill = overview.backfill;
  const valued = backfill?.state === "done";
  const totals = useValuationTotals(scope);
  const end = useMonthEnd(scope, valued ? month : null);
  const thisMonth = useResortBusinessDate().slice(0, 7);
  const locale = useLocale();
  const losses = useTranslations("Commerce.stock.losses");

  return (
    <div className="grid gap-4">
      {backfill?.stopped ? (
        <BackfillStopped variantsDone={backfill.variantsDone} isOwner={overview.isOwner} notify={notify} />
      ) : backfill && backfill.state !== "done" ? (
        <Callout tone="info" title={t("backfill.title")}>{t("backfill.body", { count: backfill.variantsDone })}</Callout>
      ) : null}
      {backfill?.oversized ? (
        <Callout tone="info" title={t("oversized.title")}>
          <span className="grid justify-items-start gap-2">
            <span>{t("oversized.body", { count: backfill.oversized })}</span>
            {section !== "value" || view !== "needsCost" ? (
              <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={showNeedsCost}>{flags("showNeedsCost")}</Button>
            ) : null}
          </span>
        </Callout>
      ) : null}
      {overview.pendingChange ? (
        <Callout tone="info" title={t("pendingChange.title")}>
          <MethodChange to={overview.pendingChange.to} effectiveAt={overview.pendingChange.effectiveAt} />
        </Callout>
      ) : null}

      {overview.isOwner ? (
        <SegmentedTabs
          id="valuation-scope"
          label={t("scope.label")}
          value={everywhere ? "all" : "branch"}
          onValueChange={(value) => go({ allBranches: value === "all" })}
          controls="valuation-scope-content"
          tabs={[{ value: "branch" as const, label: branchName }, { value: "all" as const, label: t("scope.all") }]}
        />
      ) : null}

      <div id="valuation-scope-content" className="grid gap-4">
        <div className="flex">
          <Select value={month ?? thisMonth} onValueChange={(value) => go({ month: value })}>
            <SelectTrigger aria-label={losses("month")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from({ length: LOSS_MONTHS_SHOWN }, (_, back) => shiftMonth(thisMonth, -back)).map((value) => (
                <SelectItem key={value} value={value}>{formatMonthSpan(value, value, locale)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ValuationFigures scope={scope} valued={valued} stopped={Boolean(backfill?.stopped)} month={month} totals={totals} end={end} />
        <SegmentedTabs
          id="valuation-section"
          label={t("sections.label")}
          value={section}
          onValueChange={(value) => go({ section: value })}
          tabs={[{ value: "value" as const, label: t("sections.value") }, { value: "margins" as const, label: t("sections.margins") }, { value: "losses" as const, label: t("sections.losses") }, { value: "used" as const, label: t("sections.used") }]}
        />
        {section === "margins" ? (
          <StockMarginsView scope={scope} period={period} onPeriodChange={(value) => go({ period: value })} onShowNeedsCost={showNeedsCost} isOwner={overview.isOwner} notify={notify} />
        ) : null}
        {section === "losses" ? <StockLossesView scope={scope} month={month} onShowNeedsCost={showNeedsCost} /> : null}
        {section === "used" ? <StockUsedView scope={scope} month={month} onShowNeedsCost={showNeedsCost} /> : null}
        {section === "value" ? (
          <div {...tabPanelProps("valuation-section", "value")} className="grid gap-4">
            <SegmentedTabs
              id="valuation-view"
              label={t("views.label")}
              variant="pill"
              value={view}
              onValueChange={(value) => go({ view: value })}
              tabs={[{ value: "items" as const, label: t("views.items") }, {
                value: "needsCost" as const,
                label: !month && totals.done && totals.needsCost ? <>{t("views.needsCost")} <span className="font-semibold text-amber-700 dark:text-amber-300">{formatNumber(totals.needsCost)}</span></> : t("views.needsCost"),
              }]}
            />
            {view === "items"
              ? month
                ? valued
                  ? <ValuationMonthEnd key={JSON.stringify([scope, month])} end={end} month={month} showBranch={everywhere} oversized={backfill?.oversized ?? 0} doneAt={backfill?.doneAt ?? null} />
                  : <Callout tone="info" title={t("backfill.title")}>{t("monthEnd.valuing")}</Callout>
                : <ItemList key={JSON.stringify(scope)} scope={scope} showBranch={everywhere} totals={totals} valued={valued} search={place.search} flag={place.flag} onFilter={go} />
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
  return <>{t("pendingChange.body", { method: t(`methods.${to}`), date: fullDate(effectiveAt) })}</>;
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

function ItemList({ scope, showBranch, totals, valued, search: kept, flag, onFilter }: {
  scope: ValuationScope; showBranch: boolean; totals: ValuationTotals; valued: boolean; search: string; flag: Flag; onFilter: (next: { search?: string; flag?: Flag }) => void;
}) {
  const t = useTranslations("Commerce.stock.valuation");
  const words = useStockWords();
  // What is typed shows at once; the URL keeps it for a reload or Back.
  const [search, setTyped] = useState(kept);
  const setSearch = (value: string) => {
    setTyped(value);
    onFilter({ search: value });
  };
  const setFlag = (value: Flag) => onFilter({ flag: value });
  const term = useDebounced(search.trim(), 200);
  const { results, status, loadMore } = useKeptPaginatedQuery(
    api.commerce.stockValuation.listItems,
    { ...scope, ...(term ? { search: term } : {}), ...(flag !== "all" ? { flag } : {}) },
    { initialNumItems: STOCK_PAGE_SIZE },
  );
  // "Not used for 90 days" is read after paging, so a page can come back short or empty.
  const filled = useFilledList({ active: flag === "idle", listKey: `${JSON.stringify(scope)}|${term}|${flag}`, count: results.length, status, loadMore });
  const filtered = Boolean(term || flag !== "all");
  const clearFilters = () => {
    setTyped("");
    onFilter({ search: "", flag: "all" });
  };

  // The list runs from the highest value down, so the first row is the full bar; a search keeps its own order.
  const top = Math.max(0, ...results.map((row) => row.value));

  return (
    <div {...tabPanelProps("valuation-view", "items")} className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-4 text-sm text-muted-foreground">
        <span className="tabular-nums">{totals.done ? t("items.heading", { count: totals.items }) : t("figures.counting")}</span>
        {/* While existing stock is still being valued, what is counted so far; the figure above waits for the rest. */}
        {totals.done && !valued ? <span className="tabular-nums">{t("stats.valueSoFar")} {formatStockCost(totals.value)}</span> : null}
        {showBranch && totals.done && totals.inTransit ? <span className="tabular-nums">{t("stats.inTransit")} {formatStockCost(totals.inTransit)}</span> : null}
        {totals.done && totals.belowZero ? (
          <span className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="sm" className="px-1 text-red-700 max-sm:min-h-11 pointer-coarse:min-h-11 dark:text-red-300" onClick={() => setFlag("belowZero")}>
              {t("stats.belowZero")} {formatNumber(totals.belowZero)}
            </Button>
            <InfoTip label={t("stats.aboutBelowZero")}>{t("stats.belowZeroInfo")}</InfoTip>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label={t("items.search")} placeholder={t("items.searchPlaceholder")} maxLength={SEARCH_MAX} className="sm:max-w-72" />
        <Select value={flag} onValueChange={(value) => setFlag(value as Flag)}>
          <SelectTrigger aria-label={t("items.filterLabel")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("items.filters.all")}</SelectItem>
            <SelectItem value="needsCost">{t("views.needsCost")}</SelectItem>
            <SelectItem value="belowZero">{t("items.filters.belowZero")}</SelectItem>
            <SelectItem value="idle">{t("items.filters.idle")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {status === "LoadingFirstPage" || (filled.looking && results.length === 0) ? (
          <SkeletonRows label={t("items.loading")} rows={5} />
        ) : results.length === 0 ? (
          <EmptyState compact action={filtered ? <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={clearFilters}>{t("items.clear")}</Button> : undefined}>
            {status === "CanLoadMore" ? t("items.loadMoreHint") : filtered ? t("items.noMatch") : t("items.none")}
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-border lg:hidden">
              {results.map((row) => (
                <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-4 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  <span className="text-right font-mono text-sm font-semibold tabular-nums">{formatStockCost(row.value)}</span>
                  <ValueBar value={row.value} top={top} className="col-span-2" />
                  <span className="col-span-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground wrap-anywhere">
                    {[showBranch ? row.branchName : null, formatPackQuantity(row.quantity, row, false, words), formatValuationUnitCost(row.value, row.quantity, row, words)].filter(Boolean).join(" · ")}
                    <IdleNote row={row} />
                    <CostFlags row={row} words={words} />
                  </span>
                </li>
              ))}
            </ul>
            <table className="hidden w-full table-fixed text-left text-sm lg:table">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  {(["item", ...(showBranch ? ["branch"] : []), "onHand", "unitCost", "value", "flags"] as const).map((column) => (
                    <th key={column} scope="col" className={cn("whitespace-nowrap px-3 py-2", column === "item" && "w-[28%]", column === "value" && "text-right")}>{t(`items.columns.${column}`)}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {results.map((row) => <ItemTableRow key={row.id} top={top} row={row} showBranch={showBranch} words={words} />)}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {status === "CanLoadMore" && !filled.looking ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" className="max-sm:h-11" onClick={() => flag === "idle" ? filled.more() : loadMore(STOCK_PAGE_SIZE)}>{t("items.loadMore")}</Button>
        </div>
      ) : null}
    </div>
  );
}

/** An item's share of the biggest value on the list, so the few that hold the money stand out. The number says the same. */
function ValueBar({ value, top, className }: { value: number; top: number; className?: string }) {
  if (top <= 0) return null;
  return (
    <span aria-hidden data-slot="value-bar" className={cn("block h-1", className)}>
      <span className="block h-full rounded-full bg-foreground/30" style={{ width: `${Math.max(0, Math.min(1, value / top)) * 100}%` }} />
    </span>
  );
}

/** On "Not used for 90 days": when the item was last used, as far back as is read. */
function IdleNote({ row }: { row: ItemRow }) {
  const t = useTranslations("Commerce.stock.valuation.items");
  if (row.lastUsedAt === undefined) return null;
  return <span className="font-medium text-foreground">{row.lastUsedAt === null ? t("neverUsed") : t("lastUsed", { date: staffDate(row.lastUsedAt) })}</span>;
}

function ItemTableRow({ row, top, showBranch, words }: { row: ItemRow; top: number; showBranch: boolean; words: StockWords }) {
  return (
    <tr>
      <td className="px-3 py-2">
        <span className="block font-medium wrap-anywhere">{row.itemLabel}</span>
        {row.sku ? <span className="block font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
      </td>
      {showBranch ? <td className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere">{row.branchName}</td> : null}
      <td className="px-3 py-2 text-xs"><span className="line-clamp-2 wrap-anywhere">{formatPackQuantity(row.quantity, row, false, words)}</span></td>
      <td className="px-3 py-2 text-xs text-muted-foreground"><span className="line-clamp-2 wrap-anywhere">{formatValuationUnitCost(row.value, row.quantity, row, words)}</span></td>
      <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-semibold tabular-nums">{formatStockCost(row.value)}<ValueBar value={row.value} top={top} className="mt-1 flex justify-end" /></td>
      <td className="px-3 py-2 text-xs"><IdleNote row={row} /><CostFlags row={row} words={words} /></td>
    </tr>
  );
}
