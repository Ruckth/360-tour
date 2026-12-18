import { v, type Infer } from 'convex/values';

/** A positive stock balance at or below its configured reorder point. */
export function isLowStock(onHand: number, reorderPoint?: number): boolean {
  return onHand > 0 && reorderPoint !== undefined && onHand <= reorderPoint;
}

/**
 * Where an item with a reorder point and a stock balance stands: Balances' Out or Negative badge (none or less
 * on hand) reads as out, its Low badge (isLowStock) as low. Null when it is above the reorder point.
 */
export function reorderAlert(onHand: number, reorderPoint: number): 'low' | 'out' | null {
  if (onHand <= 0) return 'out';
  return isLowStock(onHand, reorderPoint) ? 'low' : null;
}

/** How checkout treats a short, unprotected product line at a branch. A branch without one is in Warn. */
export const stockSellMode = v.union(v.literal('off'), v.literal('warn'), v.literal('block'));
export type StockSellMode = Infer<typeof stockSellMode>;

/** The longest reason a stock mode change keeps. */
export const STOCK_MODE_REASON_MAX = 200;

const strictness: Record<StockSellMode, number> = { off: 0, warn: 1, block: 2 };

/** Moving to a less strict mode (Block → Warn, anything → Off) needs a reason. */
export function loosensSellMode(from: StockSellMode, to: StockSellMode) {
  return strictness[to] < strictness[from];
}

export const purchasePack = v.object({ label: v.string(), size: v.number() });
export type PurchasePack = Infer<typeof purchasePack>;

/**
 * unitCost is satang per purchase pack when present, per stock unit otherwise.
 * Round cumulative value half up. Carry the signed numerator left after rounding
 * (denominator = pack size) into the next delivery, outstanding balance or
 * negative correction. This also works across price changes. Only the integer
 * satang result and the bounded remainder ever leave this calculation.
 */
export function purchaseValue(
  units: number,
  { unitCost = 0, pack, valueRemainder = 0 }: { unitCost?: number; pack?: PurchasePack; valueRemainder?: number },
) {
  if (!pack) return { value: units * unitCost, remainder: 0 };
  const size = BigInt(pack.size);
  const numerator = BigInt(units) * BigInt(unitCost) + BigInt(valueRemainder);
  // BigInt division truncates towards zero. Use floor for negative corrections too.
  const shifted = numerator + size / 2n;
  const rounded = shifted < 0n ? (shifted - size + 1n) / size : shifted / size;
  return { value: Number(rounded), remainder: Number(numerator - rounded * size) };
}

export const SERVICE_SUPPLY_LIMIT = 20;
