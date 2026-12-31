// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction, internalMutation, internalQuery, staffMutation, staffQuery } from '../auth/model';
import { capabilityOf, gatewayFor, type CancelOutcome, type CreateOutcome, type FrozenCreateInput, type LookupOutcome } from '../bookings/model';
import { readGuestPayments } from '../settings/model';
import { guestSaleSource } from '../shared/financeValidators';
import { cancelOutcome, createOutcome, gatewayMethod, gatewayMode, lookupOutcome, refundOutcome } from '../shared/gatewayValidators';
import { assertChoiceOffered, payerEmail, reserveOnlineAttempt, type GuestPayChoice } from './private/onlinePayment';
import {
  applyAttemptCheck, attemptView, attemptWork, closeRecoveryAttempt, confirmEmbeddedProof, createDue, deferEventPost, eventWork, freezeGatewayRequest,
  GATEWAY_HOLD_MS, onlinePaymentIssues, postEvent, receiveProviderEvent as receiveEvent, refundWork, releaseClosedTransfer as releaseTransfer,
  resolveOnlineRefund, saveCreateOutcome as saveCreate, saveEventRead as saveRead, saveRefundOutcome as saveRefund, sweepOnlinePayments, type AttemptView,
} from './private/onlinePaymentRecovery';

/**
 * W1b-2: guests' online order payments behind the gateway contract. W1b-3's pay page authorizes the
 * guest (pay grant) and calls `startGatewayPayment`; webhooks arrive through http.ts
 * (bookings/payments/gatewayHttp.ts) as `receiveProviderEvent`; the drains below read the provider
 * again and post once. `sweep` restarts lost work (WIRE-2 schedules it). Switching `guestOrderPay`
 * or a method off stops new attempts only: events, holds, recovery and refunds keep draining.
 */

const guestOrigin = v.union(v.literal('guest_web'), v.literal('guest_trip'), v.literal('guest_villa_menu'), v.literal('guest_chat'));
const startArgs = {
  orderId: v.id('orders'), attemptKey: v.string(), method: gatewayMethod, mode: gatewayMode, saleOrigin: guestOrigin,
  locale: v.optional(v.string()), source: guestSaleSource,
  /** Where the provider's page sends the guest back: W1b-3's narrow provider-return link (kept on the attempt as request evidence). */
  returnUrl: v.string(),
};

type CreateStep = { kind: 'create'; input: FrozenCreateInput } | { kind: 'view'; view: AttemptView };

function validReturnUrl(url: string) {
  return url.length <= 2000 && (/^https:\/\/[^\s]+$/.test(url) || /^http:\/\/localhost(?::\d+)?\/[^\s]*$/.test(url));
}

/** Admits the attempt (one claim per bill, the server's own amount) and freezes what create() will send. */
export const reserveGatewayAttempt = internalMutation({
  args: startArgs,
  handler: async (ctx, args): Promise<CreateStep> => {
    if (!validReturnUrl(args.returnUrl)) throw new Error('Invalid return link');
    const choice: GuestPayChoice = { method: args.method, providerId: 'stripe', mode: args.mode };
    const { attempt, replayed } = await reserveOnlineAttempt(ctx, {
      orderId: args.orderId, attemptKey: args.attemptKey, choice, saleOrigin: args.saleOrigin, locale: args.locale, source: args.source,
      holdUntil: Date.now() + GATEWAY_HOLD_MS,
    });
    if (replayed) {
      // A reload shows the same page or QR; a lost reply is sent again only inside the window.
      const input = createDue(attempt, Date.now());
      return input && !attempt.providerResponse ? { kind: 'create', input } : { kind: 'view', view: attemptView(attempt) };
    }
    await assertChoiceOffered(ctx, attempt, choice);
    const gateway = await gatewayFor('stripe');
    const capability = gateway && capabilityOf(gateway, args.method, args.mode);
    if (!gateway || !capability) throw new Error('This way to pay is not set up.');
    const email = args.mode === 'embedded' ? await payerEmail(ctx, attempt.orderId) : undefined;
    const input: FrozenCreateInput = {
      ...gateway.identity(), configRevision: (await readGuestPayments(ctx)).revision,
      attemptKey: attempt.attemptKey, obligation: { kind: 'order', orderId: attempt.orderId, revision: attempt.quote.revision },
      method: args.method, mode: args.mode, amountMinor: attempt.quote.amountMinor, currency: attempt.quote.currency,
      businessHoldUntil: attempt.holdUntil, providerExpiresAt: capability.sessionExpiry ? attempt.holdUntil : null,
      locale: attempt.guestLocale, returnUrl: args.returnUrl, ...(email ? { payerEmail: email } : {}),
    };
    await freezeGatewayRequest(ctx, attempt, input, capability.idempotencyWindowMs);
    return { kind: 'create', input };
  },
});

