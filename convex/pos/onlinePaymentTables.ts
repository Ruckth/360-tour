import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { guestPayMethod, guestSaleSource, payMode, saleOrigin } from '../shared/financeValidators';
import { frozenCreateInput, presentation, providerStatus } from '../shared/gatewayValidators';
import { messageLanguage } from '../shared/guestProfileOptions';

/**
 * W1b-1 guest online order payments (pos/private/onlinePayment.ts). An attempt holds one order's
 * claim (`orders.activeOnlineAttemptId`) from admission until it is posted once, proven unpaid, or
 * staff close it. Money that arrives when the order can no longer take it becomes one refund row.
 */
export const ONLINE_ATTEMPT_STATES = ['reserved', 'presented', 'processing', 'captured', 'closed_unpaid', 'paid_after_hold', 'recovery'] as const;
export type OnlineAttemptState = (typeof ONLINE_ATTEMPT_STATES)[number];
export const onlineAttemptState = v.union(...ONLINE_ATTEMPT_STATES.map(state => v.literal(state)));

export const guestPayGrantScope = v.union(v.literal('bill_pay'), v.literal('provider_return'));
const guestPayGrantOrigin = v.union(v.literal('guest_web'), v.literal('guest_trip'), v.literal('guest_villa_menu'), v.literal('guest_chat'));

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
    /**
     * W1b-2 request evidence: exactly what create() sends, frozen before the first call. Retries send
     * this same input with the same key, and only until `windowEndsAt` (the provider's idempotency window).
     */
    providerRequest: v.optional(v.object({
      input: frozenCreateInput, idempotencyKey: v.string(), frozenAt: v.number(), windowEndsAt: v.number(), tries: v.number(),
    })),
    /** W1b-2 response evidence: the provider's last create answer, without secrets. */
    providerResponse: v.optional(v.object({
      kind: v.union(v.literal('created'), v.literal('unknown'), v.literal('refused')), at: v.number(), detail: v.optional(v.string()),
    })),
    /** What the guest is shown (the page link or the QR), so a reload shows the same one and never starts a second charge. */
    presentation: v.optional(presentation),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_attemptKey', ['attemptKey'])
    .index('by_providerId_and_providerObjectId', ['providerId', 'providerObjectId'])
    .index('by_providerId_and_providerCaptureId', ['providerId', 'providerCaptureId'])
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
    /** W1b-2 drain: when to ask the provider again (requested, unknown or accepted refunds). */
    nextCheckAt: v.optional(v.number()),
    tries: v.optional(v.number()),
    /** Staff noted how a failed or manual refund was settled outside the gateway. Moves no money. */
    resolution: v.optional(v.object({ note: v.string(), by: v.string(), at: v.number() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_refundKey', ['refundKey'])
    .index('by_providerId_and_providerRefundId', ['providerId', 'providerRefundId'])
    .index('by_state_and_updatedAt', ['state', 'updatedAt'])
    .index('by_state_and_nextCheckAt', ['state', 'nextCheckAt'])
    /** Staff's list: failed and manual refunds not yet resolved (no `resolution`). */
    .index('by_state_and_resolutionAt', ['state', 'resolution.at'])
    .index('by_attemptId', ['attemptId']),

  /**
   * W1b-2: one row per signed provider event about an online attempt, saved before we acknowledge it.
   * The drain reads the payment again (`read`), keeps what it found, then posts it once (`post`); a
   * failed read and a failed post retry separately. `failed` rows need staff and never settle.
   */
  onlinePaymentEvents: defineTable({
    providerId: v.string(),
    eventKey: v.string(),
    attemptId: v.optional(v.id('onlinePaymentAttempts')),
    attemptKey: v.optional(v.string()),
    /** The provider object the signed event named. */
    providerObjectId: v.optional(v.string()),
    state: v.union(v.literal('pending'), v.literal('confirmed'), v.literal('failed')),
    stage: v.union(v.literal('read'), v.literal('post')),
    /** The provider's status as read again (normalized evidence), once the read succeeded. */
    status: v.optional(providerStatus),
    outcome: v.optional(v.string()),
    tries: v.number(),
    nextCheckAt: v.optional(v.number()),
    receivedAt: v.number(),
    updatedAt: v.number(),
  }).index('by_providerId_and_eventKey', ['providerId', 'eventKey'])
    .index('by_attemptKey', ['attemptKey'])
    .index('by_state_and_nextCheckAt', ['state', 'nextCheckAt']),

  /**
   * W1b-3: secret-link grants for the private guest pay page (/pay/<token>). Random 32-byte secret
   * stored only as its purpose-labelled SHA-256 hash. One order, no trip, payer/contact restricted.
   * `bill_pay` opens the bill and can start payments; `provider_return` is a narrow read-only return
   * grant given to hosted gateways so the raw pay secret never leaves our origin.
   */
  guestPayGrants: defineTable({
    /** SHA-256 of the purpose-labelled secret; the secret itself is never stored. */
    tokenHash: v.string(),
    scope: guestPayGrantScope,
    obligationKind: v.literal('order'),
    orderId: v.id('orders'),
    /** Set on `provider_return` grants to tie the return page to that specific payment attempt. */
    attemptKey: v.optional(v.string()),
    saleOrigin: guestPayGrantOrigin,
    source: guestSaleSource,
    /** 1 for the order's first grant in this scope; each replacement bumps it. */
    version: v.number(),
    issuedAt: v.number(),
    /** Who issued it (`system`, a staff identity, or the parent pay grant). Never guest contact. */
    issuedBy: v.string(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    revokedReason: v.optional(v.union(v.literal('replaced'), v.literal('revoked'))),
  }).index('by_tokenHash', ['tokenHash'])
    .index('by_orderId_and_scope_and_version', ['orderId', 'scope', 'version'])
    .index('by_expiresAt', ['expiresAt']),
};
