import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { COUNT_OVER_REASONS, COUNT_SHORT_REASONS } from "convex/shared/commerce/stockCount";
import { useLocale, useTranslations } from "use-intl";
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
import { WorstCostFlag } from "./CostQualityFlag";
import { formatStockCost } from "./purchase-pack";
import { COUNT_COLUMN, MONEY_COLUMN, REPORT_LIST, REPORT_TABLE, TEXT_COLUMN } from "./report-table";
import { ADJUST_ADD_REASONS, ADJUST_REMOVE_REASONS, parseStockError, STOCK_ACTIVITY_REASONS } from "./stock-format";
import type { ValuationScope } from "./ValuationNeedsCost";

type Losses = Extract<FunctionReturnType<typeof api.commerce.stockMargins.losses>, { started: true }>;
type LossRow = Losses["rows"][number];

/** Months the picker offers: this one and the eleven before it. */
export const LOSS_MONTHS_SHOWN = 12;
/** Reason codes the app writes on adjustments, counts and corrections; anything else is a person's own words, shown as typed. */
const KNOWN_REASONS = new Set<string>([
  ...ADJUST_REMOVE_REASONS.map((reason) => reason.code), ...ADJUST_ADD_REASONS.map((reason) => reason.code),
  ...COUNT_SHORT_REASONS, ...COUNT_OVER_REASONS, ...Object.keys(STOCK_ACTIVITY_REASONS),
]);

function useReasonLabel() {
  const t = useTranslations("Commerce.stock.losses");
  return (row: Pick<LossRow, "kind" | "reasonCode">) => {
    if (row.reasonCode && KNOWN_REASONS.has(row.reasonCode)) return t(`reasons.${row.reasonCode}`);
    if (row.reasonCode) return row.reasonCode;
    return row.kind === "transfer_short" ? t("lostInTransit") : t("noReason");
  };
}

const netTone = (value: number) => cn("font-mono tabular-nums", value > 0 && "text-red-700 dark:text-red-300");

/**
 * Stock › Valuation › Losses: stock lost and found in one Bangkok month, by reason, valued as the movement log values
 * it. The month lives in the Valuation page (null: this month), so it stays put across tabs.
 */
