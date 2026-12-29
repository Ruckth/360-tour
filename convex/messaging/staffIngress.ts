// invariant-only: plain Errors here are webhook ingress invariants. User-facing refusals use shared/refuse.
// Plain ingress for staff-owned channels (email, SMS). No registrations: http.ts reaches this through messaging/model.ts.
// Inbound messages only reach staff; no channelEvents are written, so the AI worker can never answer them.
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { ActionCtx, MutationCtx } from '../_generated/server';
import { buildAdminSearchText, chatPhoneFields } from './adminChatMetadata';
import { initialInboxProjection } from './inboxProjection';
import { recordGuest } from './pipeline';
import { accountPropertyPatch } from './accountProperties';
import { receivedEvent, resortRecipient, returnedEvent, sentEvent, verifyResendWebhook } from './channels/email';
import type { StaffChannel } from './channels/staff';
import { runtimeEnv } from '../lib/env';

/** Persists one verified provider message exactly once. Returns null for a duplicate delivery. */
export async function acceptStaffInbound(ctx: MutationCtx, args: { channel: StaffChannel; providerKey: string; accountAddress: string }) {
  const existing = await ctx.db.query('staffChannelInbound')
    .withIndex('by_channel_and_providerKey', q => q.eq('channel', args.channel).eq('providerKey', args.providerKey)).unique();
  if (existing) return null;
  const now = Date.now();
  return await ctx.db.insert('staffChannelInbound', { ...args, status: 'pending', attempts: 0, nextAttemptAt: now, createdAt: now, updatedAt: now });
}

export type StaffInboundTurn = {
  sessionId?: Id<'conversations'>;
  visitorId: string;
  contact: { email?: string; phone?: string; name?: string };
  staffChannelAddress: string;
  content: string;
  timestamp: number;
  searchText?: string;
  conversationFields?: Partial<Doc<'conversations'>>;
};

/** Records the guest turn on a staff-only conversation (existing thread or a new one) and marks the row recorded. */
export async function recordStaffInbound(ctx: MutationCtx, inboundId: Id<'staffChannelInbound'>, turn: StaffInboundTurn) {
  const row = await ctx.db.get(inboundId);
  if (!row || row.status !== 'pending') throw new Error('Inbound message is not pending');
  const now = Date.now();
  let sessionId = turn.sessionId;
  const existing = sessionId ? await ctx.db.get(sessionId) : null;
  // The resort address the signed delivery was accepted for scopes the conversation when nothing more specific has.
  const explicitProperty = turn.conversationFields?.propertyId || turn.conversationFields?.propertySlug;
  const property = explicitProperty ? {} : await accountPropertyPatch(ctx, existing, row.channel, row.accountAddress);
  if (sessionId) {
    // Staff own these channels even if someone resumed AI; never let guestReceived schedule an automatic answer.
    await ctx.db.patch(sessionId, { aiPaused: true, ...property, ...turn.conversationFields });
  } else {
    const fields = {
      channel: row.channel, visitorId: turn.visitorId, staffChannelAddress: turn.staffChannelAddress,
      ...(turn.contact.email ? { visitorEmail: turn.contact.email } : {}),
      ...(turn.contact.phone ? { visitorPhone: turn.contact.phone } : {}),
      ...(turn.contact.name ? { visitorName: turn.contact.name } : {}),
      visitorContactHandle: turn.contact.email ?? turn.contact.phone,
    };
    sessionId = await ctx.db.insert('conversations', {
      ...initialInboxProjection(now), ...fields, ...property, ...turn.conversationFields, aiPaused: true,
      lastSeenAt: now, createdAt: now, messageCount: 0, adminSortAt: now,
      ...chatPhoneFields(fields),
      adminSearchText: `${buildAdminSearchText(fields)} ${turn.searchText ?? ''}`.trim().slice(0, 8000),
    });
  }
  const messageId = await recordGuest(ctx, sessionId, turn.content, turn.timestamp);
  await ctx.db.patch(inboundId, { status: 'recorded', sessionId, messageId, updatedAt: now });
  return { sessionId, messageId };
}

export async function handleEmailWebhook(ctx: Pick<ActionCtx, 'runMutation'>, request: Request, env = runtimeEnv()) {
  // Inbound mail switched off: acknowledge and drop, so Resend does not retry or flag the endpoint. Only what
  // became of our own emails is still read then, and only from a signed delivery.
  const off = env.EMAIL_CHANNEL_INBOUND_ENABLED !== '1';
  const refused = (message: string, status: number) => off ? Response.json({ ok: true, processed: 0 }) : new Response(message, { status });
  if (!env.RESEND_INBOUND_WEBHOOK_SECRET) return refused('Email webhook is not configured', 503);
  const raw = await request.text();
  if (raw.length > 256_000) return refused('Payload too large', 413);
  if (!await verifyResendWebhook(raw, request.headers, env.RESEND_INBOUND_WEBHOOK_SECRET)) return refused('Invalid signature', 401);
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return refused('Invalid JSON', 400); }
  const returned = returnedEvent(body);
  if (returned) {
    try {
      const known = await ctx.runMutation(internal.bookings.guestEmailDelivery.cameBack, returned);
      return Response.json({ ok: true, processed: known ? 1 : 0 });
    } catch {
      return new Response('Could not persist delivery', { status: 503 });
    }
  }
  if (off) return Response.json({ ok: true, processed: 0 });
  const sent = sentEvent(body);
  if (sent) {
    // Only ids of our own pending sends are stored, and only for the resort→guest pair already on that conversation.
    try {
      const stored = await ctx.runMutation(internal.messaging.staffInbox.recordOutboundMessageId, { resendId: sent.emailId, messageId: sent.messageId, from: sent.from, to: sent.to });
      return Response.json({ ok: true, processed: stored ? 1 : 0 });
    } catch {
      return new Response('Could not persist delivery', { status: 503 });
    }
  }
  const event = receivedEvent(body);
  if (!event) return Response.json({ ok: true, processed: 0 });
  const recipient = resortRecipient(event.recipients, env);
  // Mail for an address this deployment does not own is acknowledged and not stored.
  if (!recipient) return Response.json({ ok: true, processed: 0 });
  try {
    const accepted = await ctx.runMutation(internal.messaging.staffInbox.acceptEmail, { emailId: event.emailId, accountAddress: recipient.address });
    return Response.json({ ok: true, processed: accepted ? 1 : 0 });
  } catch {
    // Never log raw payloads or guest content.
    return new Response('Could not persist delivery', { status: 503 });
  }
}
