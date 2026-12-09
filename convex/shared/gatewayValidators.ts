import { v } from 'convex/values';
import { messageLanguage } from './guestProfileOptions';

/**
 * Contract A (amended, W1b-2): the shapes every guest payment gateway speaks, as Convex validators so
 * attempts can store them and actions can hand them to mutations. bookings/payments/gateway.ts holds
 * the interface. Bank transfer and slip evidence are not a gateway: they stay on the staff-confirmed
 * transfer rail.
 */

export const gatewayMethod = v.union(v.literal('promptpay'), v.literal('card'));
export const gatewayMode = v.union(v.literal('hosted'), v.literal('embedded'));

export const gatewayIdentity = {
  providerId: v.string(),
  accountId: v.string(),
  channel: v.union(v.literal('web'), v.literal('desk_display')),
  configRevision: v.number(),
};

export const obligationRef = v.union(
  v.object({ kind: v.literal('stay'), bookingId: v.id('bookings'), revision: v.number() }),
  v.object({ kind: v.literal('order'), orderId: v.id('orders'), revision: v.number() }),
);

export const presentation = v.union(
  v.object({ kind: v.literal('redirect'), href: v.string() }),
  v.object({ kind: v.literal('qr'), data: v.string(), imageUrl: v.optional(v.string()), validUntil: v.optional(v.number()) }),
);

/**
 * Everything create() sends, frozen in a mutation before the first call: a retry sends exactly this.
 * `payerEmail` (an addition) is the server's own payer contact, which an embedded Thai QR needs.
 */
export const frozenCreateInput = v.object({
  ...gatewayIdentity,
  attemptKey: v.string(),
  obligation: obligationRef,
  method: gatewayMethod,
  mode: gatewayMode,
  amountMinor: v.number(),
  currency: v.string(),
  businessHoldUntil: v.number(),
  providerExpiresAt: v.union(v.number(), v.null()),
  locale: messageLanguage,
  returnUrl: v.string(),
  payerEmail: v.optional(v.string()),
});

export const captureRef = v.object({ providerCaptureId: v.string() });
const providerRef = v.object({ providerObjectId: v.string() });

export const providerStatus = v.union(
  /** `lastTryFailed`: the provider says the last payment try failed and nothing is in flight, so it may be cancelled now. */
  v.object({ kind: v.literal('open'), lastTryFailed: v.optional(v.boolean()) }),
  v.object({ kind: v.literal('processing') }),
  v.object({ kind: v.literal('captured'), capture: captureRef, amountMinor: v.number(), currency: v.string() }),
  /** The provider proves no money can arrive any more. */
  v.object({ kind: v.literal('closed_unpaid') }),
);

/** `refused` (an addition): the provider answered that it created nothing, so no money can arrive on it. */
export const createOutcome = v.union(
  v.object({ kind: v.literal('created'), ref: providerRef, presentation }),
  v.object({ kind: v.literal('unknown') }),
  v.object({ kind: v.literal('refused'), detail: v.string() }),
);

export const lookupOutcome = v.union(
  v.object({ kind: v.literal('found'), ref: providerRef, status: providerStatus }),
  v.object({ kind: v.literal('not_found') }),
  v.object({ kind: v.literal('unknown') }),
);

export const cancelOutcome = v.union(
  v.object({ kind: v.literal('canceled') }),
  v.object({ kind: v.literal('not_supported') }),
  v.object({ kind: v.literal('processing') }),
  v.object({ kind: v.literal('already_captured'), capture: captureRef }),
  v.object({ kind: v.literal('unknown') }),
);

export const REFUND_OUTCOMES = ['requested', 'accepted_by_provider', 'settled', 'failed', 'manual_required', 'unknown'] as const;
export const refundOutcome = v.object({
  kind: v.union(...REFUND_OUTCOMES.map(kind => v.literal(kind))),
  providerRefundId: v.optional(v.string()),
});
