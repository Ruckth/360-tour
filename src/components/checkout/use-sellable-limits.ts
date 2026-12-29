import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMemo } from "react";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import type { OrderLine, OrderView } from "./types";

/**
 * The most each product row may hold, where the branch blocks sales past its stock: what can be sold there less what the
 * bill's other rows of the same product take. Undefined everywhere else, and while it isn't known: the server decides.
 */
export function useSellableLimits(view: OrderView | undefined | null): (line: OrderLine) => number | undefined {
  const branchId = view?.order.state === "unpaid" ? view.order.stockBranchId : undefined;
  const lines = view?.lines;
  // One string, so a new amount or row order doesn't ask again.
  const ids = useMemo(() => [...new Set((lines ?? []).flatMap((line) => (stocked(line) ? [line.variantId!] : [])))].sort().join(), [lines]);
  const limits = useQueryStatus(api.pos.retail.sellable, branchId && ids && view
    ? { branchId, orderId: view.order._id, variantIds: ids.split(",") as Id<"productVariants">[] } : "skip").data;
  return (line) => {
    const limit = stocked(line) ? limits?.find((row) => row.variantId === line.variantId) : undefined;
    if (!limit) return undefined;
    const others = lines!.reduce((sum, row) => (row._id !== line._id && stocked(row) && row.variantId === line.variantId ? sum + row.qty : sum), 0);
    return Math.max(0, limit.units - others);
  };
}

/** A product row whose units come from the shelf at payment; a pickup's are held on their own. */
const stocked = (line: OrderLine) => line.kind === "product" && Boolean(line.variantId) && !line.retailRange;
