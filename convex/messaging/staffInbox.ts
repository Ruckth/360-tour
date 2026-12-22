// Staff-owned channel inbox (email now, SMS via channels/sms.ts). Inbound messages only reach staff:
// no channelEvents are written, so the AI worker can never dispatch a reply on these channels.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { adminAction, canAccessResortDesk, internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { latestGuestId } from './inboxState';
import { acceptStaffInbound, recordStaffInbound } from './staffIngress';
import { refuse } from '../shared/refuse';
// Same-domain callers (e.g. the SMS pilot) may import the plain helpers from here too.
export { acceptStaffInbound, recordStaffInbound } from './staffIngress';
import {
  EmailFetchError, createReplyToken, fetchReceivedEmail, fetchSentEmail, isResendId, normalizeReceivedEmail, outboundRefKey, replyAlias,
  resortRecipient, rfcMessageId, sendEmailReply, sentPairMatches, threadIdFromRefKey, threadRefKey, tokenRefKey,
} from './channels/email';
import { sendSmsReply } from './channels/sms';
import { sessionWithLiveSmsConsent } from './channels/smsConsent';
import { staffChannelReplyBlocked, type StaffChannel } from './channels/staff';
import { flags, runtimeEnv } from '../lib/env';

const MAX_FETCH_ATTEMPTS = 6;
/** One worker owns a claimed row for this long; the row's own watchdog reclaims it after a crash. */
const INBOUND_LEASE_MS = 2 * 60_000;
const RESUME_BATCH = 50;
/**
 * Resend allows 10 API requests a second per team, shared by every key and by outbound mail, with no burst
 * allowance. A resume therefore starts its fetches about 4 a second, and the next page only after this
 * page's last fetch plus a gap.
 */
const RESUME_FETCH_SPACING_MS = 250;
const RESUME_PAGE_GAP_MS = 10_000;
const OUTBOUND_LOOKUP_ATTEMPTS = 5;

const inboundEnabled = () => flags.emailChannelInbound();
const reclaimable = (row: Doc<'staffChannelInbound'>, now: number) =>
  row.status === 'pending' && row.nextAttemptAt <= now && !(row.leaseExpiresAt !== undefined && row.leaseExpiresAt > now);

async function addRef(ctx: MutationCtx, channel: StaffChannel, refKey: string, sessionId: Id<'conversations'>) {
  const existing = await ctx.db.query('staffChannelRefs').withIndex('by_channel_and_refKey', q => q.eq('channel', channel).eq('refKey', refKey)).first();
  if (!existing) await ctx.db.insert('staffChannelRefs', { channel, refKey, sessionId, createdAt: Date.now() });
}

function emailRef(ctx: QueryCtx, refKey: string) {
  return ctx.db.query('staffChannelRefs').withIndex('by_channel_and_refKey', q => q.eq('channel', 'email').eq('refKey', refKey)).first();
}

async function refSession(ctx: MutationCtx, refKey: string) {
  const ref = await emailRef(ctx, refKey);
  return ref ? await ctx.db.get(ref.sessionId) : null;
}

// ---------- Email ingress (HTTP handler lives in staffIngress.ts) ----------

export const acceptEmail = internalMutation({
  args: { emailId: v.string(), accountAddress: v.string() },
  handler: async (ctx, args) => {
    if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: provider / webhook
    const inboundId = await acceptStaffInbound(ctx, { channel: 'email', providerKey: args.emailId, accountAddress: args.accountAddress });
    if (inboundId) {
      await ctx.scheduler.runAfter(0, internal.messaging.staffInbox.fetchEmail, { inboundId });
      return true;
    }
    // A redelivered webhook re-kicks a row a crash left pending; the claim still decides whether it may run.
    const existing = await ctx.db.query('staffChannelInbound')
      .withIndex('by_channel_and_providerKey', q => q.eq('channel', 'email').eq('providerKey', args.emailId)).unique();
    if (existing && reclaimable(existing, Date.now())) await ctx.scheduler.runAfter(0, internal.messaging.staffInbox.fetchEmail, { inboundId: existing._id });
    return false;
  },
});

/**
 * Claims one attempt under a lease and schedules that row's watchdog for when the lease ends. A crashed
 * at-most-once action or a failed record therefore leaves a reclaimable pending row, without a global cron.
 * Disabled inbound or maintenance leaves the row untouched; `resumePendingEmail` picks it up afterwards.
 */
