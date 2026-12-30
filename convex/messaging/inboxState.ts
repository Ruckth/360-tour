import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { refuse } from '../shared/refuse';

export const replyOutcomeValidator = v.union(
  v.literal("answered"),
  v.literal("awaiting_guest"),
  v.literal("needs_staff"),
);

export type ReplyOutcome = "answered" | "awaiting_guest" | "needs_staff";

export function inboxNeedsStaff(
  session: Doc<"conversations">,
  latest: Doc<"messages"> | null,
) {
  if (session.inboxState) return session.inboxState === "needs_staff";
  return (
    latest?.role === "user" && latest._id !== session.settledGuestMessageId
  );
}

export async function latestGuestId(
  ctx: QueryCtx | MutationCtx,
  session: Doc<"conversations">,
) {
  if (session.latestGuestMessageId) return session.latestGuestMessageId;
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_session", (q) => q.eq("sessionId", session._id))
    .order("desc")
    .take(100);
  return recent.find((message) => message.role === "user")?._id;
}

export async function guestReceived(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
  messageId: Id<"messages">,
  /** `attention`: media only staff can act on; `handoff`: another app owns the thread (Messenger standby); `staff`: the AI is off for this chat app. */
  staffOnly: false | "attention" | "handoff" | "staff" = false,
) {
  const session = await ctx.db.get(sessionId);
  if (!session || session.latestGuestMessageId === messageId) return;
  const needsStaff = !!(staffOnly || session.aiPaused || session.inboxHandoff || session.staffAttentionMessageId);
  await ctx.db.patch(sessionId, {
    latestGuestMessageId: messageId,
    adminStatus: undefined,
    resolvedAt: undefined,
    archivedAt: undefined,
    inboxState: needsStaff ? "needs_staff" : "processing",
    inboxReason: needsStaff ? "staff_reply" : "answering",
    ...(staffOnly === "attention" ? { staffAttentionMessageId: messageId } : {}),
    ...(staffOnly === "handoff" ? { inboxHandoff: true } : {}),
    resolutionSource: undefined,
    resolutionMessageId: undefined,
    inboxSendError: undefined,
  });
  if (!needsStaff)
    await ctx.scheduler.runAfter(60_000, internal.messaging.inboxLifecycle.expireAnswer, {
      sessionId,
      messageId,
    });
}

/**
 * The guest sees an acknowledgement only for the latest guest turn whose callback request was
 * recorded, while staff still owe that reply. A takeover or a failed send never sets the marker.
 */
export function handoffAccepted(session: Pick<Doc<"conversations">, "handoffAcceptedMessageId" | "latestGuestMessageId" | "inboxHandoff" | "inboxState">) {
  return !!session.handoffAcceptedMessageId && session.handoffAcceptedMessageId === session.latestGuestMessageId
    && session.inboxHandoff === true && session.inboxState === "needs_staff";
}

export async function staffNeeded(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
  replyToMessageId?: Id<"messages">,
) {
  const session = await ctx.db.get(sessionId);
  if (
    !session ||
    session.inboxState === "done" ||
    session.adminStatus === "archived" ||
    (replyToMessageId && session.latestGuestMessageId !== replyToMessageId)
  )
    return false;
  await ctx.db.patch(sessionId, {
    adminStatus: undefined,
    resolvedAt: undefined,
    archivedAt: undefined,
    inboxState: "needs_staff",
    inboxReason: "handoff",
    inboxHandoff: true,
    staffAttentionMessageId: undefined,
    handoffAcceptedMessageId: replyToMessageId ?? session.latestGuestMessageId,
    handoffPromisedHours: session.handoffAcceptedMessageId && session.handoffAcceptedMessageId === (replyToMessageId ?? session.latestGuestMessageId) && session.handoffPromisedHours !== undefined
      ? session.handoffPromisedHours : await ctx.runQuery(internal.catalog.adminProperties.callbackHours, {propertySlug: session.propertySlug, propertyId: session.propertyId}),
  });
  return true;
}

