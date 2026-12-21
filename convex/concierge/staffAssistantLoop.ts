// invariant-only: plain Errors here are AI turn plumbing (deadline), caught by the turn. User-facing refusals use shared/refuse.
import { readEnv } from '../lib/env';
import { cleanChoices } from '../shared/staffAssistant';
import { DEFAULT_AI_API_BASE_URL, DEFAULT_AI_MODEL, usesResponsesApi, type ChatMessage, type LlmResponse, type ToolDef } from './llm';
import type { AssistantTool, AssistantToolset } from './staffTasks/tools';

/**
 * The Ask AI chat's model/tool loop, with no database or network of its own: the turn (staffAssistantTurn.ts)
 * and the eval (maintenance/staffAssistantEval.ts) pass the model request and the tool executor.
 * Budgets: at most 4 model calls, 6 tool calls and 25 seconds. One card per owner message: after a write or undo
 * call prepares a card, every later one in the turn (same response or a later one) gets one_at_a_time (plan v1.1),
 * so a second card can never silently replace the first while the reply speaks of both.
 * A call whose arguments are not a JSON object is refused (invalid_args) and the turn goes on, and it is replayed to
 * the provider with "{}" arguments; calls after ask_owner in the same response do not run.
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
/** One tool call as the turn logs it (names only) and the eval scores it. `args` is {} when they were not a JSON object. */
export type ToolTrace = { name: string; args: Record<string, unknown>; result: string };

export type LoopResult = {
  /** The reply to store, or null when the model wrote none. */
  text: string | null;
  /** Quick replies, when the turn ended with ask_owner. */
  choices?: string[];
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
  execute: (tool: Exclude<AssistantTool, { type: 'ask' }>, args: Record<string, unknown>) => Promise<ToolOutcome>;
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
    let asked: { question: string; choices: string[] } | null = null;
    for (const toolCall of response.tool_calls) {
      const name = toolCall.function.name;
      // Arguments that are not a JSON object are refused below, never read as {}.
      const args = parseArgs(toolCall.function.arguments);
      const tool = tools.byName.get(name);
      let result: string;
      if (++toolCalls > ASSISTANT_LIMITS.toolCalls) {
        result = refusedResult('tool_budget', 'The tool budget for this message is spent; this call did not run.');
      } else if (asked) {
        result = refusedResult('after_question', 'You asked the owner a question; wait for their answer. This call did not run.');
      } else if (!tool) {
        result = refusedResult('unknown_tool', `There is no tool named ${JSON.stringify(name)}. Use only the tools you were given.`);
      } else if (!args) {
        result = refusedResult('invalid_args', 'The arguments were not a JSON object; this call did not run. Call it again with valid JSON.');
      } else if (tool.type === 'ask') {
        const question = typeof args.question === 'string' ? args.question.trim() : '';
        if (question) {
          asked = { question, choices: cleanChoices(args.options) };
          result = JSON.stringify({ ok: true, note: 'Question shown to the owner. Wait for their answer.' });
        } else {
          result = refusedResult('invalid_args', 'Write the question to ask; nothing was shown to the owner.');
        }
      } else if ((tool.type === 'write' || tool.type === 'undo') && wrote) {
        result = refusedResult('one_at_a_time', ONE_AT_A_TIME);
      } else if (now() >= deadlineAt) {
        result = refusedResult('deadline', 'Out of time for this message; this call did not run.');
      } else {
        try {
          const outcome = await execute(tool, args);
          result = outcome.content;
          if (outcome.changeId) {
            changeId = outcome.changeId;
            // Only a card that was actually prepared uses up this message's one change.
            wrote = true;
          }
        } catch {
          result = refusedResult('tool_failed', 'This tool failed; nothing changed.');
        }
      }
      trace.push({ name, args: args ?? {}, result });
      messages.push({ role: 'tool', content: result, tool_call_id: toolCall.id });
    }
    if (asked) return { text: asked.question, ...(asked.choices.length ? { choices: asked.choices } : {}), changeId, trace };
  }
}
