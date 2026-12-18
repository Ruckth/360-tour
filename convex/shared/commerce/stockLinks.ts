/**
 * The Stock views a link can open already filtered, and the search params they read. Stock › Balances reads `view`
 * and `q`; Lots (`/admin/stock/expansion?view=lots`) reads `expiry` for its expiry window. The morning stock digest
 * builds its links here, so its links and the views agree on every name.
 */
export const STOCK_BALANCES_PATH = '/admin/stock/balances';
export const STOCK_LOTS_PATH = '/admin/stock/expansion';
/** Balances' Low stock view: items at or below their reorder point (isLowStock). */
export const LOW_STOCK_VIEW = 'low-stock';

export const STOCK_EXPIRY_WINDOWS = ['expired', 'week', 'month'] as const;
export type StockExpiryWindow = (typeof STOCK_EXPIRY_WINDOWS)[number];
/** Lots in stock that expire after now and at most this many days ahead. Expired lots have no upper bound. */
export const EXPIRY_WINDOW_DAYS = { week: 7, month: 30 } as const;

/** The expiry window a link names, or null when it names none. */
export function stockExpiryWindow(raw: string | null | undefined): StockExpiryWindow | null {
  return STOCK_EXPIRY_WINDOWS.find(window => window === raw) ?? null;
}

/** Balances, Low stock view. */
export function lowStockHref() {
  return `${STOCK_BALANCES_PATH}?${new URLSearchParams({ view: LOW_STOCK_VIEW })}`;
}

/** Balances searched for one item: an exact SKU opens just that item, a name finds it by search. */
export function stockItemHref(term: string) {
  return `${STOCK_BALANCES_PATH}?${new URLSearchParams({ q: term })}`;
}

/** Lots, with the branch expiry list on one window. */
export function stockExpiryHref(window: StockExpiryWindow) {
  return `${STOCK_LOTS_PATH}?${new URLSearchParams({ view: 'lots', expiry: window })}`;
}
