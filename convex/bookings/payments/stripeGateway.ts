import { stripeLocale } from '../private/stripeHostedEvents';
import type {
  AttemptRef, CancelOutcome, Capabilities, CreateOutcome, FrozenCreateInput, GuestPaymentGateway,
  LookupOutcome, ProviderRef, RefundOp, RefundOutcome, SettlementLine, VerifiedWebhook,
} from './gateway';
import { refuse } from '../../shared/refuse';
import { STRIPE_API_VERSION, stripeConfigKey } from './config';
import { readEnv } from '../../lib/env';

/**
 * W1b-2: Stripe behind the gateway contract (gateway.ts). Hosted card and hosted Thai QR are Checkout
 * Sessions (a redirect); embedded Thai QR is a confirmed PaymentIntent whose QR we show ourselves.
 * The capture is the PaymentIntent. Stripe keeps idempotency keys for at least 24 hours, so a lost
 * create reply is retried with the same key and body inside that window. Stripe cannot find a
 * session by our attempt key alone, so `lookupByAttemptRef` is false. The stay checkout keeps its
 * own W1a-2 session code (stripeSessions.ts) and shares the webhook signature check below.
 */

const API = 'https://api.stripe.com/v1';
const HOUR_MS = 3_600_000;
export const STRIPE_IDEMPOTENCY_WINDOW_MS = 24 * HOUR_MS;
const SIGNATURE_TOLERANCE_S = 300;
const encoder = new TextEncoder();

const HOSTED = { lookupByAttemptRef: false, cancel: 'supported', partialRefund: true, sessionExpiry: { minMs: HOUR_MS / 2, maxMs: 24 * HOUR_MS },
  qrLifetimeKnown: false, webhook: 'signed_timestamped', idempotencyWindowMs: STRIPE_IDEMPOTENCY_WINDOW_MS } as const;
const STRIPE_CAPABILITIES: readonly Capabilities[] = [
  { method: 'card', mode: 'hosted', ...HOSTED },
  { method: 'promptpay', mode: 'hosted', ...HOSTED },
  { method: 'promptpay', mode: 'embedded', ...HOSTED, sessionExpiry: null },
];

/** Stripe's `Stripe-Signature`: a v1 HMAC-SHA256 over `timestamp.payload`, within five minutes. */
export async function validStripeSignature(payload: string, header: string | null, secret: string): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((part) => part.trim().split('=', 2)));
  const timestamp = Number(parts.t);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > SIGNATURE_TOLERANCE_S) return false;
  const signatures = header.split(',').filter((part) => part.trim().startsWith('v1=')).map((part) => part.trim().slice(3));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const signature of signatures) {
    if (!/^[a-f0-9]{64}$/i.test(signature)) continue;
    const bytes = Uint8Array.from(signature.match(/../g)!.map((hex) => parseInt(hex, 16)));
    if (await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${timestamp}.${payload}`))) return true;
  }
  return false;
}

type StripeObject = {
  id?: string; object?: string; status?: string; url?: string; payment_status?: string; currency?: string;
  amount?: number; amount_total?: number; amount_received?: number; fee?: number; net?: number; available_on?: number; type?: string;
  payment_intent?: string | StripeObject | null; source?: string | StripeObject | null;
  metadata?: Record<string, string | undefined>;
  next_action?: { promptpay_display_qr_code?: { data?: string; image_url_png?: string } } | null;
  last_payment_error?: { code?: string; message?: string } | null;
  fee_details?: { amount?: number; type?: string }[];
  data?: StripeObject[] | { object?: StripeObject }; has_more?: boolean;
  error?: { type?: string; message?: string };
};
/** `status` 0: no answer at all (network failure). */
type StripeReply = { status: number; body: StripeObject };

async function stripeCall(key: string, method: 'GET' | 'POST', path: string, params = new URLSearchParams(), idempotencyKey?: string): Promise<StripeReply> {
  const query = method === 'GET' && params.toString() ? `?${params}` : '';
  try {
    const response = await fetch(`${API}${path}${query}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION,
        ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(method === 'POST' ? { body: params } : {}),
    });
    let body: StripeObject = {};
    try { body = await response.json() as StripeObject; } catch { body = {}; }
    return { status: response.status, body };
  } catch {
    return { status: 0, body: {} };
  }
}

/** Stripe's own error types that mean the request was rejected and nothing was made or moved. */
const REFUSAL_TYPES: ReadonlySet<string> = new Set(['invalid_request_error', 'card_error']);

/**
 * A reply that proves the request created nothing: Stripe's own parsed client error. A timeout (408),
 * a key conflict (409), a rate limit (429), an idempotency error or a proxy's 4xx without Stripe's
 * error body proves nothing, so the outcome stays unknown.
 */
