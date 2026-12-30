import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { firstPage } from "@/shared/convex/first-page";
import type { AskEarly } from "@/shared/convex/kept-queries";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { resortTodayIso } from "convex/shared/time";
import { STOCK_PAGE_SIZE } from "./stock-format";
import { rememberedTab, type PurchasingTab } from "./purchasing-start";
import { mayReadCosts } from "./use-may-read-stock";
import type { ValuationScope } from "./ValuationNeedsCost";

/*
 * What Stock's pages ask for first, so it can be asked beside, or before, what decides which of it shows. Each has the
 * arguments of the page that shows it, or it is asked twice (tests/browser/ask-early.spec.ts), and is only for someone
 * whose account says the server will answer.
 */
type Branch = Id<"branches">;
type StockAccess = FunctionReturnType<typeof api.commerce.stock.access>;
/** Rows a page of a sum reads. */
export const SUM_PAGE = 500;

export const suppliersArgs = (branchId: Branch) => ({ branchId, status: "active" as "active" | "inactive" | "all", includeActivity: true });

export const arrivingArgs = (branchId: Branch) => ({ branchId, direction: "destination" as const, state: "inTransit" as const });
export const askOutgoing = (ask: AskEarly, branchId: Branch) =>
  ask(api.commerce.stockExpansion.listTransfers, firstPage({ branchId, direction: "origin" as const }, STOCK_PAGE_SIZE));

/** Costs: only for `useMayReadCosts`. `items`: the item list shows, with this search and filter. */
export function askValuation(ask: AskEarly, scope: ValuationScope, items: { search?: string; flag?: "needsCost" | "belowZero" | "idle" } | null) {
  ask(api.commerce.stockValuation.totalsPage, firstPage(scope, SUM_PAGE));
  if (scope.allBranches) ask(api.commerce.stockValuation.transitPage, firstPage({ branchId: scope.branchId }, SUM_PAGE));
  if (items) ask(api.commerce.stockValuation.listItems, firstPage({ ...scope, ...items }, STOCK_PAGE_SIZE));
}

/**
 * The lists Purchasing may open on while `stockToday.summary` still says where the work is: the tab it falls back to,
 * and, once `access` is there, this person's queues in the order of `workTab`.
 */
export function askPurchasingLists(ask: AskEarly, branchId: Branch, access: StockAccess | undefined, fallback: PurchasingTab, today: string) {
  const requests = (view: { kind: "approvalQueue" } | { kind: "approved"; fullyOrdered: boolean } | { kind: "mine" }) => ask(api.commerce.purchasing.requests, firstPage({ branchId, view }, STOCK_PAGE_SIZE));
  const orders = (view: { kind: "due"; today: string } | { kind: "phase"; phase: "open" }) => ask(api.commerce.purchasing.orders, firstPage({ branchId, view }, STOCK_PAGE_SIZE));
  if (fallback === "orders") orders({ kind: "phase", phase: "open" });
  if (!access) return;
  if (access.approver) requests({ kind: "approvalQueue" });
  if (access.buyer) requests({ kind: "approved", fullyOrdered: false });
  if (access.receiver) orders({ kind: "due", today });
  if (access.approver || access.buyer || fallback === "requests") ask(api.commerce.purchasing.myRequestCountsAt, { branchId });
  if (fallback === "requests" && !access.approver) requests({ kind: "mine" });
}

/** What a page of Stock asks for when it is opened from the menu, for a link about to be followed (admin/early/ask-page). */
export function askStockPage(ask: AskEarly, pathname: string, branchId: Branch, access: StaffAccessView) {
  const page = pathname.slice("/admin/stock/".length);
  if (page === "valuation") {
    ask(api.commerce.stockValuation.overview, { branchId });
    if (mayReadCosts(access, branchId)) askValuation(ask, { branchId }, {});
    return;
  }
  ask(api.commerce.stock.access, { branchId });
  if (!access.stockBranchIds?.includes(branchId)) return;
  if (page === "balances") {
    ask(api.commerce.stock.recountSummary, { branchId });
    ask(api.commerce.stockCompare.branches, {});
    ask(api.commerce.stockLots.expiredLotsReview, { branchId });
    ask(api.commerce.stock.listBalances, firstPage({ branchId, includeReorderPoint: true }, STOCK_PAGE_SIZE));
  } else if (page === "expansion") {
    ask(api.commerce.stockExpansion.listTransfers, firstPage(arrivingArgs(branchId), STOCK_PAGE_SIZE));
    askOutgoing(ask, branchId);
  } else if (page === "purchasing") {
    const today = resortTodayIso(), last = rememberedTab();
    if (last?.day !== today) ask(api.commerce.stockToday.summary, { branchId, today });
    if ((last?.tab ?? "orders") === "orders") ask(api.commerce.purchasing.orders, firstPage({ branchId, view: { kind: "phase" as const, phase: "open" as const } }, STOCK_PAGE_SIZE));
    else if (last?.tab === "suppliers") ask(api.commerce.purchasing.suppliers, firstPage(suppliersArgs(branchId), STOCK_PAGE_SIZE));
  }
}
