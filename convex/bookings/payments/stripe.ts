import { assertStayRangeReviewed, payableStayRangeOffer } from '../private/stayRange';
import { stayRangeReviewValidator } from '../../shared/stayRange';
import { acceptedTermsSnapshot, recordFirstTermsAcceptance, stayPolicyText } from '../private/bookingTerms';
import { acceptedTermsInput, stripeCreateCheckoutResult } from '../validators';
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { STAY_BLOCKED_ERROR, STAY_TAKEN_ERROR, OVERLAP_INCOMPLETE_ERROR, NIGHT_ROWS_ERROR } from '../private/stayOverlap';
import { internal } from '../../_generated/api';
import { adminQuery, adminMutation, canAccessResortDesk, internalAction, internalQuery, internalMutation, type MutationCtx, publicAction } from '../../auth/model';
import { blockBookingDates, releaseBookingDates } from '../private/availabilityWrites';
import { assertBookingRevision, bookingRevision } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { onlineRangeMinimum } from '../../shared/rangedPrice';
import { stayMoney } from '../../shared/stayMoney';
import { roundMoney } from '../../shared/orderMath';
import { assertDeskStayReleased } from '../../pos/model';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { THAI_QR_STRIPE_REFUND } from '../private/stayCorrections';
import { appendRecordHistory, notePromptPayProof, STRIPE_API_VERSION } from '../../settings/model';
import { bookingHoldExpiresAt, checkoutExpiresAt } from '../../shared/siteSettings';
import { checkoutBalance, isPayable, recordStayPayment } from '../private/stays';
import { yieldTransferToCard } from '../private/transferCheck';
import { expireHold } from '../private/maintenance';
import { gatewayTender } from '../../shared/financeValidators';
import type { Doc, Id } from '../../_generated/dataModel';
import {
  attemptKeyOf, checkoutLocale, closesByItself, findGatewayEvent, hostedSessionExpiry, latestRefunds, localizedUrl, newerRefundStatus, PROCESSING_CLAIM_MS,
  promptPayBlocker, recordGatewayEvent, refundKind, stripeLocale, promptPayRefundTarget, supersedeRefundRows, versionHold, versionHoldNote, type GatewayEvent, type HostedMethod,
  type StripeEventRef,
} from '../private/stripeHostedEvents';

/** A signed Stripe event, as the webhook passes it to the stay handlers (W1a-2). */
const stripeEventArg = v.object({ eventId: v.string(), type: v.string(), created: v.number(), apiVersion: v.optional(v.string()) });
/** Stripe ids: cards use `ch_`/`re_`; local methods such as PromptPay may use `py_`/`pyr_`. */
const CHARGE_ID = /^(ch|py)_[A-Za-z0-9]+$/;
const REFUND_ID = /^(re|pyr)_[A-Za-z0-9]+$/;

function checkoutProcessing(): never {
  throw new ConvexError({ code: 'checkout_processing', message: 'We are checking your payment. This page updates when it is done.' });
}

// The online balance rules live with the stay ledger (private/stays.ts); transfer checks share them.
export { checkoutBalance, isPayable };

export const beginCheckout = internalMutation({
  args: {
    bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput), rangeReview: v.optional(stayRangeReviewValidator), rangeRevision: v.optional(v.number()), siteUrl: v.string(),
    /** W1a-2: the way to pay on Stripe's page. Absent: card. */
    method: v.optional(gatewayTender),
    locale: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ checkoutUrl: string | null; request: Doc<'bookings'>['checkoutRequest'] | null; expireSessionId?: string }> => {
    let booking = await ctx.db.get(args.bookingId);
    if (!booking || !booking.accessToken || booking.accessToken !== args.accessToken) {
      throw new Error('Booking access denied');
    }
    // W1a, before the hold rule (as `guestPayState` does): a sent guest transfer keeps the stay until
    // staff decide, past the date hold too, so the guest hears it is being checked, not that the booking
    // expired. An unsent one gives way to the card; closing it re-runs hold expiry, so read the stay again.
    booking = await yieldTransferToCard(ctx, booking);
    const reviewOnly = booking.status === 'confirmed' && booking.rangeOffer?.previousVersion && !booking.rangeReview && checkoutBalance(booking) === 0;
    if (!isPayable(booking) && !reviewOnly) throw new Error('Booking is no longer payable');
    const now = Date.now();
    if (booking.status === 'pending' && (booking.source !== 'admin' || booking.rangeOffer) && now >= bookingHoldExpiresAt(booking)) {
      throw new Error('Booking expired. Please create a new booking.');
    }
    const method: HostedMethod = args.method ?? 'card';
    // W1a-2: a payment Stripe is still confirming keeps the stay; nothing new starts on it.
    if (booking.stripeCheckoutProcessingAt) checkoutProcessing();
    // A refused Thai QR start throws, which also undoes the unsent transfer's release above.
    if (method === 'promptpay') {
      const blocker = await promptPayBlocker(ctx, booking, now);
      if (blocker) throw new ConvexError({ code: 'promptpay_unavailable', blocker, message: 'Thai QR is not available for this booking. Pay by card or bank transfer.' });
    }
    await assertDeskStayReleased(ctx, booking);
    const property = await ctx.db.get(booking.propertyId);
    if (!property) throw new Error('Property not found');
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
      if ((booking.stripeCheckoutAmount ?? booking.total) !== checkoutBalance(booking)) throw new Error('Checkout balance changed. Wait for the current checkout to expire.');
      return { checkoutUrl: booking.stripeCheckoutUrl, request: null };
    }
    const locale = checkoutLocale(args.locale, booking);
    // Reserve the Stripe request body along with its key. Concurrent clicks and retries
    // use identical parameters; a stale or expired reservation starts a new attempt.
    // A request from before W1a-2 has no method: only card replays it, with its original body.
    const reserved = booking.checkoutRequest;
    if (reserved && reserved.expiresAt > now + 30 * 60 * 1000 &&
      (reserved.method === undefined ? method === 'card' : reserved.method === method && reserved.locale === locale) &&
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
  },
});

export const saveCheckoutSession = internalMutation({
  args: {
    bookingId: v.id('bookings'),
    accessToken: v.string(),
    sessionId: v.string(),
    url: v.string(),
    expiresAt: v.number(),
    attempt: v.number(),
    total: v.number(),
    currency: v.string(),
    checkIn: v.string(),
    checkOut: v.string(),
    method: v.optional(gatewayTender),
  },
  handler: async (ctx, args): Promise<'paid' | null> => {
    const booking = await ctx.db.get(args.bookingId);
    // W1a-2: Stripe's webhook may have adopted and paid this session before its create reply arrived.
    if (booking && booking.accessToken === args.accessToken && booking.stripeCheckoutSessionId === args.sessionId && await sessionCaptured(ctx, booking._id, args.sessionId)) return 'paid';
    if (!booking || booking.accessToken !== args.accessToken || !isPayable(booking)) {
      throw new Error('Booking is no longer payable');
    }
    if (booking.checkoutAttempt !== args.attempt ||
      checkoutBalance(booking) !== args.total || booking.currency !== args.currency ||
      booking.checkIn !== args.checkIn || booking.checkOut !== args.checkOut) {
      throw new Error('Booking changed during checkout. Please start a new checkout.');
    }
    if (!Number.isSafeInteger(args.total) || args.total <= 0 || !Number.isSafeInteger(args.expiresAt) || args.expiresAt <= Date.now()) throw new Error('Invalid checkout amount or expiry');
    if (booking.stripeCheckoutSessionId === args.sessionId) {
      // A webhook adopted this session first and could not know its link.
      if (!booking.stripeCheckoutUrl && !booking.stripeCheckoutProcessingAt) await ctx.db.patch(booking._id, { stripeCheckoutUrl: args.url });
      return null;
    }
    if (booking.checkoutRequest?.attempt !== args.attempt ||
      booking.checkoutRequest.total !== args.total || booking.checkoutRequest.currency !== args.currency ||
      booking.checkoutRequest.checkIn !== args.checkIn || booking.checkoutRequest.checkOut !== args.checkOut ||
      (booking.checkoutRequest.method ?? 'card') !== (args.method ?? 'card')) {
      throw new Error('Booking changed during checkout. Please start a new checkout.');
    }
    if (booking.stripeCheckoutSessionId && booking.stripeCheckoutSessionId !== args.sessionId) {
      throw new Error('A different checkout already exists');
    }
    // The reserved request names the way to pay (absent on a request from before W1a-2: card).
    await attachSession(ctx, booking, { ...args, url: args.url, method: booking.checkoutRequest.method });
    return null;
  },
});

async function sessionCaptured(ctx: MutationCtx, bookingId: Id<'bookings'>, sessionId: string) {
  const payment = await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `stripe-checkout:${sessionId}`)).unique();
  return payment?.bookingId === bookingId;
}

/** The way to pay a session offered (from our attempt), or undefined if we never saw it. */
async function sessionTender(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, attempt: number | undefined): Promise<HostedMethod | undefined> {
  const saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
  if (saved) return saved.method ?? 'card';
  // Before its create reply was saved, the session belongs to the attempt in flight.
  return attempt !== undefined && booking.checkoutRequest?.attempt === attempt ? booking.checkoutRequest.method ?? 'card' : undefined;
}

