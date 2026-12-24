import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useLocale, useTranslations } from "use-intl";
import type { ReactNode } from "react";
import { StatStrip } from "@/components/ui/stat";
import { formatMonthSpan, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { formatStockCost } from "./purchase-pack";
import type { ValuationScope } from "./ValuationNeedsCost";

/** Whether the stock value covers every item: existing stock is valued, and the items fit one report. */
export const isWholeValue = (totals: { partial: boolean } | undefined, valued: boolean) => Boolean(totals && valued && !totals.partial);

/**
 * Stock value now, and this month's margin and net loss: the same queries, with the same arguments, as the tabs below,
 * so they can't say anything else. A figure that is still filling in or covers only part of its items shows "—" until
 * it is whole; its tab says why. One that rests on an estimated or missing cost says it isn't final.
 *
 * The month's two reports are asked once the value is in. Queries asked together arrive together, and the value is
 * asked with the open tab's own, so the reports the tab doesn't show wouldn't otherwise let its first rows through.
 */
export function ValuationFigures({ scope, valued }: { scope: ValuationScope; valued: boolean }) {
  const t = useTranslations("Commerce.stock.valuation");
  const margins = useTranslations("Commerce.stock.margins");
  const losses = useTranslations("Commerce.stock.losses");
  const locale = useLocale();
  const month = useResortBusinessDate().slice(0, 7);
  const totals = useQuery(api.commerce.stockValuation.totals, scope);
  const reports = totals !== undefined;
  // Handed back, not thrown: a report that fails leaves its figure empty, and its tab says why.
  const { data: margin, error: marginError } = useQueryStatus(api.commerce.stockMargins.margins, reports ? { ...scope, from: month, to: month } : "skip");
  const { data: loss, error: lossError } = useQueryStatus(api.commerce.stockMargins.losses, reports ? { ...scope, month } : "skip");
  const monthName = formatMonthSpan(month, month, locale);

  function figure(label: string, data: unknown, whole: boolean, final: boolean, value: () => ReactNode, when?: string, failed?: Error) {
    if (failed) return { label, value: "—", hint: [when, t("figures.loadFailed")].filter(Boolean).join(" · ") };
    if (data === undefined) return { label, value: "…", hint: when };
    if (!whole) return { label, value: "—", hint: [when, t("figures.incomplete")].filter(Boolean).join(" · ") };
    return { label, value: value(), hint: [when, final ? null : t("figures.notFinal")].filter(Boolean).join(" · ") || undefined };
  }
  const money = (amount: number, tone?: string) => <span className={cn("font-mono tabular-nums", tone)}>{formatStockCost(amount)}</span>;
  const net = loss?.started ? loss.totals.net : 0;
  const red = "text-red-700 dark:text-red-300";

  return (
    <StatStrip
      items={[
        {
          ...figure(t("stats.value"), totals, isWholeValue(totals, valued), !totals?.needsCost, () => money(totals?.value ?? 0)),
          info: t("stats.valueInfo"), infoLabel: t("stats.aboutValue"),
        },
        figure(margins("margin"), margin, Boolean(margin?.started && !margin.valuing && !margin.filling && !margin.stalled && !margin.partial),
          !(margin?.started && margin.totals.incomplete), () => money(margin?.started ? margin.totals.margin : 0, margin?.started && margin.totals.margin < 0 ? red : undefined), monthName, marginError),
        // More found than lost is a gain, not a negative loss, as on the Losses tab.
        figure(losses(net < 0 ? "netGain" : "net"), loss, Boolean(loss?.started && !loss.valuing && !loss.partial),
          !(loss?.started && loss.totals.estimated + loss.totals.missing > 0),
          () => money(Math.abs(net), net > 0 ? red : net < 0 ? "text-emerald-700 dark:text-emerald-300" : undefined), monthName, lossError),
      ]}
    />
  );
}
