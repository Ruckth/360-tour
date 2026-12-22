import { useQueries } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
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
 * The lines of one quick count: up to 50 items no open round holds, fixed once the lookup first answers. A round that
 * closes later adds none, so a typed line is never pushed out. A line a round takes afterwards leaves only while nothing
 * is typed on it; a typed one stays, and the server refuses it by name.
 */
export function useQuickCountLines(branchId: Id<"branches">, items: readonly BalanceRow[], typed: (variantId: string) => boolean) {
  const { round, held, loading } = useItemsInOpenCount(branchId, items);
  const fits = items.slice(0, CHECKED_ITEMS).filter((item) => !held.has(item.variantId)).slice(0, STOCK_MAX_LINES);
  const [fixed, setFixed] = useState<BalanceRow[] | null>(null);
  if (!fixed && !loading) setFixed(fits);
  const lines = fixed ?? fits;
  return {
    round,
    /** The first answer isn't in, so which lines these are isn't known yet: nobody may type on them. */
    checking: !fixed && loading,
    inRound: items.filter((item) => held.has(item.variantId)),
    countableItems: lines.filter((item) => !held.has(item.variantId) || typed(item.variantId)),
    /** What didn't fit, for the next count. */
    rest: items.filter((item) => !held.has(item.variantId) && !lines.includes(item)),
  };
}

/**
 * While the lines can't be typed on, the dialog holds the focus; when they can, the first box takes it, unless the
 * person has put it somewhere else. Call the result from `onOpenAutoFocus`: true means it was handled.
 */
export function useFocusWhenChecked(checking: boolean, first: () => HTMLElement | null) {
  const holder = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (checking || !holder.current) return;
    if (document.activeElement === holder.current || document.activeElement === document.body) first()?.focus();
    holder.current = null;
  });
  return (event: Event) => {
    if (!checking) return false;
    event.preventDefault();
    holder.current = event.currentTarget as HTMLElement;
    holder.current.focus();
    return true;
  };
}

/** Said over the lines' place, which is kept invisible (`relative invisible`) until the first answer. */
export function CheckingLines() {
  const t = useTranslations("Commerce.stock.balances.count");
  return (
    <p role="status" className="visible absolute inset-x-0 top-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
      <Spinner label={t("checking")} />
      <span aria-hidden>{t("checking")}</span>
    </p>
  );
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
