import { useQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useMemo, useState } from "react";
import { useTranslations } from "use-intl";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { ButtonLink } from "@/components/ui/button";
import { countsToReviewHref } from "./job-links";
import { STOCK_MAX_LINES } from "./stock-format";
import type { BalanceRow } from "./StockBalanceRow";

/** What a quick count posted, line by line. */
export type CountPosted = { lines: readonly { variantId: Id<"productVariants">; before: number; after: number }[] };

type OpenRound = NonNullable<FunctionReturnType<typeof api.commerce.stockCount.itemsInOpenCount>>;

/** How many items the lookup asks about: two live reads of 50 at most, however long the list behind a count is. */
const CHECKED_ITEMS = 2 * STOCK_MAX_LINES;

/**
 * The items of a quick count that an open count round already holds: the server refuses them here, so they are counted
 * there. It asks about the first 100 items given, so they can be left out before a sheet is cut to its 50 lines.
 * A lookup that fails leaves nothing out: the server still refuses those items at the post.
 */
export function useItemsInOpenCount(branchId: Id<"branches"> | null, items: readonly BalanceRow[]) {
  const ids = items.slice(0, CHECKED_ITEMS).map((item) => item.variantId).join(",");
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

/**
 * The lines of one quick count, fixed as it opens: up to 50 items, without those already known to be in an open round.
 * Typing never waits for the lookup. A round may turn out to hold a line that is already on screen: the count screen decides
 * whether it goes, and one that stays is named in the notice and refused at the post.
 */
export function useQuickCountLines(branchId: Id<"branches">, items: readonly BalanceRow[]) {
  const { round, held, loading } = useItemsInOpenCount(branchId, items);
  const [lines] = useState(() => items.slice(0, CHECKED_ITEMS).filter((item) => !held.has(item.variantId)).slice(0, STOCK_MAX_LINES));
  return {
    round,
    held,
    lines,
    /** The first answer isn't in: any line may be in a round, so nothing can be posted yet. */
    pending: loading,
    /**
     * Whether a line's expected number, and anything that tells whether a count differs from it, may be on screen. A
     * round may be counted blind, so never for a held line, nor before it is known which lines are held.
     */
    mayShow: (variantId: string) => !loading && !held.has(variantId),
    inRound: items.filter((item) => held.has(item.variantId)),
    /** What didn't fit, for the next count. */
    rest: items.filter((item) => !held.has(item.variantId) && !lines.includes(item)),
  };
}

/** Why a count with a typed line an open round holds can't be posted: the items by name, then where to count them. */
export function heldLinesError(where: string, items: readonly BalanceRow[]) {
  return `${names(items)} — ${where}`;
}

const names = (items: readonly BalanceRow[]) => items.map((item) => `${item.productName} · ${item.label}`).join(", ");

export function OpenCountCallout({ round, items }: { round: OpenRound; items: readonly BalanceRow[] }) {
  const t = useTranslations("Commerce.stock.balances.count");
  return (
    <Callout tone="warning" role="status" title={t("inRound", { scope: round.scopeLabel })}
      action={<ButtonLink href={countsToReviewHref(round.sessionId)} size="sm" variant="outline" className="min-h-11 sm:min-h-9">{t("openRound")}</ButtonLink>}>
      {names(items)}
    </Callout>
  );
}
