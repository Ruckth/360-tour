import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { internalMutation, maintenancePaused, staffActorForToken, staffMutation, staffQuery, type StaffActor } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { UNDO_WINDOW_MS, undoEligibility } from '../../shared/staffTasks';
import { cancelChange, confirmChange, prepareChange, prepareUndo as prepareUndoChange } from './engine';
import { staffTaskRequest } from './registry';

/**
 * Ask AI card endpoints, owners only (manageTeam); each task also checks its own capability. The browser
 * names a change by id only: what runs is always the stored, server-built change.
 */

const RECENT_PAGE_MAX = 50;
const MAX_TYPED_INPUT = 200;
const MAX_REASON_INPUT = 2000;

/** Browser view: no identity tokens, digests or continuation state. */
function changeView(change: Doc<'staffTaskChanges'>, actor: StaffActor, now: number) {
  return {
    _id: change._id, _creationTime: change._creationTime,
    threadId: change.threadId, kind: change.kind, op: change.op, source: change.source, card: change.card,
    status: change.status, createdAt: change.createdAt, expiresAt: change.expiresAt,
    claimedAt: change.claimedAt, resolvedAt: change.resolvedAt,
    refusal: change.refusal, cancelReason: change.cancelReason, outcome: change.outcome, result: change.result,
    progress: change.progress && { step: change.progress.step, updatedAt: change.progress.updatedAt, rows: change.progress.rows },
    undoOf: change.undoOf, undoneBy: change.undoneBy, replacedBy: change.replacedBy, editedFrom: change.editedFrom,
    requesterEmail: change.requesterEmail,
    mine: change.requesterTokenIdentifier === actor.tokenIdentifier,
    undo: undoEligibility(change, actor, now),
  };
}

/** Prepares a card from the Tasks menu. Nothing runs until the same person confirms it. */
export const prepare = staffMutation({
  capability: 'manageTeam',
  args: {
    request: staffTaskRequest,
    threadId: v.optional(v.id('staffAssistantThreads')),
    editOf: v.optional(v.id('staffTaskChanges')),
  },
  handler: async (ctx, { request, threadId, editOf }) =>
    await prepareChange(ctx, ctx.staff, { ...request, source: 'menu', ...(threadId ? { threadId } : {}), ...(editOf ? { editOf } : {}) }),
});

export const confirm = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), typed: v.optional(v.string()) },
  handler: async (ctx, { changeId, typed }) => {
    if (typed !== undefined && typed.length > MAX_TYPED_INPUT) refuse('typed_mismatch', 'Type the value exactly as shown on the card to confirm.');
    return await confirmChange(ctx, ctx.staff, { changeId, ...(typed !== undefined ? { typed } : {}) });
  },
});

export const cancel = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), reason: v.optional(v.string()) },
  handler: async (ctx, { changeId, reason }) => {
    if (reason !== undefined && reason.length > MAX_REASON_INPUT) refuse('invalid_reason', 'Keep the reason to 500 characters or fewer.');
    return await cancelChange(ctx, ctx.staff, { changeId, ...(reason !== undefined ? { reason } : {}) });
  },
});

/** Prepares the undo card for a confirmed change; it needs its own Confirm. */
export const prepareUndo = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), threadId: v.optional(v.id('staffAssistantThreads')) },
  handler: async (ctx, { changeId, threadId }) => await prepareUndoChange(ctx, ctx.staff, { changeId, ...(threadId ? { threadId } : {}) }),
});

/** One change, for a card or a history link. Any owner may open any change; only its asker can act on it. */
export const get = staffQuery({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges') },
  handler: async (ctx, { changeId }) => {
    const change = await ctx.db.get(changeId);
    return change ? changeView(change, ctx.staff, Date.now()) : null;
  },
});

/** The caller's own changes from the last 30 days (the undo window), newest first. */
export const recent = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const now = Date.now();
    const page = await ctx.db.query('staffTaskChanges')
      .withIndex('by_requesterTokenIdentifier_and_createdAt', q => q.eq('requesterTokenIdentifier', ctx.staff.tokenIdentifier).gte('createdAt', now - UNDO_WINDOW_MS))
      .order('desc')
      .paginate({ ...paginationOpts, numItems: Math.max(1, Math.min(paginationOpts.numItems, RECENT_PAGE_MAX)) });
    return { ...page, page: page.page.map(change => changeView(change, ctx.staff, now)) };
  },
});

/**
 * The AI turn's card-preparing tools (PR3). A scheduled turn has no signed-in identity, so this re-reads the
 * thread owner's live grant: revoked access stops proposals too. It only prepares; Confirm stays in the browser.
 */
export const prepareForThread = internalMutation({
  args: { threadId: v.id('staffAssistantThreads'), request: staffTaskRequest },
  handler: async (ctx, { threadId, request }) => {
    if (maintenancePaused()) refuse('maintenance', 'The resort is temporarily unavailable for maintenance. Please try again shortly.');
    const thread = await ctx.db.get(threadId);
    if (!thread) refuse('not_found', 'Conversation not found.');
    const actor = await staffActorForToken(ctx, thread.tokenIdentifier);
    if (!actor?.capabilities.manageTeam) refuse('not_authorized', 'Ask AI is for owners only.');
    return await prepareChange(ctx, actor, { ...request, threadId, source: 'assistant' });
  },
});
