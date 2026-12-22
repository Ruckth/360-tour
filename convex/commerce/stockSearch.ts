import { v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { searchStockItems } from './private/stockSearch';

/**
 * Stock items for admin Search and the Ask AI stock forms, with units on hand and on order at the branch: the best
 * few matches of one search. Without a stock role at the branch the answer is empty. No price and no cost.
 */
export const items = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), search: v.string() },
  returns: v.array(v.object({
    variantId: v.id('productVariants'), productName: v.string(), label: v.string(), sku: v.union(v.string(), v.null()),
    onHand: v.number(), onOrder: v.number(),
  })),
  handler: (ctx, { branchId, search }) => searchStockItems(ctx, ctx.staff, branchId, search),
});
