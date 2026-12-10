import { ConvexError } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { type StaffActor } from '../../auth/model';
import {
  completeOrderTransferSettlement, gatewayFor, prepareOrderTransferSettlement, type CreateOutcome, type FrozenCreateInput, type LookupOutcome,
  type ProviderStatus, type RefundOutcome, type TransferSettlementInput,
} from '../../bookings/model';
import { appendRecordHistory, recordEmbeddedPromptPayProof, stripeConfigKey } from '../../settings/model';
import { finishPaidOrder } from './finalizeOrderPayment';
import { closeOnlineAttemptUnpaid, noteOnlineAttemptPending, noteOnlineAttemptPresented, readOnlineAttempt } from './onlinePayment';
import { canAccessCheckoutOrderBranch } from './checkoutAccess';

/**
 * W1b-2: recovery and refunds for guests' online order payments behind the gateway contract
 * (bookings/payments/gateway.ts). Mutation-side steps; pos/onlinePayments.ts registers them and runs
 * the provider calls in actions. Every step is safe to repeat: events dedupe by provider event id,
 * posting goes through finishPaidOrder once, refunds are keyed, and an unknown outcome keeps the bill
 * locked until the provider or staff settle it. Switching `guestOrderPay` (or a method) off stops new
 * attempts only; everything here keeps draining.
 */

type Attempt = Doc<'onlinePaymentAttempts'>;
type PaymentEvent = Doc<'onlinePaymentEvents'>;
type Refund = Doc<'onlineRefunds'>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A gateway attempt holds the bill this long; a hosted page ends with it. */
export const GATEWAY_HOLD_MS = 60 * MINUTE;
/** Waits before retrying a create whose reply was lost (all inside the provider's idempotency window). */
const CREATE_RETRY_MS = [30_000, 2 * MINUTE, 10 * MINUTE];
const MAX_EVENT_TRIES = 8;
const WATCH_MS = 15 * MINUTE;
/** Watching past our hold this long without an answer sends the attempt to staff (recovery). */
const RECOVERY_AFTER_HOLD_MS = 24 * HOUR;
/** The sweep leases work it schedules so a second sweep does not run it twice at once. */
const LEASE_MS = 5 * MINUTE;
const SWEEP_BATCH = 25;
const OPEN_STATES: ReadonlySet<Attempt['state']> = new Set(['reserved', 'presented', 'processing', 'recovery']);
const OPEN_REFUNDS = ['requested', 'unknown', 'accepted_by_provider'] as const;
const CREATE_RETRY_STATES: ReadonlySet<Attempt['state']> = new Set(['reserved', 'presented', 'processing']);

const backoff = (tries: number, cap = 6 * HOUR) => Math.min(MINUTE * 2 ** Math.max(0, tries - 1), cap);

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

/** What the guest's page may show: the state, and the same page link or QR on every reload. */
export function attemptView(attempt: Attempt) {
  return {
    attemptKey: attempt.attemptKey, state: attempt.state, method: attempt.method, mode: attempt.mode,
    amountMinor: attempt.quote.amountMinor, currency: attempt.quote.currency, holdUntil: attempt.holdUntil,
    presentation: OPEN_STATES.has(attempt.state) ? attempt.presentation ?? null : null,
  };
}
export type AttemptView = ReturnType<typeof attemptView>;

async function attemptOrRefuse(ctx: QueryCtx, attemptKey: string) {
  const attempt = await readOnlineAttempt(ctx, attemptKey);
  if (!attempt) refuse('attempt_missing', 'This payment was not found.');
  return attempt;
}

// --- 1–2. Create: frozen before the call, retried with the same input inside the window ---

/** Freezes the create input on a newly admitted attempt and starts its hold clock. */
export async function freezeGatewayRequest(ctx: MutationCtx, attempt: Attempt, input: FrozenCreateInput, windowMs: number) {
  const now = Date.now();
  await ctx.db.patch(attempt._id, {
    providerRequest: { input, idempotencyKey: `${input.obligation.kind}-attempt:${input.attemptKey}`, frozenAt: now, windowEndsAt: now + windowMs, tries: 0 },
    nextCheckAt: attempt.holdUntil, updatedAt: now,
  });
  await ctx.scheduler.runAt(attempt.holdUntil, internal.pos.onlinePayments.checkAttempt, { attemptKey: attempt.attemptKey });
}

/**
 * The frozen input to send (again), or null: answered already, closed, with staff (recovery), or
 * outside the window. An object adopted from a signed event does not stop it: the create's own answer
 * (the page or QR to show again) is still recovered with the same key.
 */
export function createDue(attempt: Attempt, now: number) {
  const request = attempt.providerRequest;
  if (!request || !CREATE_RETRY_STATES.has(attempt.state) || attempt.providerResponse?.kind === 'created' || attempt.providerResponse?.kind === 'refused') return null;
  return now < request.windowEndsAt ? request.input : null;
}