function refused(reply: StripeReply) {
  if (reply.status < 400 || reply.status >= 500 || reply.status === 408 || reply.status === 409 || reply.status === 429) return false;
  return REFUSAL_TYPES.has(reply.body.error?.type ?? '');
}

const OBJECT_ID = /^(cs|pi)_[A-Za-z0-9_]+$/;
const REFUND_ID = /^(re|pyr)_[A-Za-z0-9_]+$/;
const upper = (currency: string | undefined) => currency?.toUpperCase() ?? '';
const objectId = (value: StripeReply['body']['payment_intent']) => typeof value === 'string' ? value : value?.id;
const SETTLEMENT_PAGES = 10;
const SETTLEMENT_KINDS: Partial<Record<string, SettlementLine['kind']>> = { charge: 'charge', payment: 'charge', refund: 'refund', payment_refund: 'refund' };

function metadata(params: URLSearchParams, prefix: string, input: Pick<FrozenCreateInput, 'attemptKey' | 'obligation'>) {
  params.set(`${prefix}[onlineAttemptKey]`, input.attemptKey);
  params.set(`${prefix}[obligation]`, input.obligation.kind);
  if (input.obligation.kind === 'order') params.set(`${prefix}[orderId]`, input.obligation.orderId);
  else params.set(`${prefix}[bookingId]`, input.obligation.bookingId);
}

/** Where a Checkout Session or PaymentIntent stands now. */
function statusOf(body: StripeObject): LookupOutcome {
  const id = body.id;
  if (!id) return { kind: 'unknown' };
  const ref = { providerObjectId: id };
  if (body.object === 'checkout.session') {
    if (body.status === 'expired') return { kind: 'found', ref, status: { kind: 'closed_unpaid' } };
    if (body.status === 'open') return { kind: 'found', ref, status: { kind: 'open' } };
    if (body.status !== 'complete') return { kind: 'unknown' };
    const intent = typeof body.payment_intent === 'object' ? body.payment_intent : null;
    const captureId = objectId(body.payment_intent);
    if (body.payment_status === 'paid') {
      if (!captureId || !Number.isSafeInteger(body.amount_total) || !body.currency) return { kind: 'unknown' };
      return { kind: 'found', ref, status: { kind: 'captured', capture: { providerCaptureId: captureId }, amountMinor: body.amount_total!, currency: upper(body.currency) } };
    }
    // A completed session can never be paid again: a failed or cancelled payment behind it closes it.
    if (intent?.status === 'canceled' || intent?.status === 'requires_payment_method') return { kind: 'found', ref, status: { kind: 'closed_unpaid' } };
    return { kind: 'found', ref, status: { kind: 'processing' } };
  }
  if (body.object === 'payment_intent') {
    if (body.status === 'succeeded') {
      if (!Number.isSafeInteger(body.amount_received) || !body.currency) return { kind: 'unknown' };
      return { kind: 'found', ref, status: { kind: 'captured', capture: { providerCaptureId: id }, amountMinor: body.amount_received!, currency: upper(body.currency) } };
    }
    if (body.status === 'processing') return { kind: 'found', ref, status: { kind: 'processing' } };
    if (body.status === 'canceled') return { kind: 'found', ref, status: { kind: 'closed_unpaid' } };
    // A confirmed Thai QR whose payment failed falls back here with its QR gone: nothing is in flight,
    // so the attempt check cancels it now instead of holding the guest on a dead QR.
    if (body.status === 'requires_payment_method' && body.last_payment_error) return { kind: 'found', ref, status: { kind: 'open', lastTryFailed: true } };
    return { kind: 'found', ref, status: { kind: 'open' } };
  }
  return { kind: 'unknown' };
}

function refundOf(reply: StripeReply): RefundOutcome {
  if (reply.status !== 200) {
    return refused(reply) ? { kind: 'failed' } : { kind: 'unknown' };
  }
  const providerRefundId = reply.body.id && REFUND_ID.test(reply.body.id) ? reply.body.id : undefined;
  const id = providerRefundId ? { providerRefundId } : {};
  switch (reply.body.status) {
    case 'succeeded': return { kind: 'settled', ...id };
    // Thai QR refunds wait for the guest's bank account (requires_action), then send (pending).
    case 'pending': case 'requires_action': return { kind: 'accepted_by_provider', ...id };
    case 'failed': case 'canceled': return { kind: 'failed', ...id };
    default: return { kind: 'unknown', ...id };
  }
}

