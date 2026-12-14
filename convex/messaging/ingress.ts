// invariant-only: plain Errors here are webhook ingress invariants. User-facing refusals use shared/refuse.
import { parseLineIntentFromPostback } from '../shared/conciergeCopy';
import { initialInboxProjection, patchChannelEvent, insertChannelEvent } from './inboxProjection';
import { internalMutation, httpAction, type ActionCtx, type MutationCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { v } from 'convex/values';
import { adapters } from './channels';
import { inboundValidator, socialChannel, type InboundEvent, type SocialChannel } from './channels/adapter';
import { buildAdminSearchText } from './adminChatMetadata';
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

async function resolveOrCreateSocialSession(
  ctx: MutationCtx,
  channel: SocialChannel,
  event: InboundEvent,
  now: number,
): Promise<Id<'conversations'>> {
  const recipient = event.recipient!;
  const accountId = event.accountId;
  const recipientPhone = channel === 'whatsapp'
    ? (normalizeWhatsAppPhone(event.recipientPhone) ?? normalizeWhatsAppPhone(recipient))
    : undefined;
  const profileName = event.profileName?.trim() || undefined;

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
      const usable = !!event.recipient && event.eventType !== 'unsupported' && (event.eventType === 'follow' || !!event.messageText);
      const sessionId = usable ? await resolveOrCreateSocialSession(ctx, channel, event, now) : undefined;
      let userMessageId;
      const explicitCallback =
        (channel === 'line' || channel === 'facebook' || channel === 'instagram') &&
        (event.eventType === 'postback' || event.eventType === 'message') &&
        parseLineIntentFromPostback(event.postbackData) === 'contact';
      if (sessionId && event.messageText) userMessageId = await recordGuest(ctx, sessionId, event.messageText.slice(0, 2000), event.eventTimestamp ?? now, explicitCallback);
      const eventId = await insertChannelEvent(ctx, { channel, ...event, ...(sessionId ? { sessionId } : {}), ...(userMessageId ? { userMessageId } : {}),
        arrivedAt: now, status: usable ? 'received' : 'ignored', processingStartedAt: now, createdAt: now, updatedAt: now, attempts: 0, nextAttemptAt: now,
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