/** Keeps the provider's create answer: the presentation, a refusal (no money can arrive) or an unknown outcome. */
export async function saveCreateOutcome(ctx: MutationCtx, attemptKey: string, outcome: CreateOutcome) {
  const attempt = await attemptOrRefuse(ctx, attemptKey);
  const request = attempt.providerRequest;
  if (!request) refuse('attempt_missing', 'This payment was not started with a gateway.');
  const now = Date.now();
  const tries = request.tries + 1;
  const open = OPEN_STATES.has(attempt.state);
  // A create already answered keeps that answer: a late duplicate reply never rewrites it.
  if (attempt.providerResponse?.kind === 'created' || attempt.providerResponse?.kind === 'refused') return attemptView(attempt);
  await ctx.db.patch(attempt._id, {
    providerRequest: { ...request, tries },
    providerResponse: { kind: outcome.kind, at: now, ...(outcome.kind === 'refused' ? { detail: outcome.detail.slice(0, 200) } : {}) },
    updatedAt: now,
  });
  if (outcome.kind === 'created') {
    if (open) {
      // The create's own object is the attempt's reference. One adopted earlier from a signed event (a
      // hosted page's payment, before this reply arrived) gives way to it; the capture keeps its own id.
      if (attempt.providerObjectId && attempt.providerObjectId !== outcome.ref.providerObjectId) {
        await ctx.db.patch(attempt._id, { providerObjectId: outcome.ref.providerObjectId });
      }
      await noteOnlineAttemptPresented(ctx, attemptKey, { providerObjectId: outcome.ref.providerObjectId });
      await ctx.db.patch(attempt._id, { presentation: outcome.presentation });
      // Recovered at or after our hold: the hold's own check already ran, so check (and cancel) it now.
      if (attempt.holdUntil <= now) {
        await ctx.db.patch(attempt._id, { nextCheckAt: now });
        await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.checkAttempt, { attemptKey });
      }
    }
  } else if (outcome.kind === 'refused') {
    // Proven: nothing was made. A signed event that already named an object for this attempt says otherwise.
    if (attempt.providerObjectId) await noteOnlineAttemptPending(ctx, attemptKey, 'recovery', now + WATCH_MS);
    else await closeOnlineAttemptUnpaid(ctx, attemptKey, 'provider_refused');
  } else if (open) {
    const wait = CREATE_RETRY_MS[tries - 1];
    if (attempt.state === 'reserved' && wait !== undefined && now + wait < request.windowEndsAt) {
      await ctx.scheduler.runAfter(wait, internal.pos.onlinePayments.retryCreate, { attemptKey });
    } else if (!attempt.providerObjectId) {
      // Retries are spent or the window ended: the bill stays locked and staff see it. (When a signed
      // event already named the provider's object, the attempt check keeps watching that object instead.)
      await noteOnlineAttemptPending(ctx, attemptKey, 'recovery', now + WATCH_MS);
      await ctx.scheduler.runAfter(WATCH_MS, internal.pos.onlinePayments.checkAttempt, { attemptKey });
    }
  }
  return attemptView((await ctx.db.get(attempt._id))!);
}

// --- 5. Webhooks: saved before we acknowledge, read again, then posted once ---

async function attemptForEvent(ctx: QueryCtx, providerId: string, ref: { attemptKey?: string; providerObjectId?: string }) {
  if (ref.attemptKey) return await readOnlineAttempt(ctx, ref.attemptKey);
  if (!ref.providerObjectId) return null;
  return await ctx.db.query('onlinePaymentAttempts').withIndex('by_providerId_and_providerObjectId', q => q.eq('providerId', providerId).eq('providerObjectId', ref.providerObjectId)).first()
    ?? await ctx.db.query('onlinePaymentAttempts').withIndex('by_providerId_and_providerCaptureId', q => q.eq('providerId', providerId).eq('providerCaptureId', ref.providerObjectId)).first();
}

/**
 * A verified provider event. Ours (signed attempt metadata, or an object or capture of one of our
 * attempts): saved once per provider event id and drained. Not ours: `handled: false`, so the stay and
 * service handlers take it. An event naming an attempt we do not have, or another provider's attempt,
 * is kept as failed for staff and never settles.
 */
export async function receiveProviderEvent(ctx: MutationCtx, input: { providerId: string; eventKey: string; attemptKey?: string; providerObjectId?: string }) {
  const attempt = await attemptForEvent(ctx, input.providerId, input);
  if (!attempt && !input.attemptKey) return { handled: false };
  const seen = await ctx.db.query('onlinePaymentEvents').withIndex('by_providerId_and_eventKey', q => q.eq('providerId', input.providerId).eq('eventKey', input.eventKey)).first();
  if (seen) return { handled: true };
  const now = Date.now();
  const mismatch = !attempt ? 'unknown_attempt' : attempt.providerId !== input.providerId ? 'provider_mismatch' : null;
  const eventId = await ctx.db.insert('onlinePaymentEvents', {
    providerId: input.providerId, eventKey: input.eventKey,
    ...(attempt ? { attemptId: attempt._id, attemptKey: attempt.attemptKey } : input.attemptKey ? { attemptKey: input.attemptKey } : {}),
    ...(input.providerObjectId ? { providerObjectId: input.providerObjectId } : {}),
    state: mismatch ? 'failed' : 'pending', stage: 'read', ...(mismatch ? { outcome: mismatch } : { nextCheckAt: now + LEASE_MS }),
    tries: 0, receivedAt: now, updatedAt: now,
  });
  if (!mismatch) await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.drainProviderEvent, { eventId });
  return { handled: true };
}

