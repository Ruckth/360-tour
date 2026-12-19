import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { useTranslations } from "use-intl";
import { useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Card } from "@/components/ui/card";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatStrip } from "@/components/ui/stat";
import { formatNumber } from "@/shared/format";
import { useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { formatPackQuantity, formatStockCost } from "./purchase-pack";
import type { ValuationScope } from "./ValuationNeedsCost";

type Margins = Extract<FunctionReturnType<typeof api.commerce.stockMargins.margins>, { started: true }>;
type MarginRow = Margins["rows"][number];
type Period = "thisMonth" | "lastMonth" | "last3" | "last12";

const PERIODS: readonly Period[] = ["thisMonth", "lastMonth", "last3", "last12"];

/** The whole Bangkok months a period covers, ending this month (or last month). */
function periodMonths(period: Period, month: string) {
  if (period === "lastMonth") return { from: shiftMonth(month, -1), to: shiftMonth(month, -1) };
  const back = { thisMonth: 0, last3: 2, last12: 11 }[period];
  return { from: shiftMonth(month, -back), to: month };
}

/** "12.5%", or "—" when there was no revenue to divide by. */
const formatMarginPercent = (basisPoints: number | null) =>
  basisPoints === null ? "—" : formatNumber(basisPoints / 10_000, { style: "percent", maximumFractionDigits: 1 });

/** Whether a row's margin rests on a cost that isn't actual: missing outranks estimated. */
function MarginFlag({ row }: { row: Pick<MarginRow, "estimated" | "missing"> }) {
  const t = useTranslations("Commerce.stock.margins.flags");
  if (row.missing > 0) return <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{t("missing")}</span>;
  if (row.estimated > 0) return <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-medium text-sky-800 dark:text-sky-300">{t("estimated")}</span>;
  return null;
}

const signed = (value: number) => cn("font-mono tabular-nums", value < 0 && "text-red-700 dark:text-red-300");

/** Stock › Valuation › Margins: retail margin by item for whole Bangkok months, from the margins rollup. */
export function StockMarginsView({ scope }: { scope: ValuationScope }) {
  const t = useTranslations("Commerce.stock.margins");
  const month = useResortBusinessDate().slice(0, 7);
  const [period, setPeriod] = useState<Period>("thisMonth");
  const data = useQuery(api.commerce.stockMargins.margins, { ...scope, ...periodMonths(period, month) });

  return (
    <div {...tabPanelProps("valuation-section", "margins")} className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Select value={period} onValueChange={(value) => setPeriod(value as Period)}>
          <SelectTrigger aria-label={t("period")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            {PERIODS.map((value) => <SelectItem key={value} value={value}>{t(`periods.${value}`)}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="min-w-0 flex-1 text-xs text-muted-foreground sm:min-w-64">{scope.allBranches ? t("introAll") : t("intro")}</p>
      </div>
      {data === undefined ? (
        <Card className="overflow-hidden"><SkeletonRows label={t("loading")} rows={4} /></Card>
      ) : !data.started ? (
        <Card><EmptyState>{t("notStarted")}</EmptyState></Card>
      ) : (
        <MarginsReport data={data} />
      )}
    </div>
  );
}

function MarginsReport({ data }: { data: Margins }) {
  const t = useTranslations("Commerce.stock.margins");
  const { totals } = data;
  return (
    <>
      {data.filling ? <Callout tone="info" title={t("filling.title")}>{t("filling.body")}</Callout> : null}
      {data.partial ? <Callout tone="warning" title={t("partial.title")}>{t("partial.body")}</Callout> : null}
      <StatStrip
        items={[
          { label: t("revenue"), value: formatStockCost(totals.revenue), info: t("revenueInfo"), infoLabel: t("aboutRevenue") },
          { label: t("cost"), value: formatStockCost(totals.cost), info: t("costInfo"), infoLabel: t("aboutCost") },
          { label: t("margin"), value: <span className={signed(totals.margin)}>{formatStockCost(totals.margin)}</span> },
          { label: t("marginPercent"), value: <span className={signed(totals.margin)}>{formatMarginPercent(totals.marginBp)}</span> },
        ]}
      />
      {totals.incomplete ? (
        <Callout tone="warning" title={t("incomplete.title")}>
          {t("incomplete.body", { count: totals.incompleteItems })}
        </Callout>
      ) : null}
      <Card className="overflow-hidden">
        {data.rows.length === 0 ? (
          <EmptyState compact>{t("empty")}</EmptyState>
        ) : (
          <>
            <ul className="divide-y lg:hidden">
              {data.rows.map((row) => (
                <li key={row.variantId} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{row.itemLabel}</span>
                  <span className={cn("text-right text-sm font-semibold", signed(row.margin))}>{formatStockCost(row.margin)}</span>
                  <span className="text-xs text-muted-foreground wrap-anywhere">
                    {t("rowSummary", { quantity: formatPackQuantity(row.units, row), amount: formatStockCost(row.revenue), total: formatStockCost(row.cost) })}
                  </span>
                  <span className={cn("text-right text-xs", signed(row.margin))}>{formatMarginPercent(row.marginBp)}</span>
                  {row.incomplete ? <span className="col-span-2"><MarginFlag row={row} /></span> : null}
                </li>
              ))}
            </ul>
            <table className="hidden w-full table-fixed text-left text-sm lg:table">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-[28%] px-3 py-2">{t("item")}</th>
                  <th scope="col" className="px-3 py-2">{t("unitsSold")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("revenue")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("cost")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("margin")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("marginPercent")}</th>
                  <th scope="col" className="px-3 py-2">{t("flags.label")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.rows.map((row) => (
                  <tr key={row.variantId}>
                    <td className="px-3 py-2">
                      <span className="block font-medium wrap-anywhere">{row.itemLabel}</span>
                      {row.sku ? <span className="block font-mono text-xs text-muted-foreground wrap-anywhere">{row.sku}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-xs"><span className="line-clamp-2 wrap-anywhere">{formatPackQuantity(row.units, row)}</span></td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.revenue)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.cost)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right font-semibold", signed(row.margin))}>{formatStockCost(row.margin)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right", signed(row.margin))}>{formatMarginPercent(row.marginBp)}</td>
                    <td className="px-3 py-2"><MarginFlag row={row} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
      {data.hidden > 0 ? <p className="text-xs text-muted-foreground">{t("more", { count: data.rows.length, n: data.hidden })}</p> : null}
    </>
  );
}
