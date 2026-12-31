// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { patchChannelEvent } from './inboxProjection';
import { internalAction, internalMutation, internalQuery } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
import { factEvidenceValidator, staffDraftValidator } from './validators';
import { currentClaim } from './model';
import { LEASE_MS, MAX_ATTEMPTS, reconcile, scheduleNext } from './pipeline';
import { awaitingGuestYes, burstLocale, handOverToLateLines, lateRegenerateOn, turnOwnership } from './burst';
import { draftFits } from './earlyDraft';
import { replyTimingLogLine, runTurnHandler } from '../concierge/model';
import { fetchChannelProfile } from './channels/profile';
import { buildAdminChatMetadataPatch, patchSessionAfterMessages } from './adminChatMetadata';
import { withMessagingImages } from './channels/images';
import { adapters } from './channels';
import { eventReplyLocale } from '../shared/conciergeLocale';
import { startLineLoadingIndicator } from './channels/line';
import { startMetaTypingIndicator } from './channels/metaSignals';
import type { SendResult } from './channels/adapter';
import { answerAccepted } from './inboxState';
import { channelAiOn } from '../settings/model';
import { recordProviderMessages } from './deliveryStatus';
import type { ConciergeReply } from '../concierge/model';
import { payCardFor, type ReplyCard } from '../shared/replyCards';
import { holdingReply, nextHoldingReplyIndex } from '../shared/holdingReplyCopy';
import { rejectedRetryDelayMs, withJitter } from '../shared/metaErrors';
import { isRateLimitError } from '@convex-dev/rate-limiter';
import { readEnv } from '../lib/env';

export const HOLDING_REPLY_DELAY_MS = 10_000;
const HOLDING_REPLY_MIN_WINDOW_MS = 60_000;
export const HOLDING_REPLY_TIMEOUT_MS = 3_000;
const PROFILE_CACHE_TTL_MS = 24 * 60 * 60_000;

function holdingReplyChannel(event: Doc<'channelEvents'>) {
  if (!event.userMessageId || (event.eventType !== 'message' && event.eventType !== 'postback')) return;
  const { channel } = event;
  if (channel === 'facebook' || channel === 'instagram' || channel === 'whatsapp') return channel;
}

/** Holding-reply and answer message IDs share one list on the event. */
function withProviderIds(event: Doc<'channelEvents'>, ids: string[]) {
  return [...new Set([...(event.providerMessageIds ?? []), ...ids])];
}

function replyWindowOpen(timestamp: number | undefined, window: number, now: number) {
  return !!timestamp && timestamp <= now + 5 * 60_000 && now - timestamp < window;
}

/** Staff have the chat: they took it over, or its app was switched to “Staff only” (which may happen mid-turn). */
const staffHold = async (ctx: QueryCtx, event: Doc<'channelEvents'>, session: Doc<'conversations'>) =>
  !!session.aiPaused || !await channelAiOn(ctx, event.channel);

/** A chat whose AI line was dropped by the switch waits for staff; a takeover has said so itself. */
async function waitForStaff(ctx: MutationCtx, sessionId: Id<'conversations'> | undefined) {
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  if (session && !await channelAiOn(ctx, session.channel) && session.inboxReason === 'answering') await ctx.db.patch(session._id, { inboxState: 'needs_staff', inboxReason: 'staff_reply' });
}

/**
 * B7: staff took over after this reply was generated and before any provider request. The reply stays on the
 * staff-only event for reuse; it is never resent automatically. Callers must prove no request was authorized.
 */
