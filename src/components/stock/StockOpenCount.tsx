import { useQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMemo } from "react";
import { useTranslations } from "use-intl";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { ButtonLink } from "@/components/ui/button";
import { countsToReviewHref } from "./job-links";
import { STOCK_MAX_LINES } from "./stock-format";
import type { BalanceRow } from "./StockBalanceRow";

/** What a quick count posted, line by line. */
export type CountPosted = { lines: readonly { variantId: Id<"productVariants">; before: number; after: number }[] };

type OpenRound = NonNullable<FunctionReturnType<typeof api.commerce.stockCount.itemsInOpenCount>>;

/**
 * The items of a quick count that an open count round already holds: the server refuses them here, so they are counted
 * there. It asks about every item given, 50 at a time, so they can be left out before a sheet is cut to its 50 lines.
 * A lookup that fails leaves nothing out: the server still refuses those items at the post.
 */
export function useItemsInOpenCount(branchId: Id<"branches"> | null, items: readonly BalanceRow[]) {
  const ids = items.map((item) => item.variantId).join(",");
  const requests = useMemo(() => {
    const variantIds = ids ? (ids.split(",") as Id<"productVariants">[]) : [];
    return Object.fromEntries(Array.from({ length: branchId ? Math.ceil(variantIds.length / STOCK_MAX_LINES) : 0 }, (_, chunk) => [
      `held${chunk}`,
      {
        query: api.commerce.stockCount.itemsInOpenCount,
        args: { branchId: branchId!, variantIds: variantIds.slice(chunk * STOCK_MAX_LINES, (chunk + 1) * STOCK_MAX_LINES) },
      },
    ]));
  }, [branchId, ids]);
  const answers = useQueries(requests);
  let round: OpenRound | null = null;
  let loading = false;
  const found: string[] = [];
  for (const key of Object.keys(requests)) {
    const answer = answers[key] as OpenRound | null | Error | undefined;
    if (answer === undefined) loading = true;
    else if (answer && !(answer instanceof Error)) {
      round ??= answer;
      found.push(...answer.variantIds);
    }
  }
  const heldIds = found.join(",");
  const held = useMemo(() => new Set(heldIds ? heldIds.split(",") : []), [heldIds]);
  return { round, held, loading };
}

export function OpenCountCallout({ round, items }: { round: OpenRound; items: readonly BalanceRow[] }) {
  const t = useTranslations("Commerce.stock.balances.count");
  return (
    <Callout tone="warning" role="status" title={t("inRound", { scope: round.scopeLabel })}
      action={<ButtonLink href={countsToReviewHref(round.sessionId)} size="sm" variant="outline" className="min-h-11 sm:min-h-9">{t("openRound")}</ButtonLink>}>
      {items.map((item) => `${item.productName} · ${item.label}`).join(", ")}
    </Callout>
  );
}