/** What the drain needs to read the payment again, or null when the event needs nothing more. */
export async function eventWork(ctx: QueryCtx, eventId: Id<'onlinePaymentEvents'>) {
  const event = await ctx.db.get(eventId);
  const attempt = event?.attemptId ? await ctx.db.get(event.attemptId) : null;
  if (!event || event.state !== 'pending' || !attempt) return null;
  // The attempt's own object; before a lost create reply is recovered, the signed event's object.
  const providerObjectId = attempt.providerObjectId ?? event.providerObjectId;
  return {
    eventId, providerId: event.providerId, stage: event.stage, accountId: attempt.providerRequest?.input.accountId ?? null,
    ...(providerObjectId ? { providerObjectId } : {}),
  };
}

async function retryEvent(ctx: MutationCtx, event: PaymentEvent, outcome: string) {
  const now = Date.now();
  const tries = event.tries + 1;
  if (tries >= MAX_EVENT_TRIES) {
    await ctx.db.patch(event._id, { state: 'failed', outcome, tries, nextCheckAt: undefined, updatedAt: now });
    if (event.attemptKey) await noteOnlineAttemptPending(ctx, event.attemptKey, 'recovery', now + WATCH_MS);
    return;
  }
  const nextCheckAt = now + backoff(tries);
  await ctx.db.patch(event._id, { tries, outcome, nextCheckAt, updatedAt: now });
  await ctx.scheduler.runAt(nextCheckAt, internal.pos.onlinePayments.drainProviderEvent, { eventId: event._id });
}

/** Keeps what the provider said now (the read step); the post step runs on what was kept. */
export async function saveEventRead(ctx: MutationCtx, eventId: Id<'onlinePaymentEvents'>, lookup: LookupOutcome) {
  const event = await ctx.db.get(eventId);
  const attempt = event?.attemptId ? await ctx.db.get(event.attemptId) : null;
  if (!event || event.state !== 'pending' || event.stage !== 'read' || !attempt) return false;
  if (lookup.kind !== 'found') {
    await retryEvent(ctx, event, `read_${lookup.kind}`);
    return false;
  }
  // The provider object must be this attempt's: its own object or capture, or the object a signed event
  // named with this attempt's key (a hosted page's payment may arrive before or while the create reply
  // is saved). An unrelated object never settles it.
  const read = lookup.ref.providerObjectId;
  const signedForAttempt = event.attemptKey === attempt.attemptKey && event.providerObjectId === read;
  if (read !== attempt.providerObjectId && read !== attempt.providerCaptureId && !signedForAttempt) {
    await ctx.db.patch(eventId, { state: 'failed', outcome: 'object_mismatch', nextCheckAt: undefined, updatedAt: Date.now() });
    return false;
  }
  await ctx.db.patch(eventId, { stage: 'post', status: lookup.status, providerObjectId: lookup.ref.providerObjectId, updatedAt: Date.now() });
  return true;
}

/** A post that threw (not a refusal): only the post retries, on what the read kept. */
export async function deferEventPost(ctx: MutationCtx, eventId: Id<'onlinePaymentEvents'>) {
  const event = await ctx.db.get(eventId);
  if (event?.state === 'pending') await retryEvent(ctx, event, 'post_failed');
}

/** Posts the kept status once and closes the event (or marks it for staff). */
export async function postEvent(ctx: MutationCtx, eventId: Id<'onlinePaymentEvents'>) {
  const event = await ctx.db.get(eventId);
  const attempt = event?.attemptId ? await ctx.db.get(event.attemptId) : null;
  if (!event || event.state !== 'pending' || event.stage !== 'post' || !event.status || !event.providerObjectId || !attempt) return;
  const result = await applyProviderStatus(ctx, attempt, event.providerObjectId, event.status, 'event');
  await ctx.db.patch(eventId, { state: result.ok ? 'confirmed' : 'failed', outcome: result.outcome, nextCheckAt: undefined, updatedAt: Date.now() });
  // Once per event: a new refund starts, and a refund event's open refunds read their own state again.
  await scheduleRefunds(ctx, attempt._id);
}

/**
 * Applies a provider status to an attempt, matching provider, attempt, amount and currency.
 * Captured money posts once through finishPaidOrder: settled, a replay, or one refund when the bill
 * can no longer take it (a different amount, a second capture, a changed bill). It never edits money
 * by hand. Processing and an unknown outcome keep the bill locked.
 */
