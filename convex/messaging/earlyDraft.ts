// Think during the quiet window: while a social line waits in case the guest is still typing (./burst), the AI
// already works on a draft. Only the sending waits. A draft reads and never writes: bookings, cancellations and
// staff alerts happen in the claimed turn. A new guest line makes the old draft useless, and the new line starts its own.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalAction, internalMutation } from '../auth/model';
import { thinkAhead, turnArgs } from '../concierge/model';
import { maintenancePaused } from '../lib/maintenance';
import { readEnv } from '../lib/env';
import { awaitingGuestYes, burstLocale, waitingBurst } from './burst';
import { burstText } from './burstText';
import { takeDraftBudget } from './chatAdmission';
import { patchChannelEvent } from './inboxProjection';
import { nextEvent } from './pipeline';

/** Older than this, a draft may quote facts that have since changed. */
const MAX_DRAFT_AGE_MS = 30_000;

/** The Convex env var `EARLY_DRAFT`: on unless it is `0`, `off` or `false`. Off too while nothing waits (`QUIET_MS=0`). */
function earlyDraftOn() {
  const raw = readEnv('EARLY_DRAFT')?.trim().toLowerCase();
  return raw !== '0' && raw !== 'off' && raw !== 'false';
}

/** Called for a line that will wait: its draft starts at once. */
export async function draftWhileWaiting(ctx: MutationCtx, eventId: Id<'channelEvents'>) {
  if (earlyDraftOn()) await ctx.scheduler.runAfter(0, internal.messaging.earlyDraft.think, { eventId });
}

async function newestMessageId(ctx: MutationCtx, sessionId: Id<'conversations'>) {
  return (await ctx.db.query('messages').withIndex('by_session', q => q.eq('sessionId', sessionId)).order('desc').first())?._id;
}

/** Only the newest line of a waiting burst, in a chat the AI owns, where no turn is running and no yes is owed. */
export const begin = internalMutation({
  args: { eventId: v.id('channelEvents') },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (maintenancePaused() || !earlyDraftOn() || event?.status !== 'received' || !event.sessionId || event.draft) return null;
    const session = await ctx.db.get(event.sessionId);
    if (!session || session.aiPaused || awaitingGuestYes(session)) return null;
    const head = await nextEvent(ctx, session._id);
    if (head?.status !== 'received') return null;
    const burst = await waitingBurst(ctx, head, session);
    if (burst[burst.length - 1]?._id !== eventId || await newestMessageId(ctx, session._id) !== event.userMessageId) return null;
    if (!await takeDraftBudget(ctx, session._id)) return null;
    const lines = burst.length - 1, startedAt = Date.now();
    await patchChannelEvent(ctx, eventId, { draft: { startedAt, lines, state: 'thinking' } });
    const locale = lines && !event.locale ? burstLocale(burst.slice(0, -1), event) : undefined;
    return { startedAt, session, event: { ...event, ...(locale ? { locale } : {}) }, burstText: await burstText(ctx, { ...event, coalescedCount: lines }) };
  },
});

export const finish = internalMutation({
  args: { eventId: v.id('channelEvents'), startedAt: v.number(), json: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { eventId, startedAt, json }) => {
    const event = await ctx.db.get(eventId);
    if (event?.draft?.startedAt !== startedAt || event.draft.state !== 'thinking') return null;
    const open = (event.status === 'received' || event.status === 'processing') && event.responseText === undefined;
    await patchChannelEvent(ctx, eventId, { draft: open ? { ...event.draft, ...(json ? { state: 'ready' as const, json } : { state: 'dropped' as const }) } : undefined });
    return null;
  },
});

export const think = internalAction({
  args: { eventId: v.id('channelEvents') },
  returns: v.null(),
  handler: async (ctx, { eventId }) => {
    const started: { startedAt: number; session: Doc<'conversations'>; event: Doc<'channelEvents'>; burstText?: string } | null = await ctx.runMutation(internal.messaging.earlyDraft.begin, { eventId });
    if (!started) return null;
    const { startedAt, session, event, burstText: lines } = started;
    const thought = await thinkAhead(ctx, turnArgs(event, session, lines), session).catch(() => null);
    await ctx.runMutation(internal.messaging.earlyDraft.finish, { eventId, startedAt, ...(thought ? { json: JSON.stringify(thought) } : {}) });
    return null;
  },
});

/** Whether the claimed turn answers exactly what the draft did: the same lines, nothing said since, and no yes owed. */
export async function draftFits(ctx: MutationCtx, event: Doc<'channelEvents'>, session: Doc<'conversations'>, folded: number) {
  return !!event.draft && event.draft.state !== 'dropped' && !event.attempts && event.draft.lines === folded
    && Date.now() - event.draft.startedAt < MAX_DRAFT_AGE_MS && !awaitingGuestYes(session)
    && await newestMessageId(ctx, session._id) === event.userMessageId;
}
