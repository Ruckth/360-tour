import { stayRangeReviewValidator } from '../../shared/stayRange';
import { acceptedTermsInput, stripeCreateCheckoutResult } from '../validators';
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { STAY_BLOCKED_ERROR, STAY_TAKEN_ERROR, OVERLAP_INCOMPLETE_ERROR, NIGHT_ROWS_ERROR } from '../private/stayOverlap';
import { internal } from '../../_generated/api';
import { adminQuery, adminMutation, canAccessResortDesk, internalAction, internalQuery, internalMutation, publicAction, requireApproval } from '../../auth/model';
import { releaseBookingDates } from '../private/availabilityWrites';
import { bookingRevision } from '../../shared/bookingMoney';
import { writeBooking } from '../private/money';
import { stayMoney } from '../../shared/stayMoney';
import { bookingHoldExpiresAt } from '../../shared/siteSettings';
import { holdsMoney, keepsNights } from '../../shared/stayHold';
import { checkoutBalance, isPayable } from '../private/stays';
import { gatewayTender } from '../../shared/financeValidators';
import type { Doc } from '../../_generated/dataModel';
import {
  attemptKeyOf, findGatewayEvent, PROCESSING_CLAIM_MS, recordGatewayEvent,
} from '../private/stripeHostedEvents';
import {
  adoptInFlightSession, attachSession, closeSession, createStripeCheckoutSession, expireAtStripe, recordOrphan,
  reviewProcessing, runBeginCheckout, sessionCaptured, sessionOutcome, sessionTender, settleProcessing,
} from './stripeSessions';
import {
  applyLinkRecordedStripeRefund, applyRecordRefund, applyRecordRefundState, closableAt, gatewayIssue,
} from './stripeRefundLedger';
import { applyCapture, needsCaptureReview, receiveCapture, recordCaptureEvent } from './stripeCapture';
import { refuse } from '../../shared/refuse';
import { STRIPE_API_VERSION } from './config';
import { readEnv } from '../../lib/env';

/** A signed Stripe event, as the webhook passes it to the stay handlers (W1a-2). */
const stripeEventArg = v.object({ eventId: v.string(), type: v.string(), created: v.number(), apiVersion: v.optional(v.string()) });

// The online balance rules live with the stay ledger (private/stays.ts); transfer checks share them.
export { checkoutBalance, isPayable };

export const beginCheckout = internalMutation({
  args: {
    bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput), rangeReview: v.optional(stayRangeReviewValidator), rangeRevision: v.optional(v.number()), siteUrl: v.string(),
    /** W1a-2: the way to pay on Stripe's page. Absent: card. */
    method: v.optional(gatewayTender),
    locale: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ checkoutUrl: string | null; request: Doc<'bookings'>['checkoutRequest'] | null; expireSessionId?: string }> =>
    runBeginCheckout(ctx, args),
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
      refuse('refused', 'Booking is no longer payable');
    }
    if (booking.checkoutAttempt !== args.attempt ||
      checkoutBalance(booking) !== args.total || booking.currency !== args.currency ||
      booking.checkIn !== args.checkIn || booking.checkOut !== args.checkOut) {
      refuse('refused', 'Booking changed during checkout. Please start a new checkout.');
    }
    if (!Number.isSafeInteger(args.total) || args.total <= 0 || !Number.isSafeInteger(args.expiresAt) || args.expiresAt <= Date.now()) refuse('refused', 'Invalid checkout amount or expiry');
    if (booking.stripeCheckoutSessionId === args.sessionId) {
      // A webhook adopted this session first and could not know its link.
      if (!booking.stripeCheckoutUrl && !booking.stripeCheckoutProcessingAt) await ctx.db.patch(booking._id, { stripeCheckoutUrl: args.url });
      return null;
    }
    if (booking.checkoutRequest?.attempt !== args.attempt ||
      booking.checkoutRequest.total !== args.total || booking.checkoutRequest.currency !== args.currency ||
      booking.checkoutRequest.checkIn !== args.checkIn || booking.checkoutRequest.checkOut !== args.checkOut ||
      (booking.checkoutRequest.method ?? 'card') !== (args.method ?? 'card')) {
      refuse('refused', 'Booking changed during checkout. Please start a new checkout.');
    }
    if (booking.stripeCheckoutSessionId && booking.stripeCheckoutSessionId !== args.sessionId) {
      refuse('refused', 'A different checkout already exists');
    }
    // The reserved request names the way to pay (absent on a request from before W1a-2: card).
    await attachSession(ctx, booking, { ...args, url: args.url, method: booking.checkoutRequest.method });
    return null;
  },
});