export async function applyProviderStatus(
  ctx: MutationCtx, attempt: Attempt, providerObjectId: string, status: ProviderStatus, from: 'event' | 'check',
): Promise<{ ok: boolean; outcome: string }> {
  const now = Date.now();
  const open = OPEN_STATES.has(attempt.state);
  const providerId = attempt.providerId;
  if (!providerId) return { ok: false, outcome: 'not_a_gateway_attempt' };
  // A lost create reply: the object this proven status is about becomes the attempt's, so the attempt
  // check can watch it. The create's own answer still replaces it when it is recovered.
  const ownObject = attempt.providerObjectId ?? providerObjectId;
  if (open && !attempt.providerObjectId) await noteOnlineAttemptPresented(ctx, attempt.attemptKey, { providerObjectId });
  if (status.kind === 'captured') {
    try {
      const result = await finishPaidOrder(ctx, {
        orderId: attempt.orderId, claimKey: attempt.attemptKey, source: attempt.source, actor: { kind: 'gateway', providerId, attemptKey: attempt.attemptKey },
        amountMinor: status.amountMinor, currency: status.currency, collectedAt: now,
        capture: { providerObjectId: ownObject, providerCaptureId: status.capture.providerCaptureId },
      });
      if (result.kind === 'refund_required') {
        // Staff see it under "paid after hold" until its refund settles or is resolved (callers start the refund).
        const after = await ctx.db.get(attempt._id);
        if (after?.state === 'paid_after_hold' && after.nextCheckAt === undefined) await ctx.db.patch(attempt._id, { nextCheckAt: now });
        return { ok: true, outcome: `refund_required:${result.reason}` };
      }
      return { ok: true, outcome: result.replayed ? 'settled_replay' : 'settled' };
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
      // A capture that belongs to another bill, or a payment this rail cannot finish: staff, never a post.
      await noteOnlineAttemptPending(ctx, attempt.attemptKey, 'recovery', now + WATCH_MS);
      const data: unknown = error.data;
      const code = typeof data === 'object' && data && 'code' in data && typeof data.code === 'string' ? data.code : 'refused';
      return { ok: false, outcome: code };
    }
  }
  if (!open) return { ok: true, outcome: `ignored_${status.kind}` };
  if (status.kind === 'processing') {
    // Watched every 15 minutes; a day past our hold it goes to staff (recovery, then every 6 hours) and stays there.
    const late = now >= attempt.holdUntil + RECOVERY_AFTER_HOLD_MS;
    const state = late || attempt.state === 'recovery' ? 'recovery' : 'processing';
    // An event never starts a second watch while one is already due; a check always schedules its next one.
    const watching = from === 'event' && attempt.nextCheckAt !== undefined && attempt.nextCheckAt > now;
    const nextCheckAt = watching ? attempt.nextCheckAt : now + (late ? 6 * HOUR : WATCH_MS);
    await noteOnlineAttemptPending(ctx, attempt.attemptKey, state, nextCheckAt);
    if (!watching && nextCheckAt !== undefined) await ctx.scheduler.runAt(nextCheckAt, internal.pos.onlinePayments.checkAttempt, { attemptKey: attempt.attemptKey });
    return { ok: true, outcome: state };
  }
  if (status.kind === 'closed_unpaid') {
    await closeOnlineAttemptUnpaid(ctx, attempt.attemptKey, 'provider_closed');
    return { ok: true, outcome: 'closed_unpaid' };
  }
  // Still open: past our hold, or after a failed try (a dead QR), the attempt check cancels it now.
  if (from === 'event' && (attempt.holdUntil <= now || status.lastTryFailed)) {
    await ctx.db.patch(attempt._id, { nextCheckAt: now, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.checkAttempt, { attemptKey: attempt.attemptKey });
  }
  return { ok: true, outcome: status.lastTryFailed ? 'open_failed_try' : 'open' };
}

// --- 3–4. Holds and recovery: our hold ending is not the provider closing ---

/** What the attempt check needs, or null when the attempt is finished or is not a gateway's. */
export async function attemptWork(ctx: QueryCtx, attemptKey: string) {
  const attempt = await readOnlineAttempt(ctx, attemptKey);
  if (!attempt || !attempt.providerId || !OPEN_STATES.has(attempt.state)) return null;
  const now = Date.now();
  return {
    attemptKey, providerId: attempt.providerId, accountId: attempt.providerRequest?.input.accountId ?? null, holdUntil: attempt.holdUntil,
    ...(attempt.providerObjectId ? { providerObjectId: attempt.providerObjectId } : {}),
    /** A create whose reply was lost, still inside the provider's idempotency window: send it again. */
    retry: createDue(attempt, now),
    cancelKey: `${attempt.providerRequest?.input.obligation.kind ?? 'order'}-attempt:${attemptKey}:cancel`,
  };
}

async function watch(ctx: MutationCtx, attempt: Attempt) {
  const now = Date.now();
  const late = now >= attempt.holdUntil + RECOVERY_AFTER_HOLD_MS;
  const nextCheckAt = now + (late ? 6 * HOUR : WATCH_MS);
  if (late && attempt.state !== 'recovery') await noteOnlineAttemptPending(ctx, attempt.attemptKey, 'recovery', nextCheckAt);
  else await ctx.db.patch(attempt._id, { nextCheckAt, updatedAt: now });
  await ctx.scheduler.runAt(nextCheckAt, internal.pos.onlinePayments.checkAttempt, { attemptKey: attempt.attemptKey });
}

/**
 * The attempt check's result: a status from a fresh lookup (and, past our hold, a cancel). Captured,
 * closed and processing apply as from an event; a cancelled one closes unpaid; anything unproven
 * keeps watching, and after a day past the hold goes to staff as recovery.
 */
export async function applyAttemptCheck(ctx: MutationCtx, attemptKey: string, lookup: LookupOutcome, canceled: boolean) {
  const attempt = await readOnlineAttempt(ctx, attemptKey);
  if (!attempt || !OPEN_STATES.has(attempt.state)) return;
  if (lookup.kind === 'found' && lookup.status.kind !== 'open' && (!attempt.providerObjectId || attempt.providerObjectId === lookup.ref.providerObjectId)) {
    const result = await applyProviderStatus(ctx, attempt, lookup.ref.providerObjectId, lookup.status, 'check');
    if (result.outcome.startsWith('refund_required')) await scheduleRefunds(ctx, attempt._id);
    return;
  }
  if (canceled) {
    await closeOnlineAttemptUnpaid(ctx, attemptKey, attempt.holdUntil <= Date.now() ? 'hold_ended' : 'payment_failed');
    return;
  }
  await watch(ctx, attempt);
}

// --- 6. Refunds: keyed, read until settled or failed, never sent twice ---

async function scheduleRefunds(ctx: MutationCtx, attemptId: Id<'onlinePaymentAttempts'>) {
  const now = Date.now();
  const rows = await ctx.db.query('onlineRefunds').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).take(10);
  for (const row of rows) {
    if (!(OPEN_REFUNDS as readonly string[]).includes(row.state) || row.method === 'transfer') continue;
    // A keyed request already scheduled or on its way is never sent a second time at once; reads may repeat.
    if (!row.providerRefundId && row.nextCheckAt !== undefined && row.nextCheckAt > now) continue;
    await ctx.db.patch(row._id, { nextCheckAt: now + LEASE_MS });
    await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.drainRefund, { refundId: row._id });
  }
}

