import type { Doc, Id } from '../_generated/dataModel';
import { deliverFollowUp, FollowUpPreSendError, permittedFollowUp, templateUnavailable, type FollowUpChannel, type UtilityTemplate } from './followUpDelivery';
import { invalidateUtilityTemplates, utilityTemplates } from './templateCache';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { adminAction, adminMutation, canAccessResortDesk, internalMutation, internalQuery, requireStaff, type MutationCtx, type QueryCtx } from '../auth/model';
import { patchSessionAfterMessages } from './adminChatMetadata';
import { getChannelReplyWindow } from './channelReplyWindow';
import { answerAccepted, assertNoPendingStaffSend, latestGuestId, sendFailed } from './inboxState';

import { MAX_ADMIN_REPLY_LENGTH, REPLY_REQUEST_ID_PATTERN } from '../shared/adminReply';
import { INSTAGRAM_TEXT_BYTE_LIMIT, utf8ByteLength } from '../shared/richMessages';
import { channelDisplayName, lineAccountConfigConflict, metaAccountConfigConflict, parseScopedVisitorAccountId } from '../shared/socialAccounts';
import { sessionWithLiveSmsConsent } from './channels/smsConsent';
import { staffChannelReplyBlocked } from './channels/staff';
import { refuse } from '../shared/refuse';
import { runtimeEnv } from '../lib/env';
import { recordProviderMessages } from './deliveryStatus';
import { sendStaffReply, type StaffReplyResult } from './channels/staffReply';

export function recipientForSession(session: {
  channel: 'web' | 'line' | 'facebook' | 'whatsapp' | 'instagram' | 'email' | 'sms';
  channelRecipientId?: string;
  visitorContactHandle?: string;
  visitorId?: string;
}) {
  if (session.channel === 'web') return undefined;
  const canonical = session.channelRecipientId?.trim();
  if (canonical) return canonical;
  const prefix = `${session.channel}:`;
  let fromVisitorId = session.visitorId?.startsWith(prefix)
    ? session.visitorId.slice(prefix.length).trim()
    : undefined;
  if (
    fromVisitorId &&
    (session.channel === 'line' || session.channel === 'facebook' || session.channel === 'instagram' || session.channel === 'whatsapp')
  ) {
    const sep = fromVisitorId.indexOf(':');
    if (sep > 0 && sep < fromVisitorId.length - 1) {
      fromVisitorId = fromVisitorId.slice(sep + 1).trim();
    }
  }
  return session.visitorContactHandle?.trim() || fromVisitorId || undefined;
}

export function accountIdForSession(session: {
  channel: 'web' | 'line' | 'facebook' | 'whatsapp' | 'instagram' | 'email' | 'sms';
  channelAccountId?: string;
  visitorId?: string;
  lastDeliveryStatus?: {
    accountId?: string;
    pageId?: string;
    instagramAccountId?: string;
    phoneNumberId?: string;
  } | null;
}) {
  if (session.channel === 'web') return null;
  const direct = session.channelAccountId?.trim();
  if (direct) return direct;
  const delivery = session.lastDeliveryStatus;
  const fromDelivery =
    delivery?.accountId?.trim() ||
    (session.channel === 'facebook' ? delivery?.pageId?.trim() : undefined) ||
    (session.channel === 'instagram' ? delivery?.instagramAccountId?.trim() : undefined) ||
    (session.channel === 'whatsapp' ? delivery?.phoneNumberId?.trim() : undefined);
  if (fromDelivery) return fromDelivery;
  if (
    session.channel === 'line' ||
    session.channel === 'facebook' ||
    session.channel === 'instagram' ||
    session.channel === 'whatsapp'
  ) {
    return parseScopedVisitorAccountId(session.channel, session.visitorId);
  }
  return null;
}

