// P1-4 burst coalescing. Guests often split one question over several quick messages: the newest
// line answers them all in one turn once the guest has paused for the quiet window.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalAction, internalQuery } from '../auth/model';
import { readEnv } from '../lib/env';
import { maintenancePaused } from '../lib/maintenance';
import { detectReplyLocale } from '../shared/conciergeCopy';
import { isGuestConfirmation } from '../shared/guestIntent';
import type { InboundEvent, SocialChannel } from './channels/adapter';
import { startLineLoadingIndicator } from './channels/line';
import { startMetaTypingIndicator } from './channels/metaSignals';
import { chatAdmissionOpen } from './chatAdmission';
import { LEASE_MS, nextEvent } from './pipeline';
import { patchChannelEvent } from './inboxProjection';
import { burstText } from './burstText';
import { dropDraftUnknownQuestion } from '../concierge/model';

/** Shorter than one AI reply takes, so with an early draft (./earlyDraft) the wait costs the guest nothing. */
const DEFAULT_QUIET_MS = 2_000;
/** LINE reply tokens are short-lived, so the window stays well inside them. */
const MAX_QUIET_MS = 10_000;
/** Lines one turn answers at most, so all of them fit the turn's 10-message history. */
const MAX_BURST = 6;
/** A run that wakes before its time (scheduler jitter, clock skew) sleeps at least this long again. */
const MIN_RESCHEDULE_MS = 50;

let warnedInvalidQuiet = false;

/** The Convex env var `QUIET_MS`: unset means 2000, `0` turns coalescing off, anything else invalid also means off. */
function quietMs() {
  const raw = readEnv('QUIET_MS')?.trim();
  if (!raw) return DEFAULT_QUIET_MS;
  const value = Number(raw);
  if (Number.isFinite(value) && value >= 0) return Math.min(value, MAX_QUIET_MS);
  if (!warnedInvalidQuiet) console.warn('QUIET_MS must be a number of milliseconds (0 turns it off); burst coalescing is off');
  warnedInvalidQuiet = true;
  return 0;
}

/** How long a new social event waits before its turn may start. Only plain text lines wait. */
export function quietDelay(event: Pick<InboundEvent, 'eventType' | 'messageText' | 'postbackData'>) {
  return event.eventType === 'message' && !!event.messageText && !event.postbackData ? quietMs() : 0;
}

/** A proposal or cancellation waits for the guest's yes: every line must then be its own turn. */
export function awaitingGuestYes(session: Doc<'conversations'>) {
  return !!((session.pendingBookingQuote && !session.pendingBookingQuote.bookingId) || session.pendingServiceQuotes?.items.length
    || session.pendingServiceQuote || session.pendingCancellation || session.pendingServiceCancellation);
}

/** A guest's plain text line (a caption with media counts), not a yes and not the line whose callback staff accepted. */
function plainLine(event: Doc<'channelEvents'>, session: Doc<'conversations'>) {
  return event.channel !== 'web' && event.eventType === 'message' && !event.postbackData && !!event.userMessageId && event.arrivedAt !== undefined
    && event.userMessageId !== session.handoffAcceptedMessageId && !isGuestConfirmation(event.messageText ?? '');
}

/**
 * A plain text line no turn has started on. Postbacks, follows, web messages, claimed turns, a guest's yes and
 * the line whose callback request staff accepted never fold; nor do media-only, sticker and standby lines,
 * which are stored `ignored`. Any of them ends a burst.
 */
function coalescable(event: Doc<'channelEvents'>, session: Doc<'conversations'>) {
  return event.status === 'received' && plainLine(event, session) && !event.attempts && event.claimToken === undefined
    && event.admittedAt === undefined && !event.toolResults?.length && event.responseText === undefined
    && event.dispatchState === undefined && event.deliveryStartedAt === undefined;
}

/** The unanswered text lines from the session's head on that one turn would answer, oldest first. */
export async function waitingBurst(ctx: MutationCtx, head: Doc<'channelEvents'>, session: Doc<'conversations'>) {
  // Every event of the chat from the head on, whatever its status: a photo, sticker or standby line is
  // stored `ignored` and must still end the burst, so the texts on either side stay in order.
  const queued = await ctx.db.query('channelEvents')
    .withIndex('by_channel_and_sessionId', q => q.eq('channel', head.channel).eq('sessionId', session._id).gte('_creationTime', head._creationTime))
    .take(MAX_BURST);
  const end = queued.findIndex(row => !coalescable(row, session));
  return end < 0 ? queued : queued.slice(0, end);
}