export const saveCreateOutcome = internalMutation({
  args: { attemptKey: v.string(), outcome: createOutcome },
  handler: async (ctx, { attemptKey, outcome }): Promise<AttemptView> => await saveCreate(ctx, attemptKey, outcome),
});

async function sendCreate(input: FrozenCreateInput): Promise<CreateOutcome> {
  const gateway = await gatewayFor(input.providerId);
  // Another Stripe account (a changed key) never receives this attempt's request.
  if (!gateway || gateway.identity().accountId !== input.accountId) return { kind: 'unknown' };
  return await gateway.create(input);
}

/**
 * Starts (or shows again) a guest's gateway payment of a bill. Callers authorize the guest first
 * (W1b-3). Returns the attempt's state and the page link or QR to show; never marks anything paid.
 */
export const startGatewayPayment = internalAction({
  args: startArgs,
  handler: async (ctx, args): Promise<AttemptView> => {
    const step: CreateStep = await ctx.runMutation(internal.pos.onlinePayments.reserveGatewayAttempt, args);
    if (step.kind === 'view') return step.view;
    return await ctx.runMutation(internal.pos.onlinePayments.saveCreateOutcome, { attemptKey: args.attemptKey, outcome: await sendCreate(step.input) });
  },
});

export const createRetryInput = internalQuery({
  args: { attemptKey: v.string() },
  handler: async (ctx, { attemptKey }): Promise<FrozenCreateInput | null> => {
    const attempt = await ctx.db.query('onlinePaymentAttempts').withIndex('by_attemptKey', q => q.eq('attemptKey', attemptKey)).unique();
    // eslint-disable-next-line convex-queries/no-clock -- payment: whether this attempt may be sent to the provider again
    return attempt ? createDue(attempt, Date.now()) : null;
  },
});

/** A create whose reply was lost: the same frozen input and key, only inside the provider's window. */
export const retryCreate = internalAction({
  args: { attemptKey: v.string() },
  handler: async (ctx, { attemptKey }): Promise<void> => {
    const input: FrozenCreateInput | null = await ctx.runQuery(internal.pos.onlinePayments.createRetryInput, { attemptKey });
    if (!input) return;
    await ctx.runMutation(internal.pos.onlinePayments.saveCreateOutcome, { attemptKey, outcome: await sendCreate(input) });
  },
});

// --- Webhook events ---

export const receiveProviderEvent = internalMutation({
  args: { providerId: v.string(), eventKey: v.string(), attemptKey: v.optional(v.string()), providerObjectId: v.optional(v.string()) },
  handler: async (ctx, args): Promise<{ handled: boolean }> => await receiveEvent(ctx, args),
});

export const providerEventWork = internalQuery({
  args: { eventId: v.id('onlinePaymentEvents') },
  handler: async (ctx, { eventId }) => await eventWork(ctx, eventId),
});

