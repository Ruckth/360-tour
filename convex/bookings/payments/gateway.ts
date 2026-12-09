import type { Infer } from 'convex/values';
import type {
  cancelOutcome, captureRef, createOutcome, frozenCreateInput, gatewayMethod, gatewayMode, lookupOutcome, obligationRef, presentation,
  providerStatus, refundOutcome,
} from '../../shared/gatewayValidators';
import { stripeGateway } from './stripeGateway';

/**
 * W1b-2: Contract A (amended), complete. Every gateway (Stripe now, Beam next) plugs into these
 * steps; adding one changes only gateway code. The registry is server-only. Bank transfer is not a
 * gateway: it stays on the staff-confirmed transfer rail (bookings/transferChecks.ts).
 *
 * 1. Save the attempt and its frozen input in a mutation before calling create().
 * 2. create() unknown: look up by attempt ref where supported. Retry create() only with the same frozen
 *    input and only inside idempotencyWindowMs. Otherwise, or if lookup is unknown: state "recovery".
 * 3. The bill stays locked to the attempt until it is captured (posted once), the provider proves
 *    closed_unpaid or canceled, or staff close it under the late-money policy.
 * 4. Our hold ending is not the provider closing: try cancel(); if not_supported, processing or unknown, keep watching.
 * 5. Webhooks: verify the raw signature, save eventKey and its work state before acknowledging, look up
 *    again, match identity, attempt, amount and currency, then post once. Read and post retry separately.
 * 6. Refunds are keyed by refundKey. Unknown means readRefund() until settled or failed; never a second refund.
 * POS drives these steps (pos/onlinePayments.ts, pos/private/onlinePaymentRecovery.ts).
 */

export type GatewayIdentity = { providerId: string; accountId: string; channel: 'web' | 'desk_display'; configRevision: number };
export type PayMethod = Infer<typeof gatewayMethod>;
export type GatewayMode = Infer<typeof gatewayMode>;
/** One entry per method and mode; a method or mode a gateway lacks is simply not listed (unavailable). */
export type Capabilities = {
  method: PayMethod; mode: GatewayMode;
  /** Can we find a charge whose create reply was lost, by our attempt key alone? */
  lookupByAttemptRef: boolean;
  cancel: 'supported' | 'link_only' | 'none';
  partialRefund: boolean;
  sessionExpiry: { minMs: number; maxMs: number } | null;
  qrLifetimeKnown: boolean;
  webhook: 'signed_timestamped' | 'signed_no_timestamp';
  idempotencyWindowMs: number;
};
export type ObligationRef = Infer<typeof obligationRef>;
export type AttemptRef = { attemptKey: string };
export type ProviderRef = { providerObjectId: string };
export type CaptureRef = Infer<typeof captureRef>;
export type Presentation = Infer<typeof presentation>;
/** One balance line: money in for a capture (`charge`) or back out of it (`refund`, negative amounts). */
export type SettlementLine = {
  kind: 'charge' | 'refund'; capture: CaptureRef; grossMinor: number; feeMinor: number; feeTaxMinor: number; netMinor: number;
  currency: string; attemptKey?: string; settledAt: number;
};
export type FrozenCreateInput = Infer<typeof frozenCreateInput>;
export type ProviderStatus = Infer<typeof providerStatus>;
export type CreateOutcome = Infer<typeof createOutcome>;
export type LookupOutcome = Infer<typeof lookupOutcome>;
export type CancelOutcome = Infer<typeof cancelOutcome>;
export type RefundOp = { refundKey: string; capture: CaptureRef; amountMinor: number; currency: string; attemptKey?: string };
export type RefundOutcome = Infer<typeof refundOutcome>;
/** A verified webhook names its event and what it is about: our attempt (signed metadata) and/or the provider's object. */
export type VerifiedWebhook = { eventKey: string; ref: ProviderRef | AttemptRef | (ProviderRef & AttemptRef) };

export interface GuestPaymentGateway {
  identity(): GatewayIdentity;
  capabilities(): readonly Capabilities[];
  create(input: FrozenCreateInput): Promise<CreateOutcome>;
  lookup(ref: ProviderRef | AttemptRef): Promise<LookupOutcome>;
  cancel(ref: ProviderRef, requestKey: string): Promise<CancelOutcome>;
  refund(op: RefundOp): Promise<RefundOutcome>;
  readRefund(refundKey: string, providerRefundId?: string): Promise<RefundOutcome>;
  verifyWebhook(raw: Uint8Array, headers: Headers): Promise<VerifiedWebhook | null>;
  listSettlements(range: { from: number; to: number }): Promise<readonly SettlementLine[]>;
}

/** The registry: a configured gateway by id, or null (not set up here, or unknown). */
export async function gatewayFor(providerId: string): Promise<GuestPaymentGateway | null> {
  if (providerId === 'stripe') return await stripeGateway();
  return null;
}

export function capabilityOf(gateway: Pick<GuestPaymentGateway, 'capabilities'>, method: PayMethod, mode: GatewayMode) {
  return gateway.capabilities().find(entry => entry.method === method && entry.mode === mode) ?? null;
}

export function providerRefOf(ref: ProviderRef | AttemptRef): string | undefined {
  return 'providerObjectId' in ref ? ref.providerObjectId : undefined;
}

export function attemptRefOf(ref: ProviderRef | AttemptRef): string | undefined {
  return 'attemptKey' in ref ? ref.attemptKey : undefined;
}