async function resolveSessionAccountId(ctx: QueryCtx | MutationCtx, session: Doc<'conversations'>): Promise<string | null> {
  const direct = accountIdForSession(session);
  if (direct) return direct;
  if (session.channel !== 'line' && session.channel !== 'facebook' && session.channel !== 'instagram' && session.channel !== 'whatsapp') {
    return null;
  }
  const latestEvent = await ctx.db
    .query('channelEvents')
    .withIndex('by_channel_and_sessionId', (q) => q.eq('channel', session.channel as 'line' | 'facebook' | 'instagram' | 'whatsapp').eq('sessionId', session._id))
    .order('desc')
    .first();
  if (!latestEvent) return null;
  return (
    latestEvent.accountId?.trim() ||
    (session.channel === 'facebook' ? latestEvent.pageId?.trim() : undefined) ||
    (session.channel === 'instagram' ? latestEvent.instagramAccountId?.trim() : undefined) ||
    (session.channel === 'whatsapp' ? latestEvent.phoneNumberId?.trim() : undefined) ||
    null
  );
}

/** A conversation account the deployment's account configuration does not allow, or null. */
function accountConflict(channel: Doc<'conversations'>['channel'], accountId: string | null) {
  if (channel === 'facebook' || channel === 'instagram') return metaAccountConfigConflict(channel, accountId, runtimeEnv());
  return channel === 'line' ? lineAccountConfigConflict(accountId, runtimeEnv()) : null;
}

const claimArgs = { sessionId: v.id('conversations'), requestId: v.string(), content: v.string(), replyToMessageId: v.optional(v.id('messages')) };
type ClaimArgs = { sessionId: Id<'conversations'>; requestId: string; content: string; replyToMessageId?: Id<'messages'>; followUpMode?: 'manual' | 'utility'; templateKey?: string };

