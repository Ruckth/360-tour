import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { packageContentVariant } from "convex/shared/commerce/packageParts";
import { useMemo } from "react";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import type { OrderLine, OrderView } from "./types";

/**
 * The most each product row may hold, where the branch blocks sales past its stock: what can be sold there less what the
 * bill's other rows take of the same product, in packages too (the bill already carries what is in them). Undefined everywhere else, and while it isn't known: the server decides.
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
    const others = lines!.reduce((sum, row) => (row._id === line._id ? sum : sum + takes(row, line.variantId!, view?.commerce?.handovers)), 0);
    return Math.max(0, limit.units - others);
  };
}

/** A product row whose units come from the shelf at payment; a pickup's are held on their own. */
const stocked = (line: OrderLine) => line.kind === "product" && Boolean(line.variantId) && !line.retailRange;

type Handovers = NonNullable<OrderView["commerce"]>["handovers"];
/** How many of this product another row takes from the shelf at payment. A package already handed over takes none. */
function takes(row: OrderLine, variantId: Id<"productVariants">, handovers: Handovers = []) {
  if (stocked(row)) return row.variantId === variantId ? row.qty : 0;
  if (!row.draftPackage || handovers.some((handover) => (handover.successorLineId ?? handover.lineId) === row._id)) return 0;
  return row.draftPackage.contents.reduce((sum, part) => sum + ("units" in part && packageContentVariant(row, part) === variantId ? part.units : 0), 0);
}