/**
 * How a session already ended, from what we recorded: its money (recorded, or held for capture
 * review) or Stripe's failure. A late or out-of-order event for it changes nothing.
 */
async function sessionOutcome(ctx: MutationCtx, sessionId: string): Promise<'paid' | 'failed' | null> {
  if (await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', `stripe-checkout:${sessionId}`)).unique()) return 'paid';
  if (await ctx.db.query('stripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique()) return 'paid';
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  if (rows.some(row => row.kind === 'captured')) return 'paid';
  return rows.some(row => row.kind === 'closed_unpaid') ? 'failed' : null;
}

type SessionFacts = { sessionId: string; url?: string; expiresAt: number; attempt: number; total: number; currency: string; checkIn: string; checkOut: string; method?: HostedMethod };

/** Saves a created session as the stay's checkout: it holds the dates and the stay until it ends. */
async function attachSession(ctx: MutationCtx, booking: Doc<'bookings'>, session: SessionFacts) {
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
async function adoptInFlightSession(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, attempt: number | undefined) {
  const request = booking.checkoutRequest;
  if (attempt === undefined || booking.stripeCheckoutSessionId || !request?.method || request.attempt !== attempt || booking.checkoutAttempt !== attempt) return null;
  const row = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_bookingId_and_attempt', q => q.eq('bookingId', booking._id).eq('attempt', attempt)).unique();
  if (!row || row.sessionId || !isPayable(booking)) return null;
  await attachSession(ctx, booking, { sessionId, expiresAt: request.expiresAt, attempt, total: request.total, currency: request.currency, checkIn: request.checkIn, checkOut: request.checkOut, method: request.method });
  return (await ctx.db.get(booking._id))!;
}

/** W1a-2: Stripe confirmed it expired a session the guest left for another way to pay. */
export const releaseSwitchedSession = internalMutation({
  args: { bookingId: v.id('bookings'), accessToken: v.string(), sessionId: v.string() },
  handler: async (ctx, args) => {
    const booking = await ctx.db.get(args.bookingId);
    if (!booking || booking.accessToken !== args.accessToken) throw new Error('Booking access denied');
    if (booking.stripeCheckoutSessionId !== args.sessionId || booking.stripeCheckoutProcessingAt) return;
    await closeSession(ctx, booking, args.sessionId, 'checkout_switched');
  },
});

/**
 * Ends the stay's claim by a session Stripe has closed unpaid (switched away or payment failed),
 * without waiting for its local end time. Unconfirmed staff stays stop holding their nights; a
 * guest stay keeps its own date hold, and is released now if that hold has ended too.
 */
async function closeSession(ctx: MutationCtx, booking: Doc<'bookings'>, sessionId: string, kind: 'checkout_switched' | 'checkout_failed') {
  if (booking.status === 'pending' && booking.source === 'admin' && !booking.rangeOffer) await releaseBookingDates(ctx, booking);
  const closed = await writeBooking(ctx, booking, {
    stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutAmount: undefined,
    stripeCheckoutMethod: undefined, stripeCheckoutProcessingAt: undefined, checkoutRequest: undefined,
  }, { actor: 'system:stripe', kind, details: { sessionId } });
  const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique();
  if (attempt) await ctx.db.patch(attempt._id, { expiredRevision: bookingRevision(closed) });
  if (closed.status === 'pending' && (closed.source !== 'admin' || closed.rangeOffer)) await expireHold(ctx, closed);
}

export const expireCheckout = internalMutation({
  args: { bookingId: v.string(), sessionId: v.string() },
  handler: async (ctx, args) => {
    const bookingId = ctx.db.normalizeId('bookings', args.bookingId);
    const booking = bookingId ? await ctx.db.get(bookingId) : null;
    if (!booking) { await recordOrphan(ctx, `expiry:${args.sessionId}`, { bookingId: args.bookingId, type: 'expiry' }); return; }
    if (!booking || booking.stripeCheckoutSessionId !== args.sessionId || !isPayable(booking)) return;
    if ((booking.stripeCheckoutExpiresAt ?? 0) > Date.now()) return;
    // W1a-2: Stripe never confirmed a processing payment within its webhook window: staff check it.
    if (booking.stripeCheckoutProcessingAt) await reviewProcessing(ctx, args.sessionId);
    if (booking.status === 'confirmed' || (booking.source === 'admin' && !booking.rangeOffer)) {
      // Unconfirmed admin stays only hold nights while checkout is active.
      if (booking.status === 'pending') await releaseBookingDates(ctx, booking);
      const expired = await writeBooking(ctx, booking, {
        stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutAmount: undefined,
        stripeCheckoutMethod: undefined, stripeCheckoutProcessingAt: undefined, checkoutRequest: undefined,
      }, { actor: 'system:stripe', kind: 'checkout_expired', details: { sessionId: args.sessionId } });
      const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
      if (attempt) await ctx.db.patch(attempt._id, { expiredRevision: bookingRevision(expired) });
      return;
    }
    // A guest transfer check holds the dates; closing it runs hold expiry again.
    if (booking.activeTransferCheckId || bookingHoldExpiresAt(booking) > Date.now()) return;
    await releaseBookingDates(ctx, booking);
    await writeBooking(ctx, booking, {
      status: 'cancelled', paymentStatus: stayMoney(booking).gross > 0 ? booking.paymentStatus : 'failed', cancelledAt: Date.now(), cancelledBy: 'system:stripe',
      stripeCheckoutUrl: undefined, checkoutRequest: undefined, stripeCheckoutProcessingAt: undefined,
    }, { actor: 'system:stripe', kind: 'checkout_expired', details: { sessionId: args.sessionId } });
  },
});

async function reviewProcessing(ctx: MutationCtx, sessionId: string) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  for (const row of rows) {
    if (row.kind === 'processing' && row.state === 'waiting') {
      await ctx.db.patch(row._id, { state: 'review', nextCheckAt: undefined, note: 'Stripe did not confirm this payment within three days. Check the payment in Stripe before taking money another way.' });
    }
  }
}

/**
 * W1a-2: `checkout.session.completed` with `payment_status: unpaid`. The guest finished on Stripe's
 * page and the money is on its way: the session keeps the stay (and its dates) for up to three days,
 * until async_payment_succeeded or _failed arrives. Nothing is marked paid.
 */
export const markCheckoutProcessing = internalMutation({
  args: { bookingId: v.string(), sessionId: v.string(), attempt: v.optional(v.number()), event: stripeEventArg },
  handler: async (ctx, { bookingId: reference, sessionId, attempt, event }) => {
    if (await findGatewayEvent(ctx, event.eventId)) return;
    const bookingId = ctx.db.normalizeId('bookings', reference);
    let booking = bookingId ? await ctx.db.get(bookingId) : null;
    const facts = { kind: 'processing' as const, objectId: sessionId, ...(attempt !== undefined ? { attemptKey: attemptKeyOf(reference, attempt) } : {}) };
    if (!booking) {
      await recordGatewayEvent(ctx, event, { ...facts, state: 'review', orphaned: true, note: 'No stay matches this checkout.' });
      return;
    }
    const tender = await sessionTender(ctx, booking, sessionId, attempt);
    const known = { ...facts, bookingId: booking._id, ...(tender ? { tender } : {}) };
    // Stripe does not order its events: this one may arrive after the session was paid or failed.
    const outcome = await sessionOutcome(ctx, sessionId);
    if (outcome) {
      await recordGatewayEvent(ctx, event, { ...known, state: 'done', note: outcome === 'paid' ? 'Arrived after the payment was recorded.' : 'Arrived after Stripe reported the payment failed.' });
      return;
    }
    if (booking.stripeCheckoutSessionId !== sessionId) booking = await adoptInFlightSession(ctx, booking, sessionId, attempt) ?? booking;
    if (booking.stripeCheckoutSessionId !== sessionId || !isPayable(booking)) {
      await recordGatewayEvent(ctx, event, {
        ...known, state: 'review',
        note: 'Stripe is still confirming a payment from a checkout that no longer holds this stay. If the money arrives it is recorded on the stay or sent to capture review, and this closes by itself, as it does if the payment fails.',
      });
      return;
    }
    const now = Date.now();
    const until = now + PROCESSING_CLAIM_MS;
    if (!booking.stripeCheckoutProcessingAt) {
      await ctx.db.patch(booking._id, { stripeCheckoutProcessingAt: now, stripeCheckoutExpiresAt: Math.max(booking.stripeCheckoutExpiresAt ?? 0, until), stripeCheckoutUrl: undefined });
      await ctx.scheduler.runAt(until, internal.bookings.payments.stripe.expireCheckout, { bookingId: booking._id, sessionId });
    }
    await recordGatewayEvent(ctx, event, { ...known, tender: booking.stripeCheckoutMethod ?? 'card', state: 'waiting', nextCheckAt: Math.max(booking.stripeCheckoutExpiresAt ?? 0, until) });
  },
});

/**
 * W1a-2: `checkout.session.async_payment_failed`. No money can arrive on this session: its claim ends
 * now (not at its local end time) and the guest may pay another way while their own hold lasts.
 */
export const failCheckout = internalMutation({
  args: { bookingId: v.string(), sessionId: v.string(), attempt: v.optional(v.number()), event: stripeEventArg },
  handler: async (ctx, { bookingId: reference, sessionId, attempt, event }) => {
    if (await findGatewayEvent(ctx, event.eventId)) return;
    const bookingId = ctx.db.normalizeId('bookings', reference);
    const booking = bookingId ? await ctx.db.get(bookingId) : null;
    const facts = { kind: 'closed_unpaid' as const, objectId: sessionId, state: 'done' as const, ...(attempt !== undefined ? { attemptKey: attemptKeyOf(reference, attempt) } : {}) };
    if (!booking) {
      await recordOrphan(ctx, `failed:${sessionId}`, { bookingId: reference, type: 'expiry' });
      await recordGatewayEvent(ctx, event, { ...facts, orphaned: true });
      return;
    }
    const tender = await sessionTender(ctx, booking, sessionId, attempt);
    if (booking.stripeCheckoutSessionId === sessionId && isPayable(booking)) {
      await closeSession(ctx, booking, sessionId, 'checkout_failed');
    } else if (!booking.stripeCheckoutSessionId && attempt !== undefined && booking.checkoutRequest?.method && booking.checkoutRequest.attempt === attempt) {
      // It failed before its create reply was saved: that attempt can never be paid.
      await ctx.db.patch(booking._id, { checkoutRequest: undefined });
    }
    await recordGatewayEvent(ctx, event, { ...facts, bookingId: booking._id, ...(tender ? { tender } : {}) });
    await settleProcessing(ctx, sessionId, 'failed');
  },
});

const SETTLED_NOTES = {
  paid: 'Stripe confirmed the payment and it was recorded on the stay.',
  review: 'Stripe confirmed the payment; it is under capture review.',
  failed: 'Stripe reported the payment failed. No money was taken.',
} as const;

/** A processing session's outcome arrived: its row, waiting or in review (late or timed out), needs no one. */
async function settleProcessing(ctx: MutationCtx, sessionId: string, outcome: keyof typeof SETTLED_NOTES) {
  const rows = await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', sessionId)).take(20);
  for (const row of rows) {
    if (row.kind === 'processing' && row.state !== 'done' && closesByItself(row)) await ctx.db.patch(row._id, { state: 'done', nextCheckAt: undefined, note: SETTLED_NOTES[outcome] });
  }
}

export const createCheckout = publicAction({
  returns: stripeCreateCheckoutResult,
  reason: "Booking access-token capability; internal beginCheckout validates the specific payable booking.",
  args: {
    bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput), rangeReview: v.optional(stayRangeReviewValidator), rangeRevision: v.optional(v.number()),
    /** W1a-2: `promptpay` opens Thai QR on Stripe's page when the stay can take it. Absent: card. */
    method: v.optional(gatewayTender),
    /** W1a-2: the site language, for Stripe's page and the return links (else the stay's own language). */
    locale: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const key = process.env.STRIPE_SECRET_KEY;
    const siteUrl = process.env.SITE_URL?.replace(/\/+$/, '');
    if (!key || !siteUrl || !/^https:\/\//.test(siteUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(siteUrl)) {
      throw new Error('Payments are not configured');
    }
    // At most one switch: a session for another way to pay is expired at Stripe first.
    for (let step = 0; step < 2; step++) {
      const { checkoutUrl, request, expireSessionId } = await ctx.runMutation(internal.bookings.payments.stripe.beginCheckout, { ...args, siteUrl });
      if (checkoutUrl) return { url: checkoutUrl };
      if (expireSessionId) {
        await expireAtStripe(key, expireSessionId);
        await ctx.runMutation(internal.bookings.payments.stripe.releaseSwitchedSession, { bookingId: args.bookingId, accessToken: args.accessToken, sessionId: expireSessionId });
        continue;
      }
      if (!request) throw new Error('Could not start checkout');
      const amount = request.total;
      if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Invalid booking amount');
      const currency = request.currency.toLowerCase();
      if (!/^[a-z]{3}$/.test(currency)) throw new Error('Invalid booking currency');
      // A request reserved before W1a-2 has no method: it replays its original body, key and API version.
      const legacy = request.method === undefined;
      const successUrl = localizedUrl(request.siteUrl, request.locale, '/booking/success');
      successUrl.searchParams.set('bookingId', args.bookingId);
      successUrl.searchParams.set('token', args.accessToken);
      const cancelUrl = localizedUrl(request.siteUrl, request.locale, '/booking/pay');
      cancelUrl.searchParams.set('bookingId', args.bookingId);
      cancelUrl.searchParams.set('token', args.accessToken);
      const body = new URLSearchParams({
        mode: 'payment',
        'payment_method_types[0]': request.method ?? 'card',
        success_url: successUrl.toString(),
        cancel_url: cancelUrl.toString(),
        client_reference_id: args.bookingId,
        'metadata[bookingId]': args.bookingId,
        'line_items[0][price_data][currency]': currency,
        'line_items[0][price_data][unit_amount]': String(amount),
        'line_items[0][price_data][product_data][name]': `${request.propertyName} · ${request.checkIn}–${request.checkOut}`,
        'line_items[0][quantity]': '1',
        expires_at: String(request.expiresAt / 1000),
      });
      if (!legacy) {
        body.set('metadata[attempt]', String(request.attempt));
        body.set('metadata[method]', request.method!);
        body.set('locale', stripeLocale(request.locale ?? 'en'));
      }
      if (request.guestEmail) body.set('customer_email', request.guestEmail);
      const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          // The card key keeps its original shape; a Thai QR attempt has its own.
          'Idempotency-Key': request.method === 'promptpay' ? `booking-${args.bookingId}-${request.attempt}-promptpay` : `booking-${args.bookingId}-${request.attempt}`,
          ...(legacy ? {} : { 'Stripe-Version': request.apiVersion ?? STRIPE_API_VERSION }),
        },
        body,
      });
      const session = await response.json() as { id?: string; url?: string; expires_at?: number; error?: { message?: string } };
      if (!response.ok || !session.id || !session.url || !session.expires_at) {
        throw new Error(session.error?.message ?? 'Could not start checkout');
      }
      const saved = await ctx.runMutation(internal.bookings.payments.stripe.saveCheckoutSession, {
        bookingId: args.bookingId,
        accessToken: args.accessToken,
        sessionId: session.id,
        url: session.url,
        expiresAt: session.expires_at * 1000,
        attempt: request.attempt,
        total: request.total,
        currency: request.currency,
        checkIn: request.checkIn,
        checkOut: request.checkOut,
        ...(request.method ? { method: request.method } : {}),
      });
      return { url: saved === 'paid' ? successUrl.toString() : session.url };
    }
    throw new Error('Could not start checkout');
  },
});