/** W1a-2: Stripe confirmed it expired a session the guest left for another way to pay. */
export const releaseSwitchedSession = internalMutation({
  args: { bookingId: v.id('bookings'), accessToken: v.string(), sessionId: v.string() },
  handler: async (ctx, args) => {
    const booking = await ctx.db.get(args.bookingId);
    if (!booking || booking.accessToken !== args.accessToken) refuse('not_authorized', 'Booking access denied');
    if (booking.stripeCheckoutSessionId !== args.sessionId || booking.stripeCheckoutProcessingAt) return;
    await closeSession(ctx, booking, args.sessionId, 'checkout_switched');
  },
});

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
    // Only the card page is over: a deposit taken at the desk keeps a stay that isn't confirmed yet.
    if (booking.status === 'confirmed' || (booking.source === 'admin' && !booking.rangeOffer) || holdsMoney(booking)) {
      // Unconfirmed admin stays nobody paid anything on only hold nights while checkout is active.
      if (!keepsNights(booking)) await releaseBookingDates(ctx, booking);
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
    const key = readEnv('STRIPE_SECRET_KEY');
    const siteUrl = readEnv('SITE_URL')?.replace(/\/+$/, '');
    if (!key || !siteUrl || !/^https:\/\//.test(siteUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(siteUrl)) {
      refuse('refused', 'Payments are not configured');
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
      if (!request) refuse('refused', 'Could not start checkout');
      const session = await createStripeCheckoutSession(key, args.bookingId, args.accessToken, request);
      const saved = await ctx.runMutation(internal.bookings.payments.stripe.saveCheckoutSession, {
        bookingId: args.bookingId,
        accessToken: args.accessToken,
        sessionId: session.id,
        url: session.url,
        expiresAt: session.expiresAt,
        attempt: request.attempt,
        total: request.total,
        currency: request.currency,
        checkIn: request.checkIn,
        checkOut: request.checkOut,
        ...(request.method ? { method: request.method } : {}),
      });
      return { url: saved === 'paid' ? session.successUrl : session.url };
    }
    refuse('refused', 'Could not start checkout');
  },
});

const captureArgs = {
  bookingId: v.string(), sessionId: v.string(), amountTotal: v.number(), currency: v.string(), paymentIntentId: v.string(),
  /** W1a-2: the session's `metadata.attempt` and `payment_method_types` (new sessions offer exactly one). */
  attempt: v.optional(v.number()), methodTypes: v.optional(v.array(v.string())),
};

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
  args: { ...captureArgs, event: v.optional(stripeEventArg) },
  handler: async (ctx, { event, ...args }): Promise<{ orphaned?: boolean } | null> => {
    // W1a-2: a redelivered event replays its first result.
    const seen = event ? await findGatewayEvent(ctx, event.eventId) : null;
    if (seen) return seen.orphaned ? { orphaned: true } : null;
    const { review, ...result } = await receiveCapture(ctx, args);
    if (event) await recordCaptureEvent(ctx, event, args, result.orphaned === true, review);
    return result.orphaned ? { orphaned: true } : null;
  },
});

export const pendingCaptureReviews = adminQuery({
  right: ['operations', 'bookings'],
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
  right: 'bookings',
  args: { id: v.id('stripeCaptureReviews'), resolution: v.string() },
  handler: async (ctx, { id, resolution }) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) throw new ConvexError('Review unavailable.');
    requireApproval(ctx.operationsAccess);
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
  handler: async (ctx, snapshot) => applyRecordRefund(ctx, snapshot),
});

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
  handler: async (ctx, args): Promise<boolean> => applyRecordRefundState(ctx, args),
});

/** W1a-2: Stripe payments still being confirmed, refunds waiting for the guest's bank, and what needs staff. */
export const hostedPaymentIssues = adminQuery({
  right: ['operations', 'bookings'],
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
  right: 'bookings',
  args: { id: v.id('stayGatewayEvents'), note: v.string() },
  handler: async (ctx, { id, note }) => {
    if (!await canAccessResortDesk(ctx, 'bookings')) throw new ConvexError('Issue unavailable.');
    requireApproval(ctx.operationsAccess);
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

/** Stripe took the request and named the refund. `sequence`: of the request it was asked for, so a later one never gets this id. */
export const noteRangedRefund = internalMutation({
  args: { paymentId: v.id('bookingPayments'), sequence: v.number(), refundId: v.string() },
  handler: async (ctx, { paymentId, sequence, refundId }) => {
    if ((await ctx.db.get(paymentId))?.rangeRefund?.refundedBefore !== sequence) return;
    const request = await ctx.db.query('stayRefundRequests').withIndex('by_paymentId', q => q.eq('paymentId', paymentId)).unique();
    if (request) await ctx.db.patch(request._id, { refundId });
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
    const key = readEnv('STRIPE_SECRET_KEY');
    try {
      if (!key) throw new Error('Missing Stripe credentials'); // invariant-only: configuration
      const result = await fetch('https://api.stripe.com/v1/refunds', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Idempotency-Key': `stay-range-refund:${args.paymentId}:${refund.sequence}`, 'Stripe-Version': STRIPE_API_VERSION },
        body: new URLSearchParams({ payment_intent: refund.paymentIntentId, amount: String(refund.amount) }),
      });
      if (result.ok) {
        const state: { id?: string; status?: string } = await result.json();
        if (state.status !== 'failed' && state.status !== 'canceled') {
          // Only erasing asks for the id, and waits its full time without one: a note that fails neither sends the refund again nor calls it failed.
          if (state.id) await ctx.runMutation(internal.bookings.payments.stripe.noteRangedRefund, { paymentId: args.paymentId, sequence: refund.sequence, refundId: state.id }).catch(() => null);
          return; // The signed refund event is payment evidence.
        }
      }
      refuse('refused', 'Stripe did not accept the refund.');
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
  right: 'bookings',
  args: { bookingId: v.id('bookings'), refundId: v.id('bookingRefunds'), expectedRevision: v.number(), chargeId: v.string(), providerRefundId: v.string() },
  handler: async (ctx, args) => {
    requireApproval(ctx.operationsAccess);
    return await applyLinkRecordedStripeRefund(ctx, ctx.admin.email, args);
  },
});
