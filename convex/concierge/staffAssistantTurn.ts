import { validate } from 'convex-helpers/validators';
import type { FunctionArgs } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import {
  internalAction, internalMutation, internalQuery, maintenancePaused, staffActorForToken,
  type ActionCtx, type QueryCtx,
} from '../auth/model';
import { flags } from '../lib/env';
import { getEffectiveSettings, noteMissingGuide } from '../settings/model';
import { refuse } from '../shared/refuse';
import { assistantNotice, cleanChoices, howToShown, ownsThread, replyText, SUPERSEDED_TURN, type HowToShown } from '../shared/staffAssistant';
import { effectiveStatus, shownStatus, UNDO_WINDOW_MS, undoEligibility } from '../shared/staffTasks';
import { resortLocalParts } from '../shared/time';
import { aiFor } from './ai';
import { spendOf } from './aiPrices';
import type { ChatMessage, LlmCallTrace } from './llm';
import { ASSISTANT_LIMITS, refusedResult, runAssistantLoop, type ToolOutcome } from './staffAssistantLoop';
import { historyMessages, staffAssistantSystemPrompt } from './staffAssistantPrompt';
import { undoChainLookup } from './staffTasks/chain';
import { nameLookup, openUndosPastWindow } from './staffTasks/changes';
import { maskEmails } from './metrics';
import { outcomeNote, prepareUndo } from './staffTasks/engine';
import { taskByKind } from './staffTasks/registry';
import { readOnlyCtx } from './staffTasks/task';
import { aiTasksFor, assistantToolsFor, HOW_TO_TOOL, stillShown, type RunnableTool } from './staffTasks/tools';
import type { ChangeCard } from './staffTasks/validators';

/**
 * One Ask AI chat turn, scheduled by staffAssistant.send: load the thread and the owner's live grant, run the
 * model/tool loop (staffAssistantLoop.ts), store the reply, clear pendingTurn. The tools only read or prepare
 * cards (prepareForThread, prepareUndoForThread); no tool confirms. Any failure stores a notice the browser words
 * ("AI is unavailable. Use the Tasks menu.") and clears pendingTurn, so the person is never left waiting.
 */

const HISTORY_MESSAGES = 40;
const HISTORY_CARDS = 30;
const RECENT_SHOWN = 10;
/** The most rows one list_recent_changes reads, newest first, to find RECENT_SHOWN changes that ran. */
const RECENT_SCAN = 300;

const MAINTENANCE_MESSAGE = 'The resort is temporarily unavailable for maintenance. Please try again shortly.';

/** The checks every tool path repeats: maintenance, and the chat still switched on (switching it off stops a running turn). */
function requireChatOpen() {
  if (maintenancePaused()) refuse('MAINTENANCE', MAINTENANCE_MESSAGE);
  if (!flags.askAiChat()) refuse('ask_ai_off', 'The Ask AI chat is turned off. Use the Tasks menu.');
}

/** The thread owner's live grant: a scheduled turn has no signed-in identity, and revoked access stops it. */
async function threadActor(ctx: QueryCtx, threadId: Id<'staffAssistantThreads'>) {
  const thread = await ctx.db.get(threadId);
  if (!thread) refuse('not_found', 'Conversation not found.');
  const actor = await staffActorForToken(ctx, thread.tokenIdentifier);
  if (!actor?.capabilities.manageTeam) refuse('not_authorized', 'Ask AI is for owners only.');
  return actor;
}