/** Expires an open session (W1a-2 switch). A completed one means the guest paid or is paying on it. */
async function expireAtStripe(key: string, sessionId: string) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) throw new Error('Could not start checkout');
  const headers = { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_API_VERSION };
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}/expire`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': `expire-${sessionId}` } });
  let state = (await response.json() as { status?: string }).status;
  // Expiring an already expired or completed session is an error: read what it is now.
  if (!response.ok) state = (await (await fetch(`https://api.stripe.com/v1/checkout/sessions/${sessionId}`, { method: 'GET', headers })).json() as { status?: string }).status;
  if (state === 'complete') checkoutProcessing();
  if (state !== 'expired') throw new Error('Could not start checkout');
}

const captureArgs = {
  bookingId: v.string(), sessionId: v.string(), amountTotal: v.number(), currency: v.string(), paymentIntentId: v.string(),
  /** W1a-2: the session's `metadata.attempt` and `payment_method_types` (new sessions offer exactly one). */
  attempt: v.optional(v.number()), methodTypes: v.optional(v.array(v.string())),
};
type Capture = { bookingId: string; sessionId: string; amountTotal: number; currency: string; paymentIntentId: string; attempt?: number; methodTypes?: string[] };
function needsCaptureReview(message: string): never {
  throw new ConvexError({ code: 'STRIPE_CAPTURE_REVIEW', message });
}