/** What the refund drain needs, or null for a finished refund (or a transfer, which staff return). */
export async function refundWork(ctx: QueryCtx, refundId: Id<'onlineRefunds'>) {
  const row = await ctx.db.get(refundId);
  if (!row || !(OPEN_REFUNDS as readonly string[]).includes(row.state) || row.method === 'transfer' || !row.providerId) return null;
  const attempt = await ctx.db.get(row.attemptId);
  const gateway = await gatewayFor(row.providerId);
  const windowMs = gateway?.capabilities()[0]?.idempotencyWindowMs ?? 0;
  return {
    refundId, refundKey: row.refundKey, providerId: row.providerId, accountId: attempt?.providerRequest?.input.accountId ?? null,
    amountMinor: row.amountMinor, currency: row.currency, attemptKey: attempt?.attemptKey,
    ...(row.providerCaptureId ? { providerCaptureId: row.providerCaptureId } : {}),
    ...(row.providerRefundId ? { providerRefundId: row.providerRefundId } : {}),
    /** The same keyed request may be sent (again) only inside the provider's idempotency window. */
    mayRequest: Date.now() < row.createdAt + windowMs,
  };
}

/** Keeps the provider's refund answer. Settled, failed and manual are final; the rest is read again later. */
export async function saveRefundOutcome(ctx: MutationCtx, refundId: Id<'onlineRefunds'>, outcome: RefundOutcome, mayRequest: boolean) {
  const row = await ctx.db.get(refundId);
  if (!row || !(OPEN_REFUNDS as readonly string[]).includes(row.state)) return;
  const now = Date.now();
  let providerRefundId = row.providerRefundId;
  if (outcome.providerRefundId && !providerRefundId) {
    const other = await ctx.db.query('onlineRefunds').withIndex('by_providerId_and_providerRefundId', q => q.eq('providerId', row.providerId).eq('providerRefundId', outcome.providerRefundId)).first();
    if (other && other._id !== row._id) {
      await ctx.db.patch(row._id, { state: 'manual_required', nextCheckAt: undefined, updatedAt: now });
      return;
    }
    providerRefundId = outcome.providerRefundId;
  }
  const tries = (row.tries ?? 0) + 1;
  let state: Refund['state'] = outcome.kind === 'requested' ? 'unknown' : outcome.kind;
  // A provider that already accepted this refund keeps it accepted: a stale or racing unknown answer never undoes that.
  if (state === 'unknown' && row.state === 'accepted_by_provider' && providerRefundId) state = 'accepted_by_provider';
  // No provider id and no window left to replay the keyed request: a person checks it, never a second refund.
  if (state === 'unknown' && !providerRefundId && !mayRequest) state = 'manual_required';
  const final = state === 'settled' || state === 'failed' || state === 'manual_required';
  const nextCheckAt = final ? undefined : now + (state === 'accepted_by_provider' ? 6 * HOUR : backoff(tries));
  await ctx.db.patch(row._id, { state, ...(providerRefundId ? { providerRefundId } : {}), tries, nextCheckAt, updatedAt: now });
  if (nextCheckAt !== undefined) await ctx.scheduler.runAt(nextCheckAt, internal.pos.onlinePayments.drainRefund, { refundId });
  if (state === 'settled') await clearPaidAfterHold(ctx, row.attemptId);
}

