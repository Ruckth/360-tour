// invariant-only: plain Errors here are AI turn plumbing, caught by the turn or read by the model. User-facing refusals use shared/refuse.
import type { ChatMessage, LlmResponse, ToolDef } from './llm';

/**
 * The one AI loop: ask the model, run the tools it calls, ask again, until the rules end the turn. It has no database,
 * network or words of its own. Guest chat (./turn) and Ask AI (./staffAssistantLoop) each bring their own rules.
 *
 * What it guarantees to both:
 *   - no question to the model after the deadline, and none longer than the time left;
 *   - a call whose arguments are not a JSON object never runs, and goes back as "{}", so the provider accepts it;
 *   - neighbouring calls run together; one that must run `alone` waits for every call before it, and holds up every call after it;
 *   - each call gets exactly one result, and results go back in the order the model asked;
 *   - the conversation only grows, so the provider's cache and its own reasoning blocks stay valid;
 *   - the last question, after `closing`, offers no tools; nor does one that asks for an answer once more.
 */

export type LoopCall = {
  id: string;
  name: string;
  /** Null when they were not a JSON object. */
  args: Record<string, unknown> | null;
  /** Which answer of this turn asked for it, from 1. */
  asked: number;
};
export type RunnableCall = LoopCall & { args: Record<string, unknown> };

/** An answer in words ends the turn, or is asked for once more after this note. The rules must see to it that it ends. */
export type Finish<End> = { end: End } | { again: string };

export type LoopRules<End> = {
  limits: { toolCalls: number; callMs: number };
  /** What the model is told before its last question, the one without tools. */
  closing: string;
  /** What to do with an answer: run its calls, leave them and ask for words only (`close`), or end the turn. */
  answered: (response: LlmResponse, asked: number) => 'run' | 'close' | Finish<End>;
  /** What to do with the answer to a question without tools. */
  last: (response: LlmResponse) => Finish<End>;
  alone: (name: string) => boolean;
  /** The result of a call that must not run, or null when it may. A throw refuses it too, with the words of `failed`. */
  refuse: (call: LoopCall, now: { overBudget: boolean; late: boolean }) => string | null | Promise<string | null>;
  execute: (call: RunnableCall) => Promise<string>;
  /** The result of a call that threw. */
  failed: (error: unknown) => string;
  /** Sees every result, in the model's order, before the model does. */
  result: (call: LoopCall, result: string, ms: number) => void | Promise<void>;
  /** After all calls of an answer: ask again, ask for words only, or end the turn. */
  next: (spent: { asked: number; toolCalls: number }) => 'ask' | 'close' | { end: End } | Promise<'ask' | 'close' | { end: End }>;
};

export type LoopOptions = {
  messages: ChatMessage[];
  tools: ToolDef[];
  deadlineAt: number;
  request: (messages: ChatMessage[], tools: ToolDef[], timeoutMs: number) => Promise<LlmResponse>;
  /** Milliseconds of each question to the model, a failed one too. */
  onModel?: (ms: number) => void;
  now?: () => number;
};

function parseArgs(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string') return null;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The model's answer as it goes back into the conversation. */
function replayable(response: LlmResponse): Extract<ChatMessage, { role: 'assistant' }> {
  const calls = response.tool_calls?.map(call => parseArgs(call.function.arguments) ? call : { ...call, function: { ...call.function, arguments: '{}' } });
  const items = response.providerItems?.map(item => item.type === 'function_call' && !parseArgs(item.arguments) ? { ...item, arguments: '{}' } : item);
  return { role: 'assistant', content: response.content, ...(calls ? { tool_calls: calls } : {}), ...(items ? { providerItems: items } : {}) };
}

export async function runLoop<End>({ messages, tools, deadlineAt, request, onModel, now = Date.now }: LoopOptions, rules: LoopRules<End>): Promise<End> {
  let toolCalls = 0;
  /** With a note it is a question without tools. */
  const ask = async (note?: string) => {
    const askedAt = now();
    const remaining = deadlineAt - askedAt;
    if (remaining <= 0) throw new Error('AI turn deadline exceeded');
    if (note) messages.push({ role: 'system', content: note });
    try {
      return await request(messages, note ? [] : tools, Math.min(remaining, rules.limits.callMs));
    } finally {
      onModel?.(now() - askedAt);
    }
  };
  const finish = async (response: LlmResponse, step: Finish<End>): Promise<End> => {
    while ('again' in step) {
      messages.push(replayable(response));
      response = await ask(step.again);
      step = rules.last(response);
    }
    return step.end;
  };
  const run = async (call: RunnableCall) => {
    const startedAt = now();
    const result = await rules.execute(call).catch(rules.failed);
    return { result, ms: now() - startedAt };
  };

  for (let asked = 1; ; asked++) {
    const response = await ask();
    const step = rules.answered(response, asked);
    if (step === 'close') break;
    if (step !== 'run') return await finish(response, step);

    messages.push(replayable(response));
    // Calls started but not yet answered, in the model's order. None of them can reject.
    let pending: { call: LoopCall; done: Promise<{ result: string; ms: number }> }[] = [];
    const settle = async () => {
      for (const { call, done } of pending) {
        const { result, ms } = await done;
        await rules.result(call, result, ms);
        messages.push({ role: 'tool', content: result, tool_call_id: call.id });
      }
      pending = [];
    };
    for (const { id, function: { name, arguments: text } } of response.tool_calls ?? []) {
      const call = { id, name, args: parseArgs(text), asked };
      const alone = rules.alone(name);
      if (alone) await settle();
      let refused: string | null;
      try {
        refused = await rules.refuse(call, { overBudget: ++toolCalls > rules.limits.toolCalls, late: now() >= deadlineAt });
        if (refused === null && !call.args) throw new Error('Tool arguments must be an object');
      } catch (error) {
        refused = rules.failed(error);
      }
      pending.push({ call, done: refused === null ? run(call as RunnableCall) : Promise.resolve({ result: refused, ms: 0 }) });
      if (alone) await settle();
    }
    await settle();

    const next = await rules.next({ asked, toolCalls });
    if (next === 'close') break;
    if (next !== 'ask') return next.end;
  }
  const response = await ask(rules.closing);
  return await finish(response, rules.last(response));
}
