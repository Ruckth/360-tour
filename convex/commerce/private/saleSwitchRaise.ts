import { ConvexError, type Infer } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import type { CommerceSettings, saleSwitch } from '../validators';

type SaleSwitch = Infer<typeof saleSwitch>;
type SaleSwitches = CommerceSettings['saleSwitches'];

const switchRank: Record<SaleSwitch, number> = { off: 0, managers: 1, everyone: 2 };
export type SaleKind = keyof SaleSwitches;

export const raisesSwitch = (from: SaleSwitch | undefined, to: SaleSwitch | undefined) => switchRank[to ?? 'off'] > switchRank[from ?? 'off'];

/** Raising Products, in Settings › Checkout rules or with stock go-live, needs the catalog search backfill finished. */
export async function assertSaleSwitchRaise(ctx: QueryCtx, current: CommerceSettings, next: SaleSwitches) {
  if (raisesSwitch(current.saleSwitches.products, next.products)) {
    const unindexed = await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      q.eq('status', 'active').eq('productStatus', undefined)).first();
    if (unindexed) {
      throw new ConvexError({ code: 'PRODUCT_SEARCH_NOT_READY', message: 'Finish the Stock catalog search backfill before enabling product sales.' });
    }
  }
}
