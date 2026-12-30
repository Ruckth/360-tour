import { patchChannelEvent } from './inboxProjection';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { maintenancePaused } from '../lib/maintenance';
import { patchSessionAfterMessages } from './adminChatMetadata';
import { guestReceived, sendFailed } from './inboxState';
import { asksForStaff, queueStaffAlert } from './staffRequests';
import type { MessageAbout } from '../shared/notifications/types';
import { refuse } from '../shared/refuse';

export const LEASE_MS = 60_000;

export const MAX_ATTEMPTS = 4;

/** `staffOnly`: no AI turn follows (media without text, an answer to a question of ours, Messenger standby, a chat app set to staff only), so the message waits for staff. */
export async function recordGuest(ctx: MutationCtx, sessionId: Id<'conversations'>, content: string, timestamp = Date.now(), explicitCallback = false, staffOnly: false | 'attention' | 'handoff' | 'staff' = false, about?: MessageAbout) {
  const messageId = await ctx.db.insert('messages', { sessionId, role: 'user', content, timestamp, ...(about ? { about } : {}) });
  await patchSessionAfterMessages(ctx, sessionId, { addedMessages: 1, latestMessageAt: timestamp, lastSeenAt: Date.now() });
  await guestReceived(ctx, sessionId, messageId, staffOnly);
  if (explicitCallback || asksForStaff(content)) {
    const accepted = await queueStaffAlert(ctx, sessionId, content, messageId);
    if (explicitCallback && !accepted) refuse('refused', 'The callback request could not be recorded.');
  }
  return messageId;
}

export async function nextEvent(ctx: QueryCtx, sessionId: Id<'conversations'>) {
  // Two bounded indexed heads, rather than scanning a growing conversation transcript.
  const [processing, received] = await Promise.all(['processing', 'received'].map(status => ctx.db.query('channelEvents')
    .withIndex('by_sessionId_and_status_and_createdAt', q => q.eq('sessionId', sessionId).eq('status', status as 'processing' | 'received')).first()));
  if (!processing) return received;
  if (!received) return processing;
  return processing._creationTime <= received._creationTime ? processing : received;
}

export async function scheduleNext(ctx: MutationCtx, sessionId?: Id<'conversations'>) {
  if (!sessionId || maintenancePaused()) return;
  const next = await nextEvent(ctx, sessionId);
  if (next) await ctx.scheduler.runAfter(Math.max(0, (next.nextAttemptAt ?? 0) - Date.now()), internal.messaging.worker.run, { eventId: next._id });
}

export async function reconcile(ctx: MutationCtx, event: Doc<'channelEvents'>, reason: string) {
  await patchChannelEvent(ctx, event._id, { status: 'reconciliation', dispatchState: event.deliveryStartedAt ? 'uncertain' : event.dispatchState,
    error: reason, processedAt: Date.now(), updatedAt: Date.now(), claimToken: undefined, leaseExpiresAt: undefined });
  if (event.sessionId) {
    await sendFailed(ctx, event.sessionId, event.userMessageId, reason);
    // Surface uncertainty even when a later queued question is the latest guest message.
    await ctx.db.patch(event.sessionId, { aiPaused: true, inboxState: 'needs_staff', inboxReason: 'send_failed', inboxSendError: reason });
  }
  await scheduleNext(ctx, event.sessionId);
}