async function claimReply(ctx: MutationCtx, email: string, args: ClaimArgs) {
    const requestId = args.requestId.trim();
    const content = args.content.trim();
    if (!requestId || requestId.length > 100) refuse('refused', 'Invalid reply request');
    if (!content || content.length > MAX_ADMIN_REPLY_LENGTH) {
      refuse('refused', `Reply must be between 1 and ${MAX_ADMIN_REPLY_LENGTH} characters`);
    }

    const existing = await ctx.db
      .query('adminReplyAttempts')
      .withIndex('by_requestId', (q) => q.eq('requestId', requestId))
      .unique();
    if (existing) {
      if (existing.adminEmail.toLowerCase() !== email.toLowerCase() || existing.sessionId !== args.sessionId || existing.content !== content || existing.followUpMode !== args.followUpMode || existing.templateKey !== args.templateKey) {
        refuse('refused', 'Reply request ID was already used');
      }
      const existingSession = await ctx.db.get(existing.sessionId);
      return { state: existing.status, channel: existingSession?.channel ?? null, recipient: null, accountId: null };
    }

    const session = await ctx.db.get(args.sessionId);
    if (!session) refuse('not_found', 'Chat session not found');
    await assertNoPendingStaffSend(ctx, session);
    const replyToMessageId = await latestGuestId(ctx, session);
    if (args.replyToMessageId && args.replyToMessageId !== replyToMessageId) {
      refuse('refused', 'A new guest message arrived. Read it before sending this reply.');
    }
    if (replyToMessageId && session.channel !== 'web' && session.channel !== 'email' && session.channel !== 'sms') {
      const event = await ctx.db.query('channelEvents')
        .withIndex('by_userMessageId', q => q.eq('userMessageId', replyToMessageId)).first();
      // Older sending rows have no request counter, so their delivery may already be in flight.
      if (event?.status === 'processing' && event.dispatchState === 'sending' && event.providerRequests !== 0) {
        refuse('refused', 'An automatic reply is being delivered. Check its status before sending a staff reply.');
      }
    }
    const recipient = recipientForSession(session);
    if (session.channel !== 'web' && !recipient) {
      refuse('refused', 'This chat has no channel recipient to reply to');
    }
    const effectiveSession = session.channel === 'sms' ? await sessionWithLiveSmsConsent(ctx, session) : session;
    const staffChannelBlocked = staffChannelReplyBlocked(effectiveSession, runtimeEnv(), content);
    if (staffChannelBlocked) refuse('refused', staffChannelBlocked);

    const accountId = await resolveSessionAccountId(ctx, session);
    const conflict = accountConflict(session.channel, accountId);
    if (conflict) refuse('refused', conflict);

    const replyWindow = await getChannelReplyWindow(ctx, session);
    if (args.followUpMode) {
      if (args.followUpMode === 'manual' && session.channel === 'instagram' && utf8ByteLength(content) > INSTAGRAM_TEXT_BYTE_LIMIT) {
        refuse('refused', 'Instagram follow-ups are limited to 1,000 UTF-8 bytes.');
      }
      const allowed = replyWindow.applies ? permittedFollowUp(session.channel, replyWindow.lastGuestMessageAt, Date.now(), runtimeEnv(), accountId) : null;
      if (allowed !== args.followUpMode || !replyToMessageId || args.replyToMessageId !== replyToMessageId) refuse('refused', 'This follow-up is no longer available. Refresh the conversation.');
    } else if (replyWindow.applies && (!replyWindow.closesAt || Date.now() > replyWindow.closesAt)) {
      refuse('refused',
        `${channelDisplayName(session.channel)} allows a free-text reply only within 24 hours of the visitor's last message`
      );
    }

    await ctx.db.insert('adminReplyAttempts', {
      requestId,
      sessionId: args.sessionId,
      adminEmail: email,
      followUpMode: args.followUpMode, templateKey: args.templateKey, ...(accountId ? { accountId } : {}),
      ...(args.followUpMode ? {transportStartedAt: Date.now()} : {}),
      content,
      status: 'pending',
      replyToMessageId,
      createdAt: Date.now(),
    });
    await ctx.db.patch(args.sessionId, { inboxState: 'processing', inboxReason: 'sending',
      inboxSendRequestId: requestId, inboxSendError: undefined, aiPaused: true, assignedAdminEmail: email,
      adminStatus: undefined, ...(args.followUpMode ? {} : {resolvedAt: undefined}) });
    await ctx.scheduler.runAfter(90_000, internal.messaging.inboxLifecycle.expireStaffSend, { requestId });
    return { state: 'new' as const, channel: session.channel, recipient: recipient ?? null, accountId };
}

export const claim = adminMutation({
  args: claimArgs,
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    if (!REPLY_REQUEST_ID_PATTERN.test(args.requestId.trim())) refuse('refused', 'Invalid reply request');
    return claimReply(ctx, ctx.admin.email, args);
  },
});

export const claimFollowUp = internalMutation({
  args: { ...claimArgs, followUpMode: v.union(v.literal('manual'), v.literal('utility')), templateKey: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const staff = await requireStaff(ctx, 'operations');
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    return claimReply(ctx, staff.email, args);
  },
});

export const followUpContext = internalQuery({
  args: { sessionId: v.id('conversations') },
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const session = await ctx.db.get(args.sessionId);
    if (!session) refuse('not_found', 'Chat session not found');
    const window = await getChannelReplyWindow(ctx, session);
    const accountId = await resolveSessionAccountId(ctx, session);
    // eslint-disable-next-line convex-queries/no-clock -- delivery: whether the channel still takes a reply to this guest
    return window.applies ? permittedFollowUp(session.channel, window.lastGuestMessageAt, Date.now(), runtimeEnv(), accountId) : null;
  },
});

type FollowUpOptions = { mode: 'manual' | 'utility' | null; templates: UtilityTemplate[] };
export const followUpOptions = adminAction({
  args: { sessionId: v.id('conversations') },
  handler: async (ctx, args): Promise<FollowUpOptions> => {
    const mode = await ctx.runQuery(internal.messaging.adminReply.followUpContext, args);
    return { mode, templates: mode === 'utility' ? await utilityTemplates(ctx, runtimeEnv()) : [] };
  },
});

