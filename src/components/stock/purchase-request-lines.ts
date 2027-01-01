import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { formatPackQuantity, packDraft } from "./purchase-pack";
import { STOCK_MAX_QUANTITY } from "./stock-format";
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

/**
 * The suggested order quantity to lift stock above its reorder point (at the point the item still reads as low).
 * Buyers order whole packs, so a shortfall rounds up to the next pack.
 */
function suggestOrderQuantity({
  onHand,
  onOrder,
  reorderPoint,
  pack,
}: {
  onHand: number;
  onOrder: number;
  reorderPoint?: number;
  pack?: StockLineDraft["pack"];
}) {
  const shortfall = reorderPoint === undefined ? 1 : Math.min(STOCK_MAX_QUANTITY, Math.max(1, reorderPoint + 1 - onHand - onOrder));
  const suggested = pack ? Math.min(STOCK_MAX_QUANTITY, Math.ceil(shortfall / pack.size) * pack.size) : shortfall;
  return { shortfall, suggested };
}

export function newRequestLine(item: {
  variantId: Id<"productVariants">;
  productName: string;
  label: string;
  sku?: string;
  onHand: number;
  onOrder: number;
  reorderPoint?: number;
  purchasePack?: StockLineDraft["pack"];
  stockUnit?: string;
}): StockLineDraft {
  const { variantId, productName, label, sku, onHand, onOrder, reorderPoint, purchasePack: pack } = item;
  const { suggested } = suggestOrderQuantity({ onHand, onOrder, reorderPoint, pack });
  return {
    variantId, productName, variantLabel: label, sku, onHand, onOrder, reorderPoint,
    ...packDraft(suggested, item),
    quantityHint: reorderPoint === undefined ? undefined
      : pack ? `Suggested ${formatPackQuantity(suggested, item)}`
      : `Suggested ${suggested}`,
  };
}