async function withhold(ctx: MutationCtx, event: Doc<'channelEvents'>, patch: Partial<Doc<'channelEvents'>> = {}) {
  await patchChannelEvent(ctx, event._id, { ...patch, status: 'ignored', replyMode: 'ignored', dispatchState: 'withheld', withheldAt: Date.now(),
    deliveryStartedAt: undefined, processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
  await waitForStaff(ctx, event.sessionId);
  await scheduleNext(ctx, event.sessionId);
}

export const claim = internalMutation({
  args: { eventId: v.id('channelEvents'), token: v.string() },
  handler: async (ctx, { eventId, token }) => {
    if (maintenancePaused()) return null;
    const event = await ctx.db.get(eventId);
    if (!event || !['received', 'processing'].includes(event.status)) return null;
    // The old request-bound pipeline did not persist replay-safe tool results or reply tokens.
    // Preserve its evidence, but never regenerate an unfinished pre-cutover turn.
    if (event.arrivedAt === undefined) {
      await patchChannelEvent(ctx, event._id, { status: 'failed', error: 'Unfinished pre-Phase 2 event; review prior booking effects and delivery before replying.', processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
      await scheduleNext(ctx, event.sessionId);
      return null;
    }
    if (!event.sessionId) return null;
    const session = await ctx.db.get(event.sessionId);
    const folded = await turnOwnership(ctx, event, session);
    if (!folded) return null;
    if (event.status === 'processing' && (event.leaseExpiresAt ?? 0) > Date.now()) return null;
    if (event.deliveryStartedAt !== undefined) {
      await reconcile(ctx, event, 'Delivery may have succeeded before the worker stopped. Check provider history before sending again.');
      return null;
    }
    if ((event.attempts ?? 0) >= MAX_ATTEMPTS) {
      await reconcile(ctx, event, 'Turn retries exhausted. Check booking tools and reply manually.');
      return null;
    }
    if ((event.nextAttemptAt ?? 0) > Date.now()) {
      await scheduleNext(ctx, event.sessionId);
      return null;
    }
    // Switched to “Staff only” since the line came in: the same as staff having taken the chat.
    const held = session ? await staffHold(ctx, event, session) : !await channelAiOn(ctx, event.channel);
    if (held && event.responseText && (event.providerRequests ?? 0) > 0) {
      await reconcile(ctx, event, 'An earlier provider request for this reply may have been accepted. Check provider history before replying.');
      return null;
    }
    if (held && event.responseText) {
      await withhold(ctx, event);
      return null;
    }
    if (!session || held) {
      // The whole burst is dropped together, so a resume can never answer older lines without the newest.
      for (const line of [...folded, event]) await patchChannelEvent(ctx, line._id, { status: 'ignored', replyMode: 'ignored', processedAt: Date.now(), updatedAt: Date.now() });
      await waitForStaff(ctx, event.sessionId);
      await scheduleNext(ctx, event.sessionId);
      return null;
    }
    // P1-4: older lines of the burst are answered by this turn, whose history includes them.
    for (const line of folded) await patchChannelEvent(ctx, line._id, { status: 'coalesced', processedAt: Date.now(), updatedAt: Date.now() });
    const locale = folded.length && !event.locale ? burstLocale(folded, event) : undefined;
    const patch = { status: 'processing' as const, claimToken: token, leaseExpiresAt: Date.now() + LEASE_MS, attempts: (event.attempts ?? 0) + 1, updatedAt: Date.now(),
      ...(folded.length ? { coalescedCount: folded.length } : {}), ...(locale ? { locale } : {}),
      awaitingYesAtClaim: awaitingGuestYes(session) || undefined, draft: await draftFits(ctx, event, session, folded.length) ? event.draft : undefined };
    await patchChannelEvent(ctx, event._id, patch);
    // Independent recovery path if the scheduled action crashes and never executes catch/finally.
    await ctx.scheduler.runAfter(LEASE_MS + 1, internal.messaging.worker.run, { eventId });
    return { ...event, ...patch };
  },
});

export const updateProfile = internalMutation({
  args: {
    eventId: v.id('channelEvents'),
    claimToken: v.string(),
    name: v.optional(v.string()),
    username: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    if (!session) return;
    const patch: Partial<Doc<'conversations'>> = { profileCheckedAt: Date.now() };
    const nextName = args.name?.trim().slice(0, 200);
    const nextUsername = args.username?.trim().slice(0, 200);
    if (nextName && !session.visitorName) {
      patch.visitorName = nextName;
      Object.assign(patch, buildAdminChatMetadataPatch({ ...session, visitorName: nextName }));
    }
    if (nextUsername && !session.visitorUsername) {
      patch.visitorUsername = nextUsername;
    }
    await ctx.db.patch(session._id, patch);
  },
});

/** The turn still owns an unanswered event in an AI-owned conversation. */
async function holdingReplyTurn(ctx: QueryCtx, eventId: Id<'channelEvents'>, claimToken: string) {
  const event = await currentClaim(ctx, eventId, claimToken).catch(() => null);
  if (!event?.sessionId || event.responseText !== undefined || event.dispatchState !== undefined || event.deliveryStartedAt !== undefined) return null;
  const session = await ctx.db.get(event.sessionId);
  if (!session || await staffHold(ctx, event, session) || session.handoffAcceptedMessageId === event.userMessageId) return null;
  return { event, session };
}

export const authorizeHoldingReply = internalMutation({
  /** `rearm`: P2-6, the line that took the turn over carries a reservation the worker knows was never sent. */
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), rearm: v.optional(v.boolean()) },
  returns: v.union(v.null(), v.object({ text: v.string(), index: v.number() })),
  handler: async (ctx, { eventId, claimToken, rearm }) => {
    const turn = await holdingReplyTurn(ctx, eventId, claimToken);
    const reserved = turn?.event.holdingReplyReservedAt, handedOverAt = turn?.event.lateRegeneratedAt;
    if (!turn || (reserved !== undefined && !(rearm && handedOverAt !== undefined && reserved <= handedOverAt))) return null;
    const channel = holdingReplyChannel(turn.event);
    const now = Date.now();
    if (!channel || !replyWindowOpen(turn.event.eventTimestamp, adapters[channel].replyWindowMs - HOLDING_REPLY_MIN_WINDOW_MS, now)) return null;
    // Reserve the send before the provider call, including when delivery cannot be confirmed.
    await patchChannelEvent(ctx, eventId, { holdingReplyReservedAt: now });
    const index = nextHoldingReplyIndex(turn.session.lastHoldingReplyIndex);
    return { text: holdingReply(eventReplyLocale(turn.event), index), index };
  },
});

/** Rechecked right before the provider request, like the answer's own dispatch: staff may take over in between. */
export const holdingReplyAllowed = internalQuery({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { eventId, claimToken }) => {
    const turn = await holdingReplyTurn(ctx, eventId, claimToken);
    return turn?.event.holdingReplyReservedAt !== undefined
      // eslint-disable-next-line convex-queries/no-clock -- lease: enough time must be left to send before another worker takes over
      && (turn.event.leaseExpiresAt ?? 0) - Date.now() > HOLDING_REPLY_TIMEOUT_MS;
  },
});

/** Only a line the provider accepted counts as the guest's last one, so a failed send cannot cause a repeat. */
export const holdingReplyShown = internalMutation({
  args: { eventId: v.id('channelEvents'), index: v.number(), providerMessageIds: v.optional(v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, { eventId, index, providerMessageIds }) => {
    const event = await ctx.db.get(eventId);
    if (!event?.sessionId) return null;
    // Its message IDs let a later echo of the holding reply be recognized as ours.
    if (providerMessageIds?.length) await patchChannelEvent(ctx, eventId, { providerMessageIds: withProviderIds(event, providerMessageIds) });
    await ctx.db.patch(event.sessionId, { lastHoldingReplyIndex: index });
    // Not linked to the turn: a failed holding line must never mark the answer itself as rejected.
    await recordProviderMessages(ctx, event.sessionId, providerMessageIds);
    return null;
  },
});

export const prepareDispatch = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), text: v.string(), model: v.string(), cardJson: v.optional(v.string()), outcome: v.optional(v.union(v.literal('answered'), v.literal('awaiting_guest'), v.literal('needs_staff'))),
    evidence: v.optional(v.array(factEvidenceValidator)), staffDraft: v.optional(staffDraftValidator),
    /** P2-6: the worker's first draft may be discarded for late guest lines; returns their new owner then. */
    mayRegenerate: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    if (event.deliveryStartedAt !== undefined) return false;
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    const prepared = { responseText: args.text, responseModel: args.model, responseCardJson: args.cardJson, responseOutcome: args.outcome,
      responseEvidence: args.evidence, staffDraft: args.staffDraft };
    if (session && await staffHold(ctx, event, session)) {
      await withhold(ctx, event, prepared);
      return false;
    }
    if (!session) return false;
    const owner = args.mayRegenerate ? await handOverToLateLines(ctx, event, session) : null;
    if (owner) return owner;
    await patchChannelEvent(ctx, event._id, { ...prepared, dispatchState: 'prepared', updatedAt: Date.now() });
    return true;
  },
});

