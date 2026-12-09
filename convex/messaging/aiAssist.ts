import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import { adminMutation, adminQuery, canAccessResortDesk, type QueryCtx } from '../auth/model';
import { groundedFactDraft, searchApprovedFacts } from '../concierge/model';
import { detectReplyLocale } from '../shared/conciergeCopy';
import { latestGuestId } from './inboxState';
import { factEvidenceValidator } from './validators';
import { refuse } from '../shared/refuse';

/** Staff-only AI evidence (B5), drafts (B6) and withheld replies (B7). Guests never read these fields. */

const PROVENANCE_LIMIT = 50;

async function assertChatDesk(ctx: QueryCtx) {
  if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
}

function assertOwner(session: Doc<'conversations'>, expectedAssignedEmail: string | null | undefined) {
  if (expectedAssignedEmail !== undefined && expectedAssignedEmail !== (session.assignedAdminEmail ?? null)) {
    refuse('refused', 'Assignment changed. Review the current assignee.');
  }
}

async function eventForGuestMessage(ctx: QueryCtx, sessionId: Id<'conversations'>, messageId: Id<'messages'>) {
  const events = await ctx.db.query('channelEvents').withIndex('by_userMessageId', q => q.eq('userMessageId', messageId)).order('desc').take(5);
  return events.find(event => event.sessionId === sessionId) ?? null;
}

const draftResult = v.object({ text: v.string(), kind: v.union(v.literal('proposal'), v.literal('checking')), evidence: v.array(factEvidenceValidator) });

/** What the AI did with the current guest message, for the staff composer only. */
export const currentTurn = adminQuery({
  args: { sessionId: v.id('conversations') },
  returns: v.union(v.null(), v.object({
    guestMessageId: v.id('messages'),
    draft: v.union(v.null(), draftResult),
    withheld: v.union(v.null(), v.object({ text: v.string(), at: v.number() })),
    uncertain: v.union(v.null(), v.object({ text: v.string(), reason: v.string() })),
  })),
  handler: async (ctx, args) => {
    await assertChatDesk(ctx);
    const session = await ctx.db.get(args.sessionId);
    if (!session) return null;
    const guestMessageId = await latestGuestId(ctx, session);
    if (!guestMessageId) return null;
    const event = await eventForGuestMessage(ctx, session._id, guestMessageId);
    if (!event) return { guestMessageId, draft: null, withheld: null, uncertain: null };
    const evidence = event.responseEvidence ?? [];
    return {
      guestMessageId,
      draft: event.staffDraft && !event.staffDraft.resolution ? { text: event.staffDraft.text, kind: event.staffDraft.kind, evidence } : null,
      withheld: event.dispatchState === 'withheld' && event.responseText ? { text: event.responseText, at: event.withheldAt ?? event.updatedAt } : null,
      // A send that may have reached the guest is shown for checking only; it is never offered for reuse or resend.
      uncertain: event.status === 'reconciliation' && event.dispatchState === 'uncertain' && event.responseText
        ? { text: event.responseText, reason: event.error ?? 'Delivery may have succeeded. Check provider history before replying.' } : null,
    };
  },
});

/** Records that staff used or discarded the AI draft for the current guest message. */
export const resolveDraft = adminMutation({
  args: { sessionId: v.id('conversations'), guestMessageId: v.id('messages'), resolution: v.union(v.literal('used'), v.literal('discarded')),
    expectedAssignedEmail: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertChatDesk(ctx);
    const session = await ctx.db.get(args.sessionId);
    if (!session) refuse('not_found', 'Chat session not found');
    if (await latestGuestId(ctx, session) !== args.guestMessageId) refuse('refused', 'A new guest message arrived. Read it before using this draft.');
    assertOwner(session, args.expectedAssignedEmail);
    const event = await eventForGuestMessage(ctx, session._id, args.guestMessageId);
    if (!event?.staffDraft || event.staffDraft.resolution) refuse('refused', 'This AI draft is no longer available.');
    await ctx.db.patch(event._id, { staffDraft: { ...event.staffDraft, resolution: args.resolution, resolvedAt: Date.now() } });
    return null;
  },
});

/** Per-turn provenance of accepted automatic replies, for up to 50 transcript messages. */
export const replyProvenance = adminQuery({
  args: { sessionId: v.id('conversations'), messageIds: v.array(v.id('messages')) },
  returns: v.array(v.object({
    messageId: v.id('messages'), model: v.optional(v.string()),
    outcome: v.optional(v.union(v.literal('answered'), v.literal('awaiting_guest'), v.literal('needs_staff'))),
    evidence: v.union(v.null(), v.array(factEvidenceValidator)),
  })),
  handler: async (ctx, args) => {
    await assertChatDesk(ctx);
    if (args.messageIds.length > PROVENANCE_LIMIT) refuse('refused', `Request at most ${PROVENANCE_LIMIT} messages`);
    const rows = await Promise.all(args.messageIds.map(messageId =>
      ctx.db.query('channelEvents').withIndex('by_assistantMessageId', q => q.eq('assistantMessageId', messageId)).first()));
    return rows.flatMap((event, index) => event && event.sessionId === args.sessionId && event.status === 'replied'
      ? [{ messageId: args.messageIds[index], model: event.responseModel, outcome: event.responseOutcome, evidence: event.responseEvidence ?? null }] : []);
  },
});

/**
 * Email is staff-owned and never AI-sent. On request, quote approved facts verbatim for the latest guest
 * email; nothing is stored or sent until staff edit it and send through adminReply.claim.
 */
export const emailDraft = adminQuery({
  args: { sessionId: v.id('conversations'), guestMessageId: v.id('messages'), expectedAssignedEmail: v.optional(v.union(v.string(), v.null())) },
  returns: draftResult,
  handler: async (ctx, args) => {
    await assertChatDesk(ctx);
    const session = await ctx.db.get(args.sessionId);
    if (!session) refuse('not_found', 'Chat session not found');
    if (session.channel !== 'email') refuse('refused', 'Fact drafts are available for email conversations only.');
    if (await latestGuestId(ctx, session) !== args.guestMessageId) refuse('refused', 'A new guest message arrived. Read it before drafting.');
    assertOwner(session, args.expectedAssignedEmail);
    const message = await ctx.db.get(args.guestMessageId);
    if (!message || message.sessionId !== session._id || message.role !== 'user') refuse('not_found', 'Guest message not found');
    const query = `${session.emailThread?.subject ?? ''} ${message.content}`.replace(/\s+/g, ' ').trim().slice(0, 500);
    const search = (propertySlug?: string) => searchApprovedFacts(ctx, { query: query || 'question', propertySlug });
    const found = await search(session.propertySlug).catch(() => search());
    const draft = groundedFactDraft(found.facts, message.content, detectReplyLocale(message.content));
    return { text: draft.text, kind: draft.kind, evidence: draft.evidence };
  },
});
