import { defineTable } from 'convex/server';
import { v } from 'convex/values';

export const lotAllocation = v.object({ lotId: v.id('stockLots'), quantity: v.number() });
export const transferState = v.union(v.literal('draft'), v.literal('inTransit'), v.literal('received'), v.literal('short'), v.literal('cancelled'));
export const transferEventKind = v.union(v.literal('receive'), v.literal('short'), v.literal('cancel'));
export const transferEvidence = v.object({
  lineId: v.id('stockTransferLines'), quantity: v.number(), movementId: v.id('stockMovements'),
  allocations: v.array(lotAllocation),
});
export const lotReceipt = v.object({ code: v.string(), expiresAt: v.number() });

/** The details a person can correct on a lot. Quantity changes only through the ledger; lots carry no cost. */
export const lotDetails = v.object({
  code: v.string(), supplierCode: v.optional(v.string()), expiresAt: v.number(), receivedAt: v.optional(v.number()),
});
export const lotCorrectionReason = v.union(v.literal('typed_wrong'), v.literal('supplier_changed'), v.literal('other'));

export const lotConversionBranch = v.object({
  branchId: v.id('branches'), expectedRevision: v.number(),
  lots: v.array(v.object({ code: v.string(), expiresAt: v.number(), quantity: v.number() })),
});

