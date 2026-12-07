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
import { appendRecordHistory } from '../../settings/model';
import { bookingHoldExpiresAt, checkoutExpiresAt } from '../../shared/siteSettings';
import { checkoutBalance, isPayable, recordStayPayment } from '../private/stays';
import { yieldTransferToCard } from '../private/transferCheck';

const CHECKOUT_LIFETIME_SECONDS = 60 * 60;




// The online balance rules live with the stay ledger (private/stays.ts); transfer checks share them.
export { checkoutBalance, isPayable };

export const beginCheckout = internalMutation({
  args: { bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput), rangeReview: v.optional(stayRangeReviewValidator), rangeRevision: v.optional(v.number()), siteUrl: v.string() },
  handler: async (ctx, args) => {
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
      if ((booking.stripeCheckoutAmount ?? booking.total) !== checkoutBalance(booking)) throw new Error('Checkout balance changed. Wait for the current checkout to expire.');
      return { checkoutUrl: booking.stripeCheckoutUrl, request: null };
    }
    // Reserve the Stripe request body along with its key. Concurrent clicks and retries
    // use identical parameters; a stale or expired reservation starts a new attempt.
    if (booking.checkoutRequest && booking.checkoutRequest.expiresAt > now + 30 * 60 * 1000 &&
      booking.checkoutRequest.total === checkoutBalance(booking) && booking.checkoutRequest.currency === booking.currency &&
      booking.checkoutRequest.checkIn === booking.checkIn && booking.checkoutRequest.checkOut === booking.checkOut &&
      booking.checkoutRequest.propertyName === property.name && booking.checkoutRequest.guestEmail === booking.guestEmail &&
      booking.checkoutRequest.siteUrl === args.siteUrl) {
      return { checkoutUrl: null, request: booking.checkoutRequest };
    }
    const request = {
      attempt: (booking.checkoutAttempt ?? 0) + 1,
      expiresAt: (Math.floor(now / 1000) + CHECKOUT_LIFETIME_SECONDS) * 1000,
      total: checkoutBalance(booking),
      currency: booking.currency,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      propertyName: property.name,
      siteUrl: args.siteUrl,
      guestEmail: booking.guestEmail,
    };
    await ctx.db.insert('stripeCheckoutAttempts', {
      bookingId: booking._id, attempt: request.attempt, amount: request.total, currency: request.currency,
      propertyId: booking.propertyId, checkIn: request.checkIn, checkOut: request.checkOut, expiresAt: request.expiresAt,
      rangeOfferVersion: booking.rangeOffer?.version,
    });
    // Stripe requires at least 30 minutes. Starting checkout extends the hold to this
    // one-hour session expiry, including an in-flight request whose response is lost.
    await ctx.scheduler.runAt(request.expiresAt, internal.bookings.maintenance.expireBookingHold, { bookingId: booking._id, expectedRevision: booking.revision ?? 0 });
    await ctx.db.patch(booking._id, {
      checkoutAttempt: request.attempt,
      checkoutRequest: request,
      stripeCheckoutSessionId: undefined,
      stripeCheckoutUrl: undefined,
      stripeCheckoutExpiresAt: undefined,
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
  },
  handler: async (ctx, args) => {
    const booking = await ctx.db.get(args.bookingId);
    if (!booking || booking.accessToken !== args.accessToken || !isPayable(booking)) {
      throw new Error('Booking is no longer payable');
    }
    if (booking.checkoutAttempt !== args.attempt ||
      checkoutBalance(booking) !== args.total || booking.currency !== args.currency ||
      booking.checkIn !== args.checkIn || booking.checkOut !== args.checkOut) {
      throw new Error('Booking changed during checkout. Please start a new checkout.');
    }
    if (!Number.isSafeInteger(args.total) || args.total <= 0 || !Number.isSafeInteger(args.expiresAt) || args.expiresAt <= Date.now()) throw new Error('Invalid checkout amount or expiry');
    if (booking.stripeCheckoutSessionId === args.sessionId) return;
    if (booking.checkoutRequest?.attempt !== args.attempt ||
      booking.checkoutRequest.total !== args.total || booking.checkoutRequest.currency !== args.currency ||
      booking.checkoutRequest.checkIn !== args.checkIn || booking.checkoutRequest.checkOut !== args.checkOut) {
      throw new Error('Booking changed during checkout. Please start a new checkout.');
    }
    if (booking.stripeCheckoutSessionId && booking.stripeCheckoutSessionId !== args.sessionId) {
      throw new Error('A different checkout already exists');
    }
    const attempt = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_bookingId_and_attempt',
      q => q.eq('bookingId', booking._id).eq('attempt', args.attempt)).unique();
    if (attempt) await ctx.db.patch(attempt._id, { sessionId: args.sessionId, expiresAt: args.expiresAt });
    else await ctx.db.insert('stripeCheckoutAttempts', {
      bookingId: booking._id, attempt: args.attempt, sessionId: args.sessionId, amount: args.total, currency: args.currency,
      propertyId: booking.propertyId, checkIn: args.checkIn, checkOut: args.checkOut, expiresAt: args.expiresAt,
      rangeOfferVersion: booking.rangeOffer?.version,
    });
    if (!booking.stripeCheckoutSessionId) await blockBookingDates(ctx, booking, booking._id);
    await ctx.db.patch(args.bookingId, {
      stripeCheckoutAmount: args.total,
      stripeCheckoutSessionId: args.sessionId,
      stripeCheckoutUrl: args.url,
      stripeCheckoutExpiresAt: args.expiresAt,
      checkoutRequest: undefined,
    });
    await ctx.scheduler.runAt(args.expiresAt, internal.bookings.payments.stripe.expireCheckout, {
      bookingId: args.bookingId,
      sessionId: args.sessionId,
    });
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
    if (booking.status === 'confirmed' || (booking.source === 'admin' && !booking.rangeOffer)) {
      // Unconfirmed admin stays only hold nights while checkout is active.
      if (booking.status === 'pending') await releaseBookingDates(ctx, booking);
      const expired = await writeBooking(ctx, booking, {
        stripeCheckoutSessionId: undefined, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, stripeCheckoutAmount: undefined,
        checkoutRequest: undefined,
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
      stripeCheckoutUrl: undefined, checkoutRequest: undefined,
    }, { actor: 'system:stripe', kind: 'checkout_expired', details: { sessionId: args.sessionId } });
  },
});

