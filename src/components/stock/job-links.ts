import type { Id } from "convex/_generated/dataModel";
import { LOW_STOCK_VIEW } from "convex/shared/commerce/stockLinks";
import { withSearch, type AppHref } from "@/platform/href";
import { PURCHASING_HUB_PATH } from "./purchasing-location";

/** The one place that builds links to a Stock job. Each page opens its own; one-shot params leave the URL once used. */

const BALANCES = "/admin/stock/balances";
const COUNTS = "/admin/stock/counts";
const EXPANSION = "/admin/stock/expansion";
const ACTIVITY = "/admin/stock/activity";

const link = (path: AppHref, search: Record<string, string>) => withSearch(path, new URLSearchParams(search));

/** Opens the count sheet with the items to recount (the first 50). */
export const recountHref = () => link(BALANCES, { view: "recount", job: "count" });
/** Balances searched for one item (its SKU, else its name). */
export const findItemHref = (search: string) => link(BALANCES, { q: search });
export const lowStockHref = () => link(BALANCES, { view: LOW_STOCK_VIEW });
export const countItemHref = (variantId: Id<"productVariants">) => link(BALANCES, { countVariantId: variantId });
export const receiveItemHref = (variantId: Id<"productVariants">) => link(BALANCES, { receiveVariantId: variantId });
export const writeOffItemHref = (variantId: Id<"productVariants">) => link(BALANCES, { writeOffVariantId: variantId });
/** Opens the expired lots review. */
export const expiredLotsHref = () => link(BALANCES, { job: "expired" });

/** The count to review, or the list when more than one waits. */
export const countsToReviewHref = (sessionId?: Id<"stockCountSessions">): AppHref =>
  sessionId ? `${COUNTS}/${encodeURIComponent(sessionId)}` : COUNTS;

export const deliveriesDueHref = () => link(PURCHASING_HUB_PATH, { tab: "orders", orderFilter: "due" });
/** Opens the order with its receive sheet. */
export const receiveOrderHref = (orderId: Id<"purchaseOrders">) =>
  link(`${PURCHASING_HUB_PATH}/orders/${encodeURIComponent(orderId)}`, { receive: "1" });
export const requestsToApproveHref = () => link(PURCHASING_HUB_PATH, { tab: "requests", requestFilter: "awaiting_approval" });
export const requestsToOrderHref = () => link(PURCHASING_HUB_PATH, { tab: "requests", requestFilter: "approved" });
export const heldDeliveriesHref = () => link(PURCHASING_HUB_PATH, { tab: "holds", holdStatus: "open" });

/** Transfers on their way here; with `transferId`, that one open. */
export const transfersArrivingHref = (transferId?: Id<"stockTransfers">) => link(EXPANSION, {
  view: "transfers", direction: "destination", status: "inTransit", ...(transferId ? { transferId } : {}),
});
/** The transfers list with that transfer open. */
export const transferHref = (transferId: Id<"stockTransfers">) => link(EXPANSION, { view: "transfers", transferId });
export const newTransferHref = (variantId: Id<"productVariants">) => link(EXPANSION, { view: "transfers", newTransferVariantId: variantId });

export const itemActivityHref = (variantId: Id<"productVariants">) => link(ACTIVITY, { variantId });
export const movementHref = (movementId: Id<"stockMovements">) => link(ACTIVITY, { movementId });

export type StockJobParams = {
  job: "count" | "expired" | null;
  writeOffVariantId: Id<"productVariants"> | null;
  newTransferVariantId: Id<"productVariants"> | null;
};

/** The new one-shot params of a Stock URL. Anything that isn't a known job or shaped like an id reads as null. */
export function readStockJobParams(params: Pick<URLSearchParams, "get">): StockJobParams {
  const job = params.get("job");
  const variantId = (name: string) => {
    const value = params.get(name);
    return value && /^[\w-]{1,64}$/.test(value) ? (value as Id<"productVariants">) : null;
  };
  return {
    job: job === "count" || job === "expired" ? job : null,
    writeOffVariantId: variantId("writeOffVariantId"),
    newTransferVariantId: variantId("newTransferVariantId"),
  };
}

/**
 * The arguments of a `Commerce.stock.today` message from one job of `commerce/stockToday:summary`: `count` picks the
 * plural and `total` is what shows ("9+").
 */
export const jobCount = ({ count, more }: { count: number; more: boolean }) => ({ count, total: more ? `${count}+` : String(count) });