async function applyCapture(ctx: MutationCtx, args: Capture) {
    const bookingId = ctx.db.normalizeId('bookings', args.bookingId);
    let booking = bookingId ? await ctx.db.get(bookingId) : null;
    if (!booking) {
      if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch');
      await recordOrphan(ctx, `checkout:${args.sessionId}`, { bookingId: args.bookingId, type: 'checkout', amount: args.amountTotal, currency: args.currency, paymentIntentId: args.paymentIntentId });
      return { orphaned: true as const };
    }
    if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch');
    if (booking.currency.toLowerCase() !== args.currency.toLowerCase()) needsCaptureReview('Checkout amount mismatch');
    const key = `stripe-checkout:${args.sessionId}`;
    const replay = await ctx.db.query('bookingPayments').withIndex('by_idempotencyKey', q => q.eq('idempotencyKey', key)).unique();
    if (replay) {
      if (replay.bookingId !== booking._id || replay.amount !== args.amountTotal || replay.providerPaymentIntentId !== args.paymentIntentId) needsCaptureReview('Checkout replay mismatch');
      return;
    }
    // A PaymentIntent is recorded at most once, whichever session delivers it.
    if (await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', args.paymentIntentId)).first()) needsCaptureReview('Checkout replay mismatch');
    let saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
    if (!saved) {
      // W1a-2: paid before its create reply was saved. Save it as the reply would have, then check it like any other.
      const adopted = await adoptInFlightSession(ctx, booking, args.sessionId, args.attempt);
      if (adopted) {
        booking = adopted;
        saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
      }
    }
    const currentSession = booking.stripeCheckoutSessionId === args.sessionId;
    if (saved) {
      if (saved.bookingId !== booking._id || saved.attempt !== (booking.checkoutAttempt ?? 0)
        || saved.propertyId !== booking.propertyId || saved.checkIn !== booking.checkIn
        || saved.checkOut !== booking.checkOut || saved.currency !== booking.currency
        || saved.rangeOfferVersion !== booking.rangeOffer?.version
        || (!currentSession && saved.expiredRevision !== bookingRevision(booking))) {
        needsCaptureReview('Checkout session mismatch');
      }
    } else if (!currentSession || (booking.stripeCheckoutExpiresAt ?? 0) <= Date.now()) {
      // Older sessions have no original stay snapshot. Only a still-live, edit-locked session is provable.
      needsCaptureReview('Checkout session mismatch');
    }
    // Every session before W1a-2 offered card only; a new session offers the one way the guest chose.
    const tender: HostedMethod = saved?.method ?? 'card';
    if (args.methodTypes && (args.methodTypes.length !== 1 || args.methodTypes[0] !== tender)) needsCaptureReview('Checkout payment method mismatch');
    // W1a: a guest transfer check holds this stay; staff reconcile any card money that still arrives.
    if (booking.activeTransferCheckId) needsCaptureReview('A guest bank transfer check is open on this stay');
    const expected = saved?.amount ?? booking.stripeCheckoutAmount ?? booking.total;
    // An expiry can win the race with a delayed signed completion. Recover only an
    // automatically expired stay, with the original session and amount. The payment
    // writer rechecks occupancy atomically; a sold night fails for host reconciliation.
    if (booking.status === 'cancelled' && (booking.cancelledBy === 'system:expiry' || booking.cancelledBy === 'system:stripe') &&
      expected === args.amountTotal &&
      checkoutBalance(booking) === args.amountTotal) {
      booking = await writeBooking(ctx, booking, { status: 'pending', paymentStatus: 'pending', cancelledAt: undefined, cancelledBy: undefined },
        { actor: 'system:stripe', kind: 'checkout_recovered' }, { deferCouponSync: true });
    }
    // The payment writer checks the reviewed deposit or finalized balance again before booking money.
    if (!isPayable(booking) || expected !== args.amountTotal || checkoutBalance(booking) !== args.amountTotal) needsCaptureReview('Checkout amount mismatch');
    const { paymentId } = await recordStayPayment(ctx, booking._id, { origin: 'online', method: 'stripe', actor: 'system:stripe', paymentLabel: 'stripe', expectedAmount: args.amountTotal, idempotencyKey: key, rangeDeposit: booking.rangeOffer && !booking.rangeFinal ? expected : undefined });
    if (!paymentId) throw new Error('No checkout balance remaining');
    await ctx.db.patch(paymentId, { providerPaymentIntentId: args.paymentIntentId, provider: 'stripe', tender });
    await ctx.db.patch(booking._id, { stripePaymentIntentId: args.paymentIntentId, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutProcessingAt: undefined, checkoutRequest: undefined });
}
export const completeCheckout = internalMutation({
  args: captureArgs,
  handler: async (ctx, args) => {
    try { return await applyCapture(ctx, args); }
    catch (error) {
      if (error instanceof Error && [STAY_BLOCKED_ERROR, STAY_TAKEN_ERROR, OVERLAP_INCOMPLETE_ERROR, NIGHT_ROWS_ERROR].includes(error.message)) {
        needsCaptureReview(error.message);
      }
      throw error;
    }
  },
});

/** In a nested mutation, failed ledger/occupancy writes roll back before the review is committed. */
export const receiveCheckout = internalMutation({
  args: { ...captureArgs, priorToCutover: v.boolean(), event: v.optional(stripeEventArg) },
  handler: async (ctx, { priorToCutover, event, ...args }): Promise<{ orphaned?: boolean } | null> => {
    // W1a-2: a redelivered event replays its first result.
    const seen = event ? await findGatewayEvent(ctx, event.eventId) : null;
    if (seen) return seen.orphaned ? { orphaned: true } : null;
    const { review, ...result } = await receiveCapture(ctx, priorToCutover, args);
    if (event) await recordCaptureEvent(ctx, event, args, result.orphaned === true, review);
    return result.orphaned ? { orphaned: true } : null;
  },
});

/** One row per signed capture; money held for capture review says so (it is handled in that queue). */
async function recordCaptureEvent(ctx: MutationCtx, event: StripeEventRef, args: Capture, orphaned: boolean, review: string | undefined) {
  const bookingId = ctx.db.normalizeId('bookings', args.bookingId);
  const saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
  await recordGatewayEvent(ctx, event, {
    kind: 'captured', objectId: args.sessionId, state: 'done', paymentIntentId: args.paymentIntentId, amountMinor: args.amountTotal, currency: args.currency.toLowerCase(),
    // No saved attempt: the session's own method list says (one that offered Thai QR counts as Thai QR).
    tender: saved?.method ?? (args.methodTypes?.includes('promptpay') ? 'promptpay' : 'card'),
    ...(bookingId ? { bookingId } : {}), ...(args.attempt !== undefined ? { attemptKey: attemptKeyOf(args.bookingId, args.attempt) } : {}),
    ...(orphaned ? { orphaned: true } : {}), ...(review ? { note: `Sent to capture review: ${review}` } : {}),
  });
  await settleProcessing(ctx, args.sessionId, review ? 'review' : 'paid');
  if (!review && !orphaned) await adoptEarlyRefunds(ctx, args.paymentIntentId);
}

/**
 * Refund statuses Stripe sent before this payment was recorded (kept without a stay) join the stay
 * now. Each refund's newest status gets what it would have had on time: waiting with a check date,
 * failed in front of staff, a Thai QR one held after a webhook version change. A Thai QR refund that
 * already succeeded reaches the ledger, and its row goes to staff if the ledger cannot count it.
 */
async function adoptEarlyRefunds(ctx: MutationCtx, paymentIntentId: string) {
  const early = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', paymentIntentId)).take(200))
    .filter(row => row.kind.startsWith('refund_') && !row.bookingId);
  if (!early.length) return;
  const payment = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', paymentIntentId)).unique();
  if (!payment) return;
  const { tender } = payment;
  for (const row of early) await ctx.db.patch(row._id, { bookingId: payment.bookingId, ...(tender ? { tender } : {}) });
  const newest = new Set((await latestRefunds(ctx, paymentIntentId)).map(row => row._id));
  const adopted = early.filter(row => newest.has(row._id));
  for (const row of adopted) {
    const refund = { refundId: row.objectId, paymentIntentId, chargeId: row.chargeId, amount: row.amountMinor ?? 0, currency: row.currency ?? payment.currency.toLowerCase() };
    const facts = await refundStatusFacts(ctx, refund, row.kind, tender, undefined, row.eventCreated);
    const note = facts.note ? `${EARLY_NOTE} ${facts.note}` : EARLY_NOTE;
    const hold = await versionHold(ctx, row.apiVersion, tender, note);
    await ctx.db.patch(row._id, { ...facts, note, ...hold, ...(hold ? { nextCheckAt: undefined } : {}) });
  }
  if (tender !== 'promptpay') return; // card refunds reach the ledger from charge.refunded, which Stripe retries
  const source = adopted.filter(row => row.kind === 'refund_succeeded' && row.chargeId).sort((a, b) => b.eventCreated - a.eventCreated)[0];
  if (source?.chargeId) await reconcilePromptPayLedger(ctx, payment, source.chargeId, { eventId: source.eventId, created: source.eventCreated, type: source.type }, source._id);
}

const EARLY_NOTE = 'Arrived before its payment was recorded.';

async function receiveCapture(ctx: MutationCtx, priorToCutover: boolean, args: Capture): Promise<{ orphaned?: boolean; review?: string }> {
    const previous = await ctx.db.query('stripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
    if (previous) {
      if (previous.amount !== args.amountTotal || previous.currency !== args.currency || previous.paymentIntentId !== args.paymentIntentId
        || previous.bookingReference !== args.bookingId) throw new Error('Checkout review evidence mismatch');
      return { review: previous.reason, ...(previous.reason === 'Booking missing' && previous.status === 'open' ? { orphaned: true } : {}) };
    }
    let reason: string;
    try {
      const result = await ctx.runMutation(internal.bookings.payments.stripe.completeCheckout, args);
      if (!result?.orphaned || priorToCutover) return result ?? {};
      reason = 'Booking missing';
    } catch (error) {
      if (!(error instanceof ConvexError) || error.data?.code !== 'STRIPE_CAPTURE_REVIEW') throw error;
      reason = error.data.message;
    }
    if (reason === STAY_TAKEN_ERROR || reason === STAY_BLOCKED_ERROR) {
      const id = ctx.db.normalizeId('bookings', args.bookingId);
      const stay = id ? await ctx.db.get(id) : null;
      if (stay?.status === 'cancelled' && stay.rangeOffer && !stay.rangeFinal && stay.rangeReview) {
        const now = Date.now();
        const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
        const paymentId = await ctx.db.insert('bookingPayments', {
          bookingId: stay._id, providerPaymentIntentId: args.paymentIntentId, amount: args.amountTotal, currency: stay.currency,
          origin: 'online', method: 'stripe', effectiveAt: now, recordedAt: now, recordedBy: 'system:stripe',
          idempotencyKey: `stripe-checkout:${args.sessionId}`, refunded: 0, status: 'recorded', priceStage: 'deposit',
          depositOffer: stay.rangeOffer, provider: 'stripe', tender: attempt?.method ?? 'card',
        });
        const payment = (await ctx.db.get(paymentId))!;
        await writeBooking(ctx, stay, { amountPaid: roundMoney(stay.amountPaid + args.amountTotal) },
          { actor: 'system:stripe', kind: 'unavailable_deposit_received', reason, details: { paymentId } });
        await requestStayStripeRefund(ctx, payment, payment.amount, 'Nights unavailable after deposit hold expired');
        return {};
      }
    }
    await ctx.db.insert('stripeCaptureReviews', {
      sessionId: args.sessionId, bookingReference: args.bookingId, paymentIntentId: args.paymentIntentId, amount: args.amountTotal,
      currency: args.currency, status: 'open', reason,
    });
    return { review: reason, ...(reason === 'Booking missing' ? { orphaned: true } : {}) };
}

export const pendingCaptureReviews = adminQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) return { page: [], isDone: true, continueCursor: '' };
    if (!Number.isInteger(paginationOpts.numItems) || paginationOpts.numItems < 1 || paginationOpts.numItems > 25) {
      throw new ConvexError('Page size must be 1–25.');
    }
    return await ctx.db.query('stripeCaptureReviews').withIndex('by_status', q => q.eq('status', 'open'))
      .paginate({ ...paginationOpts, maximumRowsRead: 50 });
  },
});