export const stockExpansionTables = {
  stockTracking: defineTable({
    variantId: v.id('productVariants'), enabledBy: v.string(), enabledAt: v.number(), convertedAt: v.optional(v.number()), lastExpiryAt: v.optional(v.number()),
    conversion: v.optional(v.object({
      fromBranchId: v.id('branches'), requestId: v.string(), fingerprint: v.string(),
    })),
  }).index('by_variantId', ['variantId']),

  stockLots: defineTable({
    variantId: v.id('productVariants'), code: v.string(), expiresAt: v.number(),
    /**
     * When the lot first arrived by a receipt (`lotArrivalKinds`). Absent on converted lots, lots first seen in a
     * count, and older lots the backfill found no receipt for; those never get the "Likely typed wrong" check.
     */
    receivedAt: v.optional(v.number()), supplierCode: v.optional(v.string()),
    /** When a person last corrected the expiry: the date was checked, so it is never flagged as likely typed wrong. */
    expiryCorrectedAt: v.optional(v.number()),
    /** When a person last corrected the arrival: the arrival backfill leaves such a lot alone. */
    arrivalCorrectedAt: v.optional(v.number()),
  }).index('by_variantId_and_code', ['variantId', 'code'])
    .index('by_code', ['code']),

  stockLotBalances: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), lotId: v.id('stockLots'),
    expiresAt: v.number(), onHand: v.number(), inStock: v.boolean(), revision: v.optional(v.number()),
    /** When this lot's units here were last counted, matching or not. */
    countedAt: v.optional(v.number()),
  }).index('by_branchId_and_lotId', ['branchId', 'lotId'])
    .index('by_lotId', ['lotId'])
    .index('by_branchId_and_inStock_and_expiresAt', ['branchId', 'inStock', 'expiresAt'])
    .index('by_branchId_and_variantId_and_inStock_and_expiresAt', ['branchId', 'variantId', 'inStock', 'expiresAt']),

  /** One row per correction of a lot's details, from the branch it was made at. Nothing is ever deleted. */
  stockLotCorrections: defineTable({
    lotId: v.id('stockLots'), variantId: v.id('productVariants'), branchId: v.id('branches'),
    actor: v.string(), actorLabel: v.string(), reasonCode: lotCorrectionReason, reason: v.optional(v.string()),
    before: lotDetails, after: lotDetails, createdAt: v.number(),
  }).index('by_lotId_and_createdAt', ['lotId', 'createdAt']),

  stockLotCountSessions: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), actor: v.string(),
    state: v.union(v.literal('open'), v.literal('complete')),
    startedAt: v.number(), completedAt: v.optional(v.number()),
    lots: v.array(v.object({ lotId: v.id('stockLots'), reviewedRevision: v.optional(v.number()), movementId: v.optional(v.id('stockMovements')) })),
  }).index('by_branchId_and_variantId_and_actor_and_state', ['branchId', 'variantId', 'actor', 'state']),

  stockLotMovements: defineTable({
    movementId: v.id('stockMovements'), allocations: v.array(lotAllocation),
    originalMovementId: v.optional(v.id('stockMovements')), reversed: v.optional(v.array(lotAllocation)),
  }).index('by_movementId', ['movementId']),

  stockReservations: defineTable({
    branchId: v.id('branches'), variantId: v.id('productVariants'), sourceKey: v.string(),
    quantity: v.number(), expiresAt: v.number(), allocations: v.array(lotAllocation),
    orderId: v.optional(v.id('orders')), checkout: v.optional(v.literal(true)),
    state: v.union(v.literal('active'), v.literal('released'), v.literal('consumed'), v.literal('expired')),
    actor: v.string(), createdAt: v.number(), closedAt: v.optional(v.number()), closedBy: v.optional(v.string()),
    movementId: v.optional(v.id('stockMovements')), closedReason: v.optional(v.literal('verified_count')),
    /**
     * Its lots were picked to last until then, past the hold's own end: a range order's pickup, which paying the
     * deposit extends the hold to. A lot correction keeps their expiry after it.
     */
    protectUntil: v.optional(v.number()),
  }).index('by_sourceKey', ['sourceKey'])
    .index('by_orderId_and_state_and_expiresAt', ['orderId', 'state', 'expiresAt'])
    .index('by_orderId_and_branchId_and_variantId', ['orderId', 'branchId', 'variantId'])
    .index('by_branchId_and_state_and_expiresAt', ['branchId', 'state', 'expiresAt'])
    .index('by_branchId_and_variantId_and_state_and_expiresAt', ['branchId', 'variantId', 'state', 'expiresAt']),

  stockTransfers: defineTable({
    originId: v.id('branches'), destinationId: v.id('branches'), sourceKey: v.string(),
    state: transferState, revision: v.optional(v.number()), creationFingerprint: v.optional(v.string()),
    createdBy: v.string(), note: v.optional(v.string()), createdAt: v.number(),
    sentAt: v.optional(v.number()), sentBy: v.optional(v.string()),
    closedAt: v.optional(v.number()), closedBy: v.optional(v.string()), shortageReason: v.optional(v.string()),
    /** The delivery this was started from ("Send to another branch"), so a second one holds only what is left. */
    fromReceiptId: v.optional(v.id('supplierReceipts')),
  }).index('by_sourceKey', ['sourceKey']).index('by_fromReceiptId', ['fromReceiptId'])
    .index('by_originId', ['originId']).index('by_destinationId', ['destinationId'])
    .index('by_originId_and_state', ['originId', 'state'])
    .index('by_destinationId_and_state', ['destinationId', 'state']),

  stockTransferLines: defineTable({
    transferId: v.id('stockTransfers'), variantId: v.id('productVariants'),
    quantity: v.number(), received: v.number(),
    dispatchMovementId: v.optional(v.id('stockMovements')),
    allocations: v.array(lotAllocation), receivedLots: v.array(lotAllocation),
  }).index('by_transferId', ['transferId']),

  stockTransferEvents: defineTable({
    transferId: v.id('stockTransfers'), operationKey: v.string(), fingerprint: v.string(),
    kind: transferEventKind,
    actor: v.string(), actorLabel: v.optional(v.string()), actingBranchId: v.optional(v.id('branches')),
    createdAt: v.number(), reason: v.optional(v.string()),
    receipts: v.array(transferEvidence), shortages: v.optional(v.array(transferEvidence)),
  }).index('by_transferId_and_operationKey', ['transferId', 'operationKey']).index('by_transferId', ['transferId']),
};
