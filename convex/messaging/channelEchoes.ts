import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { splitInstagramStaffReply } from '../shared/adminReply';
import { eventReplyLocale } from '../shared/conciergeLocale';
import { HOLDING_REPLY_COUNT, HOLDING_REPLY_LOCALES, holdingReply } from '../shared/holdingReplyCopy';
import type { ReplyCard } from '../shared/replyCards';
import { metaReplyMessages, metaTextMessages, richReplyFallback } from '../shared/richMessages';
import { patchSessionAfterMessages } from './adminChatMetadata';
import { inboundContent, type InboundEvent, type SocialChannel } from './channels/adapter';
import { answerAccepted, latestGuestId } from './inboxState';

const DESK_REPLY_LOOKBACK_MS = 10 * 60_000;
/** Meta automations (instant reply, away message, Business AI) answer within seconds of the guest; a person rarely does. */
const AUTOMATED_ECHO_MS = 5_000;

const normalized = (text: string) => text.replace(/\r\n/g, '\n').trim();
const holdingReplyLines = new Set(HOLDING_REPLY_LOCALES.flatMap(locale =>
  Array.from({ length: HOLDING_REPLY_COUNT }, (_, i) => normalized(holdingReply(locale, i)))));

/** The text parts of an AI reply exactly as the sender splits them, including the plain-text card fallback. */
function aiReplyParts(channel: 'facebook' | 'instagram', event: Doc<'channelEvents'>): string[] {
  if (!event.responseText) return [];
  let card: ReplyCard | undefined;
  try {
    card = event.responseCardJson ? JSON.parse(event.responseCardJson) as ReplyCard : undefined;
  } catch {
    card = undefined;
  }
  return [...metaReplyMessages(channel, event.responseText, card, eventReplyLocale(event)), ...metaTextMessages(channel, richReplyFallback(event.responseText, card))]
    .flatMap(message => 'text' in message ? [normalized(message.text)] : []);
}

/**
 * Our own send seen as an echo. Provider message IDs settle it once a send is recorded: any AI, holding, desk or
 * follow-up send in `providerMessages`, or a recent turn's channel event. Before the record, and on
 * Instagram (whose echoes carry no app_id), the echo text must equal one part we are sending or just sent.
 * WhatsApp `smb_message_echoes` only ever carry WhatsApp Business app sends.
 */
async function isOwnSend(ctx: MutationCtx, channel: SocialChannel, sessionId: Id<'conversations'>, event: InboundEvent) {
  const mid = event.eventKey.startsWith('message:') ? event.eventKey.slice('message:'.length) : undefined;
  if (mid && channel !== 'line' && await ctx.db.query('providerMessages')
    .withIndex('by_channel_and_providerMessageId', q => q.eq('channel', channel).eq('providerMessageId', mid)).first()) return true;
  const recent = await ctx.db.query('channelEvents')
    .withIndex('by_channel_and_sessionId', q => q.eq('channel', channel).eq('sessionId', sessionId)).order('desc').take(20);
  if (mid && recent.some(row => row.providerMessageIds?.includes(mid))) return true;
  if (channel !== 'facebook' && channel !== 'instagram') return false;
  const text = event.messageText ? normalized(event.messageText) : undefined;
  if (text && recent.some(row => row.dispatchState === 'sending' && aiReplyParts(channel, row).includes(text))) return true;
  if (event.appId) return false;
  if (event.attachments?.some(attachment => attachment.type === 'template')) return true;
  if (!text) return false;
  if (holdingReplyLines.has(text)) return true;
  const since = Date.now() - DESK_REPLY_LOOKBACK_MS;
  const attempts = await ctx.db.query('adminReplyAttempts').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).order('desc').take(10);
  return attempts.some(attempt => attempt.createdAt >= since && splitInstagramStaffReply(attempt.content).map(normalized).includes(text));
}

/**
 * A reply written in a Meta app (Business Suite, Page Inbox, Instagram, WhatsApp Business) is a staff takeover:
 * recorded like a desk reply, and the AI stays paused so an in-flight turn is withheld. It answers the guest message
 * it followed, so a late or retried echo never closes a newer question.
 */
export async function recordStaffEcho(ctx: MutationCtx, channel: SocialChannel, event: InboundEvent, session: Doc<'conversations'>) {
  const content = inboundContent(event);
  if (!content) return;
  if (await isOwnSend(ctx, channel, session._id, event)) {
    if (event.appId) console.warn(`META_APP_ID looks wrong: an echo from Meta app ${event.appId} matches our own ${channel} send.`);
    return;
  }
  const timestamp = event.eventTimestamp ?? Date.now();
  // The newest guest question when the echo followed it; otherwise the last one before the echo. Stickers are not questions.
  const latestId = await latestGuestId(ctx, session);
  const latest = latestId ? await ctx.db.get(latestId) : null;
  const repliedTo = latest && latest.timestamp <= timestamp ? latest : (await ctx.db.query('messages')
    .withIndex('by_sessionId_and_role_and_timestamp', q => q.eq('sessionId', session._id).eq('role', 'user').lte('timestamp', timestamp))
    .order('desc').take(20)).find(message => !message.ack) ?? null;
  const messageId = await ctx.db.insert('messages', { sessionId: session._id, role: 'assistant', source: 'staff_native',
    replyToMessageId: repliedTo?._id, content: content.slice(0, 2000), timestamp });
  await patchSessionAfterMessages(ctx, session._id, { addedMessages: 1, latestMessageAt: timestamp, fromAdmin: true });
  // The automation window runs from the guest's last message of any kind (a 👍 can trigger an instant reply too).
  const lastGuestMessage = await ctx.db.query('messages')
    .withIndex('by_sessionId_and_role_and_timestamp', q => q.eq('sessionId', session._id).eq('role', 'user').lte('timestamp', timestamp))
    .order('desc').first();
  const staffActive = !!(session.aiPaused || session.assignedAdminEmail || session.inboxReason === 'sending');
  if (lastGuestMessage && !staffActive && timestamp - lastGuestMessage.timestamp < AUTOMATED_ECHO_MS) return;
  if (repliedTo?._id === latestId) {
    await answerAccepted(ctx, { sessionId: session._id, replyToMessageId: repliedTo?._id, messageId, source: 'staff', outcome: 'answered' });
    await ctx.db.patch(session._id, { aiPaused: true });
    return;
  }
  // The newest guest message is still open: the AI stops, so it waits for staff.
  await ctx.db.patch(session._id, { aiPaused: true,
    ...(session.inboxState === 'processing' && session.inboxReason === 'answering' ? { inboxState: 'needs_staff' as const, inboxReason: 'staff_reply' as const } : {}) });
}
