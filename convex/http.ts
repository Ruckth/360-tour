import { httpRouter } from 'convex/server';
import { httpAction } from './auth/model';
import { webhook } from './messaging/ingress';
import { handleEmailWebhook, handleSmsWebhook } from './messaging/model';
import { internal } from './_generated/api';

const http = httpRouter();
const encoder = new TextEncoder();
// Only known pre-cutover financial orphans are acknowledged; newer captures stay visible as failed deliveries for reconciliation.
function isCutoverReplay(created: number | undefined) {
  const cutoff = Number(process.env.ARCH_MONEY_CUTOVER_AT);
  return Number.isSafeInteger(cutoff) && cutoff > 0 && Number.isSafeInteger(created) && created! > 0 && created! < Math.floor(cutoff / 1000);
}
const compactDate = (date: string) => date.replace(/-/g, '');

async function validStripeSignature(payload: string, header: string | null, secret: string): Promise<boolean> {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((part) => part.trim().split('=', 2)));
  const timestamp = Number(parts.t);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300) return false;
  const signatures = header.split(',').filter((part) => part.trim().startsWith('v1=')).map((part) => part.trim().slice(3));
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  for (const signature of signatures) {
    if (!/^[a-f0-9]{64}$/i.test(signature)) continue;
    const bytes = Uint8Array.from(signature.match(/../g)!.map((hex) => parseInt(hex, 16)));
    if (await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(`${timestamp}.${payload}`))) return true;
  }
  return false;
}

http.route({
  path: '/stripe/webhook',
  method: 'POST',
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) return new Response('Webhook not configured', { status: 503 });
    const body = await request.text();
    if (!(await validStripeSignature(body, request.headers.get('stripe-signature'), secret))) {
      return new Response('Invalid signature', { status: 400 });
    }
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
        const result = service
          ? await ctx.runMutation(internal.services.payments.stripe.receiveCheckout, {
            priorToCutover: isCutoverReplay(event.created),
            appointmentId: session.metadata?.appointmentId ?? session.client_reference_id,
            sessionId: session.id,
            amountTotal: session.amount_total!,
            currency: session.currency,
            paymentIntentId: session.payment_intent,
          })
          : await ctx.runMutation(internal.bookings.payments.stripe.receiveCheckout, {
            priorToCutover: isCutoverReplay(event.created),
            bookingId: session.client_reference_id,
            sessionId: session.id,
            amountTotal: session.amount_total!,
            currency: session.currency,
            paymentIntentId: session.payment_intent,
            ...attemptOf(session.metadata),
            ...(Array.isArray(session.payment_method_types) ? { methodTypes: session.payment_method_types.filter(type => typeof type === 'string') } : {}),
            ...(stripeEvent ? { event: stripeEvent } : {}),
          });
        if (result?.orphaned && !isCutoverReplay(event.created)) return new Response('Payment requires reconciliation', { status: 500 });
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
        if (result?.orphaned && !isCutoverReplay(event.created)) return new Response('Refund requires reconciliation', { status: 500 });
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
  }),
});

http.route({
  path: '/ical/export',
  method: 'GET',
  handler: httpAction(async (ctx, request) => {
    const token = new URL(request.url).searchParams.get('token');
    if (!token) return new Response('Not found', { status: 404 });
    const data = await ctx.runQuery(internal.bookings.calendar.ical.getExport, { token });
    if (!data) return new Response('Not found', { status: 404 });
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Spin and Stay//Booking Calendar//EN', 'CALSCALE:GREGORIAN'];
    for (const booking of data.bookings) {
      lines.push('BEGIN:VEVENT', `UID:booking-${booking.id}@spinandstay.com`, `DTSTART;VALUE=DATE:${compactDate(booking.start)}`, `DTEND;VALUE=DATE:${compactDate(booking.end)}`, 'SUMMARY:Reserved', 'END:VEVENT');
    }
    for (const block of data.blocks) {
      const next = new Date(Date.parse(`${block.date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      lines.push('BEGIN:VEVENT', `UID:block-${block.id}@spinandstay.com`, `DTSTART;VALUE=DATE:${compactDate(block.date)}`, `DTEND;VALUE=DATE:${compactDate(next)}`, 'SUMMARY:Unavailable', 'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return new Response(lines.join('\r\n') + '\r\n', { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-store' } });
  }),
});

for (const channel of ['line', 'facebook', 'instagram', 'whatsapp'] as const) {
  for (const method of ['GET', 'POST'] as const) http.route({ path: `/${channel}/webhook`, method, handler: webhook(channel) });
}
// Resend inbound email (staff-owned; see messaging/staffInbox.ts). Never answered automatically.
http.route({ path: '/email/webhook', method: 'POST', handler: httpAction((ctx, request) => handleEmailWebhook(ctx, request)) });
// Twilio inbound SMS (staff-owned pilot; see messaging/smsIngress.ts and messaging/smsPilot.ts). Never answered automatically by AI.
http.route({ path: '/sms/webhook', method: 'POST', handler: httpAction((ctx, request) => handleSmsWebhook(ctx, request)) });

export default http;
