// P1-4 burst coalescing. Guests often split one question over several quick messages: the newest
// line answers them all in one turn once the guest has paused for the quiet window.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalAction, internalQuery } from '../auth/model';
import { readEnv } from '../lib/env';
import { maintenancePaused } from '../lib/maintenance';
import { detectReplyLocale, isGuestConfirmation } from '../shared/conciergeCopy';
import type { InboundEvent, SocialChannel } from './channels/adapter';
import { startLineLoadingIndicator } from './channels/line';
import { startMetaTypingIndicator } from './channels/metaSignals';
import { chatAdmissionOpen } from './chatAdmission';
import { nextEvent } from './pipeline';

const DEFAULT_QUIET_MS = 2_500;
/** LINE reply tokens are short-lived, so the window stays well inside them. */
const MAX_QUIET_MS = 10_000;
/** Lines one turn answers at most, so all of them fit the turn's 10-message history. */
const MAX_BURST = 6;
/** A run that wakes before its time (scheduler jitter, clock skew) sleeps at least this long again. */
const MIN_RESCHEDULE_MS = 50;

let warnedInvalidQuiet = false;

/** The Convex env var `QUIET_MS`: unset means 2500, `0` turns coalescing off, anything else invalid also means off. */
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
function awaitingGuestYes(session: Doc<'conversations'>) {
  return !!((session.pendingBookingQuote && !session.pendingBookingQuote.bookingId) || session.pendingServiceQuotes?.items.length
    || session.pendingServiceQuote || session.pendingCancellation || session.pendingServiceCancellation);
}

/**
 * A plain text line no turn has started on (a caption with media counts: the guest wrote it). Postbacks,
 * follows, web messages, claimed turns, a guest's yes and the line whose callback request staff accepted
 * never fold; nor do media-only, sticker and standby lines, which are stored `ignored`. Any of them ends a burst.
 */
function coalescable(event: Doc<'channelEvents'>, session: Doc<'conversations'>) {
  return event.status === 'received' && event.channel !== 'web' && event.eventType === 'message' && !event.postbackData
    && !!event.userMessageId && event.arrivedAt !== undefined && !event.attempts && event.claimToken === undefined
    && event.admittedAt === undefined && !event.toolResults?.length && event.responseText === undefined
    && event.dispatchState === undefined && event.deliveryStartedAt === undefined
    && event.userMessageId !== session.handoffAcceptedMessageId && !isGuestConfirmation(event.messageText ?? '');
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
    // Every event of the chat from the head on, whatever its status: a photo, sticker or standby line is
    // stored `ignored` and must still end the burst, so the texts on either side stay in order.
    const queued = await ctx.db.query('channelEvents')
      .withIndex('by_channel_and_sessionId', q => q.eq('channel', head.channel).eq('sessionId', session._id).gte('_creationTime', head._creationTime))
      .take(MAX_BURST);
    const end = queued.findIndex(row => !coalescable(row, session));
    const burst = end < 0 ? queued : queued.slice(0, end);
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