export const beginDispatch = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    const held = !!session && await staffHold(ctx, event, session);
    if (held && event.deliveryStartedAt === undefined && event.dispatchState === 'prepared') {
      if ((event.providerRequests ?? 0) > 0) await reconcile(ctx, event, 'An earlier provider request for this reply may have been accepted. Check provider history before replying.');
      else await withhold(ctx, event);
      return false;
    }
    if (!session || held || event.deliveryStartedAt !== undefined || event.dispatchState !== 'prepared') return false;
    // LINE must attempt reply even when locally old; only a provider expiry rejection permits push.
    if (event.channel !== 'web' && event.channel !== 'line' && !replyWindowOpen(event.eventTimestamp, adapters[event.channel].replyWindowMs, Date.now())) {
      await reconcile(ctx, event, 'The channel reply window expired. Staff must use an approved follow-up.');
      return false;
    }
    await patchChannelEvent(ctx, event._id, { dispatchState: 'sending', deliveryStartedAt: Date.now(), providerRequests: event.providerRequests ?? 0, updatedAt: Date.now() });
    return true;
  },
});

/** Recheck ownership and maintenance before EVERY external request, including LINE fallback and multipart cards. */
export const authorizeDispatch = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    const held = !!session && await staffHold(ctx, event, session);
    if (held && event.dispatchState === 'sending' && event.providerRequests === 0) {
      // Nothing was requested from the provider yet, so this is certainly not delivered.
      await withhold(ctx, event);
      return false;
    }
    // After any authorized request, a refusal leaves the send uncertain; the worker reconciles it.
    if (!session || held || event.dispatchState !== 'sending') return false;
    await patchChannelEvent(ctx, event._id, { leaseExpiresAt: Date.now() + LEASE_MS,
      ...(event.providerRequests !== undefined ? { providerRequests: event.providerRequests + 1 } : {}) });
    await ctx.scheduler.runAfter(LEASE_MS + 1, internal.messaging.worker.run, { eventId: event._id });
    return true;
  },
});

