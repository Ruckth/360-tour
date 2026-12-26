// invariant-only: plain Errors here are AI turn plumbing (deadline), caught by the turn. User-facing refusals use shared/refuse.
import { readEnv } from '../lib/env';
import { cleanChoices, type HowToShown } from '../shared/staffAssistant';
import { DEFAULT_AI_API_BASE_URL, DEFAULT_AI_MODEL, usesResponsesApi, type ChatMessage, type LlmResponse, type ToolDef } from './llm';
import { readHowTo, type AssistantToolset, type RunnableTool } from './staffTasks/tools';

/**
 * The Ask AI chat's model/tool loop, with no database or network of its own: the turn (staffAssistantTurn.ts)
 * and the eval (maintenance/staffAssistantEval.ts) pass the model request and the tool executor.
 * Budgets: at most 4 model calls, 6 tool calls and 25 seconds. One card per owner message: after a write or undo
 * call prepares a card, every later one in the turn (same response or a later one) gets one_at_a_time (plan v1.1),
 * so a second card can never silently replace the first while the reply speaks of both.
 * A card and a how-to guide never come together: show_how_to is refused once a card is prepared, and ends the turn.
 * Neighbouring read calls in one response run at the same time; writes, undo and ask_owner run one at a time, after every
 * call before them, and tool results go back in the order the model asked.
 * A call whose arguments are not a JSON object is refused (invalid_args) and the turn goes on, and it is replayed to
 * the provider with "{}" arguments; calls after ask_owner or show_how_to in the same response do not run.
 */

/** Per owner message: model calls, tool calls, wall time, and one call's time. */
export const ASSISTANT_LIMITS = { modelCalls: 4, toolCalls: 6, turnMs: 25_000, callMs: 15_000 } as const;

/**
 * One reply's token budget. Chat Completions counts only the visible reply, so it stays short; on the Responses API
 * reasoning tokens count too, so those models get the concierge's 4096 (a small cap there cuts replies off).
 */
export function assistantOutputTokens(model: string): number {
  return usesResponsesApi(model) ? 4096 : 600;
}

export const ONE_AT_A_TIME = 'One card per message: this call did not run. Tell the owner about the card you prepared, and offer this change for after it.';

/** The model: AI_STAFF_MODEL when set, else the concierge's own model, through the same provider and key. */
export function staffAssistantModel(): { apiBase: string; model: string } {
  return {
    apiBase: readEnv('AI_API_BASE_URL') || DEFAULT_AI_API_BASE_URL,
    model: readEnv('AI_STAFF_MODEL')?.trim() || readEnv('AI_SIMPLE_MODEL')?.trim() || DEFAULT_AI_MODEL,
  };
}

/** What a tool call returns to the model (JSON text), and the card it prepared, if any. */
export type ToolOutcome = { content: string; changeId?: string };
/**
 * One tool call as the turn logs it (names and `ms` only) and the eval scores it. `args` is {} when they were not a JSON
 * object; `ms` is 0 for a call that did not run.
 */
export type ToolTrace = { name: string; args: Record<string, unknown>; result: string; ms: number };

export type LoopResult = {
  /** The reply to store, or null when the model wrote none. */
  text: string | null;
  /** Quick replies, when the turn ended with ask_owner. */
  choices?: string[];
  /** What to show under the reply, when the turn ended with show_how_to, and what was asked for when there is no guide. */
  howTo?: HowToShown;
  topic?: string;
  /** The last card a write tool prepared in this turn. */
  changeId?: string;
  trace: ToolTrace[];
};

export type LoopOptions = {
  messages: ChatMessage[];
  tools: AssistantToolset;
  deadlineAt: number;
  request: (messages: ChatMessage[], tools: ToolDef[], timeoutMs: number) => Promise<LlmResponse>;
  /** Runs a read, write, recent or undo tool. Refusals come back as content; a throw becomes a refused result. */
  execute: (tool: RunnableTool, args: Record<string, unknown>) => Promise<ToolOutcome>;
  now?: () => number;
};

export function refusedResult(error: string, message: string): string {
  return JSON.stringify({ ok: false, error, message });
}

function parseArgs(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * The model's tool calls as they go back into the conversation. Unreadable arguments become "{}" (the tool result
 * already says the call was refused), so a strict provider never rejects the next call over JSON it sent itself.
 */
function replayable(response: LlmResponse): Extract<ChatMessage, { role: 'assistant' }> {
  const readable = (text: unknown) => typeof text === 'string' && parseArgs(text) !== null;
  const calls = response.tool_calls?.map(call => readable(call.function.arguments) ? call : { ...call, function: { ...call.function, arguments: '{}' } });
  const output = response.responsesOutput?.map(item => item.type === 'function_call' && !readable(item.arguments) ? { ...item, arguments: '{}' } : item);
  return { role: 'assistant', content: response.content, ...(calls ? { tool_calls: calls } : {}), ...(output ? { responsesOutput: output } : {}) };
}