/**
 * Whether this run owns the session's next turn, and which older lines that turn answers too.
 * Returns null when it does not. With `QUIET_MS=0`, outside a text burst, or while the guest owes a yes,
 * only the head runs (the old rule). Inside a burst, a run for an older line defers to the newest line,
 * which runs once its own window has passed.
 */
export async function turnOwnership(ctx: MutationCtx, event: Doc<'channelEvents'>, session: Doc<'conversations'> | null): Promise<Doc<'channelEvents'>[] | null> {
  const head = event.sessionId ? await nextEvent(ctx, event.sessionId) : null;
  if (session && quietMs() > 0 && head?.status === 'received' && !awaitingGuestYes(session) && coalescable(event, session)) {
    const burst = await waitingBurst(ctx, head, session);
    const newest = burst[burst.length - 1];
    if (newest && burst.some(row => row._id === event._id)) {
      const wait = (newest.nextAttemptAt ?? 0) - Date.now();
      if (newest._id === event._id) {
        if (wait <= 0) return burst.slice(0, -1);
        // Woke early: sleep again until the window ends, never leaving the burst to the recovery cron.
        await ctx.scheduler.runAfter(Math.max(MIN_RESCHEDULE_MS, wait), internal.messaging.worker.run, { eventId: event._id });
        return null;
      }
      // Inside the window the newest line's own run is pending. Past it, that run already came while
      // an earlier turn was in progress, so hand the turn on now.
      if (wait <= 0) await ctx.scheduler.runAfter(0, internal.messaging.worker.run, { eventId: newest._id });
      return null;
    }
  }
  if (head?._id === event._id) return [];
  // A line accepted with a window whose run finds it is not next (QUIET_MS switched off mid-burst) must not
  // leave the burst to the recovery cron: the next line's own run may already have been spent deferring.
  const waited = event.status === 'received' && !event.attempts && (event.nextAttemptAt ?? 0) > (event.arrivedAt ?? Infinity);
  if (waited && head?.status === 'received' && (head.nextAttemptAt ?? 0) <= Date.now()) {
    await ctx.scheduler.runAfter(0, internal.messaging.worker.run, { eventId: head._id });
  }
  return null;
}

/**
 * The newest line's language when it has words; otherwise the whole burst's, so a Thai first line
 * followed by "20-22/12" is still a Thai turn while "Can you answer in English please?" switches to English.
 */
export function burstLocale(folded: Doc<'channelEvents'>[], event: Doc<'channelEvents'>) {
  const newest = event.messageText ?? '';
  return detectReplyLocale(/\p{L}/u.test(newest) ? newest : [...folded, event].map(line => line.messageText ?? '').join('\n'));
}

/** The Convex env var `LATE_REGENERATE`: on unless it is `0`, `off` or `false`. Coalescing off (`QUIET_MS=0`) turns it off too. */
export function lateRegenerateOn() {
  const raw = readEnv('LATE_REGENERATE')?.trim().toLowerCase();
  return raw !== '0' && raw !== 'off' && raw !== 'false' && quietMs() > 0;
}

/**
 * LINE reply tokens are single-use and valid for one minute after the webhook arrives
 * (https://developers.line.biz/en/reference/messaging-api/#send-reply-message). A hand-over answers with the new
 * owner's token after a second generation (up to 20 s) and dispatch, so an older line keeps the draft instead.
 */
const LINE_HANDOVER_MAX_AGE_MS = 15_000;

/**
 * P2-6: guest lines that came in while this turn was generating, before anything was prepared or sent, take the
 * turn over so one regenerated reply answers them all. Called by `prepareDispatch` in the same transaction that
 * would save the draft, so a line is either folded here or left for its own turn, never both.
 *
 * Only a plain text turn whose generation wrote nothing hands over: every booking, hold, cancellation or
 * preparation tool records itself in `toolResults` first. A turn hands over at most once (`lateRegeneratedAt`
 * marks the new owner), and only within the P1-4 limit of six lines a turn. As in a burst, the newest line owns
 * the turn: the claim, lease, attempt count, admission and holding-reply reservation move to it, so the
 * regeneration spends no admission and the folded lines never get turns of their own.
 * Returns the new owner, or null to send the draft as generated.
 */
