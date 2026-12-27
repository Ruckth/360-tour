// invariant-only: plain Errors here are operator tooling (a missing model key). User-facing refusals use shared/refuse.
import { v } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import { internalAction, staffCapabilities } from '../auth/model';
import {
  ASSISTANT_LIMITS, aiFor, aiTasksFor, buildToolset, callRow, historyMessages, howToFor, refusedResult,
  runAssistantLoop, staffAssistantSystemPrompt, toolTask,
  type ChatMessage, type HistoryChange, type HistoryMessage, type LlmCallTrace,
} from '../concierge/model';
import { howToShown } from '../shared/staffAssistant';
import { cardRow, staffTaskOp, staffTaskStatus, undoRole } from '../shared/staffTasks';
import { resortLocalParts } from '../shared/time';
import { requireLocalBackend } from './localOnly';

// Ask AI chat eval (scripts/staff-assistant-eval.ts): one owner message through the real prompt, history, tools, model
// and loop, with every tool stubbed from the case. Nothing reads or writes the database and no card is made. It calls
// the model, so it runs only on a LOCAL backend (it refuses anywhere else) with the model's key set there. Internal: run
// it through the wrapper, which also refuses a cloud target before calling and stops at a dollar limit:
//   bun run eval:staff-assistant --help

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
  newest_undo_or_redo: v.optional(v.object({ kind: undoRole, change_id: v.string() })),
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
  v.object({ role: v.union(v.literal('staff'), v.literal('assistant')), text: v.string(), /** A guide it showed with this answer. */ howTo: v.optional(howToShown) }),
  v.object({ card: historyCard }),
);

/** One question to the model: time, how it ended, tokens and dollars (null when the model has no known price). */
const aiCallRow = v.object({
  ms: v.number(), firstWordMs: v.union(v.number(), v.null()), stop: v.string(), tokensIn: v.number(), cached: v.number(), tokensOut: v.number(), cost: v.union(v.number(), v.null()),
});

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
      messages.push({ role: item.role, text: item.text, createdAt: at, howTo: item.howTo });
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
    /** The guide the app put under the answer ("none" when it has none for it), or null when it was asked for none. */
    guide: v.union(v.string(), v.null()),
    ms: v.number(),
    aiCalls: v.array(aiCallRow),
    /** Why the turn broke off (the owner then sees a notice), or null. */
    failed: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    requireLocalBackend('The Ask AI eval');
    const aiCalls: LlmCallTrace[] = [];
    const ai = aiFor(ctx, 'staff', { onResponse: call => { aiCalls.push(call); } });
    if (!ai) throw new Error('Set the key of the chosen model on this local deployment to run the Ask AI eval.');
    const owner = { role: 'owner' as const, capabilities: staffCapabilities('owner'), companyScope: true };
    const howTo = howToFor(owner);
    const tools = buildToolset([...aiTasksFor(owner).map(toolTask), ...args.tasks], howTo);
    const startedAt = Date.now();
    const history = storedHistory(args.history ?? [], startedAt);
    const messages: ChatMessage[] = [
      { role: 'system', content: staffAssistantSystemPrompt(tools.tasks, startedAt, howTo !== undefined) },
      ...historyMessages(history.messages, history.changes, startedAt),
      { role: 'user', content: args.say },
    ];
    const recent = [...history.recent, ...args.recent];
    let cards = 0;
    const card = () => {
      const changeId = `eval_card_${++cards}`;
      return { content: JSON.stringify({ ok: true, change_id: changeId, note: CARD_NOTE }), changeId };
    };
    const turn = await runAssistantLoop({
      messages, tools, deadlineAt: startedAt + ASSISTANT_LIMITS.turnMs,
      request: (current, offered, timeoutMs) => ai.request(current, tools.defs, { timeoutMs, noTools: !offered.length }),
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
    }).then(result => ({ ...result, failed: null }), (error: Error) => ({ text: null, choices: undefined, howTo: undefined, trace: [], failed: error.message }));
    return {
      model: ai.model, reply: turn.text, choices: turn.choices ?? [], calls: turn.trace.map(({ name, args: callArgs }) => ({ name, args: callArgs })), cards, guide: turn.howTo?.guide ?? null,
      ms: Date.now() - startedAt, aiCalls: aiCalls.map(callRow), failed: turn.failed,
    };
  },
});