export const claimInbound = internalMutation({
  args: { inboundId: v.id('staffChannelInbound') },
  handler: async (ctx, { inboundId }) => {
    const row = await ctx.db.get(inboundId);
    const now = Date.now();
    if (!row || row.channel !== 'email' || !reclaimable(row, now) || maintenancePaused() || !inboundEnabled()) return null;
    if (row.attempts >= MAX_FETCH_ATTEMPTS) {
      await ctx.db.patch(row._id, { status: 'failed', leaseExpiresAt: undefined, error: row.error ?? 'Processing did not finish', updatedAt: now });
      return null;
    }
    await ctx.db.patch(row._id, { attempts: row.attempts + 1, leaseExpiresAt: now + INBOUND_LEASE_MS, updatedAt: now });
    await ctx.scheduler.runAfter(INBOUND_LEASE_MS, internal.messaging.staffInbox.fetchEmail, { inboundId });
    return { providerKey: row.providerKey };
  },
});

export const fetchEmail = internalAction({
  args: { inboundId: v.id('staffChannelInbound') },
  handler: async (ctx, { inboundId }) => {
    const row = await ctx.runMutation(internal.messaging.staffInbox.claimInbound, { inboundId });
    if (!row) return;
    let email;
    try {
      email = normalizeReceivedEmail(await fetchReceivedEmail(row.providerKey, runtimeEnv()));
    } catch (error) {
      const retryable = error instanceof EmailFetchError ? error.retryable : true;
      await ctx.runMutation(internal.messaging.staffInbox.inboundFailed, { inboundId, retryable, error: error instanceof Error ? error.message : 'Email could not be read' });
      return;
    }
    if (!email) {
      await ctx.runMutation(internal.messaging.staffInbox.inboundFailed, { inboundId, retryable: false, error: 'Email has no valid sender address', rejected: true });
      return;
    }
    try {
      await ctx.runMutation(internal.messaging.staffInbox.recordEmail, { inboundId, email });
    } catch {
      // Never log guest content. If this also fails, the watchdog reclaims the row when the lease ends.
      await ctx.runMutation(internal.messaging.staffInbox.inboundFailed, { inboundId, retryable: true, error: 'Email could not be recorded' });
    }
  },
});

export const inboundFailed = internalMutation({
  args: { inboundId: v.id('staffChannelInbound'), retryable: v.boolean(), error: v.string(), rejected: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.inboundId);
    if (!row || row.status !== 'pending') return;
    // `attempts` was already counted by the claim.
    const now = Date.now();
    const error = args.error.slice(0, 300);
    if (args.retryable && row.attempts < MAX_FETCH_ATTEMPTS) {
      // Up to 50% jitter on the backoff, so rows that failed together (a 429 burst) don't retry together.
      // The 30-minute ceiling applies after the jitter.
      const backoff = 15_000 * 4 ** (Math.max(1, row.attempts) - 1);
      const delay = Math.min(30 * 60_000, Math.round(backoff * (1 + Math.random() / 2)));
      await ctx.db.patch(row._id, { nextAttemptAt: now + delay, leaseExpiresAt: undefined, error, updatedAt: now });
      await ctx.scheduler.runAfter(delay, internal.messaging.staffInbox.fetchEmail, { inboundId: row._id });
    } else {
      await ctx.db.patch(row._id, { status: args.rejected ? 'rejected' : 'failed', leaseExpiresAt: undefined, error, updatedAt: now });
    }
  },
});

/** Whether inbound email is switched on (EMAIL_CHANNEL_INBOUND_ENABLED). */
export const emailInboundEnabled = () => inboundEnabled();

const dueRows = (ctx: Pick<QueryCtx, 'db'>, until: number) => ctx.db.query('staffChannelInbound')
  .withIndex('by_status_and_nextAttemptAt', q => q.eq('status', 'pending').lte('nextAttemptAt', until));

/**
 * Waiting inbound emails a resume would restart now, counted up to `cap`. `more`: the scan stopped at the cap.
 * `oldestAt` (when the oldest of them arrived) and `failedBefore` (how many had a fetch fail) cover the rows read.
 */