export async function runAssistantLoop(options: LoopOptions): Promise<LoopResult> {
  const { messages, tools, deadlineAt, request, execute } = options;
  const now = options.now ?? Date.now;
  const trace: ToolTrace[] = [];
  let changeId: string | undefined;
  let toolCalls = 0;
  let wrote = false;
  for (let call = 1; ; call++) {
    const remaining = deadlineAt - now();
    if (remaining <= 0) throw new Error('Ask AI turn deadline exceeded');
    const final = call >= ASSISTANT_LIMITS.modelCalls || toolCalls >= ASSISTANT_LIMITS.toolCalls;
    if (final && call > 1) {
      messages.push({ role: 'system', content: 'Tool budget ended; no more tools will run. Reply to the owner now from the tool results above, and never say a change ran unless a result says "Done".' });
    }
    const response = await request(messages, final ? [] : tools.defs, Math.min(remaining, ASSISTANT_LIMITS.callMs));
    // The last call is offered no tools; any it still asks for are ignored, never run.
    if (final || !response.tool_calls?.length) return { text: response.content?.trim() || null, changeId, trace };

    messages.push(replayable(response));
    // What ends the turn: a question to the owner, or a guide.
    let ended: Pick<LoopResult, 'text' | 'choices' | 'howTo' | 'topic'> | null = null;
    // Calls started but not yet answered, in the model's order: neighbouring reads run at the same time.
    let pending: { id: string; name: string; args: Record<string, unknown>; done: Promise<{ result: string; ms: number }> }[] = [];
    const flush = async () => {
      for (const item of pending) {
        const { result, ms } = await item.done;
        trace.push({ name: item.name, args: item.args, result, ms });
        messages.push({ role: 'tool', content: result, tool_call_id: item.id });
      }
      pending = [];
    };
    /** Runs one tool, never rejecting: a failure is its result. */
    const runTool = async (tool: RunnableTool, args: Record<string, unknown>) => {
      const startedAt = now();
      try {
        const outcome = await execute(tool, args);
        if (outcome.changeId) {
          changeId = outcome.changeId;
          // Only a card that was actually prepared uses up this message's one change.
          wrote = true;
        }
        return { result: outcome.content, ms: now() - startedAt };
      } catch {
        return { result: refusedResult('tool_failed', 'This tool failed; nothing changed.'), ms: now() - startedAt };
      }
    };
    for (const toolCall of response.tool_calls) {
      const name = toolCall.function.name;
      // Arguments that are not a JSON object are refused below, never read as {}.
      const args = parseArgs(toolCall.function.arguments);
      const tool = tools.byName.get(name);
      // A write or undo card depends on everything before it, its one-card and time checks included.
      if (tool?.type === 'write' || tool?.type === 'undo') await flush();
      let refused: string | undefined;
      let run: RunnableTool | undefined;
      if (++toolCalls > ASSISTANT_LIMITS.toolCalls) {
        refused = refusedResult('tool_budget', 'The tool budget for this message is spent; this call did not run.');
      } else if (ended) {
        refused = ended.howTo ? refusedResult('after_how_to', 'You showed the owner how to do it; that ends your turn. This call did not run.')
          : refusedResult('after_question', 'You asked the owner a question; wait for their answer. This call did not run.');
      } else if (!tool) {
        refused = refusedResult('unknown_tool', `There is no tool named ${JSON.stringify(name)}. Use only the tools you were given.`);
      } else if (!args) {
        refused = refusedResult('invalid_args', 'The arguments were not a JSON object; this call did not run. Call it again with valid JSON.');
      } else if (tool.type === 'ask') {
        const question = typeof args.question === 'string' ? args.question.trim() : '';
        if (question) {
          const choices = cleanChoices(args.options);
          ended = { text: question, ...(choices.length ? { choices } : {}) };
          refused = JSON.stringify({ ok: true, note: 'Question shown to the owner. Wait for their answer.' });
        } else {
          refused = refusedResult('invalid_args', 'Write the question to ask; nothing was shown to the owner.');
        }
      } else if (tool.type === 'howTo') {
        const read = wrote ? { refused: 'You prepared a card in this message, so no guide was shown. Tell the owner about the card.' } : readHowTo(tool, args);
        if ('refused' in read) {
          refused = refusedResult(wrote ? 'one_at_a_time' : 'invalid_args', read.refused);
        } else {
          ended = { text: read.answer, howTo: read.howTo, ...(read.topic ? { topic: read.topic } : {}) };
          refused = JSON.stringify({ ok: true, note: 'Shown to the owner with your answer.' });
        }
      } else if ((tool.type === 'write' || tool.type === 'undo') && wrote) {
        refused = refusedResult('one_at_a_time', ONE_AT_A_TIME);
      } else if (now() >= deadlineAt) {
        refused = refusedResult('deadline', 'Out of time for this message; this call did not run.');
      } else {
        run = tool;
      }
      const done = run && args ? runTool(run, args) : Promise.resolve({ result: refused!, ms: 0 });
      pending.push({ id: toolCall.id, name, args: args ?? {}, done });
      // Nothing after a card starts until the card is prepared (or refused).
      if (tool?.type === 'write' || tool?.type === 'undo') await flush();
    }
    await flush();
    if (ended) return { ...ended, changeId, trace };
  }
}