/** A "paid after hold" attempt leaves staff's list once every refund it opened settled or was resolved. */
async function clearPaidAfterHold(ctx: MutationCtx, attemptId: Id<'onlinePaymentAttempts'>) {
  const attempt = await ctx.db.get(attemptId);
  if (attempt?.state !== 'paid_after_hold' || attempt.nextCheckAt === undefined) return;
  const rows = await ctx.db.query('onlineRefunds').withIndex('by_attemptId', q => q.eq('attemptId', attemptId)).take(10);
  if (rows.every(row => row.state === 'settled' || row.resolution)) await ctx.db.patch(attemptId, { nextCheckAt: undefined, updatedAt: Date.now() });
}

// --- The sweep (WIRE-2 schedules it): restarts work whose own schedule was lost ---

export async function sweepOnlinePayments(ctx: MutationCtx) {
  const now = Date.now();
  let scheduled = 0;
  let more = false;
  const events = await ctx.db.query('onlinePaymentEvents').withIndex('by_state_and_nextCheckAt', q => q.eq('state', 'pending').gte('nextCheckAt', 0).lte('nextCheckAt', now)).take(SWEEP_BATCH + 1);
  more ||= events.length > SWEEP_BATCH;
  for (const event of events.slice(0, SWEEP_BATCH)) {
    await ctx.db.patch(event._id, { nextCheckAt: now + LEASE_MS });
    await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.drainProviderEvent, { eventId: event._id });
    scheduled += 1;
  }
  for (const state of ['reserved', 'presented', 'processing', 'recovery'] as const) {
    const due = await ctx.db.query('onlinePaymentAttempts').withIndex('by_state_and_nextCheckAt', q => q.eq('state', state).gte('nextCheckAt', 0).lte('nextCheckAt', now)).take(SWEEP_BATCH + 1);
    more ||= due.length > SWEEP_BATCH;
    for (const attempt of due.slice(0, SWEEP_BATCH)) {
      await ctx.db.patch(attempt._id, { nextCheckAt: now + LEASE_MS });
      if (attempt.providerId) await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.checkAttempt, { attemptKey: attempt.attemptKey });
      scheduled += 1;
    }
  }
  for (const state of OPEN_REFUNDS) {
    const due = await ctx.db.query('onlineRefunds').withIndex('by_state_and_nextCheckAt', q => q.eq('state', state).gte('nextCheckAt', 0).lte('nextCheckAt', now)).take(SWEEP_BATCH + 1);
    more ||= due.length > SWEEP_BATCH;
    for (const row of due.slice(0, SWEEP_BATCH)) {
      await ctx.db.patch(row._id, { nextCheckAt: now + LEASE_MS });
      await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.drainRefund, { refundId: row._id });
      scheduled += 1;
    }
  }
  if (more) await ctx.scheduler.runAfter(0, internal.pos.onlinePayments.sweep, {});
  return { scheduled };
}

// --- Transfer rail for bills ---

/** A bill's transfer check was closed (bookings): its attempt releases the bill. */
export async function releaseClosedTransfer(ctx: MutationCtx, checkId: Id<'guestTransferChecks'>) {
  const check = await ctx.db.get(checkId);
  if (!check || check.state !== 'closed' || check.bookingId) return false;
  const attempt = await readOnlineAttempt(ctx, check.attemptKey);
  if (attempt?.transferCheckId !== checkId) return false;
  return await closeOnlineAttemptUnpaid(ctx, attempt.attemptKey, `transfer_${check.closeReason ?? 'closed'}`);
}

/**
 * Staff "Money found" on a bill's transfer check: the bank-credit checks (bookings), then the one
 * finishing step with the transfer checker as actor, in one transaction. A bill that can no longer
 * take the money is refused whole, as for a stay: close the check and record the money as an exception.
 */
