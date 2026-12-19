import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { shiftMonth } from "convex/shared/calendar";
import { useLocale, useTranslations } from "use-intl";
import { useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Card } from "@/components/ui/card";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatStrip } from "@/components/ui/stat";
import { formatNumber } from "@/shared/format";
import { formatDate, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { formatStockCost } from "./purchase-pack";
import type { ValuationScope } from "./ValuationNeedsCost";

type Losses = Extract<FunctionReturnType<typeof api.commerce.stockMargins.losses>, { started: true }>;
type LossRow = Losses["rows"][number];

/** Months the picker offers: this one and the eleven before it. */
const MONTHS_SHOWN = 12;
/** Reason codes the app writes on losses and finds; anything else is a person's own words, shown as typed. */
const KNOWN_REASONS = new Set([
  "damaged", "expired", "lost", "found", "other", "unrecorded_use", "entry_error", "verified_count", "count_variance", "verified_lot_count", "correction",
]);

/** "December 2026" in the reader's language (the Thai calendar in Thai). */
function useMonthLabel() {
  const locale = useLocale();
  return (month: string) => formatDate(`${month}-01`, { style: "monthYear", locale });
}

function useReasonLabel() {
  const t = useTranslations("Commerce.stock.losses");
  return (row: Pick<LossRow, "kind" | "reasonCode">) => {
    if (row.reasonCode && KNOWN_REASONS.has(row.reasonCode)) return t(`reasons.${row.reasonCode}`);
    if (row.reasonCode) return row.reasonCode;
    return row.kind === "transfer_short" ? t("lostInTransit") : t("noReason");
  };
}

function LossFlag({ row }: { row: Pick<LossRow, "estimated" | "missing"> }) {
  const t = useTranslations("Commerce.stock.margins.flags");
  if (row.missing > 0) return <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">{t("missing")}</span>;
  if (row.estimated > 0) return <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-xs font-medium text-sky-800 dark:text-sky-300">{t("estimated")}</span>;
  return null;
}

const netTone = (value: number) => cn("font-mono tabular-nums", value > 0 && "text-red-700 dark:text-red-300");

/** Stock › Valuation › Losses: stock lost and found in one Bangkok month, by reason, priced by the valuation layers. */
export function StockLossesView({ scope }: { scope: ValuationScope }) {
  const t = useTranslations("Commerce.stock.losses");
  const monthLabel = useMonthLabel();
  const current = useResortBusinessDate().slice(0, 7);
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? current;
  const months = Array.from({ length: MONTHS_SHOWN }, (_, back) => shiftMonth(current, -back));
  const data = useQuery(api.commerce.stockMargins.losses, { ...scope, month });

  return (
    <div {...tabPanelProps("valuation-section", "losses")} className="grid gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Select value={month} onValueChange={setPicked}>
          <SelectTrigger aria-label={t("month")} className="max-sm:h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            {months.map((value) => <SelectItem key={value} value={value}>{monthLabel(value)}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="min-w-0 flex-1 text-xs text-muted-foreground sm:min-w-64">{t("intro")}</p>
      </div>
      {data === undefined ? (
        <Card className="overflow-hidden"><SkeletonRows label={t("loading")} rows={4} /></Card>
      ) : !data.started ? (
        <Card><EmptyState>{t("notStarted")}</EmptyState></Card>
      ) : (
        <LossesReport data={data} monthName={monthLabel(month)} showBranch={Boolean(scope.allBranches)} />
      )}
    </div>
  );
}

function LossesReport({ data, monthName, showBranch }: { data: Losses; monthName: string; showBranch: boolean }) {
  const t = useTranslations("Commerce.stock.losses");
  const reasonLabel = useReasonLabel();
  const { totals } = data;
  const incomplete = totals.estimated + totals.missing;
  return (
    <>
      {data.partial ? (
        <Callout tone="warning" title={t("partial.title")}>{showBranch ? t("partial.all", { date: monthName }) : t("partial.branch", { date: monthName })}</Callout>
      ) : null}
      <StatStrip
        items={[
          { label: t("lost"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.lostValue)}</span>, info: t("lostInfo"), infoLabel: t("aboutLost") },
          { label: t("found"), value: <span className="font-mono tabular-nums">{formatStockCost(totals.foundValue)}</span>, info: t("foundInfo"), infoLabel: t("aboutFound") },
          { label: t("net"), value: <span className={netTone(totals.net)}>{formatStockCost(totals.net)}</span> },
          { label: t("movements"), value: formatNumber(totals.movements) },
        ]}
      />
      {incomplete > 0 ? <Callout tone="warning" title={t("incomplete.title")}>{t("incomplete.body", { count: incomplete })}</Callout> : null}
      <Card className="overflow-hidden">
        {data.rows.length === 0 ? (
          <EmptyState compact>{t("empty", { date: monthName })}</EmptyState>
        ) : (
          <>
            <ul className="divide-y lg:hidden">
              {data.rows.map((row) => (
                <li key={`${row.branchId}:${row.kind}:${row.reasonCode ?? ""}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                  <span className="text-sm font-medium wrap-anywhere">{reasonLabel(row)}</span>
                  <span className={cn("text-right text-sm font-semibold", netTone(row.net))}>{formatStockCost(row.net)}</span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {[t(`kinds.${row.kind}`), showBranch ? row.branchName : null, t("movementCount", { count: row.movements })].filter(Boolean).join(" · ")}
                  </span>
                  <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                    {t("lostFound", { amount: formatStockCost(row.lostValue), total: formatStockCost(row.foundValue) })}
                  </span>
                  {row.incomplete ? <span className="col-span-2"><LossFlag row={row} /></span> : null}
                </li>
              ))}
            </ul>
            <table className="hidden w-full table-fixed text-left text-sm lg:table">
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-[24%] px-3 py-2">{t("reason")}</th>
                  <th scope="col" className="px-3 py-2">{t("kind")}</th>
                  {showBranch ? <th scope="col" className="px-3 py-2">{t("branch")}</th> : null}
                  <th scope="col" className="px-3 py-2 text-right">{t("lost")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("found")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("net")}</th>
                  <th scope="col" className="px-3 py-2 text-right">{t("movements")}</th>
                  <th scope="col" className="px-3 py-2">{t("flags")}</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.rows.map((row) => (
                  <tr key={`${row.branchId}:${row.kind}:${row.reasonCode ?? ""}`}>
                    <td className="px-3 py-2 font-medium wrap-anywhere">{reasonLabel(row)}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere">{t(`kinds.${row.kind}`)}</td>
                    {showBranch ? <td className="px-3 py-2 text-xs text-muted-foreground wrap-anywhere">{row.branchName}</td> : null}
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.lostValue)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums">{formatStockCost(row.foundValue)}</td>
                    <td className={cn("whitespace-nowrap px-3 py-2 text-right font-semibold", netTone(row.net))}>{formatStockCost(row.net)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatNumber(row.movements)}</td>
                    <td className="px-3 py-2"><LossFlag row={row} /></td>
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
