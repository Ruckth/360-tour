import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CostMethod } from "convex/shared/commerce/stockCost";
import { useTranslations } from "use-intl";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/shared/format";
import { EACH, methodResult, SOLD } from "./cost-method-example";

/** Prices of the example when nothing here has come in at two prices yet, in satang. */
const SAMPLE = [100_00, 120_00] as const;
const OLDER = "bg-sky-600 dark:bg-sky-400";
const NEWER = "bg-orange-500 dark:bg-orange-400";

/**
 * The two cost methods as a picture: two deliveries of the same item at different prices, three units sold. Which
 * units the sale takes, what it costs and what is left change with the method. The prices are one of the branch's own
 * items when it has one, else an example.
 */
export function CostMethodPicture({ branchId, method }: { branchId: Id<"branches">; method: CostMethod }) {
  const t = useTranslations("Commerce.stock.valuation.picture");
  const own = useQuery(api.commerce.stockValuation.methodExample, { branchId });
  const costs = own ? [own.deliveries[0].cost, own.deliveries[1].cost] as const : SAMPLE;
  const { used, left, average } = methodResult(method, costs);
  const name = own && (own.label === "Standard" ? own.item : `${own.item} · ${own.label}`);
  return (
    <figure className="grid gap-3 border-y border-border py-3">
      <figcaption className="text-xs text-muted-foreground wrap-anywhere">{own === undefined ? "\u00a0" : name ? t("own", { item: name }) : t("sample")}</figcaption>
      <div className="grid grid-cols-2 gap-4">
        {costs.map((cost, delivery) => (
          <div key={delivery} className="grid content-start gap-1.5">
            <span className="text-xs text-muted-foreground">{t(delivery ? "second" : "first")}</span>
            <span aria-hidden className="flex gap-1">
              {Array.from({ length: EACH }, (_, unit) => {
                const sold = method === "fifo" ? delivery === 0 && unit < SOLD : false;
                return <span key={unit} data-sold={sold || undefined} className={cn("size-5 rounded-sm transition-opacity motion-reduce:transition-none", method === "average" ? "bg-linear-to-br from-sky-600 to-orange-500 dark:from-sky-400 dark:to-orange-400" : delivery ? NEWER : OLDER, sold && "opacity-25")} />;
              })}
            </span>
            <span className="text-sm tabular-nums">{t("each", { count: EACH, price: formatMoney(cost) })}</span>
          </div>
        ))}
      </div>
      <dl aria-live="polite" className="grid grid-cols-2 gap-4 text-sm">
        <div>
          <dt className="text-xs text-muted-foreground">{t("sell", { count: SOLD })}</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatMoney(used)}</dd>
          <dd className="text-xs tabular-nums text-muted-foreground">{SOLD} × {formatMoney(average ?? costs[0])}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("left", { count: EACH * 2 - SOLD })}</dt>
          <dd className="text-lg font-semibold tabular-nums">{formatMoney(left)}</dd>
          <dd className="text-xs tabular-nums text-muted-foreground">{average === null
            ? `${EACH - SOLD} × ${formatMoney(costs[0])} + ${EACH} × ${formatMoney(costs[1])}` : `${EACH * 2 - SOLD} × ${formatMoney(average)}`}</dd>
        </div>
      </dl>
    </figure>
  );
}
