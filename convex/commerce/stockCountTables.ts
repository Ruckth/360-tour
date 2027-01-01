import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { countEntryMode, countLineStatus, countSalesMode, countScope, countScopeKind, countState, countTotals, foundLot } from './stockValidators';

/**
 * Stocktake rounds. A round's lines carry the live balance read when each count was saved
 * (`systemAtCount`), so posting adds only the difference and sales during the count stay.
 * Count events are `recordChanges` rows (entityType `stockCount`), not a table of their own.
 */
export const stockCountTables = {
  stockCountSessions: defineTable({
    branchId: v.id('branches'), scope: countScope,
    /** Items scope only: the 1–500 picked variants, read while preparing and by the open-round guard. */
    itemIds: v.optional(v.array(v.id('productVariants'))),
    blind: v.boolean(), salesMode: countSalesMode, state: countState,
    /** True from start until posted or cancelled; one open round per branch. */
    open: v.boolean(),
    /** Sent without every whole-branch line counted, or cut at the line cap. Only an unpartial branch round unlocks Block. */
    partial: v.optional(v.boolean()),
    counters: v.optional(v.array(v.id('staffGrants'))),
    /** The branch's recount rule (units), copied at start. */
    recountUnits: v.number(),
    createdBy: v.string(), createdByLabel: v.string(), startedAt: v.number(), lastActivityAt: v.number(),
    prepareCursor: v.optional(v.string()),
    /** Why the last prepare run stopped; the header shows it and a lead can retry. */
    prepareError: v.optional(v.string()),
    submittedBy: v.optional(v.string()), submittedAt: v.optional(v.number()),
    approvedBy: v.optional(v.string()), approvedByLabel: v.optional(v.string()), approvedAt: v.optional(v.number()),
    selfApproved: v.optional(v.boolean()),
    /** The approver asked for lines counted in an earlier month to be dated the day they were counted. */
    datedAsCounted: v.optional(v.boolean()),
    cancelledBy: v.optional(v.string()), cancelledAt: v.optional(v.number()), cancelReason: v.optional(v.string()),
    totals: countTotals,
    /** The latest recount: 1 for the first send-back. Only lines sent back in it take counts during a recount. */
    recountRound: v.optional(v.number()),
    /** `skippedLines`: lines posting skipped. A round with any is no full count: it never unlocks Block. */
    postCursor: v.optional(v.string()), postedLines: v.number(), skippedLines: v.number(),
    /** The scheduled posting run the round waits on; once it failed, a lead can retry. */
    postJobId: v.optional(v.id('_scheduled_functions')),
    /**
     * One-line runs left after a failed run (a page's worth); then full pages again. While set, the next failure's
     * retry skips the line that failed.
     */
    postSingle: v.optional(v.number()),
    /** When the last posting page finished. */
    postedAt: v.optional(v.number()),
    revision: v.number(),
  }).index('by_branchId_and_open', ['branchId', 'open'])
    .index('by_branchId_and_startedAt', ['branchId', 'startedAt'])
    /** Open rounds at every branch: lot tracking is company-wide, so it checks them all (at most one per branch). */
    .index('by_open', ['open']),

  stockCountLines: defineTable({
    sessionId: v.id('stockCountSessions'), branchId: v.id('branches'), variantId: v.id('productVariants'),
    lotId: v.optional(v.id('stockLots')), binId: v.optional(v.id('stockBins')),
    foundLot: v.optional(foundLot),
    barcode: v.optional(v.string()), sku: v.optional(v.string()), label: v.string(),
    status: countLineStatus,
    snapshotOnHand: v.number(),
    countedQty: v.optional(v.number()), countedAt: v.optional(v.number()),
    /** When the earliest save that is part of `countedQty` was made: an addition keeps it, a new count moves it. */
    countedFrom: v.optional(v.number()),
    /** Who saved the current count, shown at review and kept in the first count when a line goes back. */
    countedByLabel: v.optional(v.string()),
    systemAtCount: v.optional(v.number()), diff: v.optional(v.number()),
    /** `recountRound`: the round's recount this line was last sent back in (0: never). */
    changed: v.boolean(), overRule: v.boolean(), recountRound: v.number(),
    firstCount: v.optional(v.object({ qty: v.number(), systemAtCount: v.number(), by: v.string(), at: v.number() })),
    recountAssignee: v.optional(v.id('staffGrants')),
    reasonCode: v.optional(v.string()), note: v.optional(v.string()),
    /**
     * Posting: `frozenDelta` is the counted difference (fixed since approval, when counting closed), `postedDelta`
     * what the movement wrote. `postSkip` says why a line was skipped (no movement) or posted differently
     * (a lot clamped at 0, units left Unassigned).
     */
    frozenDelta: v.optional(v.number()), postedDelta: v.optional(v.number()),
    movementId: v.optional(v.id('stockMovements')), postSkip: v.optional(v.string()),
    revision: v.number(), addedAfterStart: v.optional(v.boolean()),
    /**
     * Added by stock that arrived after the start; true until the line's first save. The round's `totals.lines`
     * takes the line in at that save, so the stock ledger never writes the round.
     */
    newStockPending: v.optional(v.boolean()),
  }).index('by_sessionId_and_status', ['sessionId', 'status'])
    .index('by_sessionId_and_newStockPending', ['sessionId', 'newStockPending'])
    /** New-stock lines never sent back stay countable in review; the header asks whether a round has any. */
    .index('by_sessionId_and_addedAfterStart_and_recountRound', ['sessionId', 'addedAfterStart', 'recountRound'])
    /** Found lots not tied to a real lot (no `lotId`), checked at review for a code a real lot took with another expiry. */
    .index('by_sessionId_and_lotId_and_foundLotCode', ['sessionId', 'lotId', 'foundLot.code'])
    .index('by_sessionId_and_variantId_and_lotId', ['sessionId', 'variantId', 'lotId'])
    /** Changed lines; those still without a reason (`reasonCode` unset) for the approval check. */
    .index('by_sessionId_and_changed_and_reasonCode', ['sessionId', 'changed', 'reasonCode'])
    /** The review's pages, in the count's own order: a line stays on its page when it gets a reason. */
    .index('by_sessionId_and_changed', ['sessionId', 'changed'])
    .index('by_sessionId_and_barcode', ['sessionId', 'barcode'])
    /** A counter's own counted lines (`countedByLabel` is set only while a line holds a count). */
    .index('by_sessionId_and_countedByLabel', ['sessionId', 'countedByLabel'])
    /** Lines posting skipped or posted differently, changed or not. */
    .index('by_sessionId_and_postSkip', ['sessionId', 'postSkip']),

  /** One row per save, kept for who-counted-what and the approver rule. `clientKey` dedupes one counter's retries. */
  stockCountEntries: defineTable({
    sessionId: v.id('stockCountSessions'), lineId: v.id('stockCountLines'),
    /** The line's item: "You counted N items" counts an item's lots once. */
    variantId: v.id('productVariants'),
    actor: v.string(), actorLabel: v.string(), staffGrantId: v.optional(v.id('staffGrants')),
    quantity: v.number(), mode: countEntryMode, clientKey: v.string(), fingerprint: v.string(),
    /** The line's count and revision after this save, returned when the same key is replayed. */
    countedQty: v.number(), lineRevision: v.number(),
    recountRound: v.number(), at: v.number(),
    /** Saved with "matches the system": `quantity` is the live balance the save recorded. */
    matchSystem: v.optional(v.boolean()),
    /** The save that took the line's count back (`clear`); `quantity` and `countedQty` are 0. */
    cleared: v.optional(v.boolean()),
  }).index('by_sessionId_and_actor_and_clientKey', ['sessionId', 'actor', 'clientKey']),

  /**
   * One row per open round, written only at start, on rare state changes and at close, so the stock ledger checks
   * for an open round without reading the round document that every save writes. `acceptsNewStock`: arriving stock
   * still joins the round. `salesMode` is read by the sale path, and a paused item's refusal names the scope from
   * `binId`/`categoryId`, so even a refused sale never reads the round.
   */
  stockCountOpenRounds: defineTable({
    branchId: v.id('branches'), sessionId: v.id('stockCountSessions'), scopeKind: countScopeKind,
    binId: v.optional(v.id('stockBins')), categoryId: v.optional(v.id('productCategories')),
    acceptsNewStock: v.boolean(), salesMode: countSalesMode,
  }).index('by_branchId', ['branchId'])
    .index('by_sessionId', ['sessionId']),
};