export const sendFollowUp = adminAction({
  args: { sessionId: v.id('conversations'), requestId: v.string(), replyToMessageId: v.id('messages'),
    content: v.string(), template: v.optional(v.object({ name: v.string(), language: v.string() })) },
  handler: async (ctx, args): Promise<void> => {
    const mode = await ctx.runQuery(internal.messaging.adminReply.followUpContext, {sessionId: args.sessionId});
    if (!mode) refuse('refused', 'This conversation has no eligible follow-up.');
    // A send always checks the live approved list (one Graph read, which also refreshes the stored one).
    const chosen = args.template;
    const template = mode === 'utility' && chosen
      ? (await utilityTemplates(ctx, runtimeEnv(), { fresh: true })).find(item =>
        item.name === chosen.name && item.language === chosen.language && item.text === args.content)
      : undefined;
    if (mode === 'utility' && !template) refuse('refused', 'The approved template changed. Refresh the options.');
    if (mode === 'manual' && args.template) refuse('refused', 'Write a manual response to this guest.');
    const { sessionId, requestId, replyToMessageId } = args;
    const content = template?.text ?? args.content.trim();
    const attempt = await ctx.runMutation(internal.messaging.adminReply.claimFollowUp, {
      sessionId, requestId, replyToMessageId, content, followUpMode: mode,
      ...(template ? {templateKey: JSON.stringify([template.name,template.language])} : {}),
    });
    if (attempt.state === 'sent') return;
    if (attempt.state !== 'new' || !attempt.recipient) refuse('refused', 'Already attempted. Check the conversation before sending again.');
    let providerMessageId: string | undefined;
    try {
      providerMessageId = await deliverFollowUp(attempt.channel as FollowUpChannel, attempt.recipient, content, template, runtimeEnv(), attempt.accountId);
    } catch (error) {
      const message =
        error instanceof FollowUpPreSendError
          ? error.message
          : error instanceof Error && / returned HTTP \d+\./.test(error.message)
            ? error.message
            : 'Follow-up delivery could not be confirmed. Check the channel before resending.';
      await ctx.runMutation(internal.messaging.adminReply.finishProviderSend, { requestId, error: message });
      // Best effort, after the attempt is closed: a failure here must never leave the chat sending.
      if (templateUnavailable(error)) await invalidateUtilityTemplates(ctx, runtimeEnv()).catch(() => undefined);
      refuse('refused', message);
    }
    await ctx.runMutation(internal.messaging.adminReply.finishProviderSend, { requestId, ...(providerMessageId ? { providerMessageIds: [providerMessageId] } : {}) });
  },
});

/** Starts the one transport for a claimed in-window reply; from here only `finishProviderSend` may close it. */
export const beginChannelDelivery = internalMutation({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    if (!REPLY_REQUEST_ID_PATTERN.test(requestId)) refuse('refused', 'Invalid reply request');
    const attempt = await ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', requestId)).unique();
    if (!attempt) refuse('not_found', 'Reply request not found');
    const identity = await ctx.auth.getUserIdentity();
    if (!identity?.email || identity.email.toLowerCase() !== attempt.adminEmail.toLowerCase()) refuse('refused', 'This reply belongs to another sender.');
    const session = await ctx.db.get(attempt.sessionId);
    if (!session || session.channel === 'email' || session.channel === 'sms' || attempt.followUpMode) refuse('refused', 'This reply is not an in-window channel reply');
    if (attempt.status === 'sent') return { state: 'sent' as const };
    if (attempt.status !== 'pending' || attempt.transportStartedAt !== undefined) {
      refuse('refused', 'This reply was already attempted. Check the transcript before sending again.');
    }
    if (session.inboxSendRequestId !== requestId) refuse('refused', 'This conversation changed before sending. Nothing was sent.');
    // Send from the account the claim validated. An attempt claimed without one re-checks the account here.
    let accountId = attempt.accountId ?? null;
    if (!accountId) {
      accountId = await resolveSessionAccountId(ctx, session);
      const conflict = accountConflict(session.channel, accountId);
      if (conflict) refuse('refused', conflict);
    }
    await ctx.db.patch(attempt._id, { transportStartedAt: Date.now() });
    return { state: 'pending' as const, channel: session.channel, recipient: recipientForSession(session) ?? null, accountId, content: attempt.content };
  },
});

