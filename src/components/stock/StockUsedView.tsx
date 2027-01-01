import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { useLocale, useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { BarList } from "@/components/ui/bar-list";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { formatMonthSpan, useResortBusinessDate } from "@/shared/format/dates";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { WorstCostFlag } from "./CostQualityFlag";
import { formatStockCost, formatUnits } from "./purchase-pack";
import { parseStockError } from "./stock-format";
import { useStockWords } from "./stock-words";
import type { ValuationScope } from "./ValuationNeedsCost";

type Used = Extract<FunctionReturnType<typeof api.commerce.stockMargins.used>, { started: true }>;

/**
 * Stock › Valuation › Used in treatments: what the visits of one Bangkok month used up, by item, valued as Losses values
 * what was lost. The month is the one picked at the top of the Valuation page (null: this month).
 */
export function StockUsedView({ scope, month: picked, onShowNeedsCost }: { scope: ValuationScope; month: string | null; onShowNeedsCost: () => void }) {
  const t = useTranslations("Commerce.stock.used");
  const failure = useTranslations("Commerce.stock.valuation.figures");
  const locale = useLocale();
  const current = useResortBusinessDate().slice(0, 7);
  const month = picked ?? current;
  const monthName = formatMonthSpan(month, month, locale);
  const { data, error } = useQueryStatus(api.commerce.stockMargins.used, { ...scope, month });

  return (
    <div {...tabPanelProps("valuation-section", "used")} className="grid gap-4">
      {error ? (
        <Callout tone="warning" role="alert" title={failure("loadFailed")}>{parseStockError(error, "").payload?.message ?? failure("reload")}</Callout>
      ) : data === undefined ? <SkeletonRows label={t("loading")} rows={4} />
        : !data.started ? <p className="text-sm text-muted-foreground">{t("notStarted")}</p>
        : <UsedReport data={data} monthName={monthName} showBranch={Boolean(scope.allBranches)} onShowNeedsCost={onShowNeedsCost} />}
    </div>
  );
}

function UsedReport({ data, monthName, showBranch, onShowNeedsCost }: { data: Used; monthName: string; showBranch: boolean; onShowNeedsCost: () => void }) {
  const t = useTranslations("Commerce.stock.used");
  const losses = useTranslations("Commerce.stock.losses");
  const valuation = useTranslations("Commerce.stock.valuation");
  const flags = useTranslations("Commerce.stock.costQuality");
  const words = useStockWords();
  const partial = !showBranch ? losses("partial.branch", { date: monthName })
    : data.counted.length ? losses("partial.some", { date: monthName, branch: data.counted.join(", ") }) : losses("partial.all", { date: monthName });
  return (
    <>
      {data.partial ? <Callout tone="warning" title={losses("partial.title")}>{partial}</Callout> : null}
      {data.valuing ? <Callout tone="info" title={valuation("backfill.title")}>{valuation("monthEnd.valuing")}</Callout> : null}
      <dl>
        <dt className="flex items-center gap-1 text-sm text-muted-foreground">{t("total", { date: monthName })} <InfoTip label={t("about")}>{t("intro")}</InfoTip></dt>
        <dd className="text-2xl font-semibold tabular-nums">{formatStockCost(data.total)}</dd>
      </dl>
      {data.noCost.length ? (
        <div className="grid justify-items-start text-sm">
          <p className="wrap-anywhere">{t("noCost", { items: data.noCost.join(", ") })}</p>
          <Button type="button" variant="ghost" className="-ms-4 min-h-11" onClick={onShowNeedsCost}>{flags("showNeedsCost")}</Button>
        </div>
      ) : null}
      {data.rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty", { date: monthName })}</p> : (
        <BarList label={t("items")} rows={data.rows.map((row) => ({
          key: row.variantId, label: row.itemLabel, amount: row.value,
          // With no known cost at all there is no amount to write, and never ฿0.
          value: row.missing && !row.value ? <WorstCostFlag row={row} /> : formatStockCost(row.value),
          note: <span className="flex flex-wrap items-center gap-2">{formatUnits(row.units, row, true, words)}{row.value ? <WorstCostFlag row={row} /> : null}</span>,
        }))} />
      )}
      {data.hidden ? <p className="text-xs text-muted-foreground">{t("more", { count: data.hidden })}</p> : null}
    </>
  );
}
