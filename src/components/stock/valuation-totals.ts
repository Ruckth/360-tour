import { usePaginatedQuery } from "convex/react";
import type { UsePaginatedQueryReturnType, PaginatedQueryReference } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo } from "react";
import type { ValuationScope } from "./ValuationNeedsCost";
import { SUM_PAGE } from "./ask-stock-pages";
import { useKeptPaginatedQuery } from "@/shared/convex/kept-queries";

/** Rows a page of the month-end list reads, which also names each item. */
const MONTH_END_PAGE = 200;

/**
 * Every page of a paged read, one after another. `done` once the last is in: nothing may be shown as a total from a
 * part. Convex keeps the loaded pages consistent with each other, and a change only re-reads the page it is in.
 */
function useEveryPage<Query extends PaginatedQueryReference>({ results, status, loadMore }: UsePaginatedQueryReturnType<Query>, pageSize: number) {
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(pageSize);
  }, [status, loadMore, pageSize]);
  return { results, done: status === "Exhausted" };
}

/** Value in transit between branches, for the owner's all-branches view. */
function useTransit(scope: ValuationScope | null) {
  const transit = useEveryPage(useKeptPaginatedQuery(api.commerce.stockValuation.transitPage, scope?.allBranches ? { branchId: scope.branchId } : "skip", { initialNumItems: SUM_PAGE }), SUM_PAGE);
  if (!scope?.allBranches) return { done: true, value: 0 };
  return { done: transit.done, value: transit.results.reduce((sum, page) => sum + page.value, 0) };
}

/** Stock value now and the item counts, added up over every item and branch. `rows` is how many are counted so far. */
export function useValuationTotals(scope: ValuationScope) {
  const pages = useEveryPage(useKeptPaginatedQuery(api.commerce.stockValuation.totalsPage, scope, { initialNumItems: SUM_PAGE }), SUM_PAGE);
  const transit = useTransit(scope);
  const sum = pages.results.reduce((total, page) => ({
    rows: total.rows + page.rows, value: total.value + page.value, items: total.items + page.items,
    needsCost: total.needsCost + page.needsCost, belowZero: total.belowZero + page.belowZero,
  }), { rows: 0, value: 0, items: 0, needsCost: 0, belowZero: 0 });
  return { ...sum, inTransit: transit.value, done: pages.done && transit.done };
}

export type ValuationTotals = ReturnType<typeof useValuationTotals>;
type ItemNow = FunctionReturnType<typeof api.commerce.stockValuation.monthEndItemsPage>["page"][number];
type Since = FunctionReturnType<typeof api.commerce.stockValuation.sinceMonthPage>["page"][number];
/**
 * An item's stock at the end of a month. `unknown`: its history starts after then, so it isn't in the total.
 * `notFinal`: its value rests on a cost that is missing or estimated, now or when the stock later left.
 */
export type MonthEndItem = ItemNow & { unknown: boolean; notFinal: boolean };

/** What each item held at the end of the month: what it holds now, less every value row written since. */
export function valueAtMonthEnd(now: readonly ItemNow[], since: readonly Since[], transitNow: number) {
  const after = new Map<string, { quantity: number; value: number; rebuilt: boolean; unsure: boolean }>();
  let later = 0;
  let transit = transitNow;
  for (const row of since) {
    const key = `${row.branchId}:${row.variantId}`;
    const item = after.get(key) ?? { quantity: 0, value: 0, rebuilt: false, unsure: false };
    after.set(key, {
      quantity: item.quantity + row.quantity, value: item.value + row.value,
      rebuilt: item.rebuilt || row.rebuilt, unsure: item.unsure || row.unsure,
    });
    later += row.later;
    transit -= row.transit;
  }
  const items: MonthEndItem[] = now.map((item) => {
    const change = after.get(`${item.branchId}:${item.variantId}`);
    const quantity = item.quantity - (change?.quantity ?? 0);
    const unknown = change?.rebuilt ?? false;
    const notFinal = !unknown && ((change?.unsure ?? false) || (quantity > 0 && item.missingRows + item.estimatedRows > 0));
    return { ...item, quantity, value: item.value - (change?.value ?? 0), unknown, notFinal };
  }).filter((item) => item.quantity !== 0 || item.value !== 0 || item.unknown)
    .sort((a, b) => a.itemLabel.localeCompare(b.itemLabel) || a.branchName.localeCompare(b.branchName));
  return {
    items, later, transit,
    value: items.reduce((sum, item) => item.unknown ? sum : sum + item.value, 0),
    unknown: items.filter((item) => item.unknown).length,
    unconfirmed: items.filter((item) => item.notFinal).length,
  };
}

/** The value at the end of `month` (null: the month isn't over, nothing is read). */
export function useMonthEnd(scope: ValuationScope, month: string | null) {
  const now = useEveryPage(usePaginatedQuery(api.commerce.stockValuation.monthEndItemsPage, month ? scope : "skip", { initialNumItems: MONTH_END_PAGE }), MONTH_END_PAGE);
  const since = useEveryPage(usePaginatedQuery(api.commerce.stockValuation.sinceMonthPage, month ? { ...scope, month } : "skip", { initialNumItems: SUM_PAGE }), SUM_PAGE);
  const transit = useTransit(month ? scope : null);
  const done = month !== null && now.done && since.done && transit.done;
  const result = useMemo(() => done ? valueAtMonthEnd(now.results, since.results, transit.value) : null, [done, now.results, since.results, transit.value]);
  return { month, result, lines: now.results.length + since.results.length };
}

export type MonthEnd = ReturnType<typeof useMonthEnd>;
