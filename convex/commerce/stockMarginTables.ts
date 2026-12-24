/**
 * Retail margins (B2): each retail line's sale, returns and void by Bangkok month, and their sum per branch, month and
 * item. Only cost readers read these. All money is integer satang. The parent spreads `stockMarginTables` into
 * `commerceTables`.
 *
 * Why a rollup: a busy branch sells about 2,000 retail lines a month, and the margin of a year would read each line's
 * receipt and cost rows, far past one query's read limit. The rollup holds one row per item a branch sold in a month.
 */
import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { marginEntry } from '../shared/commerce/stockMargins';

export const stockMarginTables = {
  /**
   * One per retail line (a product row on a paid receipt whose goods left by a sale): its entries as last computed
   * from the receipt, its returns and its movements' cost rows. A refresh recomputes them and moves the monthly totals
   * by the difference, so running it again changes nothing. `entries` has one per month with activity.
   */
  stockMarginLines: defineTable({
    orderId: v.id('orders'), lineId: v.id('orderLines'),
    branchId: v.id('branches'), variantId: v.id('productVariants'),
    entries: v.array(marginEntry),
  }).index('by_orderId', ['orderId']),

  /**
   * The sum of the line entries for one branch, month (`YYYY-MM`, Bangkok) and item: units sold net of returns,
   * revenue excluding VAT, cost, and how many of the entries rest on an estimated or missing cost. Deleted when
   * everything in it nets to zero.
   */
  stockMarginMonths: defineTable({
    branchId: v.id('branches'), month: v.string(), variantId: v.id('productVariants'),
    units: v.number(), revenue: v.number(), cost: v.number(), estimated: v.number(), missing: v.number(),
  }).index('by_branchId_and_month_and_variantId', ['branchId', 'month', 'variantId']),

  /**
   * The one-time margins backfill: paid receipts, then voided ones (`status`), a page per run. `cursor` is where the
   * page starts and `lastOrderId` the last of its receipts already done: a run refreshes what fits and the next goes on
   * after it, so no receipt is handed off where a failure could lose it. A receipt that left the page since (voided)
   * makes the next run redo the page. `jobId` is the next run, so a chain that stopped (a failed run) shows as
   * stalled. `startedAt` names the chain: a run of an older chain does nothing. It starts when valuing existing stock
   * finishes, so sales from before valuation get the cost their replay gave them.
   */
  stockMarginBackfill: defineTable({
    state: v.union(v.literal('running'), v.literal('done')),
    status: v.union(v.literal('paid'), v.literal('void')),
    cursor: v.union(v.string(), v.null()),
    lastOrderId: v.optional(v.id('orders')),
    ordersDone: v.number(),
    startedAt: v.number(),
    doneAt: v.optional(v.number()),
    jobId: v.optional(v.id('_scheduled_functions')),
  }),
};
