import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { guestPayMethod, guestSaleSource, payMode, saleOrigin } from '../shared/financeValidators';
import { messageLanguage } from '../shared/guestProfileOptions';

/**
 * W1b-1 guest online order payments (pos/private/onlinePayment.ts). An attempt holds one order's
 * claim (`orders.activeOnlineAttemptId`) from admission until it is posted once, proven unpaid, or
 * staff close it. Money that arrives when the order can no longer take it becomes one refund row.
 */
export const ONLINE_ATTEMPT_STATES = ['reserved', 'presented', 'processing', 'captured', 'closed_unpaid', 'paid_after_hold', 'recovery'] as const;
export type OnlineAttemptState = (typeof ONLINE_ATTEMPT_STATES)[number];
const onlineAttemptState = v.union(...ONLINE_ATTEMPT_STATES.map(state => v.literal(state)));

export const ONLINE_REFUND_STATES = ['requested', 'accepted_by_provider', 'settled', 'failed', 'manual_required', 'unknown'] as const;
const onlineRefundState = v.union(...ONLINE_REFUND_STATES.map(state => v.literal(state)));

/** Staff work a paid deliverable needs (W13b turns these into tasks). */
const paidWorkKind = v.union(v.literal('service'), v.literal('appointment'), v.literal('item'), v.literal('fee'));

export const onlinePaymentTables = {
  onlinePaymentAttempts: defineTable({
    orderId: v.id('orders'),
    /** Ours, stable, sent to the provider as its reference; also the settlement key on the receipt. */
    attemptKey: v.string(),
    method: guestPayMethod,
    /** The gateway; absent for bank transfer. */
    providerId: v.optional(v.string()),
    mode: payMode,
    state: onlineAttemptState,
    branchId: v.optional(v.id('branches')),
    saleOrigin,
    guestLocale: messageLanguage,
    source: guestSaleSource,
    /** What the guest was asked to pay, frozen at admission: integer minor units, never from the browser. */
    quote: v.object({ revision: v.number(), amountMinor: v.number(), currency: v.string() }),
    /** Our hold on the bill. Its end is not the provider closing: the claim stays until the outcome is known. */
    holdUntil: v.number(),
    /** When recovery (an unknown outcome) should look again. */
    nextCheckAt: v.optional(v.number()),
    providerObjectId: v.optional(v.string()),
    providerCaptureId: v.optional(v.string()),
    transferCheckId: v.optional(v.id('guestTransferChecks')),
    receiptNumber: v.optional(v.number()),
    closedReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_attemptKey', ['attemptKey'])
    .index('by_providerId_and_providerObjectId', ['providerId', 'providerObjectId'])
    .index('by_orderId_and_state', ['orderId', 'state'])
    .index('by_state_and_nextCheckAt', ['state', 'nextCheckAt']),

  /**
   * The paid-order outbox, written in the settlement transaction: one row per deliverable, so staff
   * work is created and retried after the money is posted, never before or twice.
   */
  paidOrderEvents: defineTable({
    settlementKey: v.string(),
    deliverableKey: v.string(),
    orderId: v.id('orders'),
    lineId: v.optional(v.id('orderLines')),
    branchId: v.optional(v.id('branches')),
    saleOrigin,
    source: guestSaleSource,
    receiptNumber: v.number(),
    workKind: paidWorkKind,
    state: v.union(v.literal('pending'), v.literal('done')),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_settlementKey_and_deliverableKey', ['settlementKey', 'deliverableKey'])
    .index('by_state_and_createdAt', ['state', 'createdAt'])
    .index('by_orderId', ['orderId']),

  /** One refund operation per `refundKey`. Unknown means read it again, never a second refund. */
  onlineRefunds: defineTable({
    refundKey: v.string(),
    orderId: v.id('orders'),
    attemptId: v.id('onlinePaymentAttempts'),
    method: guestPayMethod,
    providerId: v.optional(v.string()),
    providerCaptureId: v.optional(v.string()),
    providerRefundId: v.optional(v.string()),
    amountMinor: v.number(),
    currency: v.string(),
    reason: v.string(),
    state: onlineRefundState,
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_refundKey', ['refundKey'])
    .index('by_providerId_and_providerRefundId', ['providerId', 'providerRefundId'])
    .index('by_state_and_updatedAt', ['state', 'updatedAt'])
    .index('by_attemptId', ['attemptId']),
};
