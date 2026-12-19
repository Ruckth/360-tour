import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import {
  internalMutation, maintenancePaused, staffActorForToken, staffDisplayNameForToken, staffMutation, staffQuery,
  type QueryCtx, type StaffActor,
} from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { UNDO_WINDOW_MS } from '../../shared/staffTasks';
import { cancelChange, confirmChange, prepareChange, prepareUndo as prepareUndoChange } from './engine';
import { staffTaskRequest } from './registry';

/**
 * Ask AI card endpoints, owners only (manageTeam); each task also checks its own capability. The browser
 * names a change by id only: what runs is always the stored, server-built change.
 */

const RECENT_PAGE_MAX = 50;
const MAX_TYPED_INPUT = 200;
const MAX_REASON_INPUT = 2000;

/** Looks each person's display name up once per query. */
function nameLookup(ctx: QueryCtx) {
  const names = new Map<string, Promise<string | null>>();
  return (tokenIdentifier: string) => {
    let name = names.get(tokenIdentifier);
    if (!name) {
      name = staffDisplayNameForToken(ctx, tokenIdentifier);
      names.set(tokenIdentifier, name);
    }
    return name;
  };
}

/**
 * High impact: the row the person types again and the value they must type. Shown on the card already, so
 * not secret; Confirm compares it again on the server.
 */
function typedSpec(change: Doc<'staffTaskChanges'>) {
  const labelKey = change.card.typedLabel;
  if (labelKey === undefined || change.input.direction !== 'forward') return null;
  const expected = change.input.args[labelKey];
  return typeof expected === 'string' ? { labelKey, expected } : null;
}

/**
 * Browser view: no identity tokens, emails, digests, undo payloads or continuation state. `requesterName` is
 * who asked (their display name, null when unknown). `args`: a forward card's stored args, so Edit and Ask
 * again can pre-fill the task form (null on an undo card, which links its original through `undoOf`).
 * Undo: the browser runs the shared undoEligibility on this view with `{ mine, isOwner }` and its own clock
 * to show the Undo action; the server enforces it again.
 */
async function changeView(change: Doc<'staffTaskChanges'>, actor: StaffActor, nameOf: ReturnType<typeof nameLookup>) {
  return {
    _id: change._id, _creationTime: change._creationTime,
    threadId: change.threadId, kind: change.kind, op: change.op, source: change.source, card: change.card,
    args: change.input.direction === 'forward' ? change.input.args : null,
    typed: typedSpec(change),
    status: change.status, createdAt: change.createdAt, expiresAt: change.expiresAt,
    claimedAt: change.claimedAt, resolvedAt: change.resolvedAt,
    refusal: change.refusal, cancelReason: change.cancelReason, outcome: change.outcome, result: change.result,
    progress: change.progress && { step: change.progress.step, updatedAt: change.progress.updatedAt, rows: change.progress.rows },
    undoOf: change.undoOf, undoneBy: change.undoneBy, replacedBy: change.replacedBy, editedFrom: change.editedFrom,
    requesterName: await nameOf(change.requesterTokenIdentifier),
    mine: change.requesterTokenIdentifier === actor.tokenIdentifier,
    // Whether (and until when) the change can be reversed; the payload itself stays on the server.
    undo: change.undo ? (change.undo.until === undefined ? {} : { until: change.undo.until }) : null,
  };
}

/**
 * Convex cursors are bound to the index range, so the history's 30-day cutoff, fixed when the first page
 * loads, travels inside the cursor (`<cutoff>:<cursor>`): later pages keep the same range however late they load.
 */
function historyPageWindow(cursor: string | null, endCursor: string | null | undefined, now: number) {
  const boundary = cursor ?? endCursor;
  const cutoff = boundary == null ? now : Number(/^([0-9]+):/.exec(boundary)?.[1]);
  const invalid = () => refuse('invalid_cursor', 'Reopen the change history.');
  if (!Number.isSafeInteger(cutoff) || cutoff > now) invalid();
  const prefix = `${cutoff}:`;
  const unwrap = (value: string) => (value.startsWith(prefix) ? value.slice(prefix.length) : invalid());
  return {
    since: cutoff - UNDO_WINDOW_MS,
    cursor: cursor === null ? null : unwrap(cursor),
    endCursor: endCursor == null ? endCursor : unwrap(endCursor),
    wrap: (value: string) => prefix + value,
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
    return change ? await changeView(change, ctx.staff, nameLookup(ctx)) : null;
  },
});

/**
 * Every Ask AI change from the last 30 days (the undo window), anyone's, newest first, with who asked and
 * `mine`. Standard pagination; the cursors it returns carry the window, so pass them back unchanged.
 */
export const recent = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const window = historyPageWindow(paginationOpts.cursor, paginationOpts.endCursor, Date.now());
    const result = await ctx.db.query('staffTaskChanges')
      .withIndex('by_createdAt', q => q.gte('createdAt', window.since))
      .order('desc')
      .paginate({
        ...paginationOpts, cursor: window.cursor, endCursor: window.endCursor,
        numItems: Math.max(1, Math.min(paginationOpts.numItems, RECENT_PAGE_MAX)),
      });
    const nameOf = nameLookup(ctx);
    return {
      ...result,
      page: await Promise.all(result.page.map(change => changeView(change, ctx.staff, nameOf))),
      continueCursor: window.wrap(result.continueCursor),
      ...(result.splitCursor ? { splitCursor: window.wrap(result.splitCursor) } : {}),
    };
  },
});

/**
 * The AI turn's card-preparing tools (PR3). A scheduled turn has no signed-in identity, so this re-reads the
 * thread owner's live grant: revoked access stops proposals too. It only prepares; Confirm stays in the browser.
 */
export const prepareForThread = internalMutation({
  args: { threadId: v.id('staffAssistantThreads'), request: staffTaskRequest },
  handler: async (ctx, { threadId, request }) => {
    // The same code and sentence the access builders use.
    if (maintenancePaused()) refuse('MAINTENANCE', 'The resort is temporarily unavailable for maintenance. Please try again shortly.');
    const thread = await ctx.db.get(threadId);
    if (!thread) refuse('not_found', 'Conversation not found.');
    const actor = await staffActorForToken(ctx, thread.tokenIdentifier);
    if (!actor?.capabilities.manageTeam) refuse('not_authorized', 'Ask AI is for owners only.');
    return await prepareChange(ctx, actor, { ...request, threadId, source: 'assistant' });
  },
});