export const createCheckout = publicAction({
  returns: stripeCreateCheckoutResult,
  reason: "Booking access-token capability; internal beginCheckout validates the specific payable booking.",
  args: { bookingId: v.id('bookings'), accessToken: v.string(), acceptedTerms: v.optional(acceptedTermsInput), rangeReview: v.optional(stayRangeReviewValidator), rangeRevision: v.optional(v.number()) },
  handler: async (ctx, args): Promise<{ url: string }> => {
    const key = process.env.STRIPE_SECRET_KEY;
    const siteUrl = process.env.SITE_URL?.replace(/\/+$/, '');
    if (!key || !siteUrl || !/^https:\/\//.test(siteUrl) && !/^http:\/\/localhost(?::\d+)?$/.test(siteUrl)) {
      throw new Error('Payments are not configured');
    }
    const { checkoutUrl, request } = await ctx.runMutation(internal.bookings.payments.stripe.beginCheckout, { ...args, siteUrl });
    if (checkoutUrl) return { url: checkoutUrl };
    if (!request) throw new Error('Could not start checkout');
    const amount = request.total;
    if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Invalid booking amount');
    const currency = request.currency.toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) throw new Error('Invalid booking currency');
    const successUrl = new URL('/booking/success', request.siteUrl);
    successUrl.searchParams.set('bookingId', args.bookingId);
    successUrl.searchParams.set('token', args.accessToken);
    const cancelUrl = new URL('/booking/pay', request.siteUrl);
    cancelUrl.searchParams.set('bookingId', args.bookingId);
    cancelUrl.searchParams.set('token', args.accessToken);
    const body = new URLSearchParams({
      mode: 'payment',
      'payment_method_types[0]': 'card',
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
    if (request.guestEmail) body.set('customer_email', request.guestEmail);
    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'Idempotency-Key': `booking-${args.bookingId}-${request.attempt}`,
      },
      body,
    });
    const session = await response.json() as { id?: string; url?: string; expires_at?: number; error?: { message?: string } };
    if (!response.ok || !session.id || !session.url || !session.expires_at) {
      throw new Error(session.error?.message ?? 'Could not start checkout');
    }
    await ctx.runMutation(internal.bookings.payments.stripe.saveCheckoutSession, {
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
    });
    return { url: session.url };
  },
});

