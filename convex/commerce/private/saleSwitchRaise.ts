import { ConvexError, type Infer } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import { paymentTillsAtRevision } from '../../pos/model';
import type { CommerceSettings, saleSwitch } from '../validators';
import { cutoverRevision } from './paymentAdmission';

type SaleSwitch = Infer<typeof saleSwitch>;
type SaleSwitches = CommerceSettings['saleSwitches'];

const switchRank: Record<SaleSwitch, number> = { off: 0, managers: 1, everyone: 2 };
const kinds = ['products', 'vouchers', 'sessionPackages', 'mixedPackages', 'credit', 'memberships'] as const;
export type SaleKind = typeof kinds[number];

export const raisesSwitch = (from: SaleSwitch | undefined, to: SaleSwitch | undefined) => switchRank[to ?? 'off'] > switchRank[from ?? 'off'];

/**
 * New payments are on and every payment till has reloaded at the current cutover revision. Raising
 * any sale switch needs it. `limit` bounds each till read; `pending` counts at most that many.
 */
export async function paymentRolloutState(ctx: QueryCtx, settings: CommerceSettings, limit?: number) {
  const revision = cutoverRevision(settings);
  if (revision === null) return { ready: false, newPayments: false, pending: 0, more: false };
  const tills = await paymentTillsAtRevision(ctx, revision, limit);
  return {
    ready: tills.acknowledged.length > 0 && tills.pending.length === 0, newPayments: true,
    /** `more`: there are more pending tills than `pending` counts. */
    pending: tills.pending.length, more: tills.moreTills,
  };
}

/**
 * The checks a raised sale switch must pass, shared by Settings › Checkout rules and stock go-live:
 * Products needs the catalog search backfill finished, and any raise needs new payments on every till.
 */
export async function assertSaleSwitchRaise(ctx: QueryCtx, current: CommerceSettings, next: SaleSwitches) {
  if (raisesSwitch(current.saleSwitches.products, next.products)) {
    const unindexed = await ctx.db.query('productVariants').withIndex('by_active_product', q =>
      q.eq('status', 'active').eq('productStatus', undefined)).first();
    if (unindexed) {
      throw new ConvexError({ code: 'PRODUCT_SEARCH_NOT_READY', message: 'Finish the Stock catalog search backfill before enabling product sales.' });
    }
  }
  if (kinds.some(kind => raisesSwitch(current.saleSwitches[kind], next[kind])) && !(await paymentRolloutState(ctx, current, 1)).ready) {
    throw new ConvexError({ code: 'PAYMENT_ROLLOUT_PENDING', message: 'Switch to new payments and reload every till before enabling sales.' });
  }
}
