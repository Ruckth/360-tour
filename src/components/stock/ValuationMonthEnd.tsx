import { resortMonthWindow } from "convex/shared/commerce/stockMargins";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { tabPanelProps } from "@/components/ui/segmented-tabs";
import { toCsv } from "@/lib/admin/csv";
import { cn } from "@/lib/utils";
import { PHONE_LIST } from "./phone-list";
import { formatPackQuantity, formatStockCost } from "./purchase-pack";
import { useFullDate, useStockWords } from "./stock-words";
import type { MonthEnd, MonthEndItem } from "./valuation-totals";

/** Rows drawn before "Show more": the download always has them all. */
const SHOWN = 100;

/** The last day of a month, in the reader's words ("31 Dec 2026"). */
export function useMonthEndDate() {
  const fullDate = useFullDate();
  return (month: string) => fullDate(resortMonthWindow(month).to - 1);
}

/** The month-end list as a spreadsheet: every item, its quantity and value in baht, then the total. */
function download(name: string, header: string[], items: readonly MonthEndItem[], showBranch: boolean, words: { total: string; transit: string; notKnown: string; notFinal: string }, result: { value: number; transit: number }) {
  const line = (cells: (string | number)[], branch: string) => showBranch ? [branch, ...cells] : cells;
  const csv = toCsv([
    header,
    ...items.map((item) => line(
      [item.itemLabel, item.sku ?? "", item.unknown ? words.notKnown : item.quantity, item.stockUnit ?? "", item.unknown ? words.notKnown : item.value / 100, item.notFinal ? words.notFinal : ""],
      item.branchName,
    )),
    line([words.total, "", "", "", result.value / 100, ""], ""),
    ...(showBranch && result.transit ? [line([words.transit, "", "", "", result.transit / 100, ""], "")] : []),
  ]);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Stock › Valuation at the end of a past month: what each item was worth then, worked out from the value rows, with what
 * can't be known said beside it, and the same list to download.
 */
export function ValuationMonthEnd({ end, month, showBranch, oversized, doneAt }: {
  end: MonthEnd; month: string; showBranch: boolean; oversized: number; doneAt: number | null;
}) {
  const t = useTranslations("Commerce.stock.valuation.monthEnd");
  const items = useTranslations("Commerce.stock.valuation.items");
  const stats = useTranslations("Commerce.stock.valuation.stats");
  const sheet = useTranslations("Commerce.stock.valuation.sheet");
  const words = useStockWords();
  const date = useMonthEndDate()(month);
  const [shown, setShown] = useState(SHOWN);
  const { result } = end;
  if (!result) {
    return (
      <div {...tabPanelProps("valuation-view", "items")} className="grid gap-3">
        <p role="status" className="text-sm text-muted-foreground">{t("counting", { count: end.lines })}</p>
        <Card className={cn("overflow-hidden", PHONE_LIST)}><SkeletonRows label={items("loading")} rows={4} /></Card>
      </div>
    );
  }
  // Items the backfill couldn't rebuild start from a balance written when it ran: nothing is known of them before.
  const unrebuilt = doneAt !== null && resortMonthWindow(month).to <= doneAt ? Math.max(oversized, result.unknown) : result.unknown;

  return (
    <div {...tabPanelProps("valuation-view", "items")} className="grid gap-3">
      {result.later !== 0 ? (
        <Callout tone="info" title={t("laterTitle")}>{t("later", { amount: formatStockCost(result.later), date })}</Callout>
      ) : null}
      {unrebuilt > 0 ? <Callout tone="warning" title={t("unknownTitle")}>{t("unknown", { count: unrebuilt, date })}</Callout> : null}
      {result.unconfirmed > 0 ? <Callout tone="warning" title={t("unconfirmedTitle")}>{t("unconfirmed", { count: result.unconfirmed, date })}</Callout> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p className="text-sm text-muted-foreground">
          {[t("lines", { count: result.items.length }), showBranch ? t("inTransit", { amount: formatStockCost(result.transit) }) : null].filter(Boolean).join(" · ")}
        </p>
        <Button type="button" variant="ghost" className="max-sm:h-11" onClick={() => download(
          `stock-value-${month}.csv`,
          [...(showBranch ? [items("columns.branch")] : []), items("columns.item"), "SKU", items("columns.onHand"), sheet("unitOption"), items("columns.value"), t("note")],
          result.items, showBranch, { total: t("total"), transit: stats("inTransit"), notKnown: t("notKnown"), notFinal: t("notFinal") }, result,
        )}>{t("download")}</Button>
      </div>
      <Card className={cn("overflow-hidden", PHONE_LIST)}>
        {result.items.length === 0 ? <EmptyState compact>{t("none", { date })}</EmptyState> : (
          <ul className="divide-y divide-border">
            {result.items.slice(0, shown).map((item) => (
              <li key={item.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 px-3 py-2">
                <span className="text-sm font-medium wrap-anywhere">{item.itemLabel}</span>
                <span className="text-right">
                  <span className="block font-mono text-sm font-semibold tabular-nums">{item.unknown ? t("notKnown") : formatStockCost(item.value)}</span>
                  {item.notFinal ? <span className="block text-xs text-muted-foreground">{t("notFinal")}</span> : null}
                </span>
                <span className="col-span-2 text-xs text-muted-foreground wrap-anywhere">
                  {[showBranch ? item.branchName : null, item.sku, item.unknown ? null : formatPackQuantity(item.quantity, item, false, words)].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {result.items.length > shown ? (
        <div className="flex justify-center">
          <Button type="button" variant="ghost" className="max-sm:h-11" onClick={() => setShown(shown + SHOWN)}>{items("loadMore")}</Button>
        </div>
      ) : null}
    </div>
  );
}