export async function countWaitingEmail(ctx: Pick<QueryCtx, 'db'>, cap = 500) {
  const now = Date.now();
  const rows = await dueRows(ctx, now).take(cap + 1);
  const waiting = rows.filter(row => row.channel === 'email' && reclaimable(row, now));
  const oldestAt = waiting.reduce<number | null>((oldest, row) => (oldest === null || row.createdAt < oldest ? row.createdAt : oldest), null);
  return { count: Math.min(waiting.length, cap), more: rows.length > cap, oldestAt, failedBefore: waiting.filter(row => row.attempts > 0).length };
}

/**
 * Re-kicks one page of due email rows (due at or before `until`), their fetches spaced 250 ms apart. Kicked
 * rows stay pending until their fetch claims them, so a caller resuming in several runs passes the page
 * cursor back with the same `until`, and starts the next page after `nextPageAfterMs`: each row is kicked at
 * most once per resume and fetches never bunch up. Callers check maintenance and the inbound switch.
 */
export async function resumeWaitingEmailBatch(ctx: MutationCtx, { until, cursor }: { until: number; cursor: string | null }) {
  const page = await dueRows(ctx, until).paginate({ cursor, numItems: RESUME_BATCH });
  const now = Date.now();
  let resumed = 0;
  for (const row of page.page) {
    if (row.channel !== 'email' || !reclaimable(row, now)) continue;
    await ctx.scheduler.runAfter(resumed * RESUME_FETCH_SPACING_MS, internal.messaging.staffInbox.fetchEmail, { inboundId: row._id });
    resumed++;
  }
  return { resumed, isDone: page.isDone, continueCursor: page.continueCursor, nextPageAfterMs: resumed * RESUME_FETCH_SPACING_MS + RESUME_PAGE_GAP_MS };
}

/** Operator recovery after re-enabling inbound or ending maintenance: re-kicks up to 50 due rows per run. */
export const resumePendingEmail = internalMutation({
  args: {},
  returns: v.number(),
  handler: async ctx => {
    if (maintenancePaused() || !inboundEnabled()) return 0;
    return (await resumeWaitingEmailBatch(ctx, { until: Date.now(), cursor: null })).resumed;
  },
});

const inboundEmailValidator = v.object({
  sender: v.string(), name: v.optional(v.string()), recipients: v.array(v.string()), subject: v.string(), content: v.string(),
  messageId: v.optional(v.string()), threadIds: v.array(v.string()), senderVerified: v.boolean(), authFailed: v.boolean(),
});

/**
 * Threads only when the sender is the conversation's own address on the same resort address AND either the
 * private Reply-To token matches or (DMARC-verified) References point at that thread. Every reference key is
 * scoped to that resort+guest pair, so a spoofed From or copied References can never reach another guest's
 * conversation, and the same Message-ID at an independent resort is a different key.
 */
export const recordEmail = internalMutation({
  args: { inboundId: v.id('staffChannelInbound'), email: inboundEmailValidator },
  handler: async (ctx, { inboundId, email }) => {
    const row = await ctx.db.get(inboundId);
    if (!row || row.status !== 'pending') return null;
    const recipient = resortRecipient(email.recipients, runtimeEnv());
    // The fetched resource must still be addressed (direct To/Cc) to the address the signed webhook was accepted for.
    if (!recipient || recipient.address !== row.accountAddress) {
      await ctx.db.patch(row._id, { status: 'rejected', leaseExpiresAt: undefined, error: 'Email recipient does not match this resort address', updatedAt: Date.now() });
      return null;
    }
    const resort = row.accountAddress;
    const owns = (session: Doc<'conversations'> | null): session is Doc<'conversations'> => !!session && session.channel === 'email'
      && session.visitorEmail === email.sender && session.staffChannelAddress === resort;
    let thread: Doc<'conversations'> | null = null;
    if (!email.authFailed && recipient.token) {
      const session = await refSession(ctx, tokenRefKey(resort, email.sender, recipient.token));
      if (owns(session)) thread = session;
    }
    if (!thread && email.senderVerified) {
      for (const id of [...email.threadIds].reverse()) {
        const session = await refSession(ctx, threadRefKey(resort, email.sender, id));
        if (owns(session)) { thread = session; break; }
      }
    }
    const replyToken = createReplyToken();
    const content = thread ? email.content || '(empty email)' : `Subject: ${email.subject}\n\n${email.content || '(empty email)'}`;
    const { sessionId, messageId } = await recordStaffInbound(ctx, row._id, {
      sessionId: thread?._id, visitorId: `email:${email.sender}`, staffChannelAddress: resort,
      contact: { email: email.sender, ...(email.name ? { name: email.name } : {}) },
      content, timestamp: Date.now(), searchText: email.subject,
      ...(thread ? {} : { conversationFields: { emailThread: { subject: email.subject, replyToken, senderVerified: email.senderVerified } } }),
    });
    await ctx.db.patch(row._id, { leaseExpiresAt: undefined });
    if (!thread) await addRef(ctx, 'email', tokenRefKey(resort, email.sender, replyToken), sessionId);
    // Only a verified sender's own Message-ID can later link a reply chain to this conversation.
    if (email.messageId && email.senderVerified) await addRef(ctx, 'email', threadRefKey(resort, email.sender, email.messageId), sessionId);
    return { sessionId, messageId };
  },
});

