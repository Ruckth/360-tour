import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import {
  internalMutation, maintenancePaused, staffActorForToken, staffDisplayNameForToken, staffMutation, staffQuery,
  type QueryCtx, type StaffActor,
} from '../../auth/model';
import { flags } from '../../lib/env';
import { refuse } from '../../shared/refuse';
import { ownsThread, SUPERSEDED_TURN } from '../../shared/staffAssistant';
import { UNDO_CHAIN_MAX, UNDO_WINDOW_MS, undoChainState, type UndoChain } from '../../shared/staffTasks';
import { cancelChange, confirmChange, prepareChange, prepareUndo as prepareUndoChange } from './engine';
import { staffTaskRequest } from './registry';
import { changeResolutionValidator, changeViewValidator, preparedCardValidator, type ChangeView } from './validators';

/**
 * Ask AI card endpoints, owners only (manageTeam); each task also checks its own capability. The browser
 * names a change by id only: what runs is always the stored, server-built change.
 */

const RECENT_PAGE_MAX = 50;
const MAX_TYPED_INPUT = 200;
const MAX_REASON_INPUT = 2000;

/** Looks each person's display name up once per query. */
export function nameLookup(ctx: QueryCtx) {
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
 * Each change's undo chain (shared undoChainState): the undoOf links up to its forward change give its own role, and
 * the undoneBy links down give the newest undo or redo. It reads one link past UNDO_CHAIN_MAX each way, so the rule can
 * tell a longer chain is cut off. Rows are read once per query, so a page that lists a whole chain reads each link once.
 */
export function undoChainLookup(ctx: QueryCtx) {
  const rows = new Map<Id<'staffTaskChanges'>, Promise<Doc<'staffTaskChanges'> | null>>();
  const load = (id: Id<'staffTaskChanges'>) => {
    let row = rows.get(id);
    if (!row) {
      row = ctx.db.get(id);
      rows.set(id, row);
    }
    return row;
  };
  return async (change: Pick<Doc<'staffTaskChanges'>, 'undoOf' | 'undoneBy'>): Promise<UndoChain<Id<'staffTaskChanges'>>> => {
    let depth = 0;
    for (let up = change.undoOf; up && depth <= UNDO_CHAIN_MAX; depth++) up = (await load(up))?.undoOf;
    const links: Doc<'staffTaskChanges'>[] = [];
    for (let next = change.undoneBy; next && links.length <= UNDO_CHAIN_MAX;) {
      const link = await load(next);
      if (!link) break;
      links.push(link);
      next = link.undoneBy;
    }
    return undoChainState(depth, links);
  };
}

/** The per-query lookups changeView uses. */
export function viewLookups(ctx: QueryCtx) {
  return { nameOf: nameLookup(ctx), chainOf: undoChainLookup(ctx) };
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
 * Browser view, shaped by changeViewValidator (the endpoints' `returns`): no identity tokens, emails,
 * digests, undo payloads or continuation state. `requesterName` is who asked (their display name, null when
 * unknown). `args`: a forward card's stored args, so Edit and Ask again can pre-fill the task form (null on
 * an undo card, which links its original through `undoOf`). Undo: the browser runs the shared
 * undoEligibility on this view with `{ mine, isOwner }` and its own clock to show the Undo action; the
 * server enforces it again. `undoChain` lets it word a change by its effect (shownStatus: "Put back" after a redo).
 */
export async function changeView(change: Doc<'staffTaskChanges'>, actor: StaffActor, { nameOf, chainOf }: ReturnType<typeof viewLookups>): Promise<ChangeView> {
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
    undoChain: await chainOf(change),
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
  returns: preparedCardValidator,
  handler: async (ctx, { request, threadId, editOf }) =>
    await prepareChange(ctx, ctx.staff, { ...request, source: 'menu', ...(threadId ? { threadId } : {}), ...(editOf ? { editOf } : {}) }),
});

export const confirm = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), typed: v.optional(v.string()) },
  returns: changeResolutionValidator,
  handler: async (ctx, { changeId, typed }) => {
    if (typed !== undefined && typed.length > MAX_TYPED_INPUT) refuse('typed_mismatch', 'Type the value exactly as shown on the card to confirm.');
    return await confirmChange(ctx, ctx.staff, { changeId, ...(typed !== undefined ? { typed } : {}) });
  },
});

