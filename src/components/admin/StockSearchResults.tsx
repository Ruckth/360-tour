import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Package } from "lucide-react";
import { useTranslations } from "use-intl";
import { findItemHref } from "@/components/stock/job-links";
import Link from "@/platform/link";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { useStockBranch } from "./use-stock-branch";

type Item = FunctionReturnType<typeof api.commerce.stockSearch.items>[number];

/**
 * Stock items matching admin Search at the working branch, with the units on hand and on order; each opens Balances
 * searched for that item. Nothing shows, not even while loading, to someone without a stock role there.
 */
export function StockSearchResults({ text, onOpen }: { text: string; onOpen: () => void }) {
  const { branch } = useStockBranch();
  if (!branch) return null;
  return <Items key={`${branch.id}:${text}`} branchId={branch.id} text={text} onOpen={onOpen} />;
}

function Items({ branchId, text, onOpen }: { branchId: Id<"branches">; text: string; onOpen: () => void }) {
  const result = useQueryStatus(api.commerce.stockSearch.items, { branchId, search: text });
  if (result.status === "error") return <SearchFailed />;
  return result.data?.length ? <ItemList items={result.data} onOpen={onOpen} /> : null;
}

function SearchFailed() {
  const t = useTranslations("Commerce.stock.search");
  return <p role="alert" className="px-2 text-xs">{t("failed")}</p>;
}

function ItemList({ items, onOpen }: { items: Item[]; onOpen: () => void }) {
  const t = useTranslations("Commerce.stock.search");
  return (
    <section aria-label={t("heading")} className="grid">
      <h3 className="px-2 text-xs font-medium text-sidebar-foreground/70">{t("heading")}</h3>
      {items.map((item) => (
        <Link
          key={item.variantId}
          href={findItemHref(item.sku ?? item.productName)}
          className="flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring pointer-coarse:min-h-11"
          onClick={onOpen}
        >
          <Package aria-hidden="true" className="size-4 shrink-0" />
          <span className="grid min-w-0 flex-1">
            <span className="wrap-anywhere">{item.label ? `${item.productName} · ${item.label}` : item.productName}</span>
            <span className="text-xs text-sidebar-foreground/70">
              {t("onHand", { count: item.onHand })}{item.onOrder > 0 ? ` · ${t("onOrder", { count: item.onOrder })}` : ""}
            </span>
          </span>
        </Link>
      ))}
    </section>
  );
}