/** The signed event's id and what it is about: our attempt (signed metadata) and the provider object. */
export async function verifyStripeWebhook(payload: string, header: string | null, secret: string): Promise<VerifiedWebhook | null> {
  if (!(await validStripeSignature(payload, header, secret))) return null;
  let event: { id?: string; data?: { object?: StripeObject } };
  try { event = JSON.parse(payload) as typeof event; } catch { return null; }
  // An event without an id is still signed; only the stay handlers may accept it (they check their own fields).
  const eventKey = event.id ?? '';
  const object = event.data?.object ?? {};
  const attemptKey = object.metadata?.onlineAttemptKey;
  // A charge or refund names the PaymentIntent, which is the capture of every order payment.
  const providerObjectId = object.object === 'charge' || object.object === 'refund' ? objectId(object.payment_intent) : object.id;
  if (attemptKey && providerObjectId) return { eventKey, ref: { attemptKey, providerObjectId } };
  if (attemptKey) return { eventKey, ref: { attemptKey } };
  return { eventKey, ref: { providerObjectId: providerObjectId ?? '' } };
}

/** The Stripe gateway, or null when the server has no Stripe keys. */
export async function stripeGateway(): Promise<GuestPaymentGateway | null> {
  const key = readEnv('STRIPE_SECRET_KEY')?.trim();
  const secret = readEnv('STRIPE_WEBHOOK_SECRET')?.trim();
  const accountId = await stripeConfigKey();
  if (!key || !secret || !accountId) return null;

  async function lookup(ref: ProviderRef | AttemptRef): Promise<LookupOutcome> {
    const id = 'providerObjectId' in ref ? ref.providerObjectId : undefined;
    if (!id || !OBJECT_ID.test(id)) return { kind: 'unknown' };
    const reply = id.startsWith('cs_')
      ? await stripeCall(key!, 'GET', `/checkout/sessions/${id}`, new URLSearchParams({ 'expand[]': 'payment_intent' }))
      : await stripeCall(key!, 'GET', `/payment_intents/${id}`);
    if (reply.status === 404) return { kind: 'not_found' };
    return reply.status === 200 ? statusOf(reply.body) : { kind: 'unknown' };
  }

  return {
    identity: () => ({ providerId: 'stripe', accountId, channel: 'web', configRevision: 0 }),
    capabilities: () => STRIPE_CAPABILITIES,

    async create(input): Promise<CreateOutcome> {
      if (input.method === 'promptpay' && input.currency !== 'THB') return { kind: 'refused', detail: 'Thai QR takes baht only.' };
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1) return { kind: 'refused', detail: 'Invalid amount.' };
      const idempotencyKey = `${input.obligation.kind}-attempt:${input.attemptKey}`;
      const params = new URLSearchParams();
      if (input.mode === 'hosted') {
        if (input.providerExpiresAt === null) return { kind: 'refused', detail: 'A hosted page needs an end time.' };
        params.set('mode', 'payment');
        params.set('payment_method_types[0]', input.method);
        params.set('success_url', input.returnUrl);
        params.set('cancel_url', input.returnUrl);
        params.set('client_reference_id', input.attemptKey);
        metadata(params, 'metadata', input);
        metadata(params, 'payment_intent_data[metadata]', input);
        params.set('line_items[0][price_data][currency]', input.currency.toLowerCase());
        params.set('line_items[0][price_data][unit_amount]', String(input.amountMinor));
        params.set('line_items[0][price_data][product_data][name]', 'Payment');
        params.set('line_items[0][quantity]', '1');
        params.set('expires_at', String(Math.floor(input.providerExpiresAt / 1000)));
        params.set('locale', stripeLocale(input.locale));
        if (input.payerEmail) params.set('customer_email', input.payerEmail);
        const reply = await stripeCall(key, 'POST', '/checkout/sessions', params, idempotencyKey);
        if (reply.status === 200 && reply.body.id && reply.body.url) {
          return { kind: 'created', ref: { providerObjectId: reply.body.id }, presentation: { kind: 'redirect', href: reply.body.url } };
        }
        return refused(reply) ? { kind: 'refused', detail: reply.body.error?.message ?? 'Stripe refused the session.' } : { kind: 'unknown' };
      }
      if (input.method !== 'promptpay') return { kind: 'refused', detail: 'Stripe has no embedded card here.' };
      if (!input.payerEmail) return { kind: 'refused', detail: 'Stripe needs the payer email for an embedded Thai QR.' };
      params.set('amount', String(input.amountMinor));
      params.set('currency', 'thb');
      params.set('payment_method_types[0]', 'promptpay');
      params.set('payment_method_data[type]', 'promptpay');
      params.set('payment_method_data[billing_details][email]', input.payerEmail);
      params.set('confirm', 'true');
      metadata(params, 'metadata', input);
      const reply = await stripeCall(key, 'POST', '/payment_intents', params, idempotencyKey);
      const qr = reply.body.next_action?.promptpay_display_qr_code;
      if (reply.status === 200 && reply.body.id && qr?.data) {
        return {
          kind: 'created', ref: { providerObjectId: reply.body.id },
          // Stripe documents no QR lifetime: the guest sees our own hold.
          presentation: { kind: 'qr', data: qr.data, ...(qr.image_url_png ? { imageUrl: qr.image_url_png } : {}), validUntil: input.businessHoldUntil },
        };
      }
      return refused(reply) ? { kind: 'refused', detail: reply.body.error?.message ?? 'Stripe refused the payment.' } : { kind: 'unknown' };
    },

    lookup,

    async cancel(ref, requestKey): Promise<CancelOutcome> {
      const id = ref.providerObjectId;
      if (!OBJECT_ID.test(id)) return { kind: 'unknown' };
      const reply = await stripeCall(key, 'POST', id.startsWith('cs_') ? `/checkout/sessions/${id}/expire` : `/payment_intents/${id}/cancel`, undefined, requestKey);
      if (reply.status === 200 && (reply.body.status === 'expired' || reply.body.status === 'canceled')) return { kind: 'canceled' };
      // Cancelling an object that already moved on is an error: read what it is now.
      const now = await lookup(ref);
      if (now.kind !== 'found') return { kind: 'unknown' };
      if (now.status.kind === 'closed_unpaid') return { kind: 'canceled' };
      if (now.status.kind === 'captured') return { kind: 'already_captured', capture: now.status.capture };
      return now.status.kind === 'processing' ? { kind: 'processing' } : { kind: 'unknown' };
    },

    async refund(op: RefundOp): Promise<RefundOutcome> {
      if (!/^pi_[A-Za-z0-9_]+$/.test(op.capture.providerCaptureId)) return { kind: 'manual_required' };
      const params = new URLSearchParams({ payment_intent: op.capture.providerCaptureId, amount: String(op.amountMinor), 'metadata[refundKey]': op.refundKey });
      if (op.attemptKey) params.set('metadata[onlineAttemptKey]', op.attemptKey);
      return refundOf(await stripeCall(key, 'POST', '/refunds', params, `refund:${op.refundKey}`));
    },

    async readRefund(_refundKey, providerRefundId): Promise<RefundOutcome> {
      // Without Stripe's id only a replay of the same keyed request can find it (the drain does that inside the window).
      if (!providerRefundId || !REFUND_ID.test(providerRefundId)) return { kind: 'unknown' };
      const reply = await stripeCall(key, 'GET', `/refunds/${providerRefundId}`);
      return reply.status === 200 ? refundOf(reply) : { kind: 'unknown' };
    },

    async verifyWebhook(raw, headers) {
      return await verifyStripeWebhook(new TextDecoder().decode(raw), headers.get('stripe-signature'), secret);
    },

    async listSettlements(range): Promise<readonly SettlementLine[]> {
      const lines: SettlementLine[] = [];
      let after: string | undefined;
      for (let page = 0; ; page++) {
        // Never a silently short list: a range this busy is asked for in smaller ranges.
        if (page === SETTLEMENT_PAGES) refuse('refused', 'Too many Stripe settlements in this range. Ask for a shorter range.');
        const params = new URLSearchParams({
          'created[gte]': String(Math.floor(range.from / 1000)), 'created[lte]': String(Math.floor(range.to / 1000)), limit: '100', 'expand[]': 'data.source',
        });
        if (after) params.set('starting_after', after);
        const reply = await stripeCall(key, 'GET', '/balance_transactions', params);
        const rows = Array.isArray(reply.body.data) ? reply.body.data : null;
        if (reply.status !== 200 || !rows) refuse('refused', 'Stripe settlements are unavailable.');
        for (const row of rows) {
          // Money in (a charge or payment) or back out (a refund, negative); fees, payouts and adjustments are not a capture's.
          const kind = SETTLEMENT_KINDS[row.type ?? ''];
          if (!kind) continue;
          const source = typeof row.source === 'object' ? row.source : null;
          const captureId = objectId(source?.payment_intent);
          if (!captureId || !Number.isSafeInteger(row.amount) || !Number.isSafeInteger(row.fee) || !Number.isSafeInteger(row.net)) continue;
          const attemptKey = source?.metadata?.onlineAttemptKey;
          lines.push({
            kind, capture: { providerCaptureId: captureId }, grossMinor: row.amount!, feeMinor: row.fee!,
            feeTaxMinor: (row.fee_details ?? []).filter(fee => fee.type === 'tax').reduce((sum, fee) => sum + (fee.amount ?? 0), 0),
            netMinor: row.net!, currency: upper(row.currency), ...(attemptKey ? { attemptKey } : {}), settledAt: (row.available_on ?? 0) * 1000,
          });
        }
        if (!reply.body.has_more || !rows.length) break;
        after = rows[rows.length - 1].id;
      }
      return lines;
    },
  };
}
