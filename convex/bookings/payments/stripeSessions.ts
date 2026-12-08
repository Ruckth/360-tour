/** W1a-2 stay checkout sessions on Stripe's page: attach, adopt, close and settle (stripe.ts registers the endpoints). */
import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { bookingRevision } from '../../shared/bookingMoney';
import { STRIPE_API_VERSION } from '../../settings/model';
import { blockBookingDates, releaseBookingDates } from '../private/availabilityWrites';
import { expireHold } from '../private/maintenance';
import { writeBooking } from '../private/money';
import { isPayable } from '../private/stays';
import { closesByItself, type HostedMethod } from '../private/stripeHostedEvents';

export function checkoutProcessing(): never {
  throw new ConvexError({ code: 'checkout_processing', message: 'We are checking your payment. This page updates when it is done.' });
}

export async function sessionCaptured(ctx: MutationCtx, bookingId: Id<'bookings'>, sessionId: string) {
  const payment = await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `stripe-checkout:${sessionId}`)).unique();
  return payment?.bookingId === bookingId;
}

/** The way to pay a session offered (from our attempt), or undefined if we never saw it. */
export async function sessionTender(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, attempt: number | undefined): Promise<HostedMethod | undefined> {
  const saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
  if (saved) return saved.method ?? 'card';
  // Before its create reply was saved, the session belongs to the attempt in flight.
  return attempt !== undefined && booking.checkoutRequest?.attempt === attempt ? booking.checkoutRequest.method ?? 'card' : undefined;
}

/**
 * How a session already ended, from what we recorded: its money (recorded, or held for capture
 * review) or Stripe's failure. A late or out-of-order event for it changes nothing.
 */
export async function sessionOutcome(ctx: MutationCtx, sessionId: string): Promise<'paid' | 'failed' | null> {
  if (await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `stripe-checkout:${sessionId}`)).unique()) return 'paid';
  if (await ctx.db.query('stripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique()) return 'paid';
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  if (rows.some(row => row.kind === 'captured')) return 'paid';
  return rows.some(row => row.kind === 'closed_unpaid') ? 'failed' : null;
}

type SessionFacts = { sessionId: string; url?: string; expiresAt: number; attempt: number; total: number; currency: string; checkIn: string; checkOut: string; method?: HostedMethod };

/** Saves a created session as the stay's checkout: it holds the dates and the stay until it ends. */
export async function attachSession(ctx: MutationCtx, booking: Doc<'bookings'>, session: SessionFacts) {
  const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_bookingId_and_attempt',
    q => q.eq('bookingId', booking._id).eq('attempt', session.attempt)).unique();
  if (attempt) await ctx.db.patch(attempt._id, { sessionId: session.sessionId, expiresAt: session.expiresAt });
  else await ctx.db.insert('stripeCheckoutAttempts', {
    bookingId: booking._id, attempt: session.attempt, sessionId: session.sessionId, amount: session.total, currency: session.currency,
    propertyId: booking.propertyId, checkIn: session.checkIn, checkOut: session.checkOut, expiresAt: session.expiresAt,
    rangeOfferVersion: booking.rangeOffer?.version, ...(session.method ? { method: session.method } : {}),
  });
  if (!booking.stripeCheckoutSessionId) await blockBookingDates(ctx, booking, booking._id);
  await ctx.db.patch(booking._id, {
    stripeCheckoutAmount: session.total,
    stripeCheckoutSessionId: session.sessionId,
    stripeCheckoutUrl: session.url,
    stripeCheckoutExpiresAt: session.expiresAt,
    stripeCheckoutMethod: session.method,
    checkoutRequest: undefined,
  });
  await ctx.scheduler.runAt(session.expiresAt, internal.bookings.payments.stripe.expireCheckout, {
    bookingId: booking._id,
    sessionId: session.sessionId,
  });
}

/**
 * W1a-2: a webhook for a session whose create reply we never saved (lost or still in flight). It is
 * ours only when its metadata names the stay's in-flight attempt; then it is saved exactly as the
 * reply would have saved it, before anything else happens. Older sessions carry no attempt.
 */
export async function adoptInFlightSession(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, attempt: number | undefined) {
  const request = booking.checkoutRequest;
  if (attempt === undefined || booking.stripeCheckoutSessionId || !request?.method || request.attempt !== attempt || booking.checkoutAttempt !== attempt) return null;
  const row = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_bookingId_and_attempt', q => q.eq('bookingId', booking._id).eq('attempt', attempt)).unique();
  if (!row || row.sessionId || !isPayable(booking)) return null;
  await attachSession(ctx, booking, { sessionId, expiresAt: request.expiresAt, attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut, method: request.method });
  return (await ctx.db.get(booking._id))!;
}

/**
 * Ends the stay's claim by a session Stripe has closed unpaid (switched away or payment failed),
 * without waiting for its local end time. Unconfirmed staff stays stop holding their nights; a
 * guest stay keeps its own date hold, and is released now if that hold has ended too.
 */
export async function closeSession(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, kind: 'checkout_switched' | 'checkout_failed') {
  if (booking.status === 'pending' && booking.source === 'admin' && !booking.rangeOffer) await releaseBookingDates(ctx, booking);
  const closed = await writeBooking(ctx, booking, {
    stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutAmount: undefined,
    stripeCheckoutMethod: undefined, stripeCheckoutProcessingAt: undefined, checkoutRequest: undefined,
  }, { actor: 'system:stripe', kind, details: { sessionId } });
  const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
  if (attempt) await ctx.db.patch(attempt._id, { expiredRevision: bookingRevision(closed) });
  if (closed.status === 'pending' && (closed.source !== 'admin' || closed.rangeOffer)) await expireHold(ctx, closed);
}

export async function reviewProcessing(ctx: MutationCtx, sessionId: string) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  for (const row of rows) {
    if (row.kind === 'processing' && row.state === 'waiting') {
      await ctx.db.patch(row._id, { state: 'review', nextCheckAt: undefined, note: 'Stripe did not confirm this payment within three days. Check the payment in Stripe before taking money another way.' });
    }
  }
}

const SETTLED_NOTES = {
  paid: 'Stripe confirmed the payment and it was recorded on the stay.',
  review: 'Stripe confirmed the payment; it is under capture review.',
  failed: 'Stripe reported the payment failed. No money was taken.',
} as const;

/** A processing session's outcome arrived: its row, waiting or in review (late or timed out), needs no one. */
export async function settleProcessing(ctx: MutationCtx, sessionId: string, outcome: keyof typeof SETTLED_NOTES) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  for (const row of rows) {
    if (row.kind === 'processing' && row.state !== 'done' && closesByItself(row)) await ctx.db.patch(row._id, { state: 'done', nextCheckAt: undefined, note: SETTLED_NOTES[outcome] });
  }
}

/** Expires an open session (W1a-2 switch). A completed one means the guest paid or is paying on it. */
export async function expireAtStripe(key: string, sessionId: string) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error('Could not start checkout');
  const headers = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION };
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}/expire`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': `expire-${sessionId}` } });
  let state = (await response.json() as { status?: string }).status;
  // Expiring an already expired or completed session is an error: read what it is now.
  if (!response.ok) state = (await (await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, { method: 'GET', headers })).json() as { status?: string }).status;
  if (state === 'complete') checkoutProcessing();
  if (state !== 'expired') throw new Error('Could not start checkout');
}
