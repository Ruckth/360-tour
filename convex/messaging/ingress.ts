// invariant-only: plain Errors here are webhook ingress invariants. User-facing refusals use shared/refuse.
import { parseLineIntentFromPostback } from '../shared/conciergeCopy';
import { initialInboxProjection, patchChannelEvent, insertChannelEvent } from './inboxProjection';
import { internalMutation, httpAction, type ActionCtx, type MutationCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { v } from 'convex/values';
import { adapters } from './channels';
import { inboundContent, inboundValidator, likeOnly, socialChannel, stickerOnly, type InboundEvent, type SocialChannel } from './channels/adapter';
import { recordStaffEcho } from './channelEchoes';
import { queueStaffAlert } from './staffRequests';
import { buildAdminSearchText, patchSessionAfterMessages } from './adminChatMetadata';
import { currentClaim } from './model';
import { recordGuest, scheduleNext } from './pipeline';
import { quietDelay, signalTypingNow } from './burst';
import { consumeChatAdmission } from './chatAdmission';
import { accountPropertyPatch } from './accountProperties';
import { channelEnv } from '../lib/env';
import { DELIVERY_UPDATE_BATCH, deliveryUpdates } from './deliveryStatus';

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
    // A number change may come with the new phone; keep it unless another thread is keyed to that number.
    const phone = event.recipientPhone;
    const phoneTaken = phone ? await byRecipient(phone) : null;
    const visitorPhone = phone && (!phoneTaken || phoneTaken._id === current._id) ? phone : undefined;
    await ctx.db.patch(current._id, { channelRecipientId: next,
      ...(visitorPhone ? { visitorPhone, adminSearchText: buildAdminSearchText({ ...current, visitorPhone }) } : {}) });
    return;
  }
  await ctx.db.patch(current._id, { inboxState: 'needs_staff', adminStatus: undefined, resolvedAt: undefined, archivedAt: undefined });
  await queueStaffAlert(ctx, current._id,
    `WhatsApp changed this guest's user ID to one that already has another conversation (${next}). New messages go to that conversation; review and link the two.`);
}

async function recordGuestAcknowledgement(ctx: MutationCtx, sessionId: Id<'conversations'>, content: string, timestamp: number) {
  const messageId = await ctx.db.insert('messages', { sessionId, role: 'user', content, timestamp, ack: true });
  await patchSessionAfterMessages(ctx, sessionId, { addedMessages: 1, latestMessageAt: timestamp, lastSeenAt: Date.now() });
  // A new chat that holds only a 👍 has nothing to answer: it lands in Done.
  const session = await ctx.db.get(sessionId);
  if (session && !session.latestGuestMessageId && session.inboxState === 'processing') {
    await ctx.db.patch(sessionId, { inboxState: 'done', inboxReason: 'no_reply_needed', adminStatus: 'resolved', resolvedAt: Date.now() });
  }
  return messageId;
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
        if (event.eventType === 'echo') {
          const session = event.recipient ? await findSocialSession(ctx, channel, event) : null;
          if (session) await recordStaffEcho(ctx, channel, event, session);
        } else if (channel === 'whatsapp') await rotateWhatsAppUserId(ctx, event);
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
      if (sessionId && content) {
        const timestamp = event.eventTimestamp ?? now;
        // A sticker in an ongoing chat (or a 👍 opening one) is kept in the transcript without opening or reopening it.
        const ack = stickerOnly(event) && (likeOnly(event) || !!(await ctx.db.get(sessionId))?.latestGuestMessageId);
        userMessageId = ack
          ? await recordGuestAcknowledgement(ctx, sessionId, content, timestamp)
          : await recordGuest(ctx, sessionId, content.slice(0, 2000), timestamp, usable && explicitCallback, usable ? false : event.standby ? 'handoff' : 'attention');
      }
      // P1-4: a plain text line waits out the quiet window so a quick burst becomes one turn.
      const quiet = usable ? quietDelay(event) : 0;
      const eventId = await insertChannelEvent(ctx, { ...row, ...(content ? { messageText: content } : {}), ...(sessionId ? { sessionId } : {}), ...(userMessageId ? { userMessageId } : {}),
        nextAttemptAt: now + quiet, status: usable ? 'received' : 'ignored', ...(recordable && !usable ? { replyMode: 'ignored' as const } : {}),
      });
      if (usable) {
        // Social ingress must remain durable even when admission is exhausted. The worker records that failure for staff.
        await ctx.scheduler.runAfter(quiet, internal.messaging.worker.run, { eventId });
        if (quiet) await signalTypingNow(ctx, eventId);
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
    let events, receipts;
    try {
      const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
      events = await adapter.normalize(body);
      receipts = deliveryUpdates(channel, body);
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
    // A WhatsApp user ID change joins its old and new IDs in one group, so it rebinds before either ID's messages run.
    const groupOf = new Map<string, string>();
    const find = (key: string): string => {
      const parent = groupOf.get(key);
      return parent && parent !== key ? find(parent) : key;
    };
    for (const event of persistable) {
      if (event.eventType === 'user_id_change' && event.recipient && event.previousRecipient) {
        groupOf.set(find(event.recipient), find(event.previousRecipient));
      }
    }
    const senderGroups = new Map<string, InboundEvent[]>();
    for (const event of persistable) {
      const groupKey = event.recipient ? find(event.recipient) : '__unaddressed__';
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
    // Delivery receipts run after the guest events (fewer write conflicts on the same conversation),
    // in small batches, and never become channelEvents rows.
    for (let i = 0; channel !== 'line' && i < receipts.length; i += DELIVERY_UPDATE_BATCH) {
      try {
        await ctx.runMutation(internal.messaging.deliveryStatus.apply, { channel, updates: receipts.slice(i, i + DELIVERY_UPDATE_BATCH) });
      } catch {
        failed++;
      }
    }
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
