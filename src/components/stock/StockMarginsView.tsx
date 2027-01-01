import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { useLocale, useTranslations } from "use-intl";
import { useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { InfoTip } from "@/components/ui/info-tip";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatStrip } from "@/components/ui/stat";
import { formatNumber } from "@/shared/format";
import { formatMonthSpan, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { PHONE_LIST } from "./phone-list";
import { WorstCostFlag } from "./CostQualityFlag";
import { formatPackQuantity, formatStockCost } from "./purchase-pack";
import { COUNT_COLUMN, MONEY_COLUMN, REPORT_LIST, REPORT_TABLE } from "./report-table";
import { parseStockError } from "./stock-format";
import { useStockWords } from "./stock-words";
import type { ValuationScope } from "./ValuationNeedsCost";

type Margins = Extract<FunctionReturnType<typeof api.commerce.stockMargins.margins>, { started: true }>;
export type Period = "thisMonth" | "lastMonth" | "last3" | "last12";
type Months = { from: string; to: string };
type Notify = (message: string, tone: "success" | "danger") => void;

export const PERIODS: readonly Period[] = ["thisMonth", "lastMonth", "last3", "last12"];

/** The whole Bangkok months a period covers: this month and the ones before it (to date), or last month alone. */
function periodMonths(period: Period, month: string): Months {
  if (period === "lastMonth") return { from: shiftMonth(month, -1), to: shiftMonth(month, -1) };
  const back = { thisMonth: 0, last3: 2, last12: 11 }[period];
  return { from: shiftMonth(month, -back), to: month };
}

/** "12.5%", or "—" when there was no revenue to divide by. */
const formatMarginPercent = (basisPoints: number | null) =>
  basisPoints === null ? "—" : formatNumber(basisPoints / 10_000, { style: "percent", maximumFractionDigits: 1 });

const signed = (value: number) => cn("font-mono tabular-nums", value < 0 && "text-red-700 dark:text-red-300");

/**
 * Stock › Valuation › Margins: retail margin by item for whole Bangkok months, from the margins rollup. The period
 * lives in the Valuation page, so it stays put across tabs.
 */
export function StockMarginsView({ scope, period, onPeriodChange, onShowNeedsCost, isOwner, notify }: {
  scope: ValuationScope; period: Period; onPeriodChange: (period: Period) => void; onShowNeedsCost: () => void; isOwner: boolean; notify: Notify;
}) {
  const t = useTranslations("Commerce.stock.margins");
  const locale = useLocale();
  const current = useResortBusinessDate().slice(0, 7);
  const months = periodMonths(period, current);
  const { data, error } = useQueryStatus(api.commerce.stockMargins.margins, { ...scope, ...months });
  const failure = useTranslations("Commerce.stock.valuation.figures");
  const span = formatMonthSpan(months.from, months.to, locale);

  return (
    <div {...tabPanelProps("valuation-section", "margins")} className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Select value={period} onValueChange={(value) => onPeriodChange(value as Period)}>
          <SelectTrigger aria-label={t("period")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PERIODS.map((value) => <SelectItem key={value} value={value}>{t(`periods.${value}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground" data-testid="margins-months">
          {months.to === current ? t("toDate", { date: span }) : span}
        </span>
        <InfoTip label={t("aboutReport")}>{scope.allBranches ? t("introAll") : t("intro")}</InfoTip>
      </div>
      {error ? (
        <Callout tone="warning" role="alert" title={failure("loadFailed")}>{parseStockError(error, "").payload?.message ?? failure("reload")}</Callout>
      ) : data === undefined ? (
        <Card className={cn("overflow-hidden", PHONE_LIST)}><SkeletonRows label={t("loading")} rows={4} /></Card>
      ) : !data.started ? (
        <Card><EmptyState>{t("notStarted")}</EmptyState></Card>
      ) : (
        <MarginsReport data={data} months={months} everywhere={Boolean(scope.allBranches)} onShowNeedsCost={onShowNeedsCost} isOwner={isOwner} notify={notify} />
      )}
    </div>
  );
}

function MarginsReport({ data, months, everywhere, onShowNeedsCost, isOwner, notify }: {
  data: Margins; months: Months; everywhere: boolean; onShowNeedsCost: () => void; isOwner: boolean; notify: Notify;
}) {
  const t = useTranslations("Commerce.stock.margins");
  const flags = useTranslations("Commerce.stock.costQuality");
  const words = useStockWords();
  const locale = useLocale();
  const { totals } = data;
  const partial = data.covered
    ? t("partial.months", { max: data.limit, date: formatMonthSpan(data.covered.from, data.covered.to, locale) })
    : t("partial.month", { max: data.limit, date: formatMonthSpan(months.from, months.from, locale) });
  return (
    <>
      {data.stalled ? <BackfillStalled isOwner={isOwner} notify={notify} />
        : data.filling ? <Callout tone="info" title={t("filling.title")}>{t("filling.body")}</Callout> : null}
      {data.partial ? <Callout tone="warning" title={t("partial.title")}>{everywhere ? `${partial} ${t("partial.branch")}` : partial}</Callout> : null}
      <StatStrip
        items={[
          { label: t("revenue"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.revenue)}</span>, info: t("revenueInfo"), infoLabel: t("aboutRevenue") },
          { label: t("cost"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.cost)}</span>, info: t("costInfo"), infoLabel: t("aboutCost") },
          { label: t("margin"), value: <span className={signed(totals.margin)}>{formatStockCost(totals.margin)}</span> },
          { label: t("marginPercent"), value: <span className={signed(totals.margin)}>{formatMarginPercent(totals.marginBp)}</span> },
        ]}
      />
      {totals.incomplete ? (
        <Callout tone="warning" title={t("incomplete.title")}>
          <span className="grid justify-items-start gap-2">
            <span>{t("incomplete.body", { count: totals.incompleteItems })}</span>
            <Button type="button" variant="ghost" size="sm" className="max-sm:h-11" onClick={onShowNeedsCost}>{flags("showNeedsCost")}</Button>
          </span>
        </Callout>
      ) : null}
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {data.rows.length === 0 ? (
          <EmptyState compact>{t("empty")}</EmptyState>
        ) : (
          <>
            <ul className={REPORT_LIST}>
              {data.rows.map((row) => (
                <li key={row.variantId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  <span className={cn("text-right text-sm font-semibold", signed(row.margin))}>{formatStockCost(row.margin)}</span>
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {t("rowSummary", { quantity: formatPackQuantity(row.units, row, false, words), revenue: formatStockCost(row.revenue), cost: formatStockCost(row.cost) })}
                  </span>
                  <span className={cn("text-right text-xs", signed(row.margin))}>{formatMarginPercent(row.marginBp)}</span>
                  {row.incomplete ? <span className="col-span-2"><WorstCostFlag row={row} /></span> : null}
                </li>
              ))}
            </ul>
            <table className={REPORT_TABLE}>
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">{t("item")}</th>
                  <th scope="col" className={cn(COUNT_COLUMN, "px-3 py-2")}>{t("unitsSold")}</th>
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("revenue")}</th>
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("cost")}</th>
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("margin")}</th>
                  <th scope="col" className={cn(COUNT_COLUMN, "px-3 py-2 text-right")}>{t("marginPercent")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.rows.map((row) => (
                  <tr key={row.variantId}>
                    <td className="px-3 py-2">
                      <span className="block font-medium wrap-anywhere">{row.itemLabel}</span>
                      {row.sku ? <span className="block font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
                      {row.incomplete ? <span className="mt-1 block"><WorstCostFlag row={row} /></span> : null}
                    </td>
                    <td className="px-3 py-2 text-xs"><span className="line-clamp-2 wrap-anywhere">{formatPackQuantity(row.units, row, false, words)}</span></td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.revenue)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.cost)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right font-semibold", signed(row.margin))}>{formatStockCost(row.margin)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right", signed(row.margin))}>{formatMarginPercent(row.marginBp)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {data.hidden > 0 ? <p className="text-xs text-muted-foreground">{t("more", { count: data.rows.length, n: data.hidden })}</p> : null}
      <p className="text-xs text-muted-foreground">{t("pickups")}</p>
    </>
  );
}

/** Adding past sales stopped (a run failed, or it never started): the owner's Resume, or who to ask. */
function BackfillStalled({ isOwner, notify }: { isOwner: boolean; notify: Notify }) {
  const t = useTranslations("Commerce.stock.margins.stalled");
  const resume = useMutation(api.commerce.stockMargins.resume);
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
        <span>{isOwner ? t("owner") : t("ask")}</span>
        {isOwner ? <Button type="button" size="sm" className="max-sm:h-11" disabled={busy} onClick={() => void onResume()}>{t("resume")}</Button> : null}
      </span>
    </Callout>
  );
}
