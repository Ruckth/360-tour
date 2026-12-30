import { v, type Infer } from 'convex/values';
import { DAY_MS, resortDay } from '../time';

/** A positive stock balance at or below its configured reorder point. */
export function isLowStock(onHand: number, reorderPoint?: number): boolean {
  return onHand > 0 && reorderPoint !== undefined && onHand <= reorderPoint;
}

/**
 * Where an item with a reorder point and a stock balance stands: Balances' Out or Negative badge (none or less
 * on hand) reads as out, its Low badge (isLowStock) as low. Null when it is above the reorder point. Balances'
 * Low stock view lists every item this is not null for.
 */
export function reorderAlert(onHand: number, reorderPoint: number): 'low' | 'out' | null {
  if (onHand <= 0) return 'out';
  return isLowStock(onHand, reorderPoint) ? 'low' : null;
}

type BalanceReading = { hasBalance: boolean; onHand: number; reorderPoint?: number };

/**
 * How a branch's balance reads on Balances: Negative or Out below one unit, Low at or under its reorder point. An item never
 * stocked at the branch (no balance row) reads as nothing: it is not low or out, it has not started.
 */
export function balanceStatus({ hasBalance, onHand, reorderPoint }: BalanceReading): 'negative' | 'out' | 'low' | null {
  if (!hasBalance) return null;
  if (onHand < 0) return 'negative';
  if (onHand === 0) return 'out';
  return isLowStock(onHand, reorderPoint) ? 'low' : null;
}

/** `reorderAlert` for a branch's balance: only with a balance row and a reorder point, as Balances' Low stock view lists it. */
export function balanceAlert(balance: BalanceReading): 'low' | 'out' | null {
  const status = balance.reorderPoint === undefined ? null : balanceStatus(balance);
  return status === null ? null : status === 'low' ? 'low' : 'out';
}

/**
 * A base-unit quantity as staff read it: "1,500 ml", "12 units" for an item that orders in packs (or when `word`
 * asks for one), and a bare "12" for a plain item with no unit or pack. The browser's `formatUnits` uses the same
 * rule with its own number format; server text (the morning stock digest) uses the default.
 */
export function formatStockQuantity(
  units: number,
  item: { stockUnit?: string; packed?: boolean },
  { word = false, formatNumber = (value: number) => value.toLocaleString('en-US') }: { word?: boolean; formatNumber?: (value: number) => string } = {},
) {
  const unit = item.stockUnit || (word || item.packed ? (units === 1 ? 'unit' : 'units') : undefined);
  return unit ? `${formatNumber(units)} ${unit}` : formatNumber(units);
}

/**
 * A lot is good through its printed last day. Its stored expiry is that day's Bangkok midnight, so it is expired
 * from 00:00 the day after. Selling, receiving, counting, transfers, the expiry list and alerts all ask these.
 */
export const lotExpiredFrom = (expiresAt: number) => resortDay(expiresAt) + DAY_MS;
export const lotExpired = (expiresAt: number, now: number) => now >= lotExpiredFrom(expiresAt);
/** For an index range on the stored expiry: from this value on a lot is still good at `now`, below it expired. */
export const lotGoodFrom = (now: number) => resortDay(now);

/** The Lots expiry windows: expired lots, and lots expiring within 7 or 30 days. */
export const STOCK_EXPIRY_WINDOWS = ['expired', 'week', 'month'] as const;
export type StockExpiryWindow = (typeof STOCK_EXPIRY_WINDOWS)[number];
export const stockExpiryWindowValidator = v.union(v.literal('expired'), v.literal('week'), v.literal('month'));
/** Lots in stock that expire after now and at most this many days ahead. Expired lots have no upper bound. */
export const EXPIRY_WINDOW_DAYS = { week: 7, month: 30 } as const;

/** The expiry window a link names, or null when it names none. */
export function stockExpiryWindow(raw: string | null | undefined): StockExpiryWindow | null {
  return STOCK_EXPIRY_WINDOWS.find(window => window === raw) ?? null;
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