/** Staff document a completed reconciliation. Closing a review never changes the ledger. */
export const resolveCaptureReview = adminMutation({
  args: { id: v.id('stripeCaptureReviews'), resolution: v.string() },
  handler: async (ctx, { id, resolution }) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) throw new ConvexError('Review unavailable.');
    const note = resolution.trim();
    if (!note || note.length > 500) throw new ConvexError('Describe the resolution in 1–500 characters.');
    const row = await ctx.db.get(id);
    if (!row) throw new ConvexError('Review not found.');
    if (row.status === 'resolved') {
      if (row.resolution !== note || row.resolvedBy !== ctx.admin.email) throw new ConvexError('This review was already closed.');
      return;
    }
    await ctx.db.patch(id, { status: 'resolved', resolution: note, resolvedBy: ctx.admin.email, resolvedAt: Date.now() });
  },
});

/**
 * Authoritative cumulative charge snapshots. Older/duplicate snapshots never subtract twice.
 * W1a-2: a PromptPay charge's `amount_refunded` already counts refunds still waiting for the guest's
 * bank account, so its ledger follows promptPayRefundTarget instead (stayGatewayEvents).
 */
export const recordRefund = internalMutation({
  args: {
    paymentIntentId: v.string(), chargeId: v.string(), eventId: v.string(), eventCreated: v.number(),
    /** The signed event that carried this total (W1a-2: `refund.updated` for PromptPay). Absent: charge.refunded. */
    eventType: v.optional(v.string()),
    amountRefunded: v.number(), amount: v.number(), currency: v.string(),
    refunds: v.array(v.object({ id: v.string(), amount: v.number(), currency: v.string(), status: v.optional(v.string()) }))
  },
  handler: async (ctx, snapshot) => {
    if (!CHARGE_ID.test(snapshot.chargeId)) throw new Error('Invalid provider refund amount or identifiers');
    const source = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', snapshot.paymentIntentId)).unique();
    const args = source?.tender === 'promptpay' && Number.isSafeInteger(snapshot.amountRefunded)
      ? { ...snapshot, amountRefunded: Math.min(snapshot.amountRefunded, await promptPayRefundTarget(ctx, snapshot.paymentIntentId, snapshot.chargeId)) }
      : snapshot;
    if (!args.eventId.startsWith('evt_') || !Number.isSafeInteger(args.eventCreated * 1000) || args.eventCreated <= 0 || args.eventCreated * 1000 > Date.now() + 5 * 60_000 ||
      !Number.isSafeInteger(args.amount) || args.amount <= 0 || !Number.isSafeInteger(args.amountRefunded) || args.amountRefunded < 0 || args.amountRefunded > args.amount) throw new Error('Invalid provider refund amount or identifiers');
    const booking = source ? await ctx.db.get(source.bookingId)
      : await ctx.db.query('bookings').withIndex('by_stripePaymentIntentId', q => q.eq('stripePaymentIntentId', args.paymentIntentId)).unique();
    if (!booking) { await recordOrphan(ctx, args.eventId, { paymentIntentId: args.paymentIntentId, type: 'refund', amount: args.amountRefunded, currency: args.currency }); return { orphaned: true as const }; }
    if (booking.currency.toLowerCase() !== args.currency.toLowerCase()) throw new Error('Refund currency mismatch');
    const checkpoint = await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).unique();
    if (checkpoint && (checkpoint.bookingId !== booking._id || checkpoint.amount !== args.amount || checkpoint.paymentIntentId !== args.paymentIntentId || checkpoint.currency !== args.currency.toLowerCase())) throw new Error('Charge identity mismatch');
    if (checkpoint && checkpoint.cumulative >= args.amountRefunded) return;
    if (source?.tender === 'promptpay' && args.amountRefunded === 0) return; // nothing succeeded yet
    const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
    const refunds = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
    if (payments.length > 200 || refunds.length > 200) throw new Error('Financial entries need a complete reconciliation');
    const payment = payments.find(p => p.providerPaymentIntentId === args.paymentIntentId && p.origin === 'online' && p.status === 'recorded');
    const money = stayMoney(booking);
    const providerGross = payment?.amount ?? 0;
    if (providerGross !== args.amount) throw new Error('Provider charge does not match recorded provider money');
    if (payment && !payment.providerPaymentIntentId) await ctx.db.patch(payment._id, { providerPaymentIntentId: args.paymentIntentId });
    // Never guess that a hand-entered refund is this provider refund because the amounts match.
    const manual = refunds.filter(r => r.method === 'stripe' && !r.providerEventId);
    if (manual.some(r => !r.providerChargeId || !r.providerRefundId)) throw new Error('Link manually recorded Stripe refunds to their actual charge/refund IDs before replaying this event');
    const linked = manual.filter(r => r.providerChargeId === args.chargeId);
    if (!checkpoint) for (const recorded of linked) {
      const evidence = args.refunds.find(r => r.id === recorded.providerRefundId);
      if (!evidence) throw new Error('Snapshot lacks the linked manual refund ID; reconcile using a complete later charge snapshot');
      if (!Number.isSafeInteger(evidence.amount) || evidence.amount !== recorded.amount || evidence.currency.toLowerCase() !== recorded.currency.toLowerCase() || (evidence.status && evidence.status !== 'succeeded')) throw new Error('Linked manual refund differs from actual provider refund evidence');
    }
    const linkedAmount = checkpoint ? 0 : linked.reduce((sum, r) => sum + r.amount, 0);
    const deltaMinor = args.amountRefunded - (checkpoint?.cumulative ?? 0) - linkedAmount;
    if (deltaMinor < 0) throw new Error('Provider cumulative amount is less than explicitly linked manual refunds');
    const delta = deltaMinor;

    const applied = delta;
    const linkedSourceAmount = checkpoint || !payment ? 0 : roundMoney(linked.filter(r => r.paymentId !== payment._id).reduce((sum, r) => sum + r.amount, 0));
    if (payment && roundMoney(payment.refunded + applied + linkedSourceAmount) > payment.amount) throw new Error('Provider refund exceeds remaining source payment money');
    if (applied > money.net) throw new Error('Provider refund exceeds remaining recorded money');
    const effectiveAt = args.eventCreated * 1000;
    if (delta > 0) await ctx.db.insert('bookingRefunds', {
      bookingId: booking._id, amount: delta, currency: booking.currency, method: 'stripe',
      reason: `Refund confirmed by Stripe ${args.eventType ?? 'charge.refunded'}`,
      context: booking.status === 'cancelled' ? 'cancellation' : 'credit', ...(payment ? { paymentId: payment._id } : {}),
      providerChargeId: args.chargeId, providerEventId: args.eventId, providerCumulative: args.amountRefunded,
      effectiveAt, recordedAt: Date.now(), recordedBy: 'system:stripe', idempotencyKey: `stripe:${args.chargeId}:${args.amountRefunded}`,
      netBefore: money.net, netAfter: roundMoney(money.net - applied)
    });
    if (payment && (applied || linkedSourceAmount)) {
      const refunded = roundMoney(payment.refunded + applied + linkedSourceAmount);
      const refund = payment.rangeRefund;
      const rangeRefund = refund && refunded >= refund.refundedBefore + refund.amount ? { ...refund, status: 'succeeded' as const } : refund;
      await ctx.db.patch(payment._id, { refunded, rangeRefund });
      if (booking.status === 'cancelled' && (booking.cancelledBy === 'system:expiry' || booking.cancelledBy === 'system:stripe') && booking.guestEmail && !booking.cancellationEmailQueuedAt && rangeRefund?.status === 'succeeded') {
        await ctx.db.patch(booking._id, { cancellationEmailQueuedAt: Date.now() });
        await ctx.scheduler.runAfter(0, internal.bookings.emails.sendCancellation, { bookingId: booking._id });
      }
    }
    const netAfter = roundMoney(money.net - applied);
    // A cancelled stay with nothing left becomes refunded. A live stay keeps an ordinary money state
    // (as reopen and payment reversal do: paid while money is held, otherwise pending), so it stays
    // editable and can still collect any unwaived balance, such as a later extension.
    const emptied = netAfter === 0 && money.gross > 0;
    const statusPatch = !emptied ? {}
      : booking.status === 'cancelled' ? { paymentStatus: 'refunded' as const, refundedAt: booking.refundedAt ?? effectiveAt }
      : booking.paymentStatus === 'paid' ? { paymentStatus: 'pending' as const } : {};
    await writeBooking(ctx, booking, {
      amountRefunded: roundMoney(money.refunded + applied),
      providerRefundWaived: roundMoney((booking.providerRefundWaived ?? 0) + delta + linkedAmount),
      ...statusPatch
    }, { actor: 'system:stripe', kind: 'provider_refund', effectiveAt, details: { chargeId: args.chargeId, eventId: args.eventId, cumulativeMinor: args.amountRefunded, amount: delta, applied } },
    { providerRefund: true });
    const state = { bookingId: booking._id, chargeId: args.chargeId, paymentIntentId: args.paymentIntentId, amount: args.amount, currency: args.currency.toLowerCase(), cumulative: args.amountRefunded, eventId: args.eventId };
    if (checkpoint) await ctx.db.patch(checkpoint._id, state);
    else await ctx.db.insert('stripeRefundCharges', state);
    // W1a-2: a failed or returned refund this count now covers tells staff so (Stripe sends events in any order).
    await refreshRefundNotes(ctx, source?.tender, args.paymentIntentId, args.chargeId, args.amountRefunded);
  }
});

