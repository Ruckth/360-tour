/** W1a-2 stay checkout sessions on Stripe's page: begin, create, attach, adopt, close and settle (stripe.ts registers the endpoints). */
import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../auth/model';
import { assertBookingRevision, bookingRevision } from '../../shared/bookingMoney';
import { onlineRangeMinimum } from '../../shared/rangedPrice';
import { bookingHoldExpiresAt, checkoutExpiresAt } from '../../shared/siteSettings';
import { assertDeskStayReleased } from '../../pos/model';
import { blockBookingDates, releaseBookingDates } from '../private/availabilityWrites';
import { acceptedTermsSnapshot, recordFirstTermsAcceptance, stayPolicyText } from '../private/bookingTerms';
import { expireHold } from '../private/maintenance';
import { writeBooking } from '../private/money';
import { assertStayRangeReviewed, payableStayRangeOffer } from '../private/stayRange';
import { checkoutBalance, isPayable } from '../private/stays';
import {
  checkoutLocale, closesByItself, hostedSessionExpiry, localizedUrl, promptPayBlocker, stripeLocale, type HostedMethod,
} from '../private/stripeHostedEvents';
import { yieldTransferToCard } from '../private/transferCheck';
import { refuse } from '../../shared/refuse';
import { appendRecordHistory } from '../../audit/model';
import { cardOfferedTo, STRIPE_API_VERSION } from './config';

export function checkoutProcessing(): never {
  throw new ConvexError({ code: 'checkout_processing', message: 'We are checking your payment. This page updates when it is done.' });
}

export async function recordOrphan(ctx: MutationCtx, eventId: string, details: Record<string, string | number>) {
  const existing = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stripe_orphan').eq('entityId', eventId)).first();
  if (!existing) await appendRecordHistory(ctx, { entityType: 'stripe_orphan', entityId: eventId, actor: 'system:stripe', kind: 'orphaned', after: details });
}

export type BeginCheckoutArgs = {
  bookingId: Id<'bookings'>;
  accessToken: string;
  acceptedTerms?: { version: string; locale: string };
  rangeReview?: { version: string; locale: string };
  rangeRevision?: number;
  siteUrl: string;
  method?: HostedMethod;
  locale?: string;
};