export const cancel = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), reason: v.optional(v.string()) },
  returns: changeResolutionValidator,
  handler: async (ctx, { changeId, reason }) => {
    if (reason !== undefined && reason.length > MAX_REASON_INPUT) refuse('invalid_reason', 'Keep the reason to 500 characters or fewer.');
    return await cancelChange(ctx, ctx.staff, { changeId, ...(reason !== undefined ? { reason } : {}) });
  },
});

/** Prepares the undo card for a confirmed change; it needs its own Confirm. */
export const prepareUndo = staffMutation({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges'), threadId: v.optional(v.id('staffAssistantThreads')) },
  returns: preparedCardValidator,
  handler: async (ctx, { changeId, threadId }) => await prepareUndoChange(ctx, ctx.staff, { changeId, ...(threadId ? { threadId } : {}) }),
});

/** One change, for a card or a history link. Any owner may open any change; only its asker can act on it. */
export const get = staffQuery({
  capability: 'manageTeam',
  args: { changeId: v.id('staffTaskChanges') },
  returns: v.union(changeViewValidator, v.null()),
  handler: async (ctx, { changeId }) => {
    const change = await ctx.db.get(changeId);
    return change ? await changeView(change, ctx.staff, viewLookups(ctx)) : null;
  },
});

/**
 * Every Ask AI change from the last 30 days (the undo window), anyone's, newest first, with who asked and
 * `mine`. Plain Convex pagination over the whole index: the 30-day bound is applied to each page in code,
 * not to the index range, because a subscribed page re-runs with the cursors of its first run and those
 * only fit the same range (a range moving with Date.now() would reset the list on every write).
 */
export const recent = staffQuery({
  capability: 'manageTeam',
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(changeViewValidator),
  handler: async (ctx, { paginationOpts }) => {
    const since = Date.now() - UNDO_WINDOW_MS;
    const result = await ctx.db.query('staffTaskChanges')
      .withIndex('by_createdAt')
      .order('desc')
      .paginate({ ...paginationOpts, numItems: Math.max(1, Math.min(paginationOpts.numItems, RECENT_PAGE_MAX)) });
    const inWindow = result.page.filter(change => change.createdAt >= since);
    const lookups = viewLookups(ctx);
    return {
      ...result,
      page: await Promise.all(inWindow.map(change => changeView(change, ctx.staff, lookups))),
      // Newest first: once one row is older than the window, every later row is too.
      isDone: result.isDone || inWindow.length < result.page.length,
    };
  },
});

/**
 * The AI turn's card-preparing tools (PR3). A scheduled turn has no signed-in identity, so this re-reads the
 * thread owner's live grant: revoked access stops proposals too. `messageId` is the turn's own message: once a newer
 * message took the thread over, the old turn may not prepare (`stale`). It only prepares; Confirm stays in the browser.
 */
export const prepareForThread = internalMutation({
  args: { threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages'), request: staffTaskRequest },
  handler: async (ctx, { threadId, messageId, request }) => {
    // The same code and sentence the access builders use.
    if (maintenancePaused()) refuse('MAINTENANCE', 'The resort is temporarily unavailable for maintenance. Please try again shortly.');
    // Switching the chat off stops a turn that is already running from preparing anything.
    if (!flags.askAiChat()) refuse('ask_ai_off', 'The Ask AI chat is turned off. Use the Tasks menu.');
    const thread = await ctx.db.get(threadId);
    if (!thread) refuse('not_found', 'Conversation not found.');
    if (!ownsThread(thread, messageId)) refuse('stale', SUPERSEDED_TURN);
    const actor = await staffActorForToken(ctx, thread.tokenIdentifier);
    if (!actor?.capabilities.manageTeam) refuse('not_authorized', 'Ask AI is for owners only.');
    return await prepareChange(ctx, actor, { ...request, threadId, source: 'assistant' });
  },
});
