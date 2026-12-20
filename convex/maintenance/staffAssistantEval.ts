// invariant-only: plain Errors here are operator tooling (a missing model key). User-facing refusals use shared/refuse.
import { v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { env } from '../_generated/server';
import { internalAction, staffCapabilities } from '../auth/model';
import {
  ASSISTANT_LIMITS, aiTasksFor, assistantOutputTokens, buildToolset, callAI, historyMessages, refusedResult,
  runAssistantLoop, staffAssistantModel, staffAssistantSystemPrompt, toolTask,
  type ChatMessage, type HistoryChange, type HistoryMessage,
} from '../concierge/model';
import { readEnv } from '../lib/env';
import { cardRow, staffTaskOp, staffTaskStatus } from '../shared/staffTasks';
import { resortLocalParts } from '../shared/time';

// Ask AI chat eval (scripts/staff-assistant-eval.ts): one owner message through the real prompt, history, tools, model
// and loop, with every tool stubbed from the case. Nothing reads or writes the database and no card is made. It calls
// the model, so it runs only on a LOCAL backend (it refuses anywhere else) with AI_API_KEY set there. Internal: run it
// through the wrapper, which also refuses a cloud target before calling:
//   bun run eval:staff-assistant [case-filter]

/** A task only the eval offers (a lookup plus its write tool), so phrasings can cover finding and choosing a record. */
const evalTask = v.object({
  kind: v.string(), op: staffTaskOp, description: v.string(), notFor: v.optional(v.string()), toolParameters: v.any(),
  impact: v.union(v.literal('normal'), v.literal('high')), typedField: v.optional(v.string()), reversible: v.boolean(),
  readTools: v.array(v.object({ name: v.string(), description: v.string(), toolParameters: v.any() })),
});

/** What the stubbed list_recent_changes returns, in the real tool's shape (rows with by "you" are the owner's own). */
const recentRow = v.object({
  change_id: v.string(), task: v.string(), op: v.string(), undoes: v.optional(v.string()), status: v.string(),
  when: v.string(), by: v.string(), in_this_conversation: v.boolean(), undo: v.string(), result: v.optional(v.array(v.any())),
});

/**
 * A card earlier in the conversation, given to the real historyMessages, so cases can cover plan v1.1: a cancelled card
 * is not prepared again, an edited card is followed, "undo that" names the card just confirmed.
 */
const historyCard = v.object({
  id: v.string(), kind: v.string(), op: staffTaskOp, source: v.union(v.literal('menu'), v.literal('assistant')),
  /** A forward card's request; an undo card names `undoOf` instead. */
  args: v.optional(v.record(v.string(), v.any())), undoOf: v.optional(v.string()), editedFrom: v.optional(v.string()),
  status: staffTaskStatus,
  /** For a replaced card: the owner's edit, or a newer card. */
  replacedBy: v.optional(v.union(v.literal('edited'), v.literal('replaced'))),
  cancelReason: v.optional(v.string()),
  result: v.optional(v.array(cardRow)),
  /** What list_recent_changes says about undoing it once it ran: 'available' (the default) or a reason. */
  undo: v.optional(v.string()),
});

const historyItem = v.union(
  v.object({ role: v.union(v.literal('staff'), v.literal('assistant')), text: v.string() }),
  v.object({ card: historyCard }),
);

const CARD_NOTE = "Card shown to the owner; nothing has run yet. Don't say it is done.";
const MINUTE = 60_000;

type EvalHistory = (typeof historyItem)['type'][];
type RecentRow = (typeof recentRow)['type'];

/**
 * The case's history as stored messages and cards, a minute apart, ending just before the owner's new message; and the
 * cards that ran as list_recent_changes rows (newest first, in this conversation), as the real tool would list them.
 */
function storedHistory(history: EvalHistory, now: number): { messages: HistoryMessage[]; changes: HistoryChange[]; recent: RecentRow[] } {
  const messages: HistoryMessage[] = [];
  const changes: HistoryChange[] = [];
  const recent: RecentRow[] = [];
  history.forEach((item, index) => {
    const at = now - (history.length - index) * MINUTE;
    if (!('card' in item)) {
      messages.push({ role: item.role, text: item.text, createdAt: at });
      return;
    }
    const { card } = item;
    const ran = card.status === 'confirmed' || card.status === 'running';
    changes.push({
      _id: card.id as Id<'staffTaskChanges'>, kind: card.kind, op: card.op, source: card.source,
      input: card.undoOf ? { direction: 'reverse', undo: { type: 'fields', targets: [] } } : { direction: 'forward', args: card.args ?? {} },
      undoOf: card.undoOf as Id<'staffTaskChanges'> | undefined, editedFrom: card.editedFrom as Id<'staffTaskChanges'> | undefined,
      createdAt: at, status: card.status, expiresAt: card.status === 'expired' ? at : now + 10 * MINUTE,
      claimedAt: ran ? at : undefined, progress: undefined, undoneBy: undefined, refusal: undefined,
      cancelReason: card.cancelReason, result: card.result ? { rows: card.result } : undefined,
      outcome: { kind: card.status === 'replaced' ? (card.replacedBy ?? 'replaced') : card.status === 'pending' ? 'shown' : card.status, at },
    });
    if (!ran) return;
    const { date, time } = resortLocalParts(at);
    recent.unshift({
      change_id: card.id, task: card.kind, op: card.op, ...(card.undoOf ? { undoes: card.undoOf } : {}), status: card.status,
      when: `${date} ${time}`, by: 'you', in_this_conversation: true, undo: card.undo ?? 'available', ...(card.result ? { result: card.result } : {}),
    });
  });
  return { messages, changes, recent };
}

/** Whether this deployment's own URL is a local backend (127.0.0.1, localhost or ::1): the eval never runs on a cloud one. */
function onLocalBackend(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

export const evalCase = internalAction({
  args: {
    say: v.string(),
    history: v.optional(v.array(historyItem)),
    tasks: v.array(evalTask),
    /** What each read tool returns, by tool name. */
    reads: v.record(v.string(), v.any()),
    recent: v.array(recentRow),
  },
  returns: v.object({
    model: v.string(),
    reply: v.union(v.string(), v.null()),
    choices: v.array(v.string()),
    calls: v.array(v.object({ name: v.string(), args: v.any() })),
    /** How many cards the turn would have prepared (stubbed: none is made). */
    cards: v.number(),
  }),
  handler: async (_ctx, args) => {
    // Deployed everywhere like every function, so it refuses before anything else unless this backend is local.
    if (!onLocalBackend(env.CONVEX_CLOUD_URL)) throw new Error('The Ask AI eval runs only on a local backend; this deployment is not one.');
    const apiKey = readEnv('AI_API_KEY');
    if (!apiKey) throw new Error('Set AI_API_KEY on this local deployment to run the Ask AI eval.');
    const { apiBase, model } = staffAssistantModel();
    const owner = { role: 'owner' as const, capabilities: staffCapabilities('owner') };
    const tools = buildToolset([...aiTasksFor(owner).map(toolTask), ...args.tasks]);
    const startedAt = Date.now();
    const history = storedHistory(args.history ?? [], startedAt);
    const messages: ChatMessage[] = [
      { role: 'system', content: staffAssistantSystemPrompt(tools.tasks, startedAt) },
      ...historyMessages(history.messages, history.changes, startedAt),
      { role: 'user', content: args.say },
    ];
    const recent = [...history.recent, ...args.recent];
    let cards = 0;
    const card = () => {
      const changeId = `eval_card_${++cards}`;
      return { content: JSON.stringify({ ok: true, change_id: changeId, note: CARD_NOTE }), changeId };
    };
    const result = await runAssistantLoop({
      messages, tools, deadlineAt: startedAt + ASSISTANT_LIMITS.turnMs,
      request: (current, defs, timeoutMs) => callAI(apiBase, apiKey, model, current, defs, undefined, {
        timeoutMs, maxOutputTokens: assistantOutputTokens(model), lenientToolArgs: true,
      }),
      execute: async (tool, toolArgs) => {
        switch (tool.type) {
          case 'read': return { content: JSON.stringify(args.reads[tool.name] ?? { results: [] }) };
          case 'recent': return { content: JSON.stringify({ changes: recent.filter(row => toolArgs.everyone === true || row.by === 'you') }) };
          case 'write': return card();
          case 'undo': {
            // A change from the recent list (cards that ran in this conversation included); any other card never ran.
            const row = recent.find(change => change.change_id === toolArgs.change_id);
            if (!row && history.changes.some(change => change._id === toolArgs.change_id)) return { content: refusedResult('not_done', 'Nothing ran, so there is nothing to undo.') };
            if (!row) return { content: refusedResult('not_found', 'No change has that id.') };
            if (row.undo !== 'available') return { content: refusedResult(row.undo, 'This change cannot be undone.') };
            return card();
          }
        }
      },
    });
    return { model, reply: result.text, choices: result.choices ?? [], calls: result.trace.map(({ name, args: callArgs }) => ({ name, args: callArgs })), cards };
  },
});