export const commitTurn = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), providerMessageIds: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    if (!event.sessionId || !event.responseText) throw new Error('Missing prepared reply');
    const session = await ctx.db.get(event.sessionId);
    // A social send already accepted remains recorded even when staff take over during network I/O.
    if (session && event.channel === 'web' && session.aiPaused && !event.assistantMessageId) {
      await withhold(ctx, event);
      return false;
    }
    if (!session || (event.channel === 'web' && session.aiPaused)) return false;
    // Chat apps were sent the card itself; the website reads it from the message.
    const payCard = event.channel === 'web' && event.responseCardJson ? payCardFor(JSON.parse(event.responseCardJson) as ReplyCard) : undefined;
    const messageId = event.assistantMessageId ?? await ctx.db.insert('messages', { sessionId: event.sessionId, role: 'assistant', content: event.responseText,
      replyToMessageId: event.userMessageId, ...(event.actionHint ? { action: event.actionHint } : {}), ...(payCard ? { payCard } : {}), timestamp: Date.now() });
    if (!event.assistantMessageId) await patchSessionAfterMessages(ctx, event.sessionId, { addedMessages: 1, latestMessageAt: Date.now(), lastSeenAt: Date.now() });
    await patchChannelEvent(ctx, event._id, {
      status: 'replied',
      dispatchState: 'sent',
      replyMode: event.responseModel === 'follow' ? 'follow' : event.responseModel === 'unknown_fallback' ? 'unknown_fallback' : 'ai',
      assistantMessageId: messageId,
      ...(args.providerMessageIds?.length ? { providerMessageIds: withProviderIds(event, args.providerMessageIds) } : {}),
      processedAt: Date.now(),
      updatedAt: Date.now(),
      claimToken: undefined,
      leaseExpiresAt: undefined,
    });
    await recordProviderMessages(ctx, event.sessionId, args.providerMessageIds, { channelEventId: event._id, messageId, replyToMessageId: event.userMessageId });
    await answerAccepted(ctx, { sessionId: event.sessionId, replyToMessageId: event.userMessageId, messageId, source: 'ai', outcome: event.responseOutcome ?? 'answered' });
    await scheduleNext(ctx, event.sessionId);
    return true;
  },
});

