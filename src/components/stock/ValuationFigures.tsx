import { api } from "convex/_generated/api";
import { useLocale, useTranslations } from "use-intl";
import type { ReactNode } from "react";
import { InfoTip } from "@/components/ui/info-tip";
import type { StatStripItem } from "@/components/ui/stat";
import { formatMonthSpan, useResortBusinessDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { formatStockCost } from "./purchase-pack";
import type { ValuationScope } from "./ValuationNeedsCost";
import { useMonthEndDate } from "./ValuationMonthEnd";
import type { MonthEnd, ValuationTotals } from "./valuation-totals";

/**
 * Stock value, margin and net loss for one month (this one: the value now). The margin and loss use the same queries,
 * with the same arguments, as the tabs below, so they can't say anything else. The value shows only once every page of
 * it is counted; until then it says it is still counting. A figure that rests on an estimated or missing cost says it
 * isn't final.
 *
 * The month's two reports are asked once the value's first page is in. Queries asked together arrive together, and the
 * value is asked with the open tab's own, so the reports the tab doesn't show wouldn't otherwise let its first rows through.
 */
export function ValuationFigures({ scope, valued, stopped, month: past, totals, end }: {
  scope: ValuationScope; valued: boolean; stopped: boolean; month: string | null; totals: ValuationTotals; end: MonthEnd;
}) {
  const t = useTranslations("Commerce.stock.valuation");
  const margins = useTranslations("Commerce.stock.margins");
  const losses = useTranslations("Commerce.stock.losses");
  const locale = useLocale();
  const thisMonth = useResortBusinessDate().slice(0, 7);
  const month = past ?? thisMonth;
  const endDate = useMonthEndDate();
  const reports = totals.done || totals.rows > 0;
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
  /** The stock value, now or at the month's end: a whole number, or what it is waiting for. Never part of a sum. */
  function valueFigure() {
    const label = past ? t("figures.valueAt", { date: endDate(past) }) : t("stats.value");
    const waiting = (text: string, hint?: string) => ({ label, value: <span className="text-base">{text}</span>, hint });
    if (!valued) return waiting(stopped ? t("figures.incomplete") : t("figures.counting"));
    if (past) {
      if (!end.result) return waiting(t("figures.counting"), t("figures.countedSoFar", { count: end.lines }));
      const { value, unknown, unconfirmed } = end.result;
      return { label, value: money(value), hint: unknown || unconfirmed ? t("figures.notFinal") : undefined };
    }
    if (!totals.done) return waiting(t("figures.counting"), t("figures.countedSoFar", { count: totals.rows }));
    return { label, value: money(totals.value), hint: totals.needsCost ? t("figures.notFinal") : undefined };
  }
  const money = (amount: number, tone?: string) => <span className={cn("font-mono tabular-nums", tone)}>{formatStockCost(amount)}</span>;
  const net = loss?.started ? loss.totals.net : 0;
  const red = "text-red-700 dark:text-red-300";

  return (
    <FigureRow
      soft={t("figures.notFinal")} short={t("monthEnd.notFinal")}
      items={[
        { ...valueFigure(), info: t("stats.valueInfo"), infoLabel: t("stats.aboutValue") },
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

/** The figures side by side with no box round them; one that no longer fits goes to the next line. */
function FigureRow({ items, soft, short }: { items: readonly StatStripItem[]; soft: string; short: string }) {
  return (
    <dl data-slot="valuation-figures" className="flex flex-wrap gap-x-4 gap-y-3">
      {items.map((item) => (
        <div key={item.label} className="min-w-fit flex-1 basis-24">
          <dt className="flex min-h-5 items-center gap-1 text-xs text-muted-foreground">
            {item.label}
            {item.info ? <InfoTip label={item.infoLabel}>{item.info}</InfoTip> : null}
          </dt>
          <dd className="text-lg font-semibold leading-tight tabular-nums">{item.value}</dd>
          {item.hint ? (
            <dd className="w-0 min-w-full text-[11px] text-muted-foreground" title={item.hint}>
              {/* The full reason is read out and shown on hover; the line itself stays short. */}
              {item.hint.includes(soft) ? <><span aria-hidden>{item.hint.replace(soft, short)}</span><span className="sr-only">{item.hint}</span></> : item.hint}
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
