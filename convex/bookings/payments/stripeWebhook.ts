import { internal } from '../../_generated/api';
import type { ActionCtx } from '../../_generated/server';
import { routeGatewayEvent } from './gatewayHttp';
import { verifyStripeWebhook } from './stripeGateway';
import { readEnv } from '../../lib/env';
import { onLiveSite } from './config';

/** The events that say money arrived. */
const PAID_EVENTS = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'payment_intent.succeeded', 'charge.succeeded']);

/** A signed test-mode payment moved no money: on the live site it pays for nothing. Its refunds still pass. */
function testPaymentOnLiveSite(body: string) {
  try {
    const event: { livemode?: unknown; type?: unknown } = JSON.parse(body);
    return event.livemode === false && typeof event.type === 'string' && PAID_EVENTS.has(event.type) && onLiveSite();
  } catch {
    return false; // The handler below answers a body it cannot read.
  }
}

/** POST /stripe/webhook (routed in convex/http.ts): verifies the signature, then routes the event to orders, stays or services. */
export async function handleStripeWebhook(ctx: Pick<ActionCtx, 'runMutation' | 'runQuery'>, request: Request): Promise<Response> {
  const secret = readEnv('STRIPE_WEBHOOK_SECRET');
  if (!secret) return new Response('Webhook not configured', { status: 503 });
  const body = await request.text();
  const verified = await verifyStripeWebhook(body, request.headers.get('stripe-signature'), secret);
  if (!verified) return new Response('Invalid signature', { status: 400 });
  if (testPaymentOnLiveSite(body)) {
    console.warn('Stripe sent a test payment to the live site; nothing was marked paid');
    return new Response('Test payment ignored');
  }
  // W1b-2: a guest's online order payment is saved for the gateway drain; stays and services continue below.
  const orderEvent = await routeGatewayEvent(ctx, 'stripe', verified);
  if (orderEvent) return orderEvent;
  let event: {
    id?: string; created?: number; type?: string; api_version?: string;
    data?: { object?: {
      id?: string; client_reference_id?: string; metadata?: Record<string, string | undefined>; payment_status?: string; amount_total?: number; currency?: string;
      payment_intent?: string; payment_method_types?: string[]; amount_refunded?: number; amount?: number; status?: string; charge?: string;
      refunds?: { data?: Array<{ id?: string; amount?: number; currency?: string; status?: string }> };
    } };
  };
  try {
    event = JSON.parse(body);
  } catch {
    return new Response('Invalid payload', { status: 400 });
  }
  const isServiceMetadata = (metadata?: Record<string, string | undefined>) =>
    metadata?.entityType === 'appointment' || Boolean(metadata?.appointmentId);
  // W1a-2: stay events are kept by id (stayGatewayEvents) with the endpoint's API version.
  const stripeEvent = event.id && Number.isSafeInteger(event.created) && event.type
    ? { eventId: event.id, type: event.type, created: event.created!, ...(event.api_version ? { apiVersion: event.api_version } : {}) }
    : undefined;
  const attemptOf = (metadata?: Record<string, string | undefined>) => {
    const attempt = Number(metadata?.attempt);
    return Number.isSafeInteger(attempt) && attempt > 0 ? { attempt } : {};
  };
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const session = event.data?.object;
    const service = isServiceMetadata(session?.metadata);
    // W1a-2: a stay checkout that completed before its money arrived is processing, not an error.
    if (!service && event.type === 'checkout.session.completed' && session?.payment_status === 'unpaid' && session.id && session.client_reference_id && stripeEvent) {
      try {
        await ctx.runMutation(internal.bookings.payments.stripe.markCheckoutProcessing, {
          bookingId: session.client_reference_id, sessionId: session.id, event: stripeEvent, ...attemptOf(session.metadata),
        });
        return new Response('ok');
      } catch (error) {
        console.error('Stripe checkout processing could not be recorded', error);
        return new Response('Could not record processing', { status: 500 });
      }
    }
    if (session?.payment_status !== 'paid' || !session.id || !session.client_reference_id || !Number.isSafeInteger(session.amount_total) || !session.currency || !session.payment_intent) {
      return new Response('Incomplete checkout', { status: 400 });
    }
    try {
      // An orphan (no stay or appointment) lands in the capture review queue for staff and is acknowledged.
      if (service) {
        await ctx.runMutation(internal.services.payments.stripe.receiveCheckout, {
          appointmentId: session.metadata?.appointmentId ?? session.client_reference_id,
          sessionId: session.id,
          amountTotal: session.amount_total!,
          currency: session.currency,
          paymentIntentId: session.payment_intent,
        });
      } else {
        await ctx.runMutation(internal.bookings.payments.stripe.receiveCheckout, {
          bookingId: session.client_reference_id,
          sessionId: session.id,
          amountTotal: session.amount_total!,
          currency: session.currency,
          paymentIntentId: session.payment_intent,
          ...attemptOf(session.metadata),
          ...(Array.isArray(session.payment_method_types) ? { methodTypes: session.payment_method_types.filter(type => typeof type === 'string') } : {}),
          ...(stripeEvent ? { event: stripeEvent } : {}),
        });
      }
    } catch (error) {
      console.error('Stripe checkout could not confirm booking', error);
      return new Response('Could not confirm booking', { status: 500 });
    }
  } else if (event.type === 'checkout.session.expired' || event.type === 'checkout.session.async_payment_failed') {
    const session = event.data?.object;
    if (!session?.id || !session.client_reference_id) return new Response('Incomplete checkout', { status: 400 });
    try {
      if (isServiceMetadata(session.metadata)) {
        await ctx.runMutation(internal.services.payments.stripe.expireCheckout, {
          appointmentId: session.metadata?.appointmentId ?? session.client_reference_id,
          sessionId: session.id,
        });
      } else if (event.type === 'checkout.session.async_payment_failed' && stripeEvent) {
        // W1a-2: a failed payment closes the session now; it no longer waits for its local end time.
        await ctx.runMutation(internal.bookings.payments.stripe.failCheckout, {
          bookingId: session.client_reference_id, sessionId: session.id, event: stripeEvent, ...attemptOf(session.metadata),
        });
      } else {
        await ctx.runMutation(internal.bookings.payments.stripe.expireCheckout, {
          bookingId: session.client_reference_id,
          sessionId: session.id,
        });
      }
    } catch (error) {
      console.error('Stripe checkout expiry could not be recorded', error);
      return new Response('Could not expire checkout', { status: 500 });
    }
  } else if (event.type === 'charge.refunded') {
    const charge = event.data?.object;
    if (!event.id || !event.created || !charge?.id || !charge.currency || !charge.payment_intent || !Number.isSafeInteger(charge.amount) || !Number.isSafeInteger(charge.amount_refunded)) {
      return new Response('Incomplete refund', { status: 400 });
    }
    const refundPayload = {
      paymentIntentId: charge.payment_intent, chargeId: charge.id, eventId: event.id, eventCreated: event.created, currency: charge.currency,
      refunds: (charge.refunds?.data ?? []).flatMap(r => r.id && r.amount !== undefined && r.currency ? [{ id: r.id, amount: r.amount, currency: r.currency, ...(r.status ? { status: r.status } : {}) }] : []),
      amount: charge.amount!,
      amountRefunded: charge.amount_refunded!,
    };
    try {
      const isServiceRefund = isServiceMetadata(charge.metadata)
        || await ctx.runQuery(internal.services.payments.stripe.hasPaymentIntent, { paymentIntentId: charge.payment_intent });
      const result = isServiceRefund
        ? await ctx.runMutation(internal.services.payments.stripe.recordRefund, refundPayload)
        : await ctx.runMutation(internal.bookings.payments.stripe.recordRefund, refundPayload);
      // Keep failing an unmatched refund: a card refund that beats its payment reaches the stay's ledger only through
      // Stripe's retry once the payment lands (stripeRefundLedger.ts). Phase B's event inbox replaces this.
      if (result?.orphaned) return new Response('Refund requires reconciliation', { status: 500 });
    } catch (error) {
      console.error('Stripe refund could not update booking', error);
      return new Response('Could not reconcile refund', { status: 500 });
    }
  } else if (event.type === 'refund.created' || event.type === 'refund.updated' || event.type === 'refund.failed') {
    // W1a-2: refund progress (PromptPay refunds wait for the guest's bank account). Stays only.
    const refund = event.data?.object;
    if (!stripeEvent || !refund?.id || !refund.payment_intent || !refund.currency || !refund.status || !Number.isSafeInteger(refund.amount)) {
      return new Response('Incomplete refund', { status: 400 });
    }
    try {
      if (!isServiceMetadata(refund.metadata) && !await ctx.runQuery(internal.services.payments.stripe.hasPaymentIntent, { paymentIntentId: refund.payment_intent })) {
        await ctx.runMutation(internal.bookings.payments.stripe.recordRefundState, {
          event: stripeEvent, refundId: refund.id, paymentIntentId: refund.payment_intent, amount: refund.amount!, currency: refund.currency, status: refund.status,
          ...(typeof refund.charge === 'string' ? { chargeId: refund.charge } : {}),
        });
      }
    } catch (error) {
      console.error('Stripe refund status could not be recorded', error);
      return new Response('Could not record refund status', { status: 500 });
    }
  }
  return new Response('ok');
}