const TRANSCRIPT_FAILED = 'Channel accepted the reply; transcript confirmation failed. Check before resending.';
/** Logs a swallowed failure: channel and error text only, never tokens or provider bodies. */
const logFailure = (what: string, channel: string, error: unknown) => console.error(what, {
  channel, message: error instanceof Error ? error.message : String(error),
  ...(error && typeof error === 'object' && 'data' in error && error.data && typeof error.data === 'object' && 'code' in error.data ? { code: error.data.code } : {}),
});
type ChannelDelivery = { ok: true; parts?: number } | { ok: false; error: string };

/**
 * Sends a claimed in-window reply (Web, LINE, Messenger, Instagram, WhatsApp) once, from Convex, and records the
 * outcome with any accepted provider ids. A failure is returned, not thrown, so staff read its exact wording.
 */
export const deliverChannel = adminAction({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }): Promise<ChannelDelivery> => {
    const reply = await ctx.runMutation(internal.messaging.adminReply.beginChannelDelivery, { requestId });
    if (reply.state === 'sent') return { ok: true };
    const { channel, recipient } = reply;
    // Filled as parts are accepted, so even a throw mid-send keeps the ids already accepted.
    const accepted: string[] = [];
    let result: StaffReplyResult;
    try {
      result = channel === 'web' ? { partsSent: 0, providerMessageIds: [] }
        : !recipient ? { partsSent: 0, providerMessageIds: [], failed: 'This chat has no channel recipient' }
          : await sendStaffReply({ channel, recipient, accountId: reply.accountId, content: reply.content, requestId }, runtimeEnv(), fetch, accepted);
    } catch (error) {
      // Unexpected: the send may have gone out, so close the attempt now as unconfirmed rather than at the expiry.
      logFailure('Staff channel reply threw', channel, error);
      const label = channelDisplayName(channel);
      result = { partsSent: 0, providerMessageIds: accepted, failed: `${label} delivery could not be confirmed. Check ${label} before resending.` };
    }
    const ids = result.providerMessageIds.length ? { providerMessageIds: result.providerMessageIds } : {};
    const finish = internal.messaging.adminReply.finishProviderSend;
    if (result.failed) {
      // If this record fails too, the 90 s expiry still closes the attempt as unconfirmed.
      await ctx.runMutation(finish, { requestId, error: result.failed, ...ids }).catch(error => logFailure('Staff reply failure record failed', channel, error));
      return { ok: false, error: result.failed };
    }
    try {
      await ctx.runMutation(finish, { requestId, ...ids });
    } catch (error) {
      logFailure('Staff reply completion failed', channel, error);
      // This also records the accepted ids when the 90 s expiry closed the attempt first.
      const closed = await ctx.runMutation(finish, { requestId, error: TRANSCRIPT_FAILED, ...ids })
        .catch(recordError => logFailure('Staff reply failure record failed', channel, recordError));
      return { ok: false, error: closed === 'already_closed'
        ? 'Sent to the guest, but it timed out first, so the transcript does not show it. Do not resend.'
        : 'The channel accepted the reply, but the transcript did not update. Check before resending.' };
    }
    return { ok: true, ...(result.partsSent > 1 ? { parts: result.partsSent } : {}) };
  },
});

