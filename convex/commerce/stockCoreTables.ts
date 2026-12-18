import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { stockSellMode } from '../shared/commerce/stock';
import { stockOperationKind, stockOperationPreviewLine } from './stockValidators';

export const stockCoreTables = {
  stockBins: defineTable({
    branchId: v.id('branches'), name: v.string(), normalizedName: v.string(),
  }).index('by_branchId_and_normalizedName', ['branchId', 'normalizedName']),
  stockBinPositions: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), binId: v.id('stockBins'),
    lotId: v.optional(v.id('stockLots')), quantity: v.number(),
  }).index('by_branchId_and_variantId_and_binId_and_lotId', ['branchId', 'variantId', 'binId', 'lotId'])
    .index('by_branchId_and_binId', ['branchId', 'binId']),
  stockBinRelocations: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), requestKey: v.string(), lotId: v.optional(v.id('stockLots')),
    from: v.union(v.id('stockBins'), v.null()), to: v.union(v.id('stockBins'), v.null()),
    quantity: v.number(), fromBefore: v.number(), fromAfter: v.number(),
    toBefore: v.number(), toAfter: v.number(), actor: v.string(), actorTokenIdentifier: v.optional(v.string()), createdAt: v.number(),
  }).index('by_branchId_and_requestKey', ['branchId', 'requestKey'])
    .index('by_branchId_and_variantId', ['branchId', 'variantId']),
  stockReorderPoints: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'),
    quantity: v.optional(v.number()), revision: v.number(), changedBy: v.string(), changedAt: v.number(),
  }).index('by_branchId_and_variantId', ['branchId', 'variantId']),
  stockOperations: defineTable({
    branchId: v.id('branches'), kind: stockOperationKind, actor: v.string(), actorLabel: v.string(),
    reason: v.optional(v.string()), reasonCode: v.optional(v.string()), createdAt: v.number(),
    originalMovementId: v.optional(v.id('stockMovements')),
    physicalCount: v.optional(v.number()),
    lines: v.array(v.object({
      ...stockOperationPreviewLine, movementId: v.id('stockMovements'), unitCost: v.optional(v.number()),
    })),
  }).index('by_kind', ['kind']),
  stockOperationKeys: defineTable({
    branchId: v.id('branches'), actor: v.string(), action: v.string(), key: v.string(),
    fingerprint: v.string(), resultId: v.string(), resultType: v.union(v.literal('operation'), v.literal('report'), v.literal('count'), v.literal('lotCorrection')),
    /** Expired-lot write-off: the lots whose held or binned units stayed, so a replay reports them too. */
    skippedLots: v.optional(v.array(v.object({ lotId: v.id('stockLots'), held: v.number(), inBins: v.number() }))),
  }).index('by_branch_actor_action_key', ['branchId', 'actor', 'action', 'key']),
  stockCorrections: defineTable({
    originalMovementId: v.id('stockMovements'), reversed: v.number(), revision: v.number(),
  }).index('by_original', ['originalMovementId']),
  stockProblemReports: defineTable({
    branchId: v.id('branches'), movementId: v.id('stockMovements'),
    actor: v.string(), actorLabel: v.string(), reason: v.string(), createdAt: v.number(),
    status: v.union(v.literal('open'), v.literal('resolved')), revision: v.number(),
    requestedQuantity: v.optional(v.number()), reviewedRevision: v.optional(v.number()),
    resolution: v.optional(v.string()), resolvedBy: v.optional(v.string()),
    resolvedAt: v.optional(v.number()), correctionId: v.optional(v.id('stockOperations')),
  }).index('by_branch_status_date', ['branchId', 'status', 'createdAt'])
    .index('by_movement_actor', ['movementId', 'actor'])
    .index('by_movementId_and_branchId_and_status', ['movementId', 'branchId', 'status']),
  /** Shortages on paid sales and completed treatments, one per item and source. */
  stockExceptions: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), kind: v.union(v.literal('oversold'), v.literal('service_shortage')),
    appointmentId: v.optional(v.id('appointments')), orderId: v.optional(v.id('orders')), attemptId: v.optional(v.id('paymentAttempts')),
    quantity: v.number(), sellableSeen: v.number(), mode: stockSellMode,
    /** Service supplies required but not deducted. Zero when the full use posted into negative stock. */
    unpostedQuantity: v.optional(v.number()),
    /** The staff email that ticked "in hand" in Warn; absent when nobody was asked. */
    confirmedBy: v.optional(v.string()),
    status: v.union(v.literal('open'), v.literal('resolved')),
    dedupeKey: v.string(), createdAt: v.number(),
  }).index('by_branchId_and_status', ['branchId', 'status'])
    .index('by_dedupeKey', ['dedupeKey'])
    .index('by_orderId', ['orderId']),
};