/** A refund Stripe has emailed the guest about waits up to 45 days; one on its way, about two weeks. */
const REFUND_WAIT_MS = { refund_requires_action: 46 * 24 * 60 * 60_000, refund_pending: 14 * 24 * 60 * 60_000 } as const;

function money(minor: number, currency: string) {
  const amount = (minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency.toLowerCase() === 'thb' ? `฿${amount}` : `${currency.toUpperCase()} ${amount}`;
}

/** Refunds that still stand at Stripe for the ledger's purpose: PromptPay counts succeeded only, card as Stripe does (not failed or cancelled). */
function standsAtStripe(tender: HostedMethod | undefined, kind: GatewayEvent['kind']) {
  return tender === 'promptpay' ? kind === 'refund_succeeded' : kind !== 'refund_failed' && kind !== 'refund_canceled';
}

/**
 * What the stay's ledger counts as refunded on this charge beyond the refunds that still stand at
 * Stripe, and not yet put down to another refund: money Stripe holds again (a returned or failed
 * refund) that the stay still shows as sent. `leaving` is this refund's amount when it stops standing
 * with the event being recorded.
 */
async function countedBeyondStripe(ctx: MutationCtx, refund: { refundId: string; paymentIntentId: string; chargeId?: string }, tender: HostedMethod | undefined, leaving: number) {
  if (!refund.chargeId) return 0;
  const checkpoint = await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', refund.chargeId!)).unique();
  if (!checkpoint) return 0;
  const rows = (await latestRefunds(ctx, refund.paymentIntentId)).filter(row => !row.chargeId || row.chargeId === refund.chargeId);
  const standing = rows.filter(row => standsAtStripe(tender, row.kind)).reduce((sum, row) => sum + (row.amountMinor ?? 0), 0);
  const elsewhere = rows.filter(row => row.objectId !== refund.refundId && !standsAtStripe(tender, row.kind)).reduce((sum, row) => sum + (row.countedMinor ?? 0), 0);
  return Math.max(0, checkpoint.cumulative - (standing - leaving) - elsewhere);
}

/** What staff read on a refund that is not (or no longer) on its way, so nobody refunds twice. */
function refundNote(kind: GatewayEvent['kind'], amount: number, counted: number, currency: string, tender: HostedMethod | undefined) {
  const sum = money(amount, currency);
  if (kind === 'refund_requires_action') {
    return counted > 0
      ? `The guest's bank returned Stripe's refund of ${sum}, and Stripe has emailed the guest for another bank account. The stay already counts ${money(counted, currency)} of it as refunded: do not refund again unless Stripe reports it failed.`
      : tender === 'promptpay' ? `Stripe has emailed the guest for the bank account to send this refund of ${sum} to.` : undefined;
  }
  if (kind !== 'refund_failed' && kind !== 'refund_canceled') return undefined;
  const what = kind === 'refund_failed' ? `Stripe could not send this refund of ${sum}` : `This refund of ${sum} was cancelled in Stripe`;
  if (counted <= 0) {
    return kind === 'refund_failed'
      ? `${what}; the money is back in the Stripe balance and the stay does not count it as refunded. Refund the guest another way and record that refund on the stay.`
      : `${what} and never sent; the stay does not count it as refunded. Close this once you have checked that was intended.`;
  }
  const rest = amount - counted;
  return `${what}; the money is back in the Stripe balance, but the stay already counts ${money(counted, currency)} as refunded. Send that to the guest another way, not through a new Stripe refund, and do not record another refund for it.`
    + (rest > 0 ? ` Record a refund only for the other ${money(rest, currency)}, if you send it.` : '');
}

const appendNote = (note: string | undefined, more: string) => note ? `${note} ${more}` : more;

/** A day in Thailand (UTC+7, no daylight saving), for staff notes. */
const bangkokDay = (ms: number) => new Date(ms + 7 * 60 * 60_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** What staff can do when Stripe refunded a Thai QR payment that the stay's refunds could not count yet. */
async function ledgerBehindNote(ctx: MutationCtx, bookingId: Id<'bookings'>, error: unknown, chargeId: string) {
  const message = error instanceof Error ? error.message : 'unknown error';
  if (message.startsWith('Link manually recorded')) {
    const unlinked = (await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', bookingId)).take(200))
      .filter(r => r.method === 'stripe' && !r.providerEventId && (!r.providerChargeId || !r.providerRefundId));
    const named = unlinked.map(r => `${money(r.amount, r.currency)} recorded ${bangkokDay(r.effectiveAt)}`).join(', ');
    return `Stripe refunded this, but the stay has a Stripe refund typed in by hand that is not linked to its Stripe charge and refund ids (${named}). Link it on the stay's refunds; the stay counts this refund by itself when you do.`;
  }
  if (message.startsWith('Snapshot lacks the linked manual refund ID')) {
    return `Stripe refunded this, but a Stripe refund typed in by hand on this stay is linked to a refund on charge ${chargeId} that Stripe has not reported as succeeded. Thai QR refunds are never typed in by hand: check the stay's refunds against Stripe before recording anything, and ask a developer to correct the hand-entered refund.`;
  }
  if (message.startsWith('Linked manual refund differs')) {
    return `Stripe refunded this, but a Stripe refund typed in by hand on this stay is linked to a refund on charge ${chargeId} that Stripe reports with a different amount or status. A link cannot be changed here, so the stay will not count Stripe's refunds on this charge by itself. Check the stay's refunds against Stripe before recording anything, and ask a developer to correct the link.`;
  }
  return `Stripe refunded this, but the stay's refunds were not updated (${message}). Check the stay's refunds against Stripe before recording anything.`;
}

/**
 * Brings a Thai QR charge's ledger up to its target (promptPayRefundTarget), with the refunds Stripe
 * reported succeeded as the evidence a hand-entered Stripe refund linked to one of them needs. Rows
 * that waited for the ledger close once it catches up; a failure puts `rowId` in front of staff with
 * what they can do. Returns what Stripe sent (succeeded refunds only), which the trial's proof needs.
 */
async function reconcilePromptPayLedger(ctx: MutationCtx, payment: Doc<'bookingPayments'>, chargeId: string, source: { eventId: string; created: number; type: string }, rowId?: Id<'stayGatewayEvents'>) {
  const paymentIntentId = payment.providerPaymentIntentId!;
  const succeeded = (await latestRefunds(ctx, paymentIntentId)).filter(row => row.kind === 'refund_succeeded' && (!row.chargeId || row.chargeId === chargeId));
  const sent = succeeded.reduce((sum, row) => sum + (row.amountMinor ?? 0), 0);
  try {
    await ctx.runMutation(internal.bookings.payments.stripe.recordRefund, {
      paymentIntentId, chargeId, eventId: source.eventId, eventCreated: source.created, eventType: source.type,
      amount: payment.amount, amountRefunded: await promptPayRefundTarget(ctx, paymentIntentId, chargeId), currency: payment.currency,
      refunds: succeeded.map(row => ({ id: row.objectId, amount: row.amountMinor ?? 0, currency: row.currency ?? payment.currency, status: 'succeeded' })),
    });
  } catch (error) {
    const row = rowId ? await ctx.db.get(rowId) : null;
    if (row) await ctx.db.patch(row._id, { state: 'review', ledgerBehind: true, nextCheckAt: undefined, note: appendNote(row.note, await ledgerBehindNote(ctx, payment.bookingId, error, chargeId)) });
    return { sent, counted: false };
  }
  const behind = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', paymentIntentId)).take(200)).filter(row => row.ledgerBehind);
  for (const row of behind) {
    await ctx.db.patch(row._id, { ledgerBehind: undefined, note: appendNote(row.note, "The stay's refunds have caught up."), ...(closesByItself(row) ? { state: 'done' as const } : {}) });
  }
  return { sent, counted: true };
}

/**
 * Refunds on a charge that Stripe no longer stands behind, re-read after the ledger's count rose.
 * One the ledger has not counted yet may be counted now. Once the ledger kept part of one
 * (`countedMinor`), that count stays: a Thai QR charge's target keeps it, so its note never changes.
 * A card charge's count comes from Stripe's `amount_refunded`, and Stripe does not say whether that
 * still includes a refund that failed after it was counted. Rather than guess, the row goes (back)
 * to staff with what to check, in one paragraph that later raises update.
 * Known card gap, accepted for Wave 1: a later card refund that leaves Stripe's total at or below the
 * ledger's high-water mark never gets here (recordRefund returns first), so if Stripe drops a failed
 * refund from `amount_refunded`, a smaller later refund is absorbed without a note. Whether it does
 * is the owner's test-mode check with `pm_card_refundFail`.
 */
async function refreshRefundNotes(ctx: MutationCtx, tender: HostedMethod | undefined, paymentIntentId: string, chargeId: string, cumulative: number) {
  const rows = (await latestRefunds(ctx, paymentIntentId))
    .filter(row => (!row.chargeId || row.chargeId === chargeId) && !standsAtStripe(tender, row.kind))
    .sort((a, b) => a.eventCreated - b.eventCreated);
  for (const row of rows) {
    const amount = row.amountMinor ?? 0, currency = row.currency ?? 'thb', kept = row.countedMinor ?? 0;
    if (kept > 0) {
      if (tender !== 'promptpay') {
        const paragraph = `${CARD_TOTAL_NOTE}${money(cumulative, currency)} refunded in total on charge ${chargeId}, and does not say whether that total still includes this failed refund.`
          + ` If the charge's refunded total in Stripe leaves it out, the stay no longer counts the ${money(kept, currency)} you were told to send another way:`
          + ` record that as a refund on the stay, by the way you sent it and not as a Stripe refund.${CARD_TOTAL_END}`;
        // Replace only our own paragraph at the end; a staff note that quotes it stays whole.
        const at = row.note?.endsWith(CARD_TOTAL_END) ? row.note.lastIndexOf(CARD_TOTAL_NOTE) : -1;
        await ctx.db.patch(row._id, { state: 'review', nextCheckAt: undefined, note: at >= 0 ? `${row.note!.slice(0, at)}${paragraph}` : appendNote(row.note, paragraph) });
      }
      continue;
    }
    if (row.state === 'done') continue;
    const counted = Math.min(amount, await countedBeyondStripe(ctx, { refundId: row.objectId, paymentIntentId, chargeId }, tender, 0));
    if (counted <= 0) continue;
    const note = refundNote(row.kind, amount, counted, currency, tender);
    const held = row.apiVersionExpected ? versionHoldNote(row.apiVersion, row.apiVersionExpected) : undefined;
    await ctx.db.patch(row._id, { countedMinor: counted, note: held ? appendNote(held, note ?? '') : note });
  }
}

const CARD_TOTAL_NOTE = 'Stripe has since reported ';
const CARD_TOTAL_END = ' If the total still includes it, there is nothing to record.';

/** The state, check date, kept count and note a refund status gets (see recordRefundState). */
async function refundStatusFacts(ctx: MutationCtx, refund: { refundId: string; paymentIntentId: string; chargeId?: string; amount: number; currency: string },
  kind: GatewayEvent['kind'], tender: HostedMethod | undefined, before: GatewayEvent | undefined, created: number) {
  // A refund Stripe no longer stands behind: how much of it the ledger already counts as sent.
  const stands = standsAtStripe(tender, kind);
  const leaving = !stands && before && standsAtStripe(tender, before.kind) ? before.amountMinor ?? 0 : 0;
  const counted = stands ? 0 : Math.min(refund.amount, await countedBeyondStripe(ctx, refund, tender, leaving));
  const waiting = kind === 'refund_requires_action' || kind === 'refund_pending';
  const note = refundNote(kind, refund.amount, counted, refund.currency, tender);
  return {
    state: waiting ? 'waiting' as const : kind === 'refund_succeeded' ? 'done' as const : 'review' as const,
    ...(waiting ? { nextCheckAt: created * 1000 + REFUND_WAIT_MS[kind] } : {}),
    ...(counted > 0 ? { countedMinor: counted } : {}), ...(note ? { note } : {}),
  };
}

/** Stripe retries a webhook for up to three days: an early refund row waits a week for its payment. */
const UNCLAIMED_REFUND_MS = 7 * 24 * 60 * 60_000;

/** An early refund row whose payment never became a stay's (often another product's) is dropped. */
export const dropUnclaimedRefund = internalMutation({
  args: { id: v.id('stayGatewayEvents') },
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get(id);
    if (row && !row.bookingId) await ctx.db.delete(id);
  },
});

/**
 * W1a-2: `refund.created` / `refund.updated` / `refund.failed` for a stay payment. Stripe asks a
 * PromptPay payer for their bank account by email (`requires_action`), then sends the money
 * (`pending` → `succeeded`) or gives up (`failed`, back to our balance); a sent refund can also come
 * back (`succeeded` → `requires_action` → `failed`). Each status is kept for staff; a PromptPay
 * refund reaches the ledger only once it succeeded, and one the ledger counts that Stripe no longer
 * stands behind says so, so staff never refund it twice. Card refunds stay on `charge.refunded`.
 * Returns false when the payment is not a stay's.
 */
export const recordRefundState = internalMutation({
  args: {
    event: stripeEventArg, refundId: v.string(), paymentIntentId: v.string(), chargeId: v.optional(v.string()),
    amount: v.number(), currency: v.string(), status: v.string(),
  },
  handler: async (ctx, { event, ...refund }): Promise<boolean> => {
    if (await findGatewayEvent(ctx, event.eventId)) return true;
    const kind = refundKind(refund.status);
    const valid = REFUND_ID.test(refund.refundId) && (refund.chargeId === undefined || CHARGE_ID.test(refund.chargeId)) && Number.isSafeInteger(refund.amount) && refund.amount > 0;
    const currency = refund.currency.toLowerCase();
    const payment = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', refund.paymentIntentId)).unique();
    if (!payment) {
      // Possibly a stay payment Stripe's capture event has not reached us for yet: keep the status
      // without a stay, so the capture picks it up (a Thai QR refund's ledger count comes from these rows).
      if (kind && valid) {
        const id = await recordGatewayEvent(ctx, event, {
          kind, objectId: refund.refundId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency, state: 'done',
          ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), note: `${EARLY_NOTE} It joins the stay when the payment does.`,
        });
        await ctx.scheduler.runAfter(UNCLAIMED_REFUND_MS, internal.bookings.payments.stripe.dropUnclaimedRefund, { id });
      }
      return false;
    }
    if (!kind) return true; // a status Stripe added later: charge.refunded still carries the money
    if (!valid) throw new Error('Invalid provider refund');
    const before = (await latestRefunds(ctx, refund.paymentIntentId)).find(row => row.objectId === refund.refundId);
    const current = !before || newerRefundStatus({ kind, eventCreated: event.created }, before);
    // Events can arrive out of order: only the newest status of a refund stays open for staff.
    if (!current) {
      await recordGatewayEvent(ctx, event, {
        kind, objectId: refund.refundId, bookingId: payment.bookingId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency,
        ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), ...(payment.tender ? { tender: payment.tender } : {}), state: 'done', note: 'Older than a status already recorded.',
      });
      return true;
    }
    const facts = await refundStatusFacts(ctx, { ...refund, currency }, kind, payment.tender, before, event.created);
    const rowId = await recordGatewayEvent(ctx, event, {
      kind, objectId: refund.refundId, bookingId: payment.bookingId, paymentIntentId: refund.paymentIntentId, amountMinor: refund.amount, currency,
      ...(refund.chargeId ? { chargeId: refund.chargeId } : {}), ...(payment.tender ? { tender: payment.tender } : {}), ...facts,
    });
    await supersedeRefundRows(ctx, refund.refundId, rowId);
    if (kind !== 'refund_succeeded' || payment.tender !== 'promptpay' || !refund.chargeId) return true;
    const { sent } = await reconcilePromptPayLedger(ctx, payment, refund.chargeId, event, rowId);
    // The owner's Thai QR trial: its full refund arriving completes the proof they confirm in Settings.
    // The proof keeps the webhook version the trial payment's own events came with.
    const booking = await ctx.db.get(payment.bookingId);
    const captured = (await ctx.db.query('stayGatewayEvents').withIndex('by_paymentIntentId', q => q.eq('paymentIntentId', refund.paymentIntentId)).take(50))
      .find(row => row.kind === 'captured');
    await notePromptPayProof(ctx, {
      guestEmail: booking?.guestEmailNormalized, paymentIntentId: refund.paymentIntentId, paidMinor: payment.amount, refundedMinor: sent,
      apiVersion: captured?.apiVersion && captured.apiVersion === event.apiVersion ? captured.apiVersion : undefined,
    });
    return true;
  },
});

