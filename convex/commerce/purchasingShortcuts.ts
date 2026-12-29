/**
 * Stock › Purchasing shortcuts: what an order is filled in with, and accepting held goods beyond their order in one
 * step. Buyers only, checked at the record's branch; a step that receives a new order needs a receiver as well.
 */
import { v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { purchasePack } from '../shared/commerce/stock';
import {
  acceptHeldExtra, readExtraPlan, readItemLevels, readLastPurchases, readWaitingItems, saveLowStockDraft,
} from './private/purchasingShortcuts';
import { purchasingResult } from './purchasingTables';
import { lotReceipt } from './stockExpansionTables';

/** Satang per `pack` when there is one, else per stock unit. */
const price = { unitCost: v.number(), pack: v.optional(purchasePack) };
const lastPrice = v.union(v.object({ ...price, supplierName: v.optional(v.string()) }), v.null());
const supplier = { id: v.id('suppliers'), name: v.string() };

/** The last active supplier and the last price of each item at the branch (up to 50 items). */
export const lastPurchases = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), variantIds: v.array(v.id('productVariants')) },
  returns: v.array(v.object({
    variantId: v.id('productVariants'), price: lastPrice,
    supplier: v.union(v.object({ ...supplier, leadTimeDays: v.optional(v.number()) }), v.null()),
  })),
  handler: (ctx, args) => readLastPurchases(ctx, ctx.staff, args),
});

/** Items on a draft or unapproved order, or on an open request, at the branch: with the one that has each. */
export const waitingItems = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.array(v.object({
    variantId: v.id('productVariants'), reference: v.string(), orderId: v.optional(v.id('purchaseOrders')), requestId: v.optional(v.id('purchaseRequests')),
  })),
  handler: (ctx, args) => readWaitingItems(ctx, ctx.staff, args),
});

/** On hand, On order and the reorder point of up to 50 items now. */
export const itemLevels = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), variantIds: v.array(v.id('productVariants')) },
  returns: v.array(v.object({ variantId: v.id('productVariants'), onHand: v.number(), onOrder: v.number(), reorderPoint: v.optional(v.number()) })),
  handler: (ctx, args) => readItemLevels(ctx, ctx.staff, args),
});

/** Saves one supplier's low items as a draft, unless something is already coming for one of them. */
export const saveLowStockOrder = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    branchId: v.id('branches'), supplierId: v.id('suppliers'), expectedDate: v.optional(v.string()),
    lines: v.array(v.object({ variantId: v.id('productVariants'), pack: v.optional(purchasePack), quantity: v.number() })),
    operationKey: v.string(),
  },
  returns: purchasingResult,
  handler: (ctx, args) => saveLowStockDraft(ctx, ctx.staff, args),
});

/**
 * The direct order limit as it applies to these units: `value` is committed already, `unpriced` means a line without a
 * price counts as over the limit, and `exempt` that these units may go without one. Null when no limit applies.
 */
const limit = v.union(v.object({ limit: v.number(), value: v.number(), unpriced: v.boolean(), exempt: v.boolean() }), v.null());

/** What accepting these held units beyond their order would do, to review before posting. Null once they are resolved. */
export const heldExtraPlan = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { holdId: v.id('purchaseHolds') },
  returns: v.union(
    v.object({
      kind: v.literal('blocked'), message: v.string(),
      code: v.union(v.literal('STILL_DUE'), v.literal('SELF_RECEIPT'), v.literal('DIRECT_ORDER_DISABLED'), v.literal('REPLACEMENT_EXISTS'), v.literal('RECEIVER_NEEDED')),
      orderId: v.optional(v.id('purchaseOrders')), orderReference: v.optional(v.string()),
    }),
    v.object({
      kind: v.literal('amend'), max: v.number(), orderId: v.id('purchaseOrders'), orderReference: v.string(), orderRevision: v.number(),
      supplier: v.object(supplier), limit,
      /** The order's own line for the item, with its price. Without one the item is added, at a price the buyer gives. */
      line: v.optional(v.object({ unitCost: v.optional(v.number()), pack: v.optional(purchasePack) })),
      pack: v.optional(purchasePack), lastPrice: v.optional(lastPrice), priceRequired: v.optional(v.boolean()),
    }),
    v.object({
      kind: v.literal('new_order'), max: v.number(), pack: v.optional(purchasePack), lastPrice, limit,
      /** Who delivered the goods; the buyer chooses when their receipt names nobody. */
      supplier: v.union(v.object(supplier), v.null()),
    }),
    v.null(),
  ),
  handler: (ctx, { holdId }) => readExtraPlan(ctx, ctx.staff, holdId),
});

/** Adds held units to their order (or a new linked one) and accepts them, or does neither. Asks no one: the page did. */
export const acceptHeldExtraGoods = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    holdId: v.id('purchaseHolds'), expectedRevision: v.number(), quantity: v.number(), operationKey: v.string(),
    way: v.union(
      v.object({ kind: v.literal('amend'), orderRevision: v.number() }),
      v.object({ kind: v.literal('new_order'), supplierId: v.id('suppliers') }),
    ),
    unitCost: v.optional(v.number()), priceTbc: v.optional(v.boolean()), pack: v.optional(purchasePack),
    lotReceipt: v.optional(lotReceipt),
  },
  returns: purchasingResult,
  handler: (ctx, args) => acceptHeldExtra(ctx, ctx.staff, args),
});
