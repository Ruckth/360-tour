import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { EXPIRY_WINDOW_DAYS, type StockExpiryWindow } from '../../shared/commerce/stockLinks';
import { DAY_MS } from '../../shared/time';

/**
 * A branch's lot balances with stock in one expiry window, soonest first: expired (at or before `now`), or expiring
 * after `now` and within the window's days. The one definition the Lots list, its tab counts and the morning
 * digest read; callers page or take from it.
 */
export function lotsInExpiryWindow(ctx: QueryCtx, branchId: Id<'branches'>, window: StockExpiryWindow, now: number) {
  return ctx.db.query('stockLotBalances').withIndex('by_branchId_and_inStock_and_expiresAt', q => {
    const range = q.eq('branchId', branchId).eq('inStock', true);
    return window === 'expired' ? range.lte('expiresAt', now)
      : range.gt('expiresAt', now).lte('expiresAt', now + EXPIRY_WINDOW_DAYS[window] * DAY_MS);
  });
}