export async function settleOrderTransferCheck(ctx: MutationCtx, staff: StaffActor, input: TransferSettlementInput) {
  const target = await ctx.db.get(input.checkId);
  const order = target?.orderId ? await ctx.db.get(target.orderId) : null;
  if (!order || !canAccessCheckoutOrderBranch(staff, order)) refuse('check_missing', 'Transfer check not found.');
  const prepared = await prepareOrderTransferSettlement(ctx, staff, input);
  if (prepared.kind === 'replay') return { status: 'confirmed' as const, orderId: prepared.orderId, receiptNumber: prepared.receiptNumber, replayed: true };
  const attempt = await readOnlineAttempt(ctx, prepared.check.attemptKey);
  if (!attempt || attempt.transferCheckId !== prepared.check._id || attempt.orderId !== prepared.orderId) {
    refuse('check_released', 'This bill is no longer held for this transfer.');
  }
  const result = await finishPaidOrder(ctx, {
    orderId: attempt.orderId, claimKey: attempt.attemptKey, source: attempt.source,
    actor: { kind: 'transfer_checker', tokenIdentifier: staff.tokenIdentifier, email: staff.email, checkId: prepared.check._id },
    amountMinor: input.amountMinor, currency: prepared.check.currency, collectedAt: prepared.receivedAt,
  });
  if (result.kind !== 'settled') refuse('amount_changed', 'This bill can no longer take this payment. Close the check, then record the money as an exception.');
  await completeOrderTransferSettlement(ctx, prepared, staff.email);
  return { status: 'confirmed' as const, orderId: attempt.orderId, receiptNumber: result.receiptNumber, replayed: result.replayed };
}

// --- Staff ---

const ISSUE_LIMIT = 50;
/** Rows read per list before the branch filter, so other branches' rows rarely crowd out this one's. */
const ISSUE_SCAN = 200;

/** Staff see online payments of the branches they serve; a row with no branch is everyone's (one branch in Wave 1). */
function servesBranch(staff: StaffActor, branchId: Id<'branches'> | undefined) {
  return !branchId || staff.companyScope || staff.branchIds.includes(branchId);
}

/** Attempts and refunds that need a person, and refunds still on their way, for the staff member's branches. No guest contact details. */
export async function onlinePaymentIssues(ctx: QueryCtx, staff: StaffActor) {
  const branchOf = async (attemptId: Id<'onlinePaymentAttempts'> | undefined) => (attemptId ? await ctx.db.get(attemptId) : null)?.branchId;
  const visible = async <Row>(rows: Row[], branch: (row: Row) => Promise<Id<'branches'> | undefined>) => {
    const out: Row[] = [];
    for (const row of rows) {
      if (out.length === ISSUE_LIMIT) break;
      if (servesBranch(staff, await branch(row))) out.push(row);
    }
    return out;
  };
  const attemptRow = (attempt: Attempt) => ({
    attemptKey: attempt.attemptKey, orderId: attempt.orderId, state: attempt.state, method: attempt.method, mode: attempt.mode,
    providerId: attempt.providerId ?? null, amountMinor: attempt.quote.amountMinor, currency: attempt.quote.currency,
    holdUntil: attempt.holdUntil, closedReason: attempt.closedReason ?? null, updatedAt: attempt.updatedAt,
  });
  // Recovery: all of them. Paid after hold: only while a refund it opened is still open or unresolved (it has a nextCheckAt).
  const attempts = async (state: 'recovery' | 'paid_after_hold') => (await visible(
    await ctx.db.query('onlinePaymentAttempts').withIndex('by_state_and_nextCheckAt', q => state === 'recovery' ? q.eq('state', state) : q.eq('state', state).gte('nextCheckAt', 0))
      .order('desc').take(ISSUE_SCAN),
    async attempt => attempt.branchId,
  )).map(attemptRow);
  const refundRow = (row: Refund) => ({
    refundId: row._id, orderId: row.orderId, state: row.state, method: row.method, providerId: row.providerId ?? null,
    amountMinor: row.amountMinor, currency: row.currency, reason: row.reason, nextCheckAt: row.nextCheckAt ?? null, updatedAt: row.updatedAt,
  });
  // Waiting refunds are never resolved by staff; failed and manual ones are read unresolved only, so resolved ones never crowd them out.
  const refunds = async (state: Refund['state']) => (await visible(
    state === 'failed' || state === 'manual_required'
      ? await ctx.db.query('onlineRefunds').withIndex('by_state_and_resolutionAt', q => q.eq('state', state).eq('resolution.at', undefined)).order('desc').take(ISSUE_SCAN)
      : await ctx.db.query('onlineRefunds').withIndex('by_state_and_updatedAt', q => q.eq('state', state)).order('desc').take(ISSUE_SCAN),
    async row => await branchOf(row.attemptId),
  )).map(refundRow);
  // An event that names no attempt of ours belongs to no branch: company-wide staff only.
  const failedEvents = (await ctx.db.query('onlinePaymentEvents').withIndex('by_state_and_nextCheckAt', q => q.eq('state', 'failed')).order('desc').take(ISSUE_SCAN))
    .filter(event => event.attemptId || staff.companyScope);
  return {
    recovery: await attempts('recovery'),
    paidAfterHold: await attempts('paid_after_hold'),
    /** Sales totals change only when a refund settles; these are still on their way. */
    refundsWaiting: [...await refunds('requested'), ...await refunds('unknown'), ...await refunds('accepted_by_provider')],
    refundsNeedStaff: [...await refunds('failed'), ...await refunds('manual_required')],
    failedEvents: (await visible(failedEvents, async event => await branchOf(event.attemptId))).map(event => ({
      eventId: event._id, providerId: event.providerId, attemptKey: event.attemptKey ?? null, outcome: event.outcome ?? null, receivedAt: event.receivedAt,
    })),
  };
}