export const saveEventRead = internalMutation({
  args: { eventId: v.id('onlinePaymentEvents'), lookup: lookupOutcome },
  handler: async (ctx, { eventId, lookup }): Promise<boolean> => await saveRead(ctx, eventId, lookup),
});

export const postProviderEvent = internalMutation({
  args: { eventId: v.id('onlinePaymentEvents') },
  handler: async (ctx, { eventId }) => await postEvent(ctx, eventId),
});

export const deferProviderEvent = internalMutation({
  args: { eventId: v.id('onlinePaymentEvents') },
  handler: async (ctx, { eventId }) => await deferEventPost(ctx, eventId),
});

/** Reads the payment again (unless a read is already kept), then posts it once. Read and post retry separately. */
export const drainProviderEvent = internalAction({
  args: { eventId: v.id('onlinePaymentEvents') },
  handler: async (ctx, { eventId }): Promise<void> => {
    const work = await ctx.runQuery(internal.pos.onlinePayments.providerEventWork, { eventId });
    if (!work) return;
    if (work.stage === 'read') {
      const gateway = await gatewayFor(work.providerId);
      const lookup: LookupOutcome = gateway && work.providerObjectId && (!work.accountId || gateway.identity().accountId === work.accountId)
        ? await gateway.lookup({ providerObjectId: work.providerObjectId }) : { kind: 'unknown' };
      if (!await ctx.runMutation(internal.pos.onlinePayments.saveEventRead, { eventId, lookup })) return;
    }
    try {
      await ctx.runMutation(internal.pos.onlinePayments.postProviderEvent, { eventId });
    } catch (error) {
      console.error('Online payment event could not be posted', error);
      await ctx.runMutation(internal.pos.onlinePayments.deferProviderEvent, { eventId });
    }
  },
});

// --- Holds, recovery and refunds ---

export const attemptCheckWork = internalQuery({
  args: { attemptKey: v.string() },
  handler: async (ctx, { attemptKey }) => await attemptWork(ctx, attemptKey),
});

export const applyAttemptStatus = internalMutation({
  args: { attemptKey: v.string(), lookup: lookupOutcome, cancel: v.optional(cancelOutcome) },
  handler: async (ctx, { attemptKey, lookup, cancel }) => await applyAttemptCheck(ctx, attemptKey, lookup, cancel?.kind === 'canceled'),
});

/**
 * At our hold's end and while watching: look the payment up; past the hold (or after a failed try), try to cancel it. A
 * cancel that finds money already taken reads it again and posts it. A create reply lost inside the
 * window is sent again first.
 */
export const checkAttempt = internalAction({
  args: { attemptKey: v.string() },
  handler: async (ctx, { attemptKey }): Promise<void> => {
    const work = await ctx.runQuery(internal.pos.onlinePayments.attemptCheckWork, { attemptKey });
    if (!work) return;
    if (work.retry && !work.providerObjectId) {
      await ctx.runMutation(internal.pos.onlinePayments.saveCreateOutcome, { attemptKey, outcome: await sendCreate(work.retry) });
      return;
    }
    const gateway = await gatewayFor(work.providerId);
    const sameAccount = gateway && (!work.accountId || gateway.identity().accountId === work.accountId);
    if (!gateway || !sameAccount || !work.providerObjectId) {
      await ctx.runMutation(internal.pos.onlinePayments.applyAttemptStatus, { attemptKey, lookup: { kind: 'unknown' } });
      return;
    }
    const ref = { providerObjectId: work.providerObjectId };
    let lookup = await gateway.lookup(ref);
    let cancel: CancelOutcome | undefined;
    // Past our hold, or after a failed try (nothing in flight, a dead QR): cancel it so the bill is freed.
    if (lookup.kind === 'found' && lookup.status.kind === 'open' && (work.holdUntil <= Date.now() || lookup.status.lastTryFailed)) {
      cancel = await gateway.cancel(ref, work.cancelKey);
      if (cancel.kind === 'already_captured' || cancel.kind === 'processing') lookup = await gateway.lookup(ref);
    }
    await ctx.runMutation(internal.pos.onlinePayments.applyAttemptStatus, { attemptKey, lookup, ...(cancel ? { cancel } : {}) });
  },
});

