// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import { propertyStaffReplyHours } from '../catalog/model';
import { handoffAcceptedReply } from '../shared/handoffCopy';
import { internalQuery, type ActionCtx } from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { v } from 'convex/values';
import { generateConciergeReply, withReplyOutcome, type ConciergeReply, type ConciergeThought, type GenerateConciergeReplyArgs } from './generation';
import { checkingDraft } from './staffDraft';
import { tappedAnswer } from './quickAnswer';
import { committedReply, proposalReply, toolFailureReply } from '../shared/conciergeCopy';
import { presentStoredToolResult, storedProposalIsCurrent } from './tools/presentation';
import { localizedGreetingReply } from '../shared/conciergeCopy';
import { eventReplyLocale } from '../shared/conciergeLocale';
import { readEnv } from '../lib/env';
import { burstText } from '../messaging/model';

export const load = internalQuery({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    // eslint-disable-next-line convex-queries/no-clock -- lease: the run must still own this message
    if (maintenancePaused() || !event || event.status !== 'processing' || event.claimToken !== args.claimToken || (event.leaseExpiresAt ?? 0) <= Date.now()) throw new Error('Stale turn');
    const session = event.sessionId ? await ctx.db.get(event.sessionId) : null;
    if (!session || session.aiPaused) throw new Error('AI paused');
    const callbackHours = event.userMessageId && session.handoffAcceptedMessageId === event.userMessageId
      ? (session.handoffPromisedHours ?? await propertyStaffReplyHours(ctx, session)) : null;
    return { event, session, callbackHours, burstText: await burstText(ctx, event) };
  },
});
/** What generation needs to know about an event, the same for a claimed turn and an early draft. */
export function turnArgs(event: Doc<'channelEvents'>, session: Doc<'conversations'>, burstText?: string): GenerateConciergeReplyArgs {
  return {
    sessionId: session._id, userMessage: event.messageText ?? '', replyToMessageId: event.userMessageId,
    propertySlug: event.propertySlug, locale: eventReplyLocale(event), channel: event.channel, siteUrl: readEnv('SITE_URL') ?? 'https://tour.helpgueststay.com',
    bookingFlow: session.channel !== 'web', turnId: event.eventKey, ...(burstText ? { burstText } : {}),
  };
}

export const draftState = internalQuery({
  args: { eventId: v.id('channelEvents'), claimToken: v.string() },
  handler: async (ctx, { eventId, claimToken }) => {
    const event = await ctx.db.get(eventId);
    return event?.status === 'processing' && event.claimToken === claimToken ? event.draft ?? null : null;
  },
});

/** Past this, a draft still running has stalled and the turn asks the AI itself. */
const DRAFT_WAIT_MS = 8_000;
const DRAFT_POLL_MS = 100;

/** The draft begun while the guest could still be typing (messaging/earlyDraft): usually done by now, otherwise nearly. */
async function earlyDraft(ctx: ActionCtx, args: TurnClaim, draft: Doc<'channelEvents'>['draft']): Promise<ConciergeThought | undefined> {
  for (const until = Date.now() + DRAFT_WAIT_MS; draft?.state === 'thinking' && Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, DRAFT_POLL_MS));
    draft = await ctx.runQuery(internal.concierge.runTurn.draftState, args) ?? undefined;
  }
  return draft?.state === 'ready' && draft.json ? JSON.parse(draft.json) as ConciergeThought : undefined;
}

type TurnClaim = { eventId: Id<'channelEvents'>; claimToken: string };

/** The one internal generation entry point for both web and every social channel. */
export async function runTurnHandler(ctx: ActionCtx, args: TurnClaim): Promise<ConciergeReply> {
    const { locale, reply, guestText } = await generateTurn(ctx, args);
    // Every turn records its evidence (possibly none). A staff-needed turn always carries an editable draft.
    return { ...reply, evidence: reply.evidence ?? [],
      ...(reply.outcome === 'needs_staff' && !reply.staffDraft ? { staffDraft: checkingDraft(guestText, locale) } : {}) };
}

async function generateTurn(ctx: ActionCtx, args: TurnClaim) {
    const { event, session, callbackHours, burstText } = await ctx.runQuery(internal.concierge.runTurn.load, args);
    const locale = eventReplyLocale(event);
    const done = (reply: ConciergeReply) => ({ locale, reply, guestText: burstText ?? event.messageText ?? '' });
    if (callbackHours !== null && callbackHours !== undefined && !event.toolResults?.length) {
      return done({ response: handoffAcceptedReply(locale, callbackHours), model: 'resort_callback', outcome: 'needs_staff' });
    }
    // Recover committed tool facts without asking a model to choose/replay booking writes.
    if (event.toolResults?.length) {
      // The last write/intent is authoritative. A failed or unfinished replacement must never
      // fall through to an older successful proposal whose live quote was invalidated.
      const write = event.toolResults[event.toolResults.length - 1];
      if (!write.pending && storedProposalIsCurrent(write, session)) {
        const result = JSON.parse(presentStoredToolResult(write, readEnv('SITE_URL') ?? 'https://tour.helpgueststay.com')) as Record<string, unknown>;
        const committed = committedReply(write.name, result, event.messageText ?? '');
        if (committed) return done({ response: committed, model: 'tool_recovery', outcome: 'answered' });
        const proposal = proposalReply(write.name, result, event.messageText ?? '');
        if (proposal) return done({ response: proposal, model: 'tool_recovery', outcome: 'awaiting_guest' });
      }
      return done({ response: toolFailureReply(event.messageText ?? ''), model: 'tool_recovery', outcome: 'needs_staff' });
    }
    if (event.eventType === 'follow') return done({ response: localizedGreetingReply(locale), model: 'follow', outcome: 'answered' });
    const tapped = await tappedAnswer(ctx, event);
    if (tapped) return done(tapped);
    const thought = await earlyDraft(ctx, args, event.draft);
    return done(withReplyOutcome(await generateConciergeReply(ctx, { ...turnArgs(event, session, burstText), durableTurn: args, ...(thought ? { thought } : {}) }, session)));
}
