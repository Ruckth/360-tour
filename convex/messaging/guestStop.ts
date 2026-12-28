// What a guest's WhatsApp message means for our booking messages there (notifications). STOP, or WhatsApp's own stop
// button: no more of them; the chat keeps the message, the AI leaves it alone, and one short answer goes out.
// Anything else may be the answer to the last one.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery, maintenancePaused, type MutationCtx } from '../auth/model';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { runtimeEnv } from '../lib/env';
import { lineReply, whatsappReply, whatsappStop, whatsappStopSignal } from '../notifications/model';
import { whatsappAddressFields, whatsappText } from '../shared/richMessages';
import { resolveWhatsAppAccount } from '../shared/socialAccounts';
import { patchSessionAfterMessages } from './adminChatMetadata';
import { awaitingGuestYes } from './burst';
import { array, object, string, type InboundEvent } from './channels/adapter';
import { graphSend, graphUrl } from './channels/graphClient';
import { normalizeWhatsAppPhone } from './channels/whatsapp';
import { recordProviderMessages } from './deliveryStatus';

/** Meta lets us answer freely for 24 hours after a guest's message; one delayed on the way may be older. */
const ANSWER_WITHIN_MS = 23 * 60 * 60_000;

function senderOf(event: InboundEvent) {
  const phone = normalizeWhatsAppPhone(event.recipientPhone) ?? normalizeWhatsAppPhone(event.recipient);
  return { phone, ...(event.recipient === phone ? {} : { userId: event.recipient }) };
}

/** The AI has just asked "Shall I book it?" (or cancel it): a time in the guest's next line may be about that. */
function awaitsYesNow(session: Doc<'conversations'>, now: number) {
  const asked = [session.pendingBookingQuote, session.pendingServiceQuote, session.pendingCancellation, session.pendingServiceCancellation, ...(session.pendingServiceQuotes?.items ?? [])].map((item) => item?.createdAt ?? 0);
  return awaitingGuestYes(session) && now - Math.max(...asked) < 60 * 60_000;
}

/**
 * The booking message a guest's WhatsApp or LINE message comes after, and whether it answers what that asked, which only staff
 * can use. Not while staff have the chat, who read it anyway; nor a time said to the AI's own "Shall I book it?".
 */
export async function replyFromGuest(ctx: MutationCtx, event: InboundEvent, session: Doc<'conversations'>, now: number) {
  if (event.eventType !== 'message' || event.standby || !event.recipient) return null;
  const at = event.eventTimestamp ?? now;
  const reply = session.channel === 'line'
    ? await lineReply(ctx, { lineUserId: event.recipient, sessionId: session._id, text: event.messageText }, at)
    : await whatsappReply(ctx, { ...senderOf(event), text: event.messageText }, at);
  return reply && { about: reply.about, forStaff: !session.aiPaused && (reply.answer === 'sure' || (reply.answer === 'maybe' && !awaitsYesNow(session, now))) };
}

/** Whether this message is a guest's STOP that the chat must not answer. Notes it, and sends the one answer. */
export async function stopFromGuest(ctx: MutationCtx, event: InboundEvent, session: Doc<'conversations'> | null, now: number): Promise<boolean> {
  if (event.eventType !== 'message' || event.standby || event.attachments?.length || !event.recipient) return false;
  const stop = await whatsappStop(ctx, { text: event.messageText, ...senderOf(event), chatPhone: session?.visitorPhone }, now);
  if (!stop) return false;
  if (stop.reply && session && now - (event.eventTimestamp ?? now) < ANSWER_WITHIN_MS) {
    await ctx.scheduler.runAfter(0, internal.messaging.guestStop.answer, { sessionId: session._id, text: stop.reply });
  }
  return true;
}

/** Read when it is sent: a scheduled step carries no number. */
export const answerTo = internalQuery({
  args: { sessionId: v.id('conversations') },
  returns: v.union(v.null(), v.object({ recipient: v.string(), accountId: v.optional(v.string()) })),
  handler: async (ctx, { sessionId }) => {
    const session = await ctx.db.get(sessionId);
    return session?.channelRecipientId ? { recipient: session.channelRecipientId, ...(session.channelAccountId ? { accountId: session.channelAccountId } : {}) } : null;
  },
});

/** Sent once: without an answer from Meta it may have arrived, and the stop holds either way. */
export const answer = internalAction({
  args: { sessionId: v.id('conversations'), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId, text }): Promise<null> => {
    const to: { recipient: string; accountId?: string } | null = await ctx.runQuery(internal.messaging.guestStop.answerTo, { sessionId });
    const account = to && resolveWhatsAppAccount(to.accountId, runtimeEnv());
    if (!to || !account?.ok) return null;
    const sent = await graphSend(graphUrl('whatsapp', runtimeEnv(), `${account.pathId}/messages`), account.token,
      { messaging_product: 'whatsapp', recipient_type: 'individual', ...whatsappAddressFields(to.recipient), ...whatsappText(text) });
    if (sent.state === 'sent') await ctx.runMutation(internal.messaging.guestStop.answered, { sessionId, text, providerMessageIds: sent.providerMessageIds ?? [] });
    return null;
  },
});

/** Staff see the answer in the chat. It opens nothing and closes nothing. */
export const answered = internalMutation({
  args: { sessionId: v.id('conversations'), text: v.string(), providerMessageIds: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { sessionId, text, providerMessageIds }) => {
    if (!await ctx.db.get(sessionId)) return null;
    const timestamp = Date.now();
    await ctx.db.insert('messages', { sessionId, role: 'assistant', content: text, timestamp });
    await patchSessionAfterMessages(ctx, sessionId, { addedMessages: 1, latestMessageAt: timestamp, fromAdmin: true });
    // Without the message: an answer that did not arrive is nothing for staff to do.
    await recordProviderMessages(ctx, sessionId, providerMessageIds);
    return null;
  },
});

type Signal = { phone?: string; userId?: string; at: number };
/** `user_preferences` in a signed webhook: who stopped messages from this business in WhatsApp itself. "Resume" there is not a yes to us. */
export function stopSignals(body: unknown): Signal[] {
  const changes = array(object(body).entry).flatMap(entry => array(object(entry).changes)).map(object).filter(change => change.field === 'user_preferences');
  return changes.flatMap(change => array(object(change.value).user_preferences)).map(object).flatMap(entry => {
    const phone = normalizeWhatsAppPhone(string(entry.wa_id)), userId = string(entry.user_id), seconds = Number(entry.timestamp);
    if (entry.value !== 'stop' || (!phone && !userId)) return [];
    // Whole seconds: the end of that second, so that a yes given within it does not win.
    return [{ ...(phone ? { phone } : {}), ...(userId ? { userId } : {}), at: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 + 999 : Date.now() }];
  });
}

export const signalled = internalMutation({
  args: { signals: v.array(v.object({ phone: v.optional(v.string()), userId: v.optional(v.string()), at: v.number() })) },
  returns: v.null(),
  handler: async (ctx, { signals }) => {
    if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: Meta sends it again
    for (const { at, ...sender } of signals) await whatsappStopSignal(ctx, sender, at);
    return null;
  },
});