/** The attempt (and its bill) must be one of the staff member's branches; otherwise it is not found. */
async function staffAttempt(ctx: QueryCtx, staff: StaffActor, attempt: Attempt | null): Promise<Attempt> {
  const order = attempt ? await ctx.db.get(attempt.orderId) : null;
  if (!attempt || !servesBranch(staff, attempt.branchId) || (order && !canAccessCheckoutOrderBranch(staff, order))) {
    refuse('attempt_missing', 'This payment was not found.');
  }
  return attempt;
}

function staffNote(note: string) {
  const text = note.trim();
  if (text.length < 3 || text.length > 500) refuse('invalid_note', 'Say what you checked in 3–500 characters.');
  return text;
}

/**
 * Late-money policy: staff checked the provider and close an attempt whose outcome stayed unproven.
 * The bill is released. Money that still arrives either completes the sale or opens one refund.
 */
export async function closeRecoveryAttempt(ctx: MutationCtx, staff: StaffActor, attemptKey: string, note: string) {
  const text = staffNote(note);
  const attempt = await staffAttempt(ctx, staff, await readOnlineAttempt(ctx, attemptKey));
  if (!attempt.providerId || !OPEN_STATES.has(attempt.state)) return { closed: false };
  if (attempt.holdUntil > Date.now()) refuse('hold_open', 'The guest may still be paying. Wait until the hold ends.');
  await closeOnlineAttemptUnpaid(ctx, attemptKey, 'staff_closed');
  await appendRecordHistory(ctx, { entityType: 'onlinePaymentAttempt', entityId: attempt._id, actor: staff.email, kind: 'closed', after: { attemptKey }, reason: text });
  return { closed: true };
}

/** Staff note how a failed or manual refund was settled outside the gateway. Moves no money. */
export async function resolveOnlineRefund(ctx: MutationCtx, staff: StaffActor, refundId: Id<'onlineRefunds'>, note: string) {
  const text = staffNote(note);
  const row = await ctx.db.get(refundId);
  const attempt = row ? await ctx.db.get(row.attemptId) : null;
  const order = row ? await ctx.db.get(row.orderId) : null;
  if (!row || !servesBranch(staff, attempt?.branchId) || (order && !canAccessCheckoutOrderBranch(staff, order))) refuse('refund_missing', 'Refund not found.');
  if (row.state !== 'failed' && row.state !== 'manual_required') refuse('refund_open', 'The provider is still working on this refund.');
  if (row.resolution) return { resolved: false };
  await ctx.db.patch(row._id, { resolution: { note: text, by: staff.email, at: Date.now() }, updatedAt: Date.now() });
  await appendRecordHistory(ctx, { entityType: 'onlineRefund', entityId: row._id, actor: staff.email, kind: 'resolved', after: { state: row.state }, reason: text });
  await clearPaidAfterHold(ctx, row.attemptId);
  return { resolved: true };
}

/**
 * The owner confirms the embedded Thai QR proof: one of our own Thai QR screens, paid in a real bank
 * app and posted from the provider's own message (never a browser return), on this Stripe key.
 */
export async function confirmEmbeddedProof(ctx: MutationCtx, staff: StaffActor, paymentIntentId: string) {
  const attempt = await ctx.db.query('onlinePaymentAttempts').withIndex('by_providerId_and_providerCaptureId', q => q.eq('providerId', 'stripe').eq('providerCaptureId', paymentIntentId.trim())).first();
  // Only a capture made on the current Stripe key, as our own Thai QR screen, proves it (as hosted Thai QR proof is pinned to its key).
  const configKey = await stripeConfigKey();
  const input = attempt?.providerRequest?.input;
  if (!attempt || attempt.method !== 'promptpay' || attempt.mode !== 'embedded' || attempt.state !== 'captured' || !configKey ||
    input?.accountId !== configKey || input.method !== 'promptpay' || input.mode !== 'embedded') {
    refuse('proof_missing', 'Pay a bill with our own Thai QR screen on this Stripe key first, then enter its Stripe payment id.');
  }
  const recorded = await recordEmbeddedPromptPayProof(ctx, { paymentIntentId: attempt.providerCaptureId!, amountMinor: attempt.quote.amountMinor, confirmedBy: staff.email });
  if (!recorded) refuse('proof_unavailable', 'Turn on our own Thai QR screen (trial) with Stripe connected first.');
  return { confirmed: true };
}