export async function runBeginCheckout(
  ctx: MutationCtx,
  args: BeginCheckoutArgs,
): Promise<{ checkoutUrl: string | null; request: Doc<'bookings'>['checkoutRequest'] | null; expireSessionId?: string }> {
  let booking = await ctx.db.get(args.bookingId);
  if (!booking || !booking.accessToken || booking.accessToken !== args.accessToken) {
    refuse('not_authorized', 'Booking access denied');
  }
  // W1a, before the hold rule (as `guestPayState` does): a sent guest transfer keeps the stay until
  // staff decide, past the date hold too, so the guest hears it is being checked, not that the booking
  // expired. An unsent one gives way to the card; closing it re-runs hold expiry, so read the stay again.
  booking = await yieldTransferToCard(ctx, booking);
  const reviewOnly = booking.status === 'confirmed' && booking.rangeOffer?.previousVersion && !booking.rangeReview && checkoutBalance(booking) === 0;
  if (!isPayable(booking) && !reviewOnly) refuse('refused', 'Booking is no longer payable');
  const now = Date.now();
  if (booking.status === 'pending' && (booking.source !== 'admin' || booking.rangeOffer) && now >= bookingHoldExpiresAt(booking)) {
    refuse('refused', 'Booking expired. Please create a new booking.');
  }
  const method: HostedMethod = args.method ?? 'card';
  // W1a-2: a payment Stripe is still confirming keeps the stay; nothing new starts on it.
  if (booking.stripeCheckoutProcessingAt) checkoutProcessing();
  // A refused Thai QR start throws, which also undoes the unsent transfer's release above.
  if (method === 'promptpay') {
    const blocker = await promptPayBlocker(ctx, booking, now);
    if (blocker) throw new ConvexError({ code: 'promptpay_unavailable', blocker, message: 'Thai QR is not available for this booking. Choose another way to pay, or contact the resort.' });
  }
  // Agreeing to an updated offer with nothing left to pay opens no card page.
  if (method === 'card' && !reviewOnly && !await cardOfferedTo(ctx, booking.guestEmailNormalized)) {
    throw new ConvexError({ code: 'card_unavailable', message: 'Card is not available for this booking. Choose another way to pay, or contact the resort.' });
  }
  await assertDeskStayReleased(ctx, booking);
  const property = await ctx.db.get(booking.propertyId);
  if (!property) refuse('not_found', 'Property not found');
  if (booking.rangeOffer) {
    if (booking.rangeFinal) {
      assertBookingRevision(booking, args.rangeRevision);
    } else {
      const offer = await payableStayRangeOffer(ctx, booking, property);
      const review = assertStayRangeReviewed(offer, args.rangeReview);
      if (!booking.rangeReview) {
        const terms = booking.termsAcceptance?.version === offer!.termsVersion ? booking.termsAcceptance
          : await acceptedTermsSnapshot(ctx, args.acceptedTerms, 'payment_link', offer!.cancellationPolicy);
        if (terms?.version !== offer!.termsVersion) {
          throw new ConvexError({ code: 'terms_changed', message: 'Agree to the current booking terms before payment.' });
        }
        booking = await writeBooking(ctx, booking, { rangeOffer: offer, rangeReview: review, termsAcceptance: terms },
          { actor: 'system:guest', kind: 'range_reviewed' });
      }
    }
  } else if (booking.status === 'pending' && booking.source !== 'admin' && checkoutExpiresAt(booking) <= now && property.rangedPrice) {
    throw new ConvexError({ code: 'stay_range_changed', message: 'The villa now has ranged pricing. Start a new booking to review it.' });
  }
  if (args.acceptedTerms && !booking.termsAcceptance) {
    // The terms the pay page showed: the policy this stay was booked under (W11), else today's.
    await recordFirstTermsAcceptance(ctx, booking, await acceptedTermsSnapshot(ctx, args.acceptedTerms, 'payment_link', stayPolicyText(booking)));
  }
  if (reviewOnly) {
    const success = new URL('/booking/success', args.siteUrl);
    success.searchParams.set('bookingId', booking._id);
    success.searchParams.set('token', args.accessToken);
    return { checkoutUrl: success.toString(), request: null };
  }
  if (booking.rangeOffer) {
    const minimum = onlineRangeMinimum(booking.currency);
    if (minimum === undefined || checkoutBalance(booking) < minimum || checkoutBalance(booking) > 99_999_999) {
      throw new ConvexError({ code: 'stay_range_provider_amount', message: 'The online provider cannot collect this amount. Contact the resort to arrange payment.' });
    }
  }
  if (booking.stripeCheckoutUrl && (booking.stripeCheckoutExpiresAt ?? 0) > now) {
    // W1a-2: a session offers one way to pay. Another way first expires this one at Stripe.
    if ((booking.stripeCheckoutMethod ?? 'card') !== method && booking.stripeCheckoutSessionId) {
      return { checkoutUrl: null, request: null, expireSessionId: booking.stripeCheckoutSessionId };
    }
    if ((booking.stripeCheckoutAmount ?? booking.total) !== checkoutBalance(booking)) refuse('refused', 'Checkout balance changed. Wait for the current checkout to expire.');
    return { checkoutUrl: booking.stripeCheckoutUrl, request: null };
  }
  const locale = checkoutLocale(args.locale, booking);
  // Reserve the Stripe request body along with its key. Concurrent clicks and retries
  // use identical parameters; a stale or expired reservation starts a new attempt.
  const reserved = booking.checkoutRequest;
  if (reserved && reserved.expiresAt > now + 30 * 60 * 1000 &&
    reserved.method === method && reserved.locale === locale &&
    reserved.total === checkoutBalance(booking) && reserved.currency === booking.currency &&
    reserved.checkIn === booking.checkIn && reserved.checkOut === booking.checkOut &&
    reserved.propertyName === property.name && reserved.guestEmail === booking.guestEmail &&
    reserved.siteUrl === args.siteUrl) {
    return { checkoutUrl: null, request: reserved };
  }
  const request = {
    attempt: (booking.checkoutAttempt ?? 0) + 1,
    // Card: one hour. Thai QR: one hour, but never past a pending stay's own date hold.
    expiresAt: hostedSessionExpiry(booking, method, now),
    total: checkoutBalance(booking),
    currency: booking.currency,
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
    propertyName: property.name,
    siteUrl: args.siteUrl,
    guestEmail: booking.guestEmail,
    method,
    locale,
    apiVersion: STRIPE_API_VERSION,
  };
  await ctx.db.insert('stripeCheckoutAttempts', {
    bookingId: booking._id, attempt: request.attempt, amount: request.total, currency: request.currency,
    propertyId: booking.propertyId, checkIn: request.checkIn, checkOut: request.checkOut, expiresAt: request.expiresAt,
    rangeOfferVersion: booking.rangeOffer?.version, method,
  });
  // Stripe requires at least 30 minutes. Starting card checkout extends the hold to this
  // one-hour session expiry, including an in-flight request whose response is lost.
  await ctx.scheduler.runAt(request.expiresAt, internal.bookings.maintenance.expireBookingHold, { bookingId: booking._id, expectedRevision: booking.revision ?? 0 });
  await ctx.db.patch(booking._id, {
    checkoutAttempt: request.attempt,
    checkoutRequest: request,
    stripeCheckoutSessionId: undefined,
    stripeCheckoutUrl: undefined,
    stripeCheckoutExpiresAt: undefined,
    stripeCheckoutMethod: undefined,
  });
  return { checkoutUrl: null, request };
}