/** The turn's inputs, or why it should not run: a newer message took over (stale), or the grant is gone. */
export const load = internalQuery({
  args: { threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages') },
  handler: async (ctx, { threadId, messageId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || !ownsThread(thread, messageId)) return { state: 'stale' as const };
    const actor = await staffActorForToken(ctx, thread.tokenIdentifier);
    if (!actor?.capabilities.manageTeam) return { state: 'noAccess' as const };
    const messages = await ctx.db.query('staffAssistantMessages')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(HISTORY_MESSAGES);
    const changes = await ctx.db.query('staffTaskChanges')
      .withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(HISTORY_CARDS);
    // An undone card's note follows its undo chain: a redo may have put its effect back.
    const chainOf = undoChainLookup(ctx, changes);
    const cards = await Promise.all(changes.reverse().map(async change => (change.undoneBy ? { ...change, undoChain: await chainOf(change) } : change)));
    return {
      state: 'ready' as const,
      access: { role: actor.role, capabilities: actor.capabilities, companyScope: actor.companyScope },
      // The account's Fast replies switch (Settings › AI), off unless the owner turned it on.
      fastReplies: (await getEffectiveSettings(ctx)).ai.fastReplies,
      // eslint-disable-next-line convex-queries/no-clock -- read once for each answer: what became of each change the assistant offered
      history: historyMessages(messages.reverse().map(row => ({ ...row, howTo: row.howTo && stillShown(actor, row.howTo) || undefined })), cards, Date.now()),
    };
  },
});

/** Stores the reply (or notice) in place of the words shown so far and clears pendingTurn, unless a newer message already took the thread over. */
export const finish = internalMutation({
  args: {
    threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages'),
    text: v.optional(v.string()), notice: v.optional(assistantNotice),
    changeId: v.optional(v.id('staffTaskChanges')), choices: v.optional(v.array(v.string())),
    howTo: v.optional(howToShown), /** What was asked for, when there is no guide. */ topic: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { threadId, messageId, text, notice, changeId, choices, howTo, topic }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || !ownsThread(thread, messageId)) return null;
    const now = Date.now();
    const offered = cleanChoices(choices);
    // Checked again: access or the switch may have changed while the AI wrote.
    const actor = howTo ? await staffActorForToken(ctx, thread.tokenIdentifier) : null;
    const shown = howTo && actor && stillShown(actor, howTo);
    if (shown && topic) await noteMissingGuide(ctx, topic);
    await ctx.db.insert('staffAssistantMessages', {
      threadId, role: 'assistant', text: replyText(text ?? ''), createdAt: now,
      ...(notice ? { notice } : {}), ...(changeId ? { changeId } : {}), ...(offered.length ? { choices: offered } : {}),
      ...(shown ? { howTo: shown } : {}),
    });
    // The words shown while the AI wrote (liveWords.ts) go in the same step, so they never stand beside the reply.
    const words = await ctx.db.query('staffAssistantWords').withIndex('by_threadId', q => q.eq('threadId', threadId)).unique();
    if (words) await ctx.db.delete(words._id);
    await ctx.db.patch(threadId, { pendingTurn: undefined, updatedAt: now });
    return null;
  },
});

/** A task's read tool, for the AI, as the thread owner, on a read-only context. Returns the result as JSON text. */
export const readTool = internalQuery({
  args: { threadId: v.id('staffAssistantThreads'), name: v.string(), args: v.record(v.string(), v.any()) },
  returns: v.string(),
  handler: async (ctx, { threadId, name, args }) => {
    requireChatOpen();
    const actor = await threadActor(ctx, threadId);
    const tool = aiTasksFor(actor).flatMap(task => task.readTools).find(candidate => candidate.name === name);
    if (!tool?.read) refuse('unknown_tool', 'This lookup is not available.');
    if (!validate(tool.args, args)) refuse('invalid_args', 'These details are not valid for this lookup.');
    return JSON.stringify(await tool.read(readOnlyCtx(ctx), actor, args));
  },
});

/** A change that ran, or may have partly run: what "undo that" can mean. Waiting, cancelled, expired, replaced and stale cards never ran. */
function ran(row: Doc<'staffTaskChanges'>, now: number) {
  const status = effectiveStatus(row, now);
  return status === 'confirmed' || status === 'running' || status === 'undone' || (status === 'failed' && row.claimedAt !== undefined);
}

