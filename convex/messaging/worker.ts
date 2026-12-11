// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { patchChannelEvent } from './inboxProjection';
import { internalAction, internalMutation } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import { v } from 'convex/values';
import type { Doc } from '../_generated/dataModel';
import type { ActionCtx, MutationCtx } from '../_generated/server';
import { factEvidenceValidator, staffDraftValidator } from './validators';
import { currentClaim } from './model';
import { LEASE_MS, MAX_ATTEMPTS, nextEvent, reconcile, scheduleNext } from './pipeline';
import { runTurnHandler } from '../concierge/model';
import { profileName } from './channels/profile';
import { buildAdminChatMetadataPatch } from './adminChatMetadata';
import { withMessagingImages } from './channels/images';
import { adapters } from './channels';
import { startLineLoadingIndicator } from './channels/line';
import type { SendResult } from './channels/adapter';
import { answerAccepted } from './inboxState';
import { patchSessionAfterMessages } from './adminChatMetadata';
import type { ConciergeReply } from '../concierge/model';
import type { ReplyCard } from '../shared/replyCards';
import { detectReplyLocale } from '../shared/conciergeCopy';
import { holdingReply, nextHoldingReplyIndex } from '../shared/holdingReplyCopy';
import { isRateLimitError } from '@convex-dev/rate-limiter';
import { readEnv } from '../lib/env';

export const HOLDING_REPLY_DELAY_MS = 10_000;

function holdingReplyChannel(event: Doc<'channelEvents'>) {
  if (!event.userMessageId || (event.eventType !== 'message' && event.eventType !== 'postback')) return;
  const { channel } = event;
  if (channel === 'facebook' || channel === 'instagram' || channel === 'whatsapp') return channel;
}

function replyWindowOpen(timestamp: number | undefined, window: number, now: number) {
  return !!timestamp && timestamp <= now + 5 * 60_000 && now - timestamp < window;
}

/**
 * B7: staff took over after this reply was generated and before any provider request. The reply stays on the
 * staff-only event for reuse; it is never resent automatically. Callers must prove no request was authorized.
 */
async function withhold(ctx: MutationCtx, event: Doc<'channelEvents'>, patch: Partial<Doc<'channelEvents'>> = {}) {
  await patchChannelEvent(ctx, event._id, { ...patch, status: 'ignored', replyMode: 'ignored', dispatchState: 'withheld', withheldAt: Date.now(),
    deliveryStartedAt: undefined, processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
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
    if ((await nextEvent(ctx, event.sessionId))?._id !== event._id) return null;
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
    const session = await ctx.db.get(event.sessionId);
    if (session?.aiPaused && event.responseText && (event.providerRequests ?? 0) > 0) {
      await reconcile(ctx, event, 'An earlier provider request for this reply may have been accepted. Check provider history before replying.');
      return null;
    }
    if (session?.aiPaused && event.responseText) {
      await withhold(ctx, event);
      return null;
    }
    if (!session || session.aiPaused) {
      await patchChannelEvent(ctx, event._id, { status: 'ignored', replyMode: 'ignored', processedAt: Date.now(), updatedAt: Date.now() });
      await scheduleNext(ctx, event.sessionId);
      return null;
    }
    const patch = { status: 'processing' as const, claimToken: token, leaseExpiresAt: Date.now() + LEASE_MS, attempts: (event.attempts ?? 0) + 1, updatedAt: Date.now() };
    await patchChannelEvent(ctx, event._id, patch);
    // Independent recovery path if the scheduled action crashes and never executes catch/finally.
    await ctx.scheduler.runAfter(LEASE_MS + 1, internal.messaging.worker.run, { eventId });
    return { ...event, ...patch };
  },
});

export const updateProfile = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    if (session && !session.visitorName) await ctx.db.patch(session._id, { visitorName: args.name.slice(0, 200), ...buildAdminChatMetadataPatch({ ...session, visitorName: args.name.slice(0, 200) }) });
  },
});

export const authorizeHoldingReply = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { eventId, claimToken }) => {
    const event = await currentClaim(ctx, eventId, claimToken).catch(() => null);
    if (!event || !event.sessionId || event.responseText !== undefined || event.dispatchState !== undefined ||
      event.deliveryStartedAt !== undefined || event.holdingReplySentAt !== undefined) return null;
    const channel = holdingReplyChannel(event);
    const now = Date.now();
    if (!channel || !replyWindowOpen(event.eventTimestamp, adapters[channel].replyWindowMs, now)) return null;
    const session = await ctx.db.get(event.sessionId);
    if (!session || session.aiPaused || session.handoffAcceptedMessageId === event.userMessageId) return null;

    const index = nextHoldingReplyIndex(session.lastHoldingReplyIndex);
    // Reserve the send before the provider call, including when delivery cannot be confirmed.
    await patchChannelEvent(ctx, eventId, { holdingReplySentAt: now });
    await ctx.db.patch(session._id, { lastHoldingReplyIndex: index });
    return holdingReply(event.locale ?? detectReplyLocale(event.messageText), index);
  },
});