export const onlineRefundWork = internalQuery({
  args: { refundId: v.id('onlineRefunds') },
  handler: async (ctx, { refundId }) => await refundWork(ctx, refundId),
});

export const saveRefundOutcome = internalMutation({
  args: { refundId: v.id('onlineRefunds'), outcome: refundOutcome, mayRequest: v.boolean() },
  handler: async (ctx, { refundId, outcome, mayRequest }) => await saveRefund(ctx, refundId, outcome, mayRequest),
});

/**
 * One refund operation per refund key: without the provider's refund id, the keyed request is sent
 * (again) only inside the idempotency window; with it, the refund is read until settled or failed.
 */
export const drainRefund = internalAction({
  args: { refundId: v.id('onlineRefunds') },
  handler: async (ctx, { refundId }): Promise<void> => {
    const work = await ctx.runQuery(internal.pos.onlinePayments.onlineRefundWork, { refundId });
    if (!work) return;
    const gateway = await gatewayFor(work.providerId);
    const usable = gateway && (!work.accountId || gateway.identity().accountId === work.accountId);
    const outcome = !usable ? { kind: 'unknown' as const }
      : work.providerRefundId ? await gateway.readRefund(work.refundKey, work.providerRefundId)
      : !work.providerCaptureId ? { kind: 'manual_required' as const }
      : work.mayRequest ? await gateway.refund({
        refundKey: work.refundKey, capture: { providerCaptureId: work.providerCaptureId }, amountMinor: work.amountMinor, currency: work.currency,
        ...(work.attemptKey ? { attemptKey: work.attemptKey } : {}),
      })
      : { kind: 'manual_required' as const };
    await ctx.runMutation(internal.pos.onlinePayments.saveRefundOutcome, { refundId, outcome, mayRequest: work.mayRequest });
  },
});

/** Restarts events, attempt checks and refunds whose own schedule was lost. Bounded; continues itself. WIRE-2 schedules it. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => await sweepOnlinePayments(ctx),
});

/** Scheduled when a bill's transfer check closes (bookings): its attempt releases the bill. */
export const releaseClosedTransfer = internalMutation({
  args: { checkId: v.id('guestTransferChecks') },
  handler: async (ctx, { checkId }) => { await releaseTransfer(ctx, checkId); },
});

// --- Staff ---

/** Online bill payments that need a person, and refunds still on their way, for the branches this staff member serves. */
export const issues = staffQuery({
  capability: 'checkout',
  args: {},
  handler: async (ctx) => await onlinePaymentIssues(ctx, ctx.staff),
});

/** Late-money policy: close an unproven attempt after checking the provider. Money that still arrives completes or is refunded once. */
export const closeRecovery = staffMutation({
  capability: 'checkout',
  args: { attemptKey: v.string(), note: v.string() },
  handler: async (ctx, { attemptKey, note }) => await closeRecoveryAttempt(ctx, ctx.staff, attemptKey, note),
});

/** Staff note how a failed or manual refund was settled outside the gateway. Moves no money. */
export const resolveRefund = staffMutation({
  capability: 'checkout',
  args: { refundId: v.id('onlineRefunds'), note: v.string() },
  handler: async (ctx, { refundId, note }) => await resolveOnlineRefund(ctx, ctx.staff, refundId, note),
});

/** The owner confirms the real embedded Thai QR payment that proves `stripeEmbeddedPromptPay`. */
export const confirmEmbeddedPromptPayProof = staffMutation({
  capability: 'settings',
  args: { paymentIntentId: v.string() },
  handler: async (ctx, { paymentIntentId }) => await confirmEmbeddedProof(ctx, ctx.staff, paymentIntentId),
});