export const fail = internalMutation({
  args: {
    eventId: v.id('channelEvents'),
    claimToken: v.string(),
    uncertain: v.optional(v.boolean()),
    rejected: v.optional(v.boolean()),
    retryable: v.optional(v.boolean()),
    retryAfterMs: v.optional(v.number()),
    pairRateLimited: v.optional(v.boolean()),
    providerMessageIds: v.optional(v.array(v.string())),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return;
    const event = await ctx.db.get(args.eventId);
    if (!event || event.status !== 'processing' || event.claimToken !== args.claimToken) return;
    if (args.rejected && args.retryable !== false && (event.attempts ?? 0) < MAX_ATTEMPTS) {
      const delay = rejectedRetryDelayMs({ attempt: event.attempts ?? 1, retryAfterMs: args.retryAfterMs, pairRateLimited: args.pairRateLimited });
      // An explicit rejection proves nothing was accepted, so the next attempt starts its request count again.
      await patchChannelEvent(ctx, event._id, {
        status: 'received',
        dispatchState: 'prepared',
        deliveryStartedAt: undefined,
        providerRequests: undefined,
        claimToken: undefined,
        leaseExpiresAt: undefined,
        nextAttemptAt: Date.now() + delay,
        updatedAt: Date.now(),
        error: args.reason?.trim() || 'Provider explicitly rejected delivery; retry scheduled',
      });
      await ctx.scheduler.runAfter(delay, internal.messaging.worker.run, { eventId: event._id });
      return;
    }
    if (event.deliveryStartedAt !== undefined || args.uncertain || args.rejected) {
      const detail = args.reason?.trim()
        || (args.rejected ? 'Provider rejected this reply. Check configuration and reply manually.' : 'Delivery may have succeeded. Check provider history before sending again.');
      await reconcile(ctx, event, detail);
      const failurePatch: Partial<Doc<'channelEvents'>> = {};
      if (args.rejected) failurePatch.dispatchState = 'rejected';
      if (args.providerMessageIds?.length) failurePatch.providerMessageIds = withProviderIds(event, args.providerMessageIds);
      if (Object.keys(failurePatch).length > 0) await patchChannelEvent(ctx, event._id, failurePatch);
      if (event.sessionId) await recordProviderMessages(ctx, event.sessionId, args.providerMessageIds, { channelEventId: event._id });
    } else {
      const delay = withJitter(1000 * 2 ** (event.attempts ?? 1));
      await patchChannelEvent(ctx, event._id, { status: 'received', nextAttemptAt: Date.now() + delay, claimToken: undefined, leaseExpiresAt: undefined, error: 'Turn interrupted before delivery; retry scheduled', updatedAt: Date.now() });
      await ctx.scheduler.runAfter(delay, internal.messaging.worker.run, { eventId: event._id });
    }
  },
});