// ---------- Outbound Message-ID (so a reply that only references our email still threads) ----------

/** Records an accepted send's Resend id. Its RFC Message-ID arrives later (GET /emails/{id} or `email.sent`). */
export const recordOutboundEmail = internalMutation({
  args: { requestId: v.string(), resendId: v.string() },
  handler: async (ctx, { requestId, resendId }) => {
    if (!isResendId(resendId)) return;
    const attempt = await ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', requestId)).unique();
    if (attempt?.status !== 'sent') return;
    const session = await ctx.db.get(attempt.sessionId);
    if (session?.channel !== 'email') return;
    await addRef(ctx, 'email', outboundRefKey(resendId), session._id);
    await ctx.scheduler.runAfter(10_000, internal.messaging.staffInbox.resolveOutboundMessageId, { resendId, attempt: 1 });
  },
});

export const outboundPending = internalQuery({
  args: { resendId: v.string() },
  handler: async (ctx, { resendId }) => !!(await emailRef(ctx, outboundRefKey(resendId))),
});

/**
 * Stores the RFC Message-ID for a pending send, only when the provider names exactly the resort→guest pair
 * this conversation already trusts. Unknown ids (another deployment or resort on the account) are ignored.
 */
export const recordOutboundMessageId = internalMutation({
  args: { resendId: v.string(), messageId: v.string(), from: v.optional(v.string()), to: v.array(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: provider / webhook
    const ref = await emailRef(ctx, outboundRefKey(args.resendId));
    if (!ref) return false;
    const session = await ctx.db.get(ref.sessionId);
    const messageId = rfcMessageId(args.messageId);
    if (!session || session.channel !== 'email' || !session.staffChannelAddress || !session.visitorEmail || !messageId) return false;
    const pair = { resortAddress: session.staffChannelAddress, guestAddress: session.visitorEmail };
    if (!sentPairMatches(args, pair)) return false;
    await addRef(ctx, 'email', threadRefKey(pair.resortAddress, pair.guestAddress, messageId), session._id);
    await ctx.db.delete(ref._id);
    return true;
  },
});

/** Read-only lookup with bounded retries. It never sends, so a failure here cannot duplicate a reply. */
export const resolveOutboundMessageId = internalAction({
  args: { resendId: v.string(), attempt: v.number() },
  handler: async (ctx, { resendId, attempt }) => {
    if (maintenancePaused() || !(await ctx.runQuery(internal.messaging.staffInbox.outboundPending, { resendId }))) return;
    let retry = true;
    try {
      const sent = await fetchSentEmail(resendId, runtimeEnv());
      if (sent.messageId) {
        await ctx.runMutation(internal.messaging.staffInbox.recordOutboundMessageId, { resendId, messageId: sent.messageId, from: sent.from, to: sent.to });
        return;
      }
    } catch (error) {
      retry = !(error instanceof EmailFetchError) || error.retryable;
    }
    // The `email.sent` webhook can still complete it; the Reply-To alias threads replies either way.
    if (retry && attempt < OUTBOUND_LOOKUP_ATTEMPTS) {
      await ctx.scheduler.runAfter(Math.min(30 * 60_000, 30_000 * 4 ** (attempt - 1)), internal.messaging.staffInbox.resolveOutboundMessageId, { resendId, attempt: attempt + 1 });
    }
  },
});

// ---------- Staff replies ----------

export const beginReplyDelivery = internalMutation({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const attempt = await ctx.db.query('adminReplyAttempts').withIndex('by_requestId', q => q.eq('requestId', requestId)).unique();
    if (!attempt) refuse('not_found', 'Reply request not found');
    const session = await ctx.db.get(attempt.sessionId);
    if (!session || (session.channel !== 'email' && session.channel !== 'sms')) refuse('refused', 'This reply is not for an email or SMS conversation');
    const identity = await ctx.auth.getUserIdentity();
    if (!identity?.email || identity.email.toLowerCase() !== attempt.adminEmail.toLowerCase()) refuse('refused', 'This reply belongs to another sender.');
    const turnChanged = attempt.replyToMessageId !== await latestGuestId(ctx, session);
    if (attempt.status === 'pending') {
      if (attempt.transportStartedAt !== undefined || session.inboxSendRequestId !== requestId)
        refuse('refused', 'This reply was already attempted. Check the conversation before sending again.');
      await ctx.db.patch(attempt._id, {transportStartedAt: Date.now()});
    }
    const effectiveSession = session.channel === 'sms' ? await sessionWithLiveSmsConsent(ctx, session) : session;
    const refs = session.channel === 'email'
      ? await ctx.db.query('staffChannelRefs').withIndex('by_sessionId', q => q.eq('sessionId', session._id)).order('desc').take(20) : [];
    return {
      status: attempt.status, turnChanged, adminEmail: attempt.adminEmail, content: attempt.content, session: effectiveSession,
      threadIds: refs.flatMap(ref => threadIdFromRefKey(ref.refKey) ?? []).reverse(),
    };
  },
});