/**
 * list_recent_changes: up to 10 changes that ran in the last 30 days, newest first, then any older change whose own
 * undo limit is still ahead (openUndosPastWindow). By default only the thread owner's
 * own; with `everyone`, every owner's, with the maker's display name (never an email). Cards that never ran are skipped
 * before the limit, reading at most RECENT_SCAN rows. A change's status follows its undo chain (shownStatus): one a
 * redo put back reads `put_back`, and an undone one names its newest undo or redo.
 */
export const recentChanges = internalQuery({
  args: { threadId: v.id('staffAssistantThreads'), everyone: v.optional(v.boolean()) },
  returns: v.string(),
  handler: async (ctx, { threadId, everyone }) => {
    requireChatOpen();
    const actor = await threadActor(ctx, threadId);
    // eslint-disable-next-line convex-queries/no-clock -- read once for each answer: only changes that can still be undone
    const now = Date.now();
    const since = now - UNDO_WINDOW_MS;
    const rows = everyone
      ? ctx.db.query('staffTaskChanges').withIndex('by_createdAt', q => q.gte('createdAt', since))
      : ctx.db.query('staffTaskChanges')
        .withIndex('by_requesterTokenIdentifier_and_createdAt', q => q.eq('requesterTokenIdentifier', actor.tokenIdentifier).gte('createdAt', since));
    const shown: Doc<'staffTaskChanges'>[] = [];
    let scanned = 0;
    for await (const row of rows.order('desc')) {
      if (++scanned > RECENT_SCAN) break;
      if (ran(row, now)) shown.push(row);
      if (shown.length === RECENT_SHOWN) break;
    }
    // Still undoable past the 30 days (a cost method change waiting to start): always listed, after the rest, once.
    const listed = new Set(shown.map(row => row._id));
    for (const row of await openUndosPastWindow(ctx, now)) {
      if (!listed.has(row._id) && (everyone || row.requesterTokenIdentifier === actor.tokenIdentifier)) shown.push(row);
    }
    const nameOf = nameLookup(ctx);
    const chainOf = undoChainLookup(ctx, shown);
    const changes = await Promise.all(shown.map(async row => {
      const mine = row.requesterTokenIdentifier === actor.tokenIdentifier;
      const undo = undoEligibility(row, { mine, isOwner: actor.role === 'owner' }, now);
      const { date, time } = resortLocalParts(row.createdAt);
      const chain = await chainOf(row);
      return {
        change_id: row._id, task: row.kind, op: row.op, ...(row.undoOf ? { undoes: row.undoOf } : {}),
        status: shownStatus(row, chain, now), when: `${date} ${time}`,
        ...(chain.latest ? { newest_undo_or_redo: { kind: chain.latest.role, change_id: chain.latest.changeId } } : {}),
        by: mine ? 'you' : (await nameOf(row.requesterTokenIdentifier)) ?? 'another owner',
        in_this_conversation: row.threadId === threadId,
        undo: undo.ok ? 'available' : undo.reason,
        ...(row.result ? { result: row.result.rows } : {}),
      };
    }));
    // Whom an invitation went to stays between the owners; the undo card shows it.
    return maskEmails(JSON.stringify({ changes }));
  },
});

/**
 * undo_change: prepares the undo card for the thread owner, scoped to the thread. Like prepareForThread it re-reads
 * the live grant and refuses `stale` once a newer message took the thread over; the engine checks undo eligibility
 * and refuses tasks the chat may not touch. Confirm stays in the browser.
 */