/** Provider acceptance / durable Web message, not generation or transcript insertion alone. */
export async function answerAccepted(
  ctx: MutationCtx,
  args: {
    sessionId: Id<"conversations">;
    replyToMessageId?: Id<"messages">;
    messageId?: Id<"messages">;
    source: "ai" | "staff";
    outcome: ReplyOutcome;
    requestId?: string;
  },
) {
  const session = await ctx.db.get(args.sessionId);
  if (!session) return;
  if (
    session.adminStatus === "archived" ||
    (args.source === "ai" &&
      (session.aiPaused || session.inboxState === "done"))
  )
    return;
  const latest = await latestGuestId(ctx, session);
  // A late reply cannot close or otherwise overwrite the work on a newer question.
  if (latest !== args.replyToMessageId) return;
  if (args.requestId && args.requestId !== session.inboxSendRequestId) return;
  const handoff =
    args.outcome === "needs_staff" ||
    (args.source === "ai" && session.inboxHandoff);
  const task = session.staffTask;
  // Media the guest sent earlier still waits for staff; the AI keeps answering text meanwhile.
  const attention = args.source === "ai" && !!session.staffAttentionMessageId;
  const done = !handoff && !task && !attention;
  await ctx.db.patch(args.sessionId, {
    answeredGuestMessageId: args.replyToMessageId,
    inboxState: handoff || attention ? "needs_staff" : task ? "processing" : "done",
    inboxReason: handoff ? "handoff" : attention ? "staff_reply" : task ? "follow_up" : args.outcome,
    staffAttentionMessageId: args.source === "staff" ? undefined : session.staffAttentionMessageId,
    inboxHandoff: handoff ? true : undefined,
    inboxSendError: undefined,
    adminStatus: done ? "resolved" : undefined,
    resolvedAt: done ? Date.now() : undefined,
    archivedAt: undefined,
    resolutionSource: done ? args.source : undefined,
    resolutionMessageId: done ? args.messageId : undefined,
    aiPaused: done ? (session.keepWithStaff || session.channel === "email" || session.channel === "sms" ? true : undefined) : handoff || task ? true : session.aiPaused,
    assignedAdminEmail:
      done && !session.keepWithStaff ? undefined : session.assignedAdminEmail,
  });
}

export async function sendFailed(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
  replyToMessageId: Id<"messages"> | undefined,
  error: string,
  requestId?: string,
  preservePriorResolution = false,
) {
  const session = await ctx.db.get(sessionId);
  if (!session || (await latestGuestId(ctx, session)) !== replyToMessageId)
    return;
  if (session.inboxState === "done" || session.adminStatus === "archived")
    return;
  if (
    !requestId &&
    (session.answeredGuestMessageId === replyToMessageId ||
      session.inboxReason === "sending")
  )
    return;
  if (requestId && session.inboxSendRequestId !== requestId) return;
  await ctx.db.patch(sessionId, {
    inboxState: "needs_staff",
    inboxReason: "send_failed",
    inboxSendError: error.slice(0, 300),
    adminStatus: undefined,
    ...(preservePriorResolution ? {} : {resolvedAt: undefined, resolutionSource: undefined}),
    aiPaused: true,
  });
}

/**
 * A reply the provider accepted and later reported as undelivered. Escalates only while that reply still closes
 * the current turn: no newer guest message, no newer transcript reply, no later resolution and no staff send in flight.
 */
