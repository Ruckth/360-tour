// invariant-only: plain Errors here are webhook ingress invariants. User-facing refusals use shared/refuse.
import { parseLineIntentFromPostback } from '../shared/conciergeCopy';
import { initialInboxProjection, patchChannelEvent, insertChannelEvent } from './inboxProjection';
import { internalMutation, httpAction, type ActionCtx, type MutationCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { v } from 'convex/values';
import { adapters } from './channels';
import { inboundContent, inboundValidator, socialChannel, type InboundEvent, type SocialChannel } from './channels/adapter';
import { HOLDING_REPLY_COUNT, HOLDING_REPLY_LOCALES, holdingReply } from '../shared/holdingReplyCopy';
import { answerAccepted, latestGuestId } from './inboxState';
import { queueStaffAlert } from './staffRequests';
import { buildAdminSearchText, patchSessionAfterMessages } from './adminChatMetadata';
import { currentClaim } from './model';
import { recordGuest, scheduleNext } from './pipeline';
import { consumeChatAdmission } from './chatAdmission';
import { accountPropertyPatch } from './accountProperties';
import { channelEnv } from '../lib/env';

function normalizeWhatsAppPhone(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim();
  if (!/^\+?\d{6,15}$/.test(cleaned)) return undefined;
  return cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
}

function accountCompatible(row: Doc<'conversations'>, accountId?: string): boolean {
  if (!accountId) return true;
  const storedAccountId =
    row.channelAccountId ??
    row.lastDeliveryStatus?.accountId ??
    (row.channel === 'facebook' ? row.lastDeliveryStatus?.pageId : undefined) ??
    (row.channel === 'instagram' ? row.lastDeliveryStatus?.instagramAccountId : undefined) ??
    (row.channel === 'whatsapp' ? row.lastDeliveryStatus?.phoneNumberId : undefined);
  if (storedAccountId && storedAccountId !== accountId) return false;
  return true;
}

function whatsappPhoneOf(channel: SocialChannel, event: InboundEvent) {
  return channel === 'whatsapp' ? (normalizeWhatsAppPhone(event.recipientPhone) ?? normalizeWhatsAppPhone(event.recipient)) : undefined;
}

async function findSocialSession(ctx: MutationCtx, channel: SocialChannel, event: InboundEvent): Promise<Doc<'conversations'> | null> {
  const recipient = event.recipient!;
  const accountId = event.accountId;
  const recipientPhone = whatsappPhoneOf(channel, event);

  // 1. Exact account-scoped canonical recipient lookup.
  let session = await ctx.db
    .query('conversations')
    .withIndex('by_channel_and_channelAccountId_and_channelRecipientId', q =>
      q.eq('channel', channel).eq('channelAccountId', accountId).eq('channelRecipientId', recipient),
    )
    .order('desc')
    .first();

  // 2. Match existing unscoped conversations keyed only by `${channel}:${recipient}`.
  if (!session) {
    const recipientCandidates = await ctx.db
      .query('conversations')
      .withIndex('by_visitor', q => q.eq('visitorId', `${channel}:${recipient}`))
      .order('desc')
      .take(10);
    session = recipientCandidates.find(
      row =>
        row.channel === channel &&
        accountCompatible(row, accountId) &&
        (!row.channelRecipientId || row.channelRecipientId === recipient),
    ) ?? null;
  }

  // 3. WhatsApp phone-only continuity when a previously phone-keyed conversation now includes a BSUID.
  //    Never merge into a conversation already bound to a different BSUID or a different business account.
  if (!session && channel === 'whatsapp' && recipientPhone && recipient !== recipientPhone) {
    const phoneCandidates = await ctx.db
      .query('conversations')
      .withIndex('by_visitor', q => q.eq('visitorId', `whatsapp:${recipientPhone}`))
      .order('desc')
      .take(10);
    session = phoneCandidates.find(
      row =>
        row.channel === 'whatsapp' &&
        accountCompatible(row, accountId) &&
        (!row.channelRecipientId || row.channelRecipientId === recipientPhone),
    ) ?? null;
  }
  return session;
}

async function resolveOrCreateSocialSession(
  ctx: MutationCtx,
  channel: SocialChannel,
  event: InboundEvent,
  now: number,
): Promise<Id<'conversations'>> {
  const recipient = event.recipient!;
  const accountId = event.accountId;
  const recipientPhone = whatsappPhoneOf(channel, event);
  const profileName = event.profileName?.trim() || undefined;
  const session = await findSocialSession(ctx, channel, event);
  if (session) {
    const patch: Partial<Doc<'conversations'>> = {};
    if (session.channelRecipientId !== recipient) patch.channelRecipientId = recipient;
    if (!session.channelAccountId && accountId) patch.channelAccountId = accountId;
    if (recipientPhone && !session.visitorPhone) patch.visitorPhone = recipientPhone;
    if (profileName && !session.visitorName) patch.visitorName = profileName;
    // Existing unscoped rows acquire the signed account's resort going forward; an established property stays.
    Object.assign(patch, await accountPropertyPatch(ctx, session, channel, accountId));
    if (patch.visitorPhone || patch.visitorName) {
      patch.adminSearchText = buildAdminSearchText({ ...session, ...patch });
    }
    if (Object.keys(patch).length > 0) {
      await ctx.db.patch(session._id, patch);
    }
    return session._id;
  }

  const visitorId = accountId ? `${channel}:${accountId}:${recipient}` : `${channel}:${recipient}`;
  return await ctx.db.insert('conversations', {
    ...initialInboxProjection(now),
    ...await accountPropertyPatch(ctx, null, channel, accountId),
    channel,
    visitorId,
    channelRecipientId: recipient,
    ...(accountId ? { channelAccountId: accountId } : {}),
    visitorContactApp: channel,
    ...(recipientPhone ? { visitorPhone: recipientPhone } : {}),
    ...(profileName ? { visitorName: profileName } : {}),
    lastSeenAt: now,
    createdAt: now,
    messageCount: 0,
    adminSortAt: now,
    adminSearchText: buildAdminSearchText({
      channel,
      visitorId,
      visitorName: profileName,
      ...(recipientPhone ? { visitorPhone: recipientPhone } : {}),
    }),
  });
}

const OWN_SEND_LOOKBACK_MS = 10 * 60_000;
/** Echoes arrive seconds after the send; an app-ID-less echo this close to our own send is ours (e.g. one chunk of a long card reply). */
const OWN_SEND_ECHO_MS = 30_000;
const holdingReplyLines = new Set(HOLDING_REPLY_LOCALES.flatMap(locale => Array.from({ length: HOLDING_REPLY_COUNT }, (_, i) => holdingReply(locale, i))));

/**
 * Instagram echoes carry no app_id, so our own sends are recognized by provider message ID, by a send of ours in the
 * last seconds, or by matching text we sent recently. AI replies are saved before their provider request, so this also
 * covers an echo that beats the commit. A staff reply that looks like ours stays unrecorded, as before this change.
 */
async function isOwnSend(ctx: MutationCtx, channel: SocialChannel, sessionId: Id<'conversations'>, event: InboundEvent) {
  const mid = event.eventKey.startsWith('message:') ? event.eventKey.slice('message:'.length) : undefined;
  const recent = await ctx.db.query('channelEvents')
    .withIndex('by_channel_and_sessionId', q => q.eq('channel', channel).eq('sessionId', sessionId)).order('desc').take(20);
  if (mid && recent.some(row => row.providerMessageIds?.includes(mid))) return true;
  if (event.appId) return false;
  if (event.attachments?.some(attachment => attachment.type === 'template')) return true;
  const now = Date.now();
  if (recent.some(row => row.dispatchState === 'sending' || [row.deliveryStartedAt, row.holdingReplyReservedAt].some(at => at !== undefined && at >= now - OWN_SEND_ECHO_MS))) return true;
  const text = event.messageText;
  if (!text) return false;
  if (holdingReplyLines.has(text)) return true;
  const since = now - OWN_SEND_LOOKBACK_MS;
  const sentBefore = (sent?: string) => !!sent && (sent.includes(text) || text.includes(sent));
  if (recent.some(row => row.updatedAt >= since && sentBefore(row.responseText))) return true;
  const attempts = await ctx.db.query('adminReplyAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).order('desc').take(10);
  return attempts.some(attempt => attempt.createdAt >= since && sentBefore(attempt.content));
}

/**
 * A reply written in a Meta app (Business Suite, Page Inbox, Instagram, WhatsApp Business) is a staff takeover:
 * recorded like a desk reply, and the AI stays paused so an in-flight turn is withheld.
 */
async function recordStaffEcho(ctx: MutationCtx, channel: SocialChannel, event: InboundEvent) {
  const content = inboundContent(event);
  const session = event.recipient && content ? await findSocialSession(ctx, channel, event) : null;
  if (!session || !content || await isOwnSend(ctx, channel, session._id, event)) return;
  const replyToMessageId = await latestGuestId(ctx, session);
  const timestamp = event.eventTimestamp ?? Date.now();
  const messageId = await ctx.db.insert('messages', { sessionId: session._id, role: 'assistant', source: 'staff_native', replyToMessageId, content: content.slice(0, 2000), timestamp });
  await patchSessionAfterMessages(ctx, session._id, { addedMessages: 1, latestMessageAt: timestamp, fromAdmin: true });
  await answerAccepted(ctx, { sessionId: session._id, replyToMessageId, messageId, source: 'staff', outcome: 'answered' });
  await ctx.db.patch(session._id, { aiPaused: true });
}

/**
 * WhatsApp retired the guest's old BSUID. The thread follows the guest within the same business number; when the new
 * ID already has its own thread, both stay as they are and staff decide (never merged automatically).
 */
async function rotateWhatsAppUserId(ctx: MutationCtx, event: InboundEvent) {
  const { previousRecipient: previous, recipient: next, accountId } = event;
  if (!previous || !next || previous === next) return;
  const byRecipient = (id: string) => ctx.db.query('conversations')
    .withIndex('by_channel_and_channelAccountId_and_channelRecipientId', q => q.eq('channel', 'whatsapp').eq('channelAccountId', accountId).eq('channelRecipientId', id))
    .order('desc').first();
  const [current, taken] = await Promise.all([byRecipient(previous), byRecipient(next)]);
  if (!current) return;
  if (!taken || taken._id === current._id) {
    await ctx.db.patch(current._id, { channelRecipientId: next });
    return;
  }
  await ctx.db.patch(current._id, { inboxState: 'needs_staff', adminStatus: undefined, resolvedAt: undefined, archivedAt: undefined });
  await queueStaffAlert(ctx, current._id,
    `WhatsApp changed this guest's user ID to one that already has another conversation (${next}). New messages go to that conversation; review and link the two.`);
}

/** Accepts, deduplicates and schedules signed events BEFORE HTTP 200. The webhook sends one event per call. */
export const accept = internalMutation({
  args: { channel: socialChannel, events: v.array(inboundValidator) },
  handler: async (ctx, { channel, events }) => {
    if (maintenancePaused()) throw new Error('Maintenance');
    let accepted = 0;
    for (const event of events) {
      const existing = await ctx.db.query('channelEvents').withIndex('by_channel_and_eventKey', q => q.eq('channel', channel).eq('eventKey', event.eventKey)).unique();
      if (existing) continue;
      const now = Date.now();
      const row = { channel, ...event, arrivedAt: now, status: 'ignored' as const, processingStartedAt: now, createdAt: now, updatedAt: now, attempts: 0, nextAttemptAt: now };
      if (event.eventType === 'echo' || event.eventType === 'user_id_change') {
        if (event.eventType === 'echo') await recordStaffEcho(ctx, channel, event);
        else if (channel === 'whatsapp') await rotateWhatsAppUserId(ctx, event);
        // Kept off the conversation: neither is a delivery status for the inbox to show.
        await insertChannelEvent(ctx, { ...row, replyMode: 'ignored' });
        accepted++;
        continue;
      }
      const content = event.eventType === 'message' || event.eventType === 'postback' ? inboundContent(event) : undefined;
      const recordable = !!event.recipient && (event.eventType === 'follow' || !!content);
      // Media without text and standby messages are logged for staff without an AI turn.
      const usable = recordable && !event.standby && (event.eventType === 'follow' || !!event.messageText);
      const sessionId = recordable ? await resolveOrCreateSocialSession(ctx, channel, event, now) : undefined;
      let userMessageId;
      const explicitCallback =
        (channel === 'line' || channel === 'facebook' || channel === 'instagram') &&
        (event.eventType === 'postback' || event.eventType === 'message') &&
        parseLineIntentFromPostback(event.postbackData) === 'contact';
      if (sessionId && content) userMessageId = await recordGuest(ctx, sessionId, content.slice(0, 2000), event.eventTimestamp ?? now, usable && explicitCallback, !usable);
      const eventId = await insertChannelEvent(ctx, { ...row, ...(content ? { messageText: content } : {}), ...(sessionId ? { sessionId } : {}), ...(userMessageId ? { userMessageId } : {}),
        status: usable ? 'received' : 'ignored', ...(recordable && !usable ? { replyMode: 'ignored' as const } : {}),
      });
      if (usable) {
        // Social ingress must remain durable even when admission is exhausted. The worker records that failure for staff.
        await ctx.scheduler.runAfter(0, internal.messaging.worker.run, { eventId });
      }
      accepted++;
    }
    return { accepted };
  },
});

export async function handleWebhook(channel: SocialChannel, ctx: Pick<ActionCtx, 'runMutation'>, request: Request) {
    if (request.method === 'GET') {
      if (channel === 'line') return Response.json({ ok: true, webhook: '/line/webhook' });
      const params = new URL(request.url).searchParams;
      const token = channelEnv(channel, 'VERIFY_TOKEN');
      return token && params.get('hub.mode') === 'subscribe' && params.get('hub.verify_token') === token && params.has('hub.challenge')
        ? new Response(params.get('hub.challenge')) : new Response('Forbidden', { status: 403 });
    }
    const raw = await request.arrayBuffer();
    if (raw.byteLength > 500_000) return new Response('Payload too large', { status: 413 });
    const adapter = adapters[channel];
    if (!await adapter.verify(raw, request.headers.get(channel === 'line' ? 'x-line-signature' : 'x-hub-signature-256'))) return new Response('Invalid signature', { status: 401 });
    // A signed delivery is always acknowledged: what we cannot read or use is ignored, never answered with a 4xx.
    let events;
    try {
      events = await adapter.normalize(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
    } catch {
      return Response.json({ ok: true, processed: 0, ignored: 'unsupported' });
    }
    // Drop pure transport noise (delivery/read receipts) before any DB write.
    const persistable: InboundEvent[] = [];
    for (const event of events) {
      if (event.transportNoise) continue;
      if ('transportNoise' in event) {
        const clean = { ...event };
        delete clean.transportNoise;
        persistable.push(clean);
      } else {
        persistable.push(event);
      }
    }
    // Group by sender so distinct guests ingest concurrently (bounded) while preserving
    // strict per-sender _creationTime order for nextEvent. One mutation per event keeps
    // partial failures isolated; saved events dedupe on provider retry.
    const senderGroups = new Map<string, InboundEvent[]>();
    for (const event of persistable) {
      const groupKey = event.recipient ?? '__unaddressed__';
      const group = senderGroups.get(groupKey);
      if (group) group.push(event);
      else senderGroups.set(groupKey, [event]);
    }
    const groups = Array.from(senderGroups.values());
    const INGRESS_CONCURRENCY = 8;
    let processed = 0, failed = 0, cursor = 0;
    const drainGroups = async () => {
      while (cursor < groups.length) {
        const group = groups[cursor++];
        for (const event of group) {
          try {
            const result = await ctx.runMutation(internal.messaging.ingress.accept, { channel, events: [event] });
            processed += result.accepted;
          } catch {
            failed++;
          }
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(INGRESS_CONCURRENCY, groups.length) }, () => drainGroups()),
    );
    // Retry only when a save itself failed.
    if (failed) return new Response('Could not persist delivery', { status: 503 });
    return Response.json({ ok: true, processed });
}
export function webhook(channel: SocialChannel) {
  return httpAction((ctx, request) => handleWebhook(channel, ctx, request));
}

export const admit = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    if (event.sessionId && !event.admittedAt) {
      await consumeChatAdmission(ctx, event.sessionId);
      await patchChannelEvent(ctx, event._id, { admittedAt: Date.now() });
      return { newlyAdmitted: true };
    }
    return { newlyAdmitted: false };
  },
});

/** Called only after admit rolls back a rate-limit refusal; never consumes a retry. */
export const rejectAdmission = internalMutation({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await currentClaim(ctx, args.eventId, args.claimToken);
    const error = 'Chat admission rate limit reached. This message was not processed; later messages can resume when capacity returns.';
    await patchChannelEvent(ctx, event._id, { status: 'failed', error, processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    if (session && session.latestGuestMessageId === event.userMessageId && session.inboxReason === 'answering') {
      // Surface the unanswered message and retire its answer timeout without setting
      // aiPaused. A later guest message can be answered normally after the window resets.
      await ctx.db.patch(session._id, { inboxState: 'needs_staff', inboxReason: 'send_failed', inboxSendError: error });
    }
    await scheduleNext(ctx, event.sessionId);
  },
});
