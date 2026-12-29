import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { EXPIRY_WINDOW_DAYS, lotGoodFrom, type StockExpiryWindow } from '../../shared/commerce/stock';
import { DAY_MS } from '../../shared/time';
import { PLACEHOLDER_LOT_EXPIRES_AT } from './stockExpansionLedger';

/** Lot counts stop here: the Lots tabs show "100+", the morning digest "100+ expired". Each count reads at most one more row. */
export const EXPIRY_COUNT_CAP = 100;

/** The last moment inside a coming window. */
export const expiryWindowEnd = (window: Exclude<StockExpiryWindow, 'expired'>, now: number) => now + EXPIRY_WINDOW_DAYS[window] * DAY_MS;

/**
 * A branch's lot balances with stock in one expiry window, soonest first: expired (lotExpired), or still good
 * and expiring within the window's days. The one definition the Lots list, its tab counts and the morning
 * digest read; callers page or take from it. `tracked` leaves out the placeholder lots for stock returned before
 * lot tracking, which carry a stand-in date (PLACEHOLDER_LOT_EXPIRES_AT) rather than a real expiry.
 */
export function lotsInExpiryWindow(ctx: QueryCtx, branchId: Id<'branches'>, window: StockExpiryWindow, now: number, { tracked = false } = {}) {
  return ctx.db.query('stockLotBalances').withIndex('by_branchId_and_inStock_and_expiresAt', q => {
    const range = q.eq('branchId', branchId).eq('inStock', true);
    const good = lotGoodFrom(now);
    if (window !== 'expired') return range.gte('expiresAt', good).lte('expiresAt', expiryWindowEnd(window, now));
    return tracked ? range.gt('expiresAt', PLACEHOLDER_LOT_EXPIRES_AT).lt('expiresAt', good) : range.lt('expiresAt', good);
  });
}

/** The branch's placeholder lots with stock: units returned before lot tracking, still to be written off or counted into a lot. */
export function placeholderLotsInStock(ctx: QueryCtx, branchId: Id<'branches'>) {
  return ctx.db.query('stockLotBalances').withIndex('by_branchId_and_inStock_and_expiresAt', q =>
    q.eq('branchId', branchId).eq('inStock', true).eq('expiresAt', PLACEHOLDER_LOT_EXPIRES_AT));
}