/** Transport for staff-owned channels inside the existing claim → deliver → complete/fail pipeline. */
export const deliverReply = adminAction({
  args: { requestId: v.string() },
  handler: async (ctx, { requestId }): Promise<{ ok: true }> => {
    const reply = await ctx.runMutation(internal.messaging.staffInbox.beginReplyDelivery, { requestId });
    if (reply.status === 'sent') return { ok: true };
    if (reply.status !== 'pending' || reply.adminEmail.toLowerCase() !== ctx.admin.email.toLowerCase()) {
      refuse('refused', 'This reply was already attempted. Check the conversation before sending again.');
    }
    const fail = async (error: string) => {
      await ctx.runMutation(internal.messaging.adminReply.finishProviderSend, { requestId, error });
      throw new Error(error); // invariant-only: provider / webhook
    };
    if (reply.turnChanged) return await fail('A new guest message arrived. Read it before sending this reply.');
    const { session } = reply;
    const blocked = staffChannelReplyBlocked(session, runtimeEnv(), reply.content);
    if (blocked) return await fail(blocked);
    if (session.channel === 'sms') {
      try {
        await sendSmsReply({
          requestId,
          to: session.visitorPhone ?? '',
          from: session.staffChannelAddress ?? '',
          text: reply.content,
          session,
          env: runtimeEnv(),
        });
      } catch (error) {
        return await fail(error instanceof Error ? error.message : 'SMS delivery failed.');
      }
      await ctx.runMutation(internal.messaging.adminReply.finishProviderSend, { requestId });
      return { ok: true };
    }
    const result = await sendEmailReply({
      from: session.staffChannelAddress!, to: session.visitorEmail!, replyTo: replyAlias(session.staffChannelAddress!, session.emailThread!.replyToken),
      subject: session.emailThread!.subject, text: reply.content, threadIds: reply.threadIds,
    }, requestId, runtimeEnv());
    if (result.state !== 'sent') return await fail(result.reason);
    await ctx.runMutation(internal.messaging.adminReply.finishProviderSend, { requestId });
    if (result.id) {
      // Threading metadata only. The email is already sent and the attempt is complete; a failure here must
      // never surface as a send error that could invite a resend.
      try { await ctx.runMutation(internal.messaging.staffInbox.recordOutboundEmail, { requestId, resendId: result.id }); } catch { /* Reply-To alias still threads. */ }
    }
    return { ok: true };
  },
});