export async function deliveryFailed(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
  sent: { messageId: Id<"messages">; replyToMessageId?: Id<"messages">; sentAt: number },
  error: string,
) {
  const session = await ctx.db.get(sessionId);
  if (!session || !sent.replyToMessageId || session.adminStatus === "archived" || session.inboxReason === "sending") return;
  if ((await latestGuestId(ctx, session)) !== sent.replyToMessageId) return;
  const newestReply = await ctx.db.query("messages")
    .withIndex("by_sessionId_and_role_and_timestamp", q => q.eq("sessionId", sessionId).eq("role", "assistant"))
    .order("desc").first();
  if (newestReply && newestReply._id !== sent.messageId) return;
  // A later resolution wins, unless it is this reply's own AI resolution ("finish without reply" keeps the old message id).
  if (session.resolvedAt !== undefined && session.resolvedAt >= sent.sentAt
    && (session.resolutionSource === "manual" || session.resolutionMessageId !== sent.messageId)) return;
  await ctx.db.patch(sessionId, {
    inboxState: "needs_staff",
    inboxReason: "send_failed",
    inboxSendError: error.slice(0, 300),
    adminStatus: undefined,
    resolvedAt: undefined,
    resolutionSource: undefined,
    resolutionMessageId: undefined,
    aiPaused: true,
  });
}

export async function finishWithoutReply(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
) {
  const session = await ctx.db.get(sessionId);
  if (!session) refuse("not_found", "Session not found");
  await ctx.db.patch(sessionId, {
    answeredGuestMessageId: await latestGuestId(ctx, session),
    inboxState: "done",
    inboxReason: "no_reply_needed",
    inboxHandoff: undefined,
    staffAttentionMessageId: undefined,
    staffTask: undefined,
    staffTaskDueAt: undefined,
    staffTaskRevision: (session.staffTaskRevision ?? 0) + 1,
    adminStatus: "resolved",
    resolvedAt: Date.now(),
    archivedAt: undefined,
    resolutionSource: "manual",
    inboxSendError: undefined,
    inboxSendRequestId: undefined,
    aiPaused: session.keepWithStaff || session.channel === "email" || session.channel === "sms" ? true : undefined,
    assignedAdminEmail: session.keepWithStaff
      ? session.assignedAdminEmail
      : undefined,
  });
}

/** Explicit ownership changes may not bypass a pending send, follow-up or handoff. */
export async function changeStaffOwnership(
  ctx: MutationCtx,
  sessionId: Id<"conversations">,
  email: string,
  args: { paused?: boolean; keep?: boolean },
) {
  const session = await ctx.db.get(sessionId);
  if (!session) refuse("not_found", "Session not found");
  const staffOnly = session.channel === "email" || session.channel === "sms";
  if (staffOnly && args.paused === false) refuse("refused", "The desk handles replies on this channel.");
  const keep = args.keep ?? session.keepWithStaff;
  const blocked = !!(
    session.staffTask ||
    session.inboxHandoff ||
    session.inboxReason === "sending" ||
    keep
  );
  if (args.paused === false && blocked)
    refuse("refused",
      "Complete the follow-up, handoff or pending reply and release Keep with staff before resuming AI.",
    );
  const paused =
    args.paused ??
    (blocked || (session.inboxState !== "done" && !!session.aiPaused));
  const needsReply =
    paused &&
    session.inboxState !== "done" &&
    !session.staffTask &&
    !session.inboxHandoff &&
    session.inboxReason !== "sending" &&
    session.inboxReason !== "send_failed";
  await ctx.db.patch(sessionId, {
    keepWithStaff: keep ? true : undefined,
    aiPaused: staffOnly || paused ? true : undefined,
    assignedAdminEmail: paused ? email : undefined,
    ...(needsReply
      ? {
          inboxState: "needs_staff" as const,
          inboxReason: "staff_reply" as const,
        }
      : {}),
  });
}

/** A second tab must not replace the request that owns an unfinished channel send. */
export async function assertNoPendingStaffSend(
  ctx: MutationCtx,
  session: Doc<"conversations">,
) {
  const requestId = session.inboxSendRequestId;
  if (!requestId) return;
  const attempt = await ctx.db.query("adminReplyAttempts")
    .withIndex("by_requestId", q => q.eq("requestId", requestId)).unique();
  if (attempt?.status === "pending") refuse("refused", "A staff reply is pending. Wait for confirmation before changing it.");
}