async function finishAttempt(ctx: MutationCtx, requestId: string, mode: 'provider' | 'desk', error?: string, actor?: string, providerMessageIds?: string[]) {
  const attempt = await ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', requestId)).unique();
  if (!attempt) refuse('not_found', 'Reply request not found');
  const session = await ctx.db.get(attempt.sessionId);
  if (!session) refuse('not_found', 'Chat session not found');
  // Once Convex has started the transport, only that transport may close the attempt.
  const protectedSend = !!attempt.followUpMode || session.channel === 'email' || session.channel === 'sms' || attempt.transportStartedAt !== undefined;
  if (mode === 'desk') {
    if (protectedSend || !actor || actor.toLowerCase() !== attempt.adminEmail.toLowerCase()) refuse('refused', 'This reply belongs to another sender.');
  } else if (!protectedSend || attempt.transportStartedAt === undefined) {
    refuse('refused', 'No authorized channel delivery is in progress.');
  }
  if (attempt.status === 'sent') return null;
  if (attempt.status !== 'pending') {
    if (error === undefined) refuse('refused', 'Reply request is not pending');
    if (mode === 'desk') return null;
    // The expiry closed it first; ids the channel accepted afterwards still reach delivery statuses.
    await recordProviderMessages(ctx, attempt.sessionId, providerMessageIds);
    return 'already_closed' as const;
  }
  if (error !== undefined) {
    await sendFailed(ctx, attempt.sessionId, attempt.replyToMessageId, error, requestId, !!attempt.followUpMode);
    // Parts accepted before a failure can still report their own delivery.
    await recordProviderMessages(ctx, attempt.sessionId, providerMessageIds);
    await ctx.db.patch(attempt._id, {
      status: 'failed',
      completedAt: Date.now(),
      error: error.slice(0, 300),
    });
    return null;
  }
    const timestamp = Date.now();
    const messageId = await ctx.db.insert('messages', {
      sessionId: attempt.sessionId,
      role: 'assistant',
      source: 'admin',
      replyToMessageId: attempt.replyToMessageId,
      content: attempt.content,
      timestamp,
    });
    await patchSessionAfterMessages(ctx, attempt.sessionId, {
      addedMessages: 1,
      latestMessageAt: timestamp,
      fromAdmin: true,
    });
    await answerAccepted(ctx, { sessionId: attempt.sessionId, replyToMessageId: attempt.replyToMessageId,
      messageId, source: 'staff', outcome: 'answered', requestId: attempt.requestId });
    await ctx.db.patch(attempt._id, { status: 'sent', completedAt: timestamp });
    await recordProviderMessages(ctx, attempt.sessionId, providerMessageIds, { messageId, replyToMessageId: attempt.replyToMessageId });
    return messageId;
}

export const finishProviderSend = internalMutation({
  args: {requestId: v.string(), error: v.optional(v.string()), providerMessageIds: v.optional(v.array(v.string()))},
  handler: (ctx, args) => finishAttempt(ctx, args.requestId, 'provider', args.error, undefined, args.providerMessageIds),
});

// `complete` closes an attempt the desk sent itself, which only a frontend built before deliverChannel does; it stays
// one release because Convex deploys before Vercel. `fail` also lets the route close an attempt whose send never began.
// Provider ids are bounded inside recordProviderMessages.
export const complete = adminMutation({
  args: {requestId: v.string(), providerMessageIds: v.optional(v.array(v.string()))},
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    return finishAttempt(ctx, args.requestId, 'desk', undefined, ctx.admin.email, args.providerMessageIds);
  },
});

export const fail = adminMutation({
  args: {requestId: v.string(), error: v.string(), providerMessageIds: v.optional(v.array(v.string()))},
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    await finishAttempt(ctx, args.requestId, 'desk', args.error, ctx.admin.email, args.providerMessageIds);
    return null;
  },
});