export const recover = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (maintenancePaused()) return;
    const [stale, pending] = await Promise.all([
      ctx.db.query('channelEvents').withIndex('by_status_and_leaseExpiresAt', q => q.eq('status', 'processing').lte('leaseExpiresAt', Date.now())).take(50),
      ctx.db.query('channelEvents').withIndex('by_status_and_nextAttemptAt', q => q.eq('status', 'received').lte('nextAttemptAt', Date.now())).take(50),
    ]);
    for (const event of [...stale, ...pending]) await ctx.scheduler.runAfter(0, internal.messaging.worker.run, { eventId: event._id });
  },
});

/** `holding.requested` turns true once a request reaches the provider: from then on the guest may have seen it. */
async function sendHoldingReply(
  ctx: ActionCtx, event: Doc<'channelEvents'>, channel: 'facebook' | 'instagram' | 'whatsapp',
  claim: { eventId: Id<'channelEvents'>; claimToken: string }, siteUrl: string, generationFinished: AbortSignal,
  holding: { requested: boolean }, rearm: boolean,
) {
  const reserved: { text: string; index: number } | null = await ctx.runMutation(internal.messaging.worker.authorizeHoldingReply, { ...claim, ...(rearm ? { rearm } : {}) });
  if (!reserved || generationFinished.aborted) return;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const transport: typeof fetch = async (url, init) => {
    const allowed: boolean = await ctx.runQuery(internal.messaging.worker.holdingReplyAllowed, claim);
    if (!allowed || maintenancePaused() || generationFinished.aborted || (event.leaseExpiresAt ?? 0) - Date.now() <= HOLDING_REPLY_TIMEOUT_MS) {
      throw new Error('Holding reply stopped');
    }
    holding.requested = true;
    timeout = setTimeout(() => controller.abort(), HOLDING_REPLY_TIMEOUT_MS);
    return await fetch(url, { ...init, signal: controller.signal });
  };
  try {
    const result = await adapters[channel].send({ event, text: reserved.text, plainText: true, siteUrl, transport });
    if (result.state === 'sent') {
      await ctx.runMutation(internal.messaging.worker.holdingReplyShown, { eventId: event._id, index: reserved.index,
        ...(result.providerMessageIds?.length ? { providerMessageIds: result.providerMessageIds } : {}) });
    }
  } finally {
    clearTimeout(timeout);
  }
}