export async function handOverToLateLines(ctx: MutationCtx, event: Doc<'channelEvents'>, session: Doc<'conversations'>) {
  // A yes owed at claim counts too: a read tool (a service needing its duration) may have cleared the proposal since.
  if (!lateRegenerateOn() || event.status !== 'processing' || event.sessionId !== session._id || session.aiPaused || !plainLine(event, session)
    || event.lateRegeneratedAt !== undefined || event.toolResults?.length || event.responseText !== undefined
    || event.dispatchState !== undefined || event.deliveryStartedAt !== undefined || event.awaitingYesAtClaim || awaitingGuestYes(session)) return null;
  const room = MAX_BURST - 1 - (event.coalescedCount ?? 0);
  if (room <= 0) return null;
  // Every event after this one, whatever its status: a photo, sticker, standby line or postback ends the run of lines.
  // (Echoes are stored without a session, so they never appear here; a staff echo pauses the AI instead.)
  const after = await ctx.db.query('channelEvents')
    .withIndex('by_channel_and_sessionId', q => q.eq('channel', event.channel).eq('sessionId', session._id).gt('_creationTime', event._creationTime))
    .take(room);
  const end = after.findIndex(row => !coalescable(row, session));
  const late = end < 0 ? after : after.slice(0, end);
  const owner = late[late.length - 1];
  const now = Date.now();
  if (!owner || (owner.channel === 'line' && (!owner.replyToken || now - (owner.arrivedAt ?? 0) > LINE_HANDOVER_MAX_AGE_MS))) return null;
  const folded = [event, ...late.slice(0, -1)];
  for (const line of folded) {
    await patchChannelEvent(ctx, line._id, { status: 'coalesced', processedAt: now, updatedAt: now, claimToken: undefined, leaseExpiresAt: undefined });
  }
  const locale = /\p{L}/u.test(owner.messageText ?? '') || !event.locale ? burstLocale(folded, owner) : event.locale;
  const patch = { status: 'processing' as const, claimToken: event.claimToken, leaseExpiresAt: now + LEASE_MS, attempts: event.attempts,
    draft: undefined, admittedAt: event.admittedAt, coalescedCount: (event.coalescedCount ?? 0) + late.length, lateRegeneratedAt: now, updatedAt: now,
    ...(locale ? { locale } : {}), ...(event.holdingReplyReservedAt !== undefined ? { holdingReplyReservedAt: event.holdingReplyReservedAt } : {}) };
  await patchChannelEvent(ctx, owner._id, patch);
  // The discarded draft may have recorded its question for staff; only the regenerated turn's record stays. Rows
  // from before this attempt started (its claim set the lease) belong to earlier turns and stay.
  const draftQuestion = await burstText(ctx, event) ?? event.messageText;
  if (draftQuestion && event.leaseExpiresAt !== undefined) await dropDraftUnknownQuestion(ctx, session._id, draftQuestion, event.leaseExpiresAt - LEASE_MS);
  // The owner's own recovery path, as a claim schedules; the old event's pending runs find it coalesced.
  await ctx.scheduler.runAfter(LEASE_MS + 1, internal.messaging.worker.run, { eventId: owner._id });
  console.info(JSON.stringify({ event: 'late_regenerate', channel: event.channel, sessionId: session._id, from: event._id, to: owner._id, lines: late.length }));
  return { ...owner, ...patch };
}

/** The guest sees typing at once, not after the quiet window: once per waiting burst, for its first line. */
export async function signalTypingNow(ctx: MutationCtx, eventId: Id<'channelEvents'>) {
  const event = await ctx.db.get(eventId);
  if (!event?.sessionId || !event.recipient || (event.channel === 'line' && event.sourceType && event.sourceType !== 'user')) return;
  if ((await nextEvent(ctx, event.sessionId))?._id !== event._id) return;
  await ctx.scheduler.runAfter(0, internal.messaging.burst.signalTyping, { eventId: event._id });
}

/** Rechecked when the signal goes out: the line still waits, the AI still owns the chat and could reply. */
export const typingTarget = internalQuery({
  args: { eventId: v.id('channelEvents') },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (maintenancePaused() || event?.status !== 'received' || !event.sessionId || !event.recipient || event.channel === 'web') return null;
    const session = await ctx.db.get(event.sessionId);
    if (!session || session.aiPaused || !await chatAdmissionOpen(ctx, session._id)) return null;
    return { channel: event.channel as SocialChannel, recipient: event.recipient, eventKey: event.eventKey, accountId: event.accountId };
  },
});

export const signalTyping = internalAction({
  args: { eventId: v.id('channelEvents') },
  returns: v.null(),
  handler: async (ctx, { eventId }) => {
    const target = await ctx.runQuery(internal.messaging.burst.typingTarget, { eventId });
    if (!target) return null;
    const { channel, recipient, eventKey, accountId } = target;
    // Covers only the window; the admitted turn starts the longer indicator.
    if (channel === 'line') await startLineLoadingIndicator(recipient, { loadingSeconds: Math.ceil(quietMs() / 1000), accountId });
    else await startMetaTypingIndicator(channel, recipient, { accountId, eventKey });
    return null;
  },
});