export async function createStripeCheckoutSession(
  key: string,
  bookingId: Id<'bookings'>,
  accessToken: string,
  request: NonNullable<Doc<'bookings'>['checkoutRequest']>,
): Promise<{ id: string; url: string; expiresAt: number; successUrl: string }> {
  const amount = request.total;
  if (!Number.isSafeInteger(amount) || amount < 1) refuse('refused', 'Invalid booking amount');
  const currency = request.currency.toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) refuse('refused', 'Invalid booking currency');
  const successUrl = localizedUrl(request.siteUrl, request.locale, '/booking/success');
  successUrl.searchParams.set('bookingId', bookingId);
  successUrl.searchParams.set('token', accessToken);
  const cancelUrl = localizedUrl(request.siteUrl, request.locale, '/booking/pay');
  cancelUrl.searchParams.set('bookingId', bookingId);
  cancelUrl.searchParams.set('token', accessToken);
  const body = new URLSearchParams({
    mode: 'payment',
    'payment_method_types[0]': request.method ?? 'card',
    success_url: successUrl.toString(),
    cancel_url: cancelUrl.toString(),
    client_reference_id: bookingId,
    'metadata[bookingId]': bookingId,
    'line_items[0][price_data][currency]': currency,
    'line_items[0][price_data][unit_amount]': String(amount),
    'line_items[0][price_data][product_data][name]': `${request.propertyName} · ${request.checkIn}–${request.checkOut}`,
    'line_items[0][quantity]': '1',
    expires_at: String(request.expiresAt / 1000),
  });
  body.set('metadata[attempt]', String(request.attempt));
  body.set('metadata[method]', request.method ?? 'card');
  body.set('locale', stripeLocale(request.locale ?? 'en'));
  if (request.guestEmail) body.set('customer_email', request.guestEmail);
  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      // The card key keeps its original shape; a Thai QR attempt has its own.
      'Idempotency-Key': request.method === 'promptpay' ? `booking-${bookingId}-${request.attempt}-promptpay` : `booking-${bookingId}-${request.attempt}`,
      'Stripe-Version': request.apiVersion ?? STRIPE_API_VERSION,
    },
    body,
  });
  const session = await response.json() as { id?: string; url?: string; expires_at?: number; error?: { message?: string } };
  if (!response.ok || !session.id || !session.url || !session.expires_at) {
    throw new Error(session.error?.message ?? 'Could not start checkout'); // invariant-only: provider data
  }
  return { id: session.id, url: session.url, expiresAt: session.expires_at * 1000, successUrl: successUrl.toString() };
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
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) refuse('refused', 'Could not start checkout');
  const headers = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION };
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}/expire`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': `expire-${sessionId}` } });
  let state = (await response.json() as { status?: string }).status;
  // Expiring an already expired or completed session is an error: read what it is now.
  if (!response.ok) state = (await (await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, { method: 'GET', headers })).json() as { status?: string }).status;
  if (state === 'complete') checkoutProcessing();
  if (state !== 'expired') refuse('refused', 'Could not start checkout');
}
