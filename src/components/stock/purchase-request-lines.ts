import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { packDraft } from "./purchase-pack";
import type { StockLineDraft } from "./stock-types";

type RequestLine = FunctionReturnType<typeof api.commerce.purchasing.request>["lines"][number];

/** An order's lines from an approved request: everything still approved and not on another order yet. */
export function orderLinesFromRequest(lines: readonly RequestLine[]): StockLineDraft[] {
  return lines.filter((line) => line.available > 0).map((line) => ({
    variantId: line.variantId, productName: line.item.productName, variantLabel: line.item.variantLabel, sku: line.item.sku,
    requestLineId: line._id, maxQuantity: line.available, availableQuantity: line.available,
    ...packDraft(line.available, line), unitCostText: "",
  }));
}