export const prepareDispatch = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), text: v.string(), model: v.string(), cardJson: v.optional(v.string()), outcome: v.optional(v.union(v.literal('answered'), v.literal('awaiting_guest'), v.literal('needs_staff'))),
    evidence: v.optional(v.array(factEvidenceValidator)), staffDraft: v.optional(staffDraftValidator) },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    if (event.deliveryStartedAt !== undefined) return false;
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    const prepared = { responseText: args.text, responseModel: args.model, responseCardJson: args.cardJson, responseOutcome: args.outcome,
      responseEvidence: args.evidence, staffDraft: args.staffDraft };
    if (session?.aiPaused) {
      await withhold(ctx, event, prepared);
      return false;
    }
    if (!session) return false;
    await patchChannelEvent(ctx, event._id, { ...prepared, dispatchState: 'prepared', updatedAt: Date.now() });
    return true;
  },
});

export const beginDispatch = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    if (session?.aiPaused && event.deliveryStartedAt === undefined && event.dispatchState === 'prepared') {
      if ((event.providerRequests ?? 0) > 0) await reconcile(ctx, event, 'An earlier provider request for this reply may have been accepted. Check provider history before replying.');
      else await withhold(ctx, event);
      return false;
    }
    if (!session || session.aiPaused || event.deliveryStartedAt !== undefined || event.dispatchState !== 'prepared') return false;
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
    if (session?.aiPaused && event.dispatchState === 'sending' && event.providerRequests === 0) {
      // Nothing was requested from the provider yet, so this is certainly not delivered.
      await withhold(ctx, event);
      return false;
    }
    // After any authorized request, a refusal leaves the send uncertain; the worker reconciles it.
    if (!session || session.aiPaused || event.dispatchState !== 'sending') return false;
    await patchChannelEvent(ctx, event._id, { leaseExpiresAt: Date.now() + LEASE_MS,
      ...(event.providerRequests !== undefined ? { providerRequests: event.providerRequests + 1 } : {}) });
    await ctx.scheduler.runAfter(LEASE_MS + 1, internal.messaging.worker.run, { eventId: event._id });
    return true;
  },
});

export const commitTurn = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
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
    const messageId = event.assistantMessageId ?? await ctx.db.insert('messages', { sessionId: event.sessionId, role: 'assistant', content: event.responseText,
      replyToMessageId: event.userMessageId, ...(event.actionHint ? { action: event.actionHint } : {}), timestamp: Date.now() });
    if (!event.assistantMessageId) await patchSessionAfterMessages(ctx, event.sessionId, { addedMessages: 1, latestMessageAt: Date.now(), lastSeenAt: Date.now() });
    await patchChannelEvent(ctx, event._id, { status: 'replied', dispatchState: 'sent', replyMode: event.responseModel === 'follow' ? 'follow' : event.responseModel === 'unknown_fallback' ? 'unknown_fallback' : 'ai', assistantMessageId: messageId, processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
    await answerAccepted(ctx, { sessionId: event.sessionId, replyToMessageId: event.userMessageId, messageId, source: 'ai', outcome: event.responseOutcome ?? 'answered' });
    await scheduleNext(ctx, event.sessionId);
    return true;
  },
});