export const prepareUndoForThread = internalMutation({
  args: { threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages'), changeId: v.string() },
  handler: async (ctx, { threadId, messageId, changeId }) => {
    requireChatOpen();
    const thread = await ctx.db.get(threadId);
    if (thread && !ownsThread(thread, messageId)) refuse('stale', SUPERSEDED_TURN);
    const actor = await threadActor(ctx, threadId);
    const id = ctx.db.normalizeId('staffTaskChanges', changeId);
    if (!id) refuse('not_found', 'This change was not found.');
    return await prepareUndo(ctx, actor, { changeId: id, threadId, source: 'assistant' });
  },
});

// ---------- The action ----------

/** A refusal from refuse() (ConvexError with a code), as the model reads it; anything else is not a refusal. */
function refusalOf(error: unknown): { code: string; message: string } | null {
  if (!(error instanceof ConvexError)) return null;
  const data: unknown = error.data;
  if (data === null || typeof data !== 'object' || !('code' in data) || typeof data.code !== 'string') return null;
  return { code: data.code, message: 'message' in data && typeof data.message === 'string' ? data.message : data.code };
}

type Prepared = { changeId: Id<'staffTaskChanges'>; expiresAt: number; card: ChangeCard };

/** What the model reads about a card it just prepared: the server's rows, and that nothing has run. */
function cardResult({ changeId, expiresAt, card }: Prepared) {
  const now = Date.now();
  return JSON.stringify({
    ok: true, change_id: changeId, card: { rows: card.rows, undo: card.undo.type },
    note: outcomeNote({ status: 'pending', expiresAt, outcome: { kind: 'shown', at: now } }, now),
  });
}

type Turn = { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> };

async function executeTool(ctx: ActionCtx, { threadId, messageId }: Turn, tool: RunnableTool, args: Record<string, unknown>): Promise<ToolOutcome> {
  try {
    switch (tool.type) {
      case 'read':
        return { content: await ctx.runQuery(internal.concierge.staffAssistantTurn.readTool, { threadId, name: tool.name, args }) };
      case 'recent':
        return { content: await ctx.runQuery(internal.concierge.staffAssistantTurn.recentChanges, { threadId, ...(args.everyone === true ? { everyone: true } : {}) }) };
      case 'write': {
        const task = taskByKind(tool.kind);
        if (!task || !validate(task.args, args)) return { content: refusedResult('invalid_args', 'These details are not valid for this task. Check the tool parameters.') };
        // Checked against the task's own validator above; the server checks it again.
        const request = { kind: tool.kind, args } as FunctionArgs<typeof internal.concierge.staffTasks.changes.prepareForThread>['request'];
        const made: Prepared = await ctx.runMutation(internal.concierge.staffTasks.changes.prepareForThread, { threadId, messageId, request });
        return { content: cardResult(made), changeId: made.changeId };
      }
      case 'undo': {
        const changeId = typeof args.change_id === 'string' ? args.change_id : '';
        const made: Prepared = await ctx.runMutation(internal.concierge.staffAssistantTurn.prepareUndoForThread, { threadId, messageId, changeId });
        return { content: cardResult(made), changeId: made.changeId };
      }
    }
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal) return { content: refusedResult(refusal.code, refusal.message) };
    throw error;
  }
}

type Reply = { text?: string; notice?: 'unavailable' | 'off' | 'noAccess' | 'cardReady'; changeId?: Id<'staffTaskChanges'>; choices?: string[]; howTo?: HowToShown; topic?: string };

