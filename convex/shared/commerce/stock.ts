import { v, type Infer } from 'convex/values';

/** A positive stock balance at or below its configured reorder point. */
export function isLowStock(onHand: number, reorderPoint?: number): boolean {
  return onHand > 0 && reorderPoint !== undefined && onHand <= reorderPoint;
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
