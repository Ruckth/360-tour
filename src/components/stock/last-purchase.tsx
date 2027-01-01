import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { PurchasePack } from "convex/shared/commerce/stock";
import { Check } from "lucide-react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/shared/format";
import { packOf, stockUnitOf, type PackLine } from "./purchase-pack";
import { parseOptionalSatang } from "./stock-format";
import { useStockWords } from "./stock-words";

type LastPurchase = FunctionReturnType<typeof api.commerce.purchasingShortcuts.lastPurchases>[number];
export type LastPrice = NonNullable<LastPurchase["price"]>;
export type OrderSupplier = { id: Id<"suppliers">; name: string; leadTimeDays?: number };

/** The one supplier these items last came from, or the names to choose from when they came from several. */
export function lastSupplier(last: readonly LastPurchase[]): { supplier: OrderSupplier | null; choices: string[] } {
  const suppliers = new Map(last.flatMap(({ supplier }) => (supplier ? [[supplier.id, supplier] as const] : [])));
  if (suppliers.size === 1) return { supplier: [...suppliers.values()][0], choices: [] };
  return { supplier: null, choices: [...suppliers.values()].map((supplier) => supplier.name) };
}

const samePack = (a?: PurchasePack, b?: PurchasePack) => a?.size === b?.size && a?.label === b?.label;

/**
 * The item's last price as a button that fills in the price field, never filled in by itself: it becomes the stock cost.
 * A price for another pack than the one being ordered only shows, since it can't be used as it is.
 */
export function LastPriceButton({ price, line, costText, supplierName, onUse }: {
  price: LastPrice;
  line: PackLine;
  /** The price field's text. */
  costText: string;
  /** Who this order is for; the last price names its supplier when that was someone else. */
  supplierName?: string;
  onUse: (costText: string) => void;
}) {
  const t = useTranslations("Commerce.stock.purchasing.order");
  const words = useStockWords();
  const from = price.supplierName && price.supplierName !== supplierName ? price.supplierName : undefined;
  const label = (amount: string) => (from ? t("lastPriceFrom", { price: amount, supplier: from }) : t("lastPrice", { price: amount }));
  if (!samePack(price.pack, packOf(line))) {
    const per = price.pack?.label ?? stockUnitOf(line) ?? words.unit(1);
    return <p className="text-xs text-muted-foreground">{label(words.per(formatMoney(price.unitCost), per))}</p>;
  }
  const typed = parseOptionalSatang(costText);
  const used = typed.ok && typed.value === price.unitCost;
  return (
    <Button type="button" variant="secondary" size="sm" aria-pressed={used} onClick={() => onUse(used ? "" : (price.unitCost / 100).toString())}
      className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal text-left">
      {used ? <Check aria-hidden className="size-4" /> : null}
      <span className="min-w-0 wrap-anywhere">{label(formatMoney(price.unitCost))}</span>
    </Button>
  );
}