async function answer(ctx: ActionCtx, { threadId, messageId }: { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> }) {
  const reply = async (fields: Reply) => {
    try {
      await ctx.runMutation(internal.concierge.staffAssistantTurn.finish, { threadId, messageId, ...fields });
    } catch (error) {
      // send also scheduled finish for TURN_STALE_MS, which then closes the turn with the unavailable notice.
      console.error(JSON.stringify({ event: 'ask_ai_reply_not_stored', error: error instanceof Error ? error.name : 'unknown' }));
    }
  };
  let changeId: Id<'staffTaskChanges'> | undefined;
  const startedAt = Date.now();
  const calls: LlmCallTrace[] = [];
  /** For both log lines: why each model call ended (a wrong key, a cut-off and a time-out look different), tokens and dollars. */
  const spent = () => ({ stops: calls.map(call => call.finishReason ?? 'unknown'), ...spendOf(calls) });
  try {
    if (!flags.askAiChat()) return await reply({ notice: 'off' });
    if (maintenancePaused()) return await reply({ notice: 'unavailable' });
    const loaded = await ctx.runQuery(internal.concierge.staffAssistantTurn.load, { threadId, messageId });
    if (loaded.state === 'stale') return;
    if (loaded.state === 'noAccess') return await reply({ notice: 'noAccess' });
    const ai = aiFor(ctx, 'staff', { showIn: { threadId, messageId }, fast: loaded.fastReplies, onResponse: call => { calls.push(call); } });
    if (!ai) return await reply({ notice: 'unavailable' });
    const tools = assistantToolsFor(loaded.access);
    const messages: ChatMessage[] = [{ role: 'system', content: staffAssistantSystemPrompt(tools.tasks, startedAt, tools.byName.has(HOW_TO_TOOL)) }, ...loaded.history];
    // For the turn log: milliseconds per model call, and when the latest one was asked.
    const modelMs: number[] = [];
    let askedAt = startedAt;
    const result = await runAssistantLoop({
      messages, tools, deadlineAt: startedAt + ASSISTANT_LIMITS.turnMs,
      request: async (current, offered, timeoutMs) => {
        // Switching the chat off or starting maintenance stops a running turn's next model call too; the catch below
        // stores the notice (or points at a card it already prepared).
        if (!flags.askAiChat() || maintenancePaused()) throw new Error('Ask AI was switched off during the turn.'); // invariant-only: caught by this turn, which stores the notice the owner sees
        askedAt = Date.now();
        return await ai.request(current, tools.defs, { timeoutMs, noTools: !offered.length });
      },
      onModel: ms => { modelMs.push(ms); },
      execute: async (tool, args) => {
        const outcome = await executeTool(ctx, { threadId, messageId }, tool, args);
        if (outcome.changeId) changeId = outcome.changeId as Id<'staffTaskChanges'>;
        return outcome;
      },
    });
    // Sizes, names and milliseconds only: never the owner's words, the reply or tool data.
    // A name the model made up is logged as 'unknown', so the log holds only the app's own tool names.
    const firstWord = calls[calls.length - 1]?.firstWordMs;
    const toolNames = result.trace.map(call => (tools.byName.has(call.name) ? call.name : 'unknown'));
    console.info(JSON.stringify({
      event: 'ask_ai_turn', model: ai.model, modelCalls: modelMs.length, modelMs, ...spent(), tools: toolNames, toolMs: result.trace.map(call => call.ms),
      card: changeId !== undefined, latencyMs: Date.now() - startedAt,
      // How long the owner waited for the first word of the answer. Not there when it came whole: with a question or a guide.
      ...(firstWord === undefined ? {} : { firstWordMs: askedAt - startedAt + firstWord }),
    }));
    // Refused after a card was prepared: the card is still good, so say it is ready, not "I can't help".
    const text = changeId && calls[calls.length - 1]?.finishReason?.startsWith('refusal') ? null : result.text;
    await reply(text
      ? { text, ...(result.choices ? { choices: result.choices } : {}), ...(result.howTo ? { howTo: result.howTo } : {}), ...(result.topic ? { topic: result.topic } : {}), ...(changeId ? { changeId } : {}) }
      : changeId ? { notice: 'cardReady', changeId } : { notice: 'unavailable' });
  } catch (error) {
    console.error(JSON.stringify({ event: 'ask_ai_turn_failed', error: error instanceof Error ? error.name : 'unknown', ...spent(), latencyMs: Date.now() - startedAt }));
    await reply(changeId ? { notice: 'cardReady', changeId } : { notice: 'unavailable' });
  }
}

/** The scheduled turn. It never throws: every outcome ends in a stored reply or notice. */
export const run = internalAction({
  args: { threadId: v.id('staffAssistantThreads'), messageId: v.id('staffAssistantMessages') },
  returns: v.null(),
  handler: async (ctx, args) => {
    await answer(ctx, args);
    return null;
  },
});