/** `handedOver` hears at once when late guest lines take the turn over (P2-6), so every later step follows the new owner. */
async function generateAndPrepareReply(ctx: ActionCtx, event: Doc<'channelEvents'>, claimToken: string, siteUrl: string,
  handedOver: (turn: Doc<'channelEvents'>) => void): Promise<ConciergeReply | null> {
  let turn = event;
  const channel = holdingReplyChannel(event);
  const generationFinished = new AbortController();
  let holdingSend: Promise<void> | undefined;
  const holding = { requested: false };
  const armHolding = (rearm: boolean) => channel && setTimeout(() => {
    const earlier = holdingSend;
    holdingSend = (async () => {
      await earlier;
      if (!holding.requested) await sendHoldingReply(ctx, turn, channel, { eventId: turn._id, claimToken }, siteUrl, generationFinished.signal, holding, rearm);
    })().catch(() => { /* A holding reply is best effort. */ });
  }, HOLDING_REPLY_DELAY_MS);
  const holdingArmed = !event.toolResults?.length && event.holdingReplyReservedAt === undefined;
  let timer = holdingArmed ? armHolding(false) : undefined;
  // P2-6: at most one regeneration, after late guest lines took the turn over.
  let mayRegenerate = event.channel !== 'web' && event.lateRegeneratedAt === undefined && lateRegenerateOn();
  try {
    for (;;) {
      const claim = { eventId: turn._id, claimToken };
      const result = await runTurnHandler(ctx, claim);
      // While a regeneration may follow, the guest keeps waiting, so the holding reply stays possible until then.
      if (!mayRegenerate) generationFinished.abort();
      const prepared: boolean | Doc<'channelEvents'> = await ctx.runMutation(internal.messaging.worker.prepareDispatch, {
        ...claim, text: result.response, model: result.model, outcome: result.outcome, ...(mayRegenerate ? { mayRegenerate } : {}),
        ...(result.card ? { cardJson: JSON.stringify(result.card) } : {}),
        ...(result.evidence ? { evidence: result.evidence } : {}),
        ...(result.staffDraft ? { staffDraft: result.staffDraft } : {}),
      });
      if (typeof prepared === 'boolean') return prepared ? result : null;
      if (!mayRegenerate) return null;
      mayRegenerate = false;
      turn = prepared;
      handedOver(turn);
      // A holding reply the guest has not been sent waits a full delay again, now for the regeneration.
      if (holdingArmed && !holding.requested) {
        clearTimeout(timer);
        timer = armHolding(true);
      }
    }
  } finally {
    generationFinished.abort();
    clearTimeout(timer);
    // Keep the provider requests ordered. The answer is already saved if this worker stops.
    await holdingSend;
  }
}

