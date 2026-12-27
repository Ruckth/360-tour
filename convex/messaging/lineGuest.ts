// What a guest's LINE means for our booking messages there (notifications): STOP, and blocking our account.
// Both end them; a STOP also gets one short answer, and the AI leaves it alone.
import { v } from 'convex/values';
import { internalAction, internalMutation, maintenancePaused, type MutationCtx } from '../auth/model';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { lineStop } from '../notifications/model';
import { patchSessionAfterMessages } from './adminChatMetadata';
import { array, number, object, string, type InboundEvent } from './channels/adapter';

/** Whether this message is a guest's STOP that the chat must not answer. Notes it, and sends the one answer. */
export async function lineStopFromGuest(ctx: MutationCtx, event: InboundEvent, sessionId: Id<'conversations'>, now: number): Promise<boolean> {
  if (event.eventType !== 'message' || event.standby || event.attachments?.length || !event.recipient) return false;
  const stop = await lineStop(ctx, { text: event.messageText, lineUserId: event.recipient, sessionId }, now);
  if (!stop) return false;
  if (stop.reply && event.replyToken) {
    await ctx.scheduler.runAfter(0, internal.messaging.lineGuest.answer, { sessionId, replyToken: event.replyToken, text: stop.reply, ...(event.accountId ? { accountId: event.accountId } : {}) });
  }
  return true;
}

/** Sent once. Staff see it in the chat when LINE took it; it opens nothing and closes nothing. */
export const answer = internalAction({
  args: { sessionId: v.id('conversations'), replyToken: v.string(), accountId: v.optional(v.string()), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId, ...reply }): Promise<null> => {
    if (await ctx.runAction(internal.notifications.lineGuest.answer, reply)) await ctx.runMutation(internal.messaging.lineGuest.answered, { sessionId, text: reply.text });
    return null;
  },
});

export const answered = internalMutation({
  args: { sessionId: v.id('conversations'), text: v.string() },
  returns: v.null(),
  handler: async (ctx, { sessionId, text }) => {
    if (!await ctx.db.get(sessionId)) return null;
    const timestamp = Date.now();
    await ctx.db.insert('messages', { sessionId, role: 'assistant', content: text, timestamp });
    await patchSessionAfterMessages(ctx, sessionId, { addedMessages: 1, latestMessageAt: timestamp, fromAdmin: true });
    return null;
  },
});

/** `unfollow` events of a signed LINE webhook: who blocked our account, and when. */
export function lineUnfollows(body: unknown) {
  const accountId = string(object(body).destination);
  return array(object(body).events).map(object).flatMap(event => {
    const source = object(event.source), lineUserId = string(source.userId), at = number(event.timestamp);
    return event.type === 'unfollow' && source.type === 'user' && lineUserId ? [{ lineUserId, ...(accountId ? { accountId } : {}), at: at ?? Date.now() }] : [];
  });
}

export const unfollowed = internalMutation({
  args: { signals: v.array(v.object({ lineUserId: v.string(), accountId: v.optional(v.string()), at: v.number() })) },
  returns: v.null(),
  handler: async (ctx, { signals }) => {
    if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: LINE sends it again
    for (const signal of signals) await ctx.runMutation(internal.notifications.lineGuest.blocked, signal);
    return null;
  },
});