export const fail = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string(), uncertain: v.optional(v.boolean()), rejected: v.optional(v.boolean()), retryable: v.optional(v.boolean()), reason: v.optional(v.string()) },
  handler: async (ctx, args) => {
    if (maintenancePaused()) return;
    const event = await ctx.db.get(args.eventId);
    if (!event || event.status !== 'processing' || event.claimToken !== args.claimToken) return;
    if (args.rejected && args.retryable !== false && (event.attempts ?? 0) < MAX_ATTEMPTS) {
      const delay = 1000 * 2 ** (event.attempts ?? 1);
      // An explicit rejection proves nothing was accepted, so the next attempt starts its request count again.
      await patchChannelEvent(ctx, event._id, { status: 'received', dispatchState: 'prepared', deliveryStartedAt: undefined, providerRequests: undefined,
        claimToken: undefined, leaseExpiresAt: undefined, nextAttemptAt: Date.now() + delay, updatedAt: Date.now(), error: 'Provider explicitly rejected delivery; retry scheduled' });
      await ctx.scheduler.runAfter(delay, internal.messaging.worker.run, { eventId: event._id });
      return;
    }
    if (event.deliveryStartedAt !== undefined || args.uncertain || args.rejected) {
      const detail = args.reason?.trim()
        || (args.rejected ? 'Provider rejected this reply. Check configuration and reply manually.' : 'Delivery may have succeeded. Check provider history before sending again.');
      await reconcile(ctx, event, detail);
      if (args.rejected) await patchChannelEvent(ctx, event._id, { dispatchState: 'rejected' });
    } else {
      const delay = 1000 * 2 ** (event.attempts ?? 1);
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

async function generateReply(ctx: ActionCtx, event: Doc<'channelEvents'>, claimToken: string, siteUrl: string): Promise<ConciergeReply> {
  const claim = { eventId: event._id, claimToken };
  const channel = holdingReplyChannel(event);
  if (!channel || event.toolResults?.length) return await runTurnHandler(ctx, claim);

  const sendHoldingReply = async () => {
    const text: string | null = await ctx.runMutation(internal.messaging.worker.authorizeHoldingReply, claim);
    if (text === null) return;
    const transport: typeof fetch = async (url, init) => {
      if (maintenancePaused()) throw new Error('Dispatch stopped');
      return await fetch(url, init);
    };
    await adapters[channel].send({ event, text, plainText: true, locale: event.locale, siteUrl, transport });
  };
  let holdingSend: Promise<void> | undefined;
  const timer = setTimeout(() => {
    holdingSend = sendHoldingReply().catch(() => { /* Best effort; let the answer continue. */ });
  }, HOLDING_REPLY_DELAY_MS);
  try {
    return await runTurnHandler(ctx, claim);
  } finally {
    clearTimeout(timer);
    // Drain a send already in flight before preparing or dispatching the answer.
    await holdingSend;
  }
}

export const run = internalAction({
  args: { eventId: v.id('channelEvents') },
  handler: async (ctx, { eventId }) => {
    if (maintenancePaused()) return;
    const claimToken = crypto.randomUUID();
    const event: Doc<'channelEvents'> | null = await ctx.runMutation(internal.messaging.worker.claim, { eventId, token: claimToken });
    if (!event) return;
    const siteUrl = readEnv('SITE_URL') ?? 'https://tour.helpgueststay.com';
    let loading: Promise<boolean> | undefined;
    const loadingController = new AbortController();
    try {
      if (event.channel !== 'web' && event.recipient) {
        const session = await ctx.runQuery(internal.messaging.chat.getSessionInternal, { sessionId: event.sessionId! });
        if (!session?.visitorName && !maintenancePaused()) {
          const name = await profileName(event.channel, event.recipient, event.accountId);
          if (name) await ctx.runMutation(internal.messaging.worker.updateProfile, { eventId, claimToken, name });
        }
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
        if (newlyAdmitted && event.channel === 'line' && event.recipient && (!event.sourceType || event.sourceType === 'user') && !maintenancePaused()) {
          loading = startLineLoadingIndicator(event.recipient, { loadingSeconds: 60, accountId: event.accountId, controller: loadingController });
        }
        const result = await generateReply(ctx, event, claimToken, siteUrl);
        if (!await ctx.runMutation(internal.messaging.worker.prepareDispatch, { eventId, claimToken, text: result.response, model: result.model, outcome: result.outcome,
          ...(result.card ? { cardJson: JSON.stringify(result.card) } : {}), ...(result.evidence ? { evidence: result.evidence } : {}), ...(result.staffDraft ? { staffDraft: result.staffDraft } : {}) })) return;
        event.responseText = result.response;
        event.responseCardJson = result.card ? JSON.stringify(result.card) : undefined;
      }
      if (maintenancePaused()) return;
      if (event.channel === 'web') {
        await ctx.runMutation(internal.messaging.worker.commitTurn, { eventId, claimToken });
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
      if (result.state === 'sent') await ctx.runMutation(internal.messaging.worker.commitTurn, { eventId, claimToken });
      else await ctx.runMutation(internal.messaging.worker.fail, {
        eventId,
        claimToken,
        uncertain: result.state === 'uncertain',
        rejected: result.state === 'rejected',
        ...(result.retryable !== undefined ? { retryable: result.retryable } : {}),
        ...(result.reason ? { reason: result.reason } : {}),
      });
    } catch {
      await ctx.runMutation(internal.messaging.worker.fail, { eventId, claimToken });
    } finally {
      loadingController.abort();
      await loading;
    }
  },
});