const gatewayIssue = (row: Doc<'stayGatewayEvents'>) => ({
  id: row._id, kind: row.kind, state: row.state, bookingId: row.bookingId ?? null, objectId: row.objectId, paymentIntentId: row.paymentIntentId ?? null,
  amountMinor: row.amountMinor ?? null, currency: row.currency ?? null, tender: row.tender ?? null, receivedAt: row.receivedAt,
  nextCheckAt: row.nextCheckAt ?? null, note: row.note ?? null,
  /** Money the stay already counts as refunded that Stripe holds again (the note says what to do). */
  countedInLedger: row.countedMinor ?? null,
});

/** Staff may close a row in review, or a waiting row once Stripe has had its time (see nextCheckAt). */
const closableAt = (row: Pick<Doc<'stayGatewayEvents'>, 'state' | 'nextCheckAt'>, now: number) =>
  row.state === 'review' || (row.state === 'waiting' && row.nextCheckAt !== undefined && row.nextCheckAt <= now);

/** W1a-2: Stripe payments still being confirmed, refunds waiting for the guest's bank, and what needs staff. */
export const hostedPaymentIssues = adminQuery({
  args: {},
  handler: async (ctx) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) return { waiting: [], review: [] };
    // Waiting rows soonest check date first; what needs staff newest first, so a new failure is never out of sight.
    const waiting = await ctx.db.query('stayGatewayEvents').withIndex('by_state_and_nextCheckAt', q => q.eq('state', 'waiting')).take(50);
    const review = await ctx.db.query('stayGatewayEvents').withIndex('by_state_and_nextCheckAt', q => q.eq('state', 'review')).order('desc').take(50);
    return { waiting: waiting.map(gatewayIssue), review: review.map(gatewayIssue) };
  },
});

