/**
 * Stock valuation (B1): cost layers per movement, one running total per branch and item, and the one-time backfill's
 * progress. Only the owner, buyers and stock leads read these (stockValues is kept apart from stockLevels because
 * cashiers read stockLevels). All money is integer satang. The parent spreads `stockValuationTables` into
 * `commerceTables`.
 */
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { stockCostMethod, stockCostQuality } from '../shared/commerce/stockCost';
import { stockMovementKind } from './validators';

const unitCost = v.object({ value: v.number(), quantity: v.number() });

export const stockValuationTables = {
  /**
   * One row per value effect of a movement (Odoo's stock.valuation.layer; ERPNext's stock queue). Values are signed:
   * inbound rows are positive, outbound rows negative. Open inbound rows (remainingQty > 0) are the FIFO queue in
   * creation order; deficit rows (remainingQty < 0) are units issued beyond on-hand, valued at an estimate until stock
   * arrives. `transit` rows hold goods between branches: `branchId` is the origin and `transferLineId` the line.
   *
   * Balance rows restate what is on hand rather than record a movement: `seed` (an item the backfill could not replay
   * starts from its on-hand at no cost) and `merge` (open rows merged when the company method changes). They have no
   * `movementId`, take kind `opening` and the time they were written, and revaluations of them link only to the row.
   */
  stockValuationLayers: defineTable({
    scope: v.union(v.literal('branch'), v.literal('transit')),
    branchId: v.id('branches'), variantId: v.id('productVariants'),
    transferLineId: v.optional(v.id('stockTransferLines')),
    movementId: v.optional(v.id('stockMovements')),
    /** Copied from the movement (a correction row takes the kind of the movement it corrects), for range reads. */
    kind: stockMovementKind, createdAt: v.number(),
    quantity: v.number(), value: v.number(),
    remainingQty: v.number(), remainingValue: v.number(),
    open: v.boolean(),
    cost: stockCostQuality,
    /** A deficit row's fills so far: the worst cost they came at, which becomes its cost once it is filled. */
    filledCost: v.optional(stockCostQuality),
    source: v.union(
      v.literal('receipt'), v.literal('entered'), v.literal('original'), v.literal('transfer'), v.literal('current'),
      v.literal('method'), v.literal('deficit'), v.literal('correction'), v.literal('revaluation'),
      v.literal('merge'), v.literal('seed'),
    ),
    /** Corrections, revaluations, reversals and transit takes point at the row they fix or draw from. */
    linkedLayerId: v.optional(v.id('stockValuationLayers')),
    actor: v.optional(v.string()), reason: v.optional(v.string()),
    /**
     * Moving average only: this row's units still blended into the item's value, as of the item's `averageLog` value
     * `averageAt`. Each average issue of q out of Q units takes q/Q of every unit's share, so a later cost entered for
     * the row moves the value by the change per unit × these units (what re-running the history would leave).
     */
    averageUnits: v.optional(v.number()),
    averageAt: v.optional(v.number()),
  })
    .index('by_movementId', ['movementId'])
    .index('by_scope_and_branchId_and_variantId_and_open', ['scope', 'branchId', 'variantId', 'open'])
    .index('by_branchId_and_kind_and_createdAt', ['branchId', 'kind', 'createdAt'])
    .index('by_transferLineId', ['transferLineId'])
    // Needs a cost and transit totals: cost sorts actual < estimated < missing, so `cost > 'actual'` is one range.
    .index('by_scope_and_open_and_cost', ['scope', 'open', 'cost'])
    .index('by_scope_and_branchId_and_open_and_cost', ['scope', 'branchId', 'open', 'cost']),

  /**
   * The running total per branch and item, like ERPNext's per item-warehouse Bin. `quantity` always equals
   * stockLevels.onHand. `estimatedQty` / `missingQty` count units in open inbound rows whose cost isn't actual.
   * `method` is the method this item's rows follow: a changed company method merges them on the next touch.
   */
  stockValues: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'),
    quantity: v.number(), value: v.number(),
    estimatedQty: v.number(), missingQty: v.number(), needsCost: v.boolean(),
    /** The last known actual unit cost, for estimates when nothing is on hand. */
    lastCost: v.optional(unitCost),
    method: stockCostMethod,
    /** Moving average only: −ln of the share of each unit still on hand after every average issue since stock was last empty. */
    averageLog: v.optional(v.number()),
    revision: v.number(),
  })
    .index('by_branchId_and_variantId', ['branchId', 'variantId'])
    .index('by_branchId_and_needsCost', ['branchId', 'needsCost']),

  /** The one-time backfill: items up to `throughCreationTime` (productVariants creation order) are valued. */
  stockValuationBackfill: defineTable({
    state: v.union(v.literal('running'), v.literal('done')),
    throughCreationTime: v.number(),
    variantsDone: v.number(),
    /** Items that start from a missing cost instead of their history; each is listed in stockValuationOversized. */
    oversizedCount: v.number(),
    /** The scheduled run. While `running`, a job that is no longer pending or running means the backfill stopped. */
    jobId: v.optional(v.id('_scheduled_functions')),
    /** After a stop and Resume: items left to value one per run (a page's worth), so an item that fails again can be set aside. */
    single: v.optional(v.number()),
    startedAt: v.number(),
    doneAt: v.optional(v.number()),
  }),

  /** Items the backfill started from a missing cost at their on-hand, and why. */
  stockValuationOversized: defineTable({
    variantId: v.id('productVariants'),
    /** `history`: too long for one transaction; `mismatch`: movements don't add up (or replay didn't); `failed`: its run failed twice. */
    reason: v.union(v.literal('history'), v.literal('mismatch'), v.literal('failed')),
    at: v.number(),
  }).index('by_variantId', ['variantId']),
};
