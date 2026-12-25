/** Stay checkout capture, capture review fallback, and capture gateway-event recording (stripe.ts registers the endpoints). */
import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { MutationCtx } from '../../auth/model';
import { bookingRevision } from '../../shared/bookingMoney';
import { roundMoney } from '../../shared/orderMath';
import { keepStayPayment } from '../../pos/model';
import { writeBooking } from '../private/money';
import { requestStayStripeRefund } from '../private/rangeRefunds';
import { STAY_BLOCKED_ERROR, STAY_TAKEN_ERROR } from '../private/stayOverlap';
import { checkoutBalance, isPayable, recordStayPayment } from '../private/stays';
import {
  attemptKeyOf, recordGatewayEvent, type HostedMethod, type StripeEventRef,
} from '../private/stripeHostedEvents';
import { adoptEarlyRefunds } from './stripeRefundLedger';
import { adoptInFlightSession, recordOrphan, settleProcessing } from './stripeSessions';
import { refuse } from '../../shared/refuse';

export type Capture = {
  bookingId: string;
  sessionId: string;
  amountTotal: number;
  currency: string;
  paymentIntentId: string;
  attempt?: number;
  methodTypes?: string[];
};

export function needsCaptureReview(message: string): never {
  throw new ConvexError({ code: 'STRIPE_CAPTURE_REVIEW', message });
}

export async function applyCapture(ctx: MutationCtx, args: Capture) {
  const bookingId = ctx.db.normalizeId('bookings', args.bookingId);
  let booking = bookingId ? await ctx.db.get(bookingId) : null;
  if (!booking) {
    if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch'); // invariant-only: Stripe webhook reconciliation
    await recordOrphan(ctx, `checkout:${args.sessionId}`, { bookingId: args.bookingId, type: 'checkout', amount: args.amountTotal, currency: args.currency, paymentIntentId: args.paymentIntentId });
    return { orphaned: true as const };
  }
  if (!Number.isSafeInteger(args.amountTotal) || args.amountTotal <= 0) throw new Error('Checkout amount mismatch'); // invariant-only: Stripe webhook reconciliation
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
  const { paymentId } = await recordStayPayment(ctx, booking._id, { origin: 'online', method: 'stripe', actor: 'system:stripe', paymentLabel: 'stripe', expectedAmount: args.amountTotal, idempotencyKey: key, tender, rangeDeposit: booking.rangeOffer && !booking.rangeFinal ? expected : undefined });
  if (!paymentId) refuse('refused', 'No checkout balance remaining');
  await ctx.db.patch(paymentId, { providerPaymentIntentId: args.paymentIntentId, provider: 'stripe', tender });
  await ctx.db.patch(booking._id, { stripePaymentIntentId: args.paymentIntentId, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutProcessingAt: undefined, checkoutRequest: undefined });
}

/** One row per signed capture; money held for capture review says so (it is handled in that queue). */
export async function recordCaptureEvent(ctx: MutationCtx, event: StripeEventRef, args: Capture, orphaned: boolean, review: string | undefined) {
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

export async function receiveCapture(ctx: MutationCtx, args: Capture): Promise<{ orphaned?: boolean; review?: string }> {
  const previous = await ctx.db.query('stripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
  if (previous) {
    if (previous.amount !== args.amountTotal || previous.currency !== args.currency || previous.paymentIntentId !== args.paymentIntentId
      || previous.bookingReference !== args.bookingId) throw new Error('Checkout review evidence mismatch'); // invariant-only: Stripe webhook reconciliation
    return { review: previous.reason, ...(previous.reason === 'Booking missing' && previous.status === 'open' ? { orphaned: true } : {}) };
  }
  let reason: string;
  try {
    const result = await ctx.runMutation(internal.bookings.payments.stripe.completeCheckout, args);
    if (!result?.orphaned) return result ?? {};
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
      await keepStayPayment(ctx, paymentId);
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
