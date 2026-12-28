import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { sendFailed } from './inboxState';

/**
 * Past this the watchdog escalates even while a social turn still claims to run (a stuck worker, a paused deployment).
 * Two generations plus a few retries fit well inside it.
 */
const MAX_SOCIAL_ANSWER_MS = 5 * 60_000;
/** A retry further off than this (a provider asking to wait minutes) leaves the guest waiting too long: staff take it, as before. */
const MAX_RETRY_WAIT_MS = 2 * 60_000;
/** The recovery cron's interval: a lapsed lease is reclaimed within it. */
const RECOVERY_SLACK_MS = 60_000;

/**
 * How long to wait before checking again while the social turn answering this message is still alive: claimed,
 * or waiting for a retry it was scheduled. The worker's claim and reconcile own escalation for such a turn (its
 * retries end in reconciliation, which hands the chat to staff). Null when no turn is running for it.
 * The message's own event owns the turn: a burst or a mid-generation hand-over makes the newest line the owner.
 */
async function liveTurnWait(ctx: MutationCtx, sessionId: Id<'conversations'>, messageId: Id<'messages'>) {
  const events = await ctx.db.query('channelEvents').withIndex('by_userMessageId', q => q.eq('userMessageId', messageId)).take(5);
  const turn = events.find(event => event.sessionId === sessionId);
  if (!turn || turn.channel === 'web' || !turn.attempts) return null;
  const message = await ctx.db.get(messageId);
  if (!message || Date.now() - message._creationTime > MAX_SOCIAL_ANSWER_MS) return null;
  if (turn.status === 'processing') return Math.max(0, (turn.leaseExpiresAt ?? 0) - Date.now()) + RECOVERY_SLACK_MS;
  const retryIn = (turn.nextAttemptAt ?? 0) - Date.now();
  if (turn.status === 'received' && retryIn <= MAX_RETRY_WAIT_MS) return Math.max(0, retryIn) + RECOVERY_SLACK_MS;
  return null;
}

/** A crashed/timed-out generation must not remain “AI is answering” forever. */
export const expireAnswer = internalMutation({
  args: { sessionId: v.id("conversations"), messageId: v.id("messages") },
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    if (
      session?.latestGuestMessageId === args.messageId &&
      session.inboxReason === "answering"
    ) {
      const wait = await liveTurnWait(ctx, args.sessionId, args.messageId);
      if (wait !== null) {
        await ctx.scheduler.runAfter(wait, internal.messaging.inboxLifecycle.expireAnswer, args);
        return null;
      }
      await sendFailed(
        ctx,
        args.sessionId,
        args.messageId,
        "The automatic reply did not finish. A staff reply is needed.",
      );
    }
    return null;
  },
});

export const expireStaffSend = internalMutation({
  args: { requestId: v.string() },
  handler: async (ctx, args) => {
    const attempt = await ctx.db
      .query("adminReplyAttempts")
      .withIndex("by_requestId", (q) => q.eq("requestId", args.requestId))
      .unique();
    if (!attempt || attempt.status !== "pending") return null;
    const error =
      "Reply confirmation timed out. Check the channel before resending.";
    await sendFailed(
      ctx,
      attempt.sessionId,
      attempt.replyToMessageId,
      error,
      attempt.requestId,
      !!attempt.followUpMode,
    );
    await ctx.db.patch(attempt._id, {
      status: "failed",
      error,
      completedAt: Date.now(),
    });
    return null;
  },
});
