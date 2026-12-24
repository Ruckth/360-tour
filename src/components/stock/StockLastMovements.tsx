import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useTranslations } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { ButtonLink } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { withSearch } from "@/platform/href";
import Link from "@/platform/link";
import { staffDateTime } from "@/shared/format/dates";
import { itemActivityHref, movementHref } from "./job-links";
import { formatUnits } from "./purchase-pack";
import { formatSignedDelta, MOVEMENT_KIND_META } from "./stock-format";
import type { BalanceRow } from "./StockBalanceRow";

const LAST = 5;

/** Why an item's on hand is what it is: its last movements, read only while this is open. */
export function StockLastMovements({ branchId, item, returnTo, onClose }: { branchId: Id<"branches">; item: BalanceRow; returnTo: string; onClose: () => void }) {
  const t = useTranslations("Commerce.stock.balances.movements");
  const { results, status } = usePaginatedQuery(api.commerce.stock.listActivity, { branchId, variantId: item.variantId }, { initialNumItems: LAST });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title", { quantity: formatUnits(item.onHand, item) })}</DialogTitle>
          <DialogDescription>{item.productName} · {item.label}</DialogDescription>
        </DialogHeader>
        {status === "LoadingFirstPage" ? <SkeletonRows label={t("loading")} rows={3} /> : results.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <ul className="-mx-2 divide-y divide-border">
            {results.map((movement) => {
              const kind = MOVEMENT_KIND_META[movement.kind].label;
              return (
                <li key={movement._id}>
                  <Link href={movementHref(movement._id)} className="flex min-h-11 items-start justify-between gap-3 rounded-md px-2 py-2 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span className="min-w-0">
                      <span className="block wrap-anywhere font-medium text-foreground">{movement.reason && movement.reason !== kind ? `${kind} · ${movement.reason}` : kind}</span>
                      <span className="block wrap-anywhere text-xs text-muted-foreground">{movement.actorLabel} · {staffDateTime(movement.createdAt)}</span>
                    </span>
                    <span className="shrink-0 text-right font-mono tabular-nums">
                      <span className={cn("block font-semibold", movement.delta < 0 ? "text-red-700 dark:text-red-300" : "text-emerald-700 dark:text-emerald-300")}>{formatSignedDelta(movement.delta)}</span>
                      <span className="block text-xs text-muted-foreground">{movement.before} → {movement.after}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        <ButtonLink href={withSearch(itemActivityHref(item.variantId), new URLSearchParams({ returnTo }))} variant="outline" className="min-h-11 justify-self-start">{t("all")}</ButtonLink>
      </DialogContent>
    </Dialog>
  );
}