const captureArgs = {
  bookingId: v.string(), sessionId: v.string(), amountTotal: v.number(), currency: v.string(), paymentIntentId: v.string(),
};
type Capture = { bookingId: string; sessionId: string; amountTotal: number; currency: string; paymentIntentId: string };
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
    const saved = await ctx.db.query('stripeCheckoutAttempts').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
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
    await ctx.db.patch(paymentId, { providerPaymentIntentId: args.paymentIntentId });
    await ctx.db.patch(booking._id, { stripePaymentIntentId: args.paymentIntentId, stripeCheckoutUrl: undefined, stripeCheckoutExpiresAt: undefined, checkoutRequest: undefined });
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
  args: { ...captureArgs, priorToCutover: v.boolean() },
  handler: async (ctx, { priorToCutover, ...args }): Promise<{ orphaned?: boolean } | null> => {
    const previous = await ctx.db.query('stripeCaptureReviews').withIndex('by_sessionId', q => q.eq('sessionId', args.sessionId)).unique();
    if (previous) {
      if (previous.amount !== args.amountTotal || previous.currency !== args.currency || previous.paymentIntentId !== args.paymentIntentId
        || previous.bookingReference !== args.bookingId) throw new Error('Checkout review evidence mismatch');
      return previous.reason === 'Booking missing' && previous.status === 'open' ? { orphaned: true } : null;
    }
    let reason: string;
    try {
      const result = await ctx.runMutation(internal.bookings.payments.stripe.completeCheckout, args);
      if (!result?.orphaned || priorToCutover) return result ?? null;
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
        const paymentId = await ctx.db.insert('bookingPayments', {
          bookingId: stay._id, providerPaymentIntentId: args.paymentIntentId, amount: args.amountTotal, currency: stay.currency,
          origin: 'online', method: 'stripe', effectiveAt: now, recordedAt: now, recordedBy: 'system:stripe',
          idempotencyKey: `stripe-checkout:${args.sessionId}`, refunded: 0, status: 'recorded', priceStage: 'deposit',
          depositOffer: stay.rangeOffer,
        });
        const payment = (await ctx.db.get(paymentId))!;
        await writeBooking(ctx, stay, { amountPaid: roundMoney(stay.amountPaid + args.amountTotal) },
          { actor: 'system:stripe', kind: 'unavailable_deposit_received', reason, details: { paymentId } });
        await requestStayStripeRefund(ctx, payment, payment.amount, 'Nights unavailable after deposit hold expired');
        return null;
      }
    }
    await ctx.db.insert('stripeCaptureReviews', {
      sessionId: args.sessionId, bookingReference: args.bookingId, paymentIntentId: args.paymentIntentId, amount: args.amountTotal,
      currency: args.currency, status: 'open', reason,
    });
    return reason === 'Booking missing' ? { orphaned: true } : null;
  },
});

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

/** Authoritative cumulative charge snapshots. Older/duplicate snapshots never subtract twice. */
export const recordRefund = internalMutation({
  args: {
    paymentIntentId: v.string(), chargeId: v.string(), eventId: v.string(), eventCreated: v.number(),
    amountRefunded: v.number(), amount: v.number(), currency: v.string(),
    refunds: v.array(v.object({ id: v.string(), amount: v.number(), currency: v.string(), status: v.optional(v.string()) }))
  },
  handler: async (ctx, args) => {
    if (!args.chargeId.startsWith('ch_') || !args.eventId.startsWith('evt_') || !Number.isSafeInteger(args.eventCreated * 1000) || args.eventCreated <= 0 || args.eventCreated * 1000 > Date.now() + 5 * 60_000 ||
      !Number.isSafeInteger(args.amount) || args.amount <= 0 || !Number.isSafeInteger(args.amountRefunded) || args.amountRefunded < 0 || args.amountRefunded > args.amount) throw new Error('Invalid provider refund amount or identifiers');
    const source = await ctx.db.query('bookingPayments').withIndex('by_providerPaymentIntentId', q => q.eq('providerPaymentIntentId', args.paymentIntentId)).unique();
    const booking = source ? await ctx.db.get(source.bookingId)
      : await ctx.db.query('bookings').withIndex('by_stripePaymentIntentId', q => q.eq('stripePaymentIntentId', args.paymentIntentId)).unique();
    if (!booking) { await recordOrphan(ctx, args.eventId, { paymentIntentId: args.paymentIntentId, type: 'refund', amount: args.amountRefunded, currency: args.currency }); return { orphaned: true as const }; }
    if (booking.currency.toLowerCase() !== args.currency.toLowerCase()) throw new Error('Refund currency mismatch');
    const checkpoint = await ctx.db.query('stripeRefundCharges').withIndex('by_chargeId', q => q.eq('chargeId', args.chargeId)).unique();
    if (checkpoint && (checkpoint.bookingId !== booking._id || checkpoint.amount !== args.amount || checkpoint.paymentIntentId !== args.paymentIntentId || checkpoint.currency !== args.currency.toLowerCase())) throw new Error('Charge identity mismatch');
    if (checkpoint && checkpoint.cumulative >= args.amountRefunded) return;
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
      reason: 'Refund confirmed by Stripe charge.refunded',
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
  }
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
    if (!/^ch_[A-Za-z0-9]+$/.test(args.chargeId) || !/^re_[A-Za-z0-9]+$/.test(args.providerRefundId)) throw new Error('Use actual Stripe charge and refund identifiers');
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
  }
});

async function recordOrphan(ctx: MutationCtx, eventId: string, details: Record<string, string | number>) {
 const existing = await ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stripe_orphan').eq('entityId', eventId)).first();
 if (!existing) await appendRecordHistory(ctx, { entityType: 'stripe_orphan', entityId: eventId, actor: 'system:stripe', kind: 'orphaned', after: details });
}
