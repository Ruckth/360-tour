import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { ButtonLink } from "@/components/ui/button";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { countsToReviewHref } from "./job-links";
import type { BalanceRow } from "./StockBalanceRow";

/** What a quick count posted, line by line. */
export type CountPosted = { lines: readonly { variantId: Id<"productVariants">; before: number; after: number }[] };

/** The items of a quick count that an open count round already holds: the server refuses them here, so they are counted there. */
export function useItemsInOpenCount(branchId: Id<"branches">, items: readonly BalanceRow[]) {
  const [variantIds] = useState(() => items.map((item) => item.variantId));
  const round = useQueryStatus(api.commerce.stockCount.itemsInOpenCount, variantIds.length ? { branchId, variantIds } : "skip").data ?? null;
  return useMemo(() => ({ round, held: new Set<string>(round?.variantIds) }), [round]);
}
type OpenRound = NonNullable<ReturnType<typeof useItemsInOpenCount>["round"]>;

export function OpenCountCallout({ round, items }: { round: OpenRound; items: readonly BalanceRow[] }) {
  const t = useTranslations("Commerce.stock.balances.count");
  return (
    <Callout tone="warning" role="status" title={t("inRound", { scope: round.scopeLabel })}
      action={<ButtonLink href={countsToReviewHref(round.sessionId)} size="sm" variant="outline" className="min-h-11 sm:min-h-9">{t("openRound")}</ButtonLink>}>
      {items.map((item) => `${item.productName} · ${item.label}`).join(", ")}
    </Callout>
  );
}