export const run = internalAction({
  args: { eventId: v.id('channelEvents') },
  handler: async (ctx, { eventId }) => {
    if (maintenancePaused()) return;
    const claimToken = crypto.randomUUID();
    const claimed: Doc<'channelEvents'> | null = await ctx.runMutation(internal.messaging.worker.claim, { eventId, token: claimToken });
    if (!claimed) return;
    let event = claimed;
    const claimedAt = Date.now();
    let preparedAt = claimedAt;
    const logTiming = () => {
      if (event.arrivedAt === undefined) return;
      console.info(replyTimingLogLine({ turnId: event.eventKey, channel: event.channel, model: event.responseModel, outcome: event.responseOutcome, draft: claimed.draft?.state,
        arrivedAt: event.arrivedAt, claimedAt, preparedAt, sentAt: Date.now(), attempts: event.attempts ?? 1, coalesced: event.coalescedCount ?? 0 }));
    };
    const siteUrl = readEnv('SITE_URL') ?? 'https://tour.helpgueststay.com';
    let loading: Promise<boolean> | undefined;
    const loadingController = new AbortController();
    let profileTask: Promise<void> | undefined;
    const profileController = new AbortController();
    try {
      if (event.channel !== 'web' && event.channel !== 'whatsapp' && event.recipient && event.sessionId && !maintenancePaused()) {
        const { channel: profileChannel, recipient: profileRecipient, sessionId } = event;
        // Beside the reply, which never waits for it.
        profileTask = (async () => {
          const session = await ctx.runQuery(internal.messaging.chat.getSessionInternal, { sessionId });
          if (!session || session.visitorName || (session.profileCheckedAt && Date.now() - session.profileCheckedAt <= PROFILE_CACHE_TTL_MS)) return;
          const profile = await fetchChannelProfile(profileChannel, profileRecipient, event.accountId, undefined, profileController.signal);
          if (!profile.attempted || profileController.signal.aborted || maintenancePaused()) return;
          await ctx.runMutation(internal.messaging.worker.updateProfile, {
            eventId,
            claimToken,
            ...(profile.name ? { name: profile.name } : {}),
            ...(profile.username ? { username: profile.username } : {}),
          });
        })().catch(() => undefined);
      }
      if (!event.responseText) {
        let newlyAdmitted = false;
        if (event.channel !== 'web') {
          try {
            const admitted: { newlyAdmitted: boolean } = await ctx.runMutation(internal.messaging.ingress.admit, { eventId, claimToken });
            newlyAdmitted = admitted.newlyAdmitted;
          } catch (error) {
            if (!isRateLimitError(error)) throw error;
            // admit's failed transaction rolls back BOTH counters. A budget refusal is
            // terminal for this message, not uncertain delivery or a reason to pause AI.
            await ctx.runMutation(internal.messaging.ingress.rejectAdmission, { eventId, claimToken });
            return;
          }
        }
        const showTyping = (turn: Doc<'channelEvents'>) => {
          if (!turn.recipient || maintenancePaused()) return undefined;
          if (turn.channel === 'line' && (!turn.sourceType || turn.sourceType === 'user')) {
            return startLineLoadingIndicator(turn.recipient, { loadingSeconds: 60, accountId: turn.accountId, controller: loadingController });
          } else if (turn.channel === 'facebook' || turn.channel === 'instagram' || turn.channel === 'whatsapp') {
            return startMetaTypingIndicator(turn.channel, turn.recipient, {
              accountId: turn.accountId,
              eventKey: turn.eventKey,
              controller: loadingController,
            });
          }
        };
        if (newlyAdmitted) loading = showTyping(event);
        // Dispatch, commit, failure and the profile write all follow the event that owns the turn. The typing signal
        // starts again for the regeneration: Meta's lapses after about 20 seconds.
        const result = await generateAndPrepareReply(ctx, event, claimToken, siteUrl, turn => {
          event = turn;
          eventId = turn._id;
          const first = loading, again = first && showTyping(turn);
          if (first && again) loading = Promise.all([first, again]).then(([started]) => started);
        });
        if (!result) return;
        preparedAt = Date.now();
        event.responseText = result.response;
        event.responseModel = result.model;
        event.responseOutcome = result.outcome;
        event.responseCardJson = result.card ? JSON.stringify(result.card) : undefined;
      }
      if (maintenancePaused()) return;
      if (event.channel === 'web') {
        if (await ctx.runMutation(internal.messaging.worker.commitTurn, { eventId, claimToken })) logTiming();
        return;
      }
      // A lagging loading request must not delay the reply or start after dispatch.
      loadingController.abort();
      if (!await ctx.runMutation(internal.messaging.worker.beginDispatch, { eventId, claimToken })) return;
      const card = await withMessagingImages(event.responseCardJson ? JSON.parse(event.responseCardJson) as ReplyCard : undefined, siteUrl);
      const transport: typeof fetch = async (url, init) => {
        if (maintenancePaused() || !await ctx.runMutation(internal.messaging.worker.authorizeDispatch, { eventId, claimToken })) throw new Error('Dispatch stopped');
        return await fetch(url, init);
      };
      const result: SendResult = await adapters[event.channel].send({ event, text: event.responseText!, card, locale: event.locale, siteUrl, transport });
      if (result.state === 'sent') {
        await ctx.runMutation(internal.messaging.worker.commitTurn, {
          eventId,
          claimToken,
          ...(result.providerMessageIds?.length ? { providerMessageIds: result.providerMessageIds } : {}),
        });
        logTiming();
      } else {
        await ctx.runMutation(internal.messaging.worker.fail, {
          eventId,
          claimToken,
          uncertain: result.state === 'uncertain',
          rejected: result.state === 'rejected',
          ...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
          ...(result.retryAfterMs !== undefined ? { retryAfterMs: result.retryAfterMs } : {}),
          ...(result.pairRateLimited ? { pairRateLimited: true } : {}),
          ...(result.providerMessageIds?.length ? { providerMessageIds: result.providerMessageIds } : {}),
          ...(result.reason ? { reason: result.reason } : {}),
        });
      }
    } catch {
      await ctx.runMutation(internal.messaging.worker.fail, { eventId, claimToken });
    } finally {
      loadingController.abort();
      profileController.abort();
      await Promise.all([loading, profileTask]);
    }
  },
});