/**
 * Staff note how they settled a failed refund or an unconfirmed payment. This moves no money. A row
 * still waiting for Stripe closes by itself, or by staff once its check date passed without news.
 */
export const resolveHostedPaymentIssue = adminMutation({
  args: { id: v.id('stayGatewayEvents'), note: v.string() },
  handler: async (ctx, { id, note }) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) throw new ConvexError('Issue unavailable.');
    const text = note.trim();
    if (!text || text.length > 500) throw new ConvexError('Describe what you did in 1–500 characters.');
    const row = await ctx.db.get(id);
    if (!row) throw new ConvexError('Issue not found.');
    if (row.state === 'done') {
      if (row.resolvedBy !== ctx.admin.email || row.note !== text) throw new ConvexError('This issue was already closed.');
      return;
    }
    if (!closableAt(row, Date.now())) throw new ConvexError('Stripe is still working on this one. It closes by itself when Stripe reports back, or you can close it after its check date.');
    await ctx.db.patch(id, { state: 'done', note: text, resolvedBy: ctx.admin.email, nextCheckAt: undefined });
  },
});

export const getRangedRefund = internalQuery({
  args: { paymentId: v.id('bookingPayments') },
  handler: async (ctx, { paymentId }) => {
    const payment = await ctx.db.get(paymentId);
    if (!payment?.rangeRefund || payment.rangeRefund.status !== 'pending' || !payment.providerPaymentIntentId) return null;
    return { paymentIntentId: payment.providerPaymentIntentId, amount: payment.rangeRefund.amount, sequence: payment.rangeRefund.refundedBefore };
  },
});

export const failRangedRefund = internalMutation({
  args: { paymentId: v.id('bookingPayments') },
  handler: async (ctx, { paymentId }) => {
    const payment = await ctx.db.get(paymentId);
    if (payment?.rangeRefund?.status === 'pending') {
      await ctx.db.patch(payment._id, { rangeRefund: { ...payment.rangeRefund, status: 'failed' } });
    }
  },
});

export const refundRangedPayment = internalAction({
  args: { paymentId: v.id('bookingPayments'), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const refund = await ctx.runQuery(internal.bookings.payments.stripe.getRangedRefund, { paymentId: args.paymentId });
    if (!refund) return;
    const key = process.env.STRIPE_SECRET_KEY;
    try {
      if (!key) throw new Error('Missing Stripe credentials');
      const result = await fetch('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Idempotency-Key': `stay-range-refund:${args.paymentId}:${refund.sequence}` },
        body: new URLSearchParams({ payment_intent: refund.paymentIntentId, amount: String(refund.amount) }),
      });
      if (result.ok) {
        const state: { status?: string } = await result.json();
        if (state.status !== 'failed' && state.status !== 'canceled') return; // The signed refund event is payment evidence.
      }
      throw new Error('Stripe did not accept the refund.');
    } catch {
      if (args.attempt < 3) {
        await ctx.scheduler.runAfter(60_000 * 2 ** args.attempt, internal.bookings.payments.stripe.refundRangedPayment, {
          paymentId: args.paymentId, attempt: args.attempt + 1,
        });
      } else {
        await ctx.runMutation(internal.bookings.payments.stripe.failRangedRefund, { paymentId: args.paymentId });
      }
    }
  },
});

/** Staff supply exact provider evidence, never an amount-based match. This moves no money. */
export const linkRecordedStripeRefund = adminMutation({
  args: { bookingId: v.id('bookings'), refundId: v.id('bookingRefunds'), expectedRevision: v.number(), chargeId: v.string(), providerRefundId: v.string() },
  handler: async (ctx, args) => {
    const admin = ctx.admin;
    const booking = await ctx.db.get(args.bookingId);
    if (!booking) throw new Error('Booking not found');
    const refund = await ctx.db.get(args.refundId);
    if (!refund || refund.bookingId !== booking._id || refund.method !== 'stripe' || refund.providerEventId) throw new Error('Choose a manually recorded Stripe refund');
    if (!CHARGE_ID.test(args.chargeId) || !REFUND_ID.test(args.providerRefundId)) throw new Error('Use actual Stripe charge and refund identifiers');
    // W1a-2: a Thai QR refund reaches the stay from Stripe's refund events, so no hand entry stands for one.
    const promptPayRefund = (await ctx.db.query('stayGatewayEvents').withIndex('by_objectId', q => q.eq('objectId', args.providerRefundId)).first())?.tender === 'promptpay';
    if (args.chargeId.startsWith('py_') || args.providerRefundId.startsWith('pyr_') || promptPayRefund) throw new ConvexError(THAI_QR_STRIPE_REFUND);
    if (refund.providerChargeId === args.chargeId && refund.providerRefundId === args.providerRefundId) return;
    assertBookingRevision(booking, args.expectedRevision);
    if (refund.providerRefundId) throw new Error('This refund is already linked');
    if (refund.orderId) throw new Error('This refund references POS money; review its source before linking a Stripe refund');
    if (refund.paymentId) {
      const payment = await ctx.db.get(refund.paymentId);
      if (!payment || payment.origin !== 'online') throw new Error('This refund references a manual or POS payment, not a provider payment');
    }
    if (await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).first()) throw new Error('This charge was already reconciled; ask support to reconcile its manual entries');
    const duplicates = await ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(201);
    const duplicateId = await ctx.db.query('bookingRefunds').withIndex('by_providerRefundId', q => q.eq('providerRefundId', args.providerRefundId)).first();
    if (duplicates.length > 200 || duplicateId) throw new Error('Refund identifier already linked or full review required');
    await ctx.db.patch(refund._id, { providerChargeId: args.chargeId, providerRefundId: args.providerRefundId });
    await writeBooking(ctx, booking, {}, { actor: admin.email, kind: 'stripe_refund_linked', details: { refundId: refund._id, chargeId: args.chargeId, providerRefundId: args.providerRefundId } });
    // W1a-2: a hand-entered Stripe refund from before the stay's Thai QR payment (another charge) holds
    // back every Thai QR refund on the stay until linked. Each Thai QR charge with a refund Stripe
    // reported succeeded counts now.
    const payments = await ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', booking._id)).take(200);
    for (const payment of payments) {
      if (payment.tender !== 'promptpay' || !payment.providerPaymentIntentId) continue;
      const newest = new Map<string, GatewayEvent>();
      for (const row of await latestRefunds(ctx, payment.providerPaymentIntentId)) {
        if (row.kind !== 'refund_succeeded' || !row.chargeId) continue;
        const seen = newest.get(row.chargeId);
        if (!seen || row.eventCreated > seen.eventCreated) newest.set(row.chargeId, row);
      }
      for (const [chargeId, source] of newest) await reconcilePromptPayLedger(ctx, payment, chargeId, { eventId: source.eventId, created: source.eventCreated, type: source.type });
    }
  }
});

async function recordOrphan(ctx: MutationCtx, eventId: string, details: Record<string, string | number>) {
 const existing = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stripe_orphan').eq('entityId', eventId)).first();
 if (!existing) await appendRecordHistory(ctx, { entityType: 'stripe_orphan', entityId: eventId, actor: 'system:stripe', kind: 'orphaned', after: details });
}