export function StockLossesView({ scope, month: picked, onMonthChange, onShowNeedsCost }: {
  scope: ValuationScope; month: string | null; onMonthChange: (month: string) => void; onShowNeedsCost: () => void;
}) {
  const t = useTranslations("Commerce.stock.losses");
  const locale = useLocale();
  const monthLabel = (value: string) => formatMonthSpan(value, value, locale);
  const current = useResortBusinessDate().slice(0, 7);
  const month = picked ?? current;
  const months = Array.from({ length: LOSS_MONTHS_SHOWN }, (_, back) => shiftMonth(current, -back));
  const { data, error } = useQueryStatus(api.commerce.stockMargins.losses, { ...scope, month });
  const failure = useTranslations("Commerce.stock.valuation.figures");

  return (
    <div {...tabPanelProps("valuation-section", "losses")} className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Select value={month} onValueChange={onMonthChange}>
          <SelectTrigger aria-label={t("month")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            {months.map((value) => <SelectItem key={value} value={value}>{monthLabel(value)}</SelectItem>)}
          </SelectContent>
        </Select>
        <InfoTip label={t("aboutReport")}>{t("intro")}</InfoTip>
      </div>
      {error ? (
        <Callout tone="warning" role="alert" title={failure("loadFailed")}>{parseStockError(error, "").payload?.message ?? failure("reload")}</Callout>
      ) : data === undefined ? (
        <Card className="overflow-hidden"><SkeletonRows label={t("loading")} rows={4} /></Card>
      ) : !data.started ? (
        <Card><EmptyState>{t("notStarted")}</EmptyState></Card>
      ) : (
        <LossesReport data={data} monthName={monthLabel(month)} showBranch={Boolean(scope.allBranches)} onShowNeedsCost={onShowNeedsCost} />
      )}
    </div>
  );
}

function LossesReport({ data, monthName, showBranch, onShowNeedsCost }: { data: Losses; monthName: string; showBranch: boolean; onShowNeedsCost: () => void }) {
  const t = useTranslations("Commerce.stock.losses");
  const flags = useTranslations("Commerce.stock.costQuality");
  const reasonLabel = useReasonLabel();
  const { totals } = data;
  const incomplete = totals.estimated + totals.missing;
  const partial = !showBranch ? t("partial.branch", { date: monthName })
    : data.counted.length ? t("partial.some", { date: monthName, branch: data.counted.join(", ") }) : t("partial.all", { date: monthName });
  return (
    <>
      {data.partial ? <Callout tone="warning" title={t("partial.title")}>{partial}</Callout> : null}
      <StatStrip
        items={[
          { label: t("lost"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.lostValue)}</span>, info: t("lostInfo"), infoLabel: t("aboutLost") },
          { label: t("found"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.foundValue)}</span>, info: t("foundInfo"), infoLabel: t("aboutFound") },
          // More found than lost is a gain, not a negative loss.
          totals.net < 0
            ? { label: t("netGain"), value: <span className="font-mono tabular-nums text-emerald-700 dark:text-emerald-300">{formatStockCost(-totals.net)}</span> }
            : { label: t("net"), value: <span className={netTone(totals.net)}>{formatStockCost(totals.net)}</span> },
          { label: t("movements"), value: formatNumber(totals.movements) },
        ]}
      />
      {incomplete > 0 ? (
        <Callout tone="warning" title={t("incomplete.title")}>
          <span className="grid justify-items-start gap-2">
            <span>{t("incomplete.body", { count: incomplete })}</span>
            <Button type="button" variant="outline" size="sm" className="max-sm:h-11" onClick={onShowNeedsCost}>{flags("showNeedsCost")}</Button>
          </span>
        </Callout>
      ) : null}
      <Card className="overflow-hidden">
        {data.rows.length === 0 ? (
          <EmptyState compact>{t("empty", { date: monthName })}</EmptyState>
        ) : (
          <>
            <ul className={REPORT_LIST}>
              {data.rows.map((row) => (
                <li key={`${row.branchId}:${row.kind}:${row.reasonCode ?? ""}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{reasonLabel(row)}</span>
                  <span className={cn("text-right text-sm font-semibold", netTone(row.net))}>{formatStockCost(row.net)}</span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {[t(`kinds.${row.kind}`), showBranch ? row.branchName : null, t("movementCount", { count: row.movements })].filter(Boolean).join(" · ")}
                  </span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {t("lostFound", { lost: formatStockCost(row.lostValue), found: formatStockCost(row.foundValue) })}
                  </span>
                  {row.incomplete ? <span className="col-span-2"><WorstCostFlag row={row} /></span> : null}
                </li>
              ))}
            </ul>
            <table className={REPORT_TABLE}>
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2">{t("reason")}</th>
                  {showBranch ? <th scope="col" className={cn(TEXT_COLUMN, "px-3 py-2")}>{t("branch")}</th> : null}
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("lost")}</th>
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("found")}</th>
                  <th scope="col" className={cn(MONEY_COLUMN, "px-3 py-2 text-right")}>{t("netColumn")}</th>
                  <th scope="col" className={cn(COUNT_COLUMN, "px-3 py-2 text-right")}>{t("movements")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.rows.map((row) => (
                  <tr key={`${row.branchId}:${row.kind}:${row.reasonCode ?? ""}`}>
                    <td className="px-3 py-2">
                      <span className="block font-medium wrap-anywhere">{reasonLabel(row)}</span>
                      <span className="block text-xs text-muted-foreground wrap-anywhere">{t(`kinds.${row.kind}`)}</span>
                      {row.incomplete ? <span className="mt-1 block"><WorstCostFlag row={row} /></span> : null}
                    </td>
                    {showBranch ? <td className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere">{row.branchName}</td> : null}
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.lostValue)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.foundValue)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right font-semibold", netTone(row.net))}>{formatStockCost(row.net)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatNumber(row.movements)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </Card>
      <p className="text-xs text-muted-foreground">{t("reconcile")}</p>
    </>
  );
}
