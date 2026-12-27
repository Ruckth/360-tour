// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import type { Id } from '../_generated/dataModel';

export const DEFAULT_AI_MODEL = 'openai/gpt-6-luna';

export const DEFAULT_AI_API_BASE_URL = 'https://openrouter.ai/api/v1';

export type ToolCall = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[]; providerItems?: Record<string, unknown>[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export type ToolDef = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: {
      type: 'object';
      properties: Record<string, { type: string; description?: string; enum?: readonly (string | number)[]; minimum?: number; maximum?: number; format?: string; pattern?: string; additionalProperties?: { type: string[] }; items?: { type: string }; minItems?: number; maxItems?: number }>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
};

export type LlmResponse = {
  content: string | null;
  tool_calls?: ToolCall[];
  finishReason?: string;
  /** The provider's own answer with its reasoning (Responses items, Claude content blocks), sent back as it came, only within this turn. */
  providerItems?: Record<string, unknown>[];
};

export type LlmCallTrace = {
  model: string;
  /** The tier OpenAI actually used; a Fast request may run, and is billed, as `default`. */
  serviceTier?: string;
  latencyMs: number;
  /** When its first word came, for a streamed answer in words. */
  firstWordMs?: number;
  finishReason?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };
};

/** One question for Claude (./claude), as plain JSON. Here because ./claude itself may only be loaded by its own action. */
export type ClaudeRequest = {
  model: string;
  /** The turn so far; the first message is its system text. */
  messages: ChatMessage[];
  /** Every tool of the turn, on its last call too. */
  tools: ToolDef[];
  noTools: boolean;
  /** The system text before this mark is the same for everybody, so Claude's cache may keep it. */
  changesAfter: string;
  effort: 'low' | 'medium' | 'high';
  /** Reasoning counts too. */
  maxTokens: number;
  timeoutMs: number;
  /** Read it word by word. Without this the answer is read whole. */
  stream?: boolean;
  /** The Ask AI chat, and the message there it answers, that shows a streamed answer's words as they come. */
  showIn?: { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> };
};

/** `failed` is a status, `timeout`, `connection` or an error's class; `invalid` the names an unusable answer called. */
export type ClaudeAnswer = { trace?: LlmCallTrace } & (
  | { response: LlmResponse } | { refused: true } | { invalid: string[] } | { failed: string });

/** An answer that must be thrown away. Carries the names it called as hints for the turn, never its text or arguments. */
export class InvalidAiResponseError extends Error {
  readonly toolNames: string[];

  constructor(toolNames: unknown[] = []) {
    super('Invalid AI response');
    this.toolNames = [...new Set(toolNames.filter(name => typeof name === 'string'))];
  }
}

/**
 * Reject the whole provider batch before any tool can execute. With `checkArgs` false (CallOptions.lenientToolArgs)
 * a call whose arguments are not a JSON object passes through for the caller to refuse on its own.
 */
export function validateToolCalls(calls: ToolCall[], invalid: () => InvalidAiResponseError, checkArgs = true) {
  const ids = new Set<string>();
  for (const call of calls) {
    if (!call.id.trim() || ids.has(call.id) || !call.function.name.trim()) throw invalid();
    ids.add(call.id);
    if (!checkArgs) continue;
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      throw invalid();
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw invalid();
  }
}

export type CallOptions = {
  timeoutMs?: number;
  maxOutputTokens?: number;
  /**
   * Keep a batch whose tool arguments are not a JSON object; the caller refuses each such call itself (the staff
   * assistant's loop answers it with invalid_args). The guest concierge leaves this off and rejects the batch.
   */
  lenientToolArgs?: boolean;
  /** The account's Fast replies setting. Sent only to OpenAI, which bills Fast mode at 2x. */
  fast?: boolean;
};

function fastTier(apiBase: string, options: CallOptions): 'fast' | undefined {
  if (!options.fast) return undefined;
  try {
    return new URL(apiBase).hostname === 'api.openai.com' ? 'fast' : undefined;
  } catch {
    return undefined;
  }
}

function tierTrace(data: { service_tier?: unknown }) {
  return typeof data?.service_tier === 'string' ? { serviceTier: data.service_tier } : {};
}

/** Models that need the Responses API (function calling with reasoning); every other model uses Chat Completions. */
export function usesResponsesApi(model: string): boolean {
  const modelId = model.replace(/^openai\//, '');
  return modelId === 'gpt-6.1-sol' || modelId === 'gpt-6.2-sol';
}

export async function callAI(
  apiBase: string,
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  tools: ToolDef[],
  onResponse?: (trace: LlmCallTrace) => void,
  options: CallOptions = {}
): Promise<LlmResponse> {
  const modelId = model.replace(/^openai\//, '');
  if (usesResponsesApi(model)) {
    return callResponses(apiBase, apiKey, model, messages, tools, onResponse, options);
  }
  const serviceTier = fastTier(apiBase, options);
  const body: {
    model: string;
    messages: ChatMessage[];
    temperature?: number;
    max_tokens?: number;
    max_completion_tokens?: number;
    reasoning_effort?: 'none';
    tools?: ToolDef[];
    tool_choice?: 'auto';
    service_tier?: 'fast';
  } = {
    model,
    messages,
    temperature: 0.7,
    max_tokens: options.maxOutputTokens ?? 500,
    ...(serviceTier ? { service_tier: serviceTier } : {})
  };
  // Luna's Chat Completions function calling requires reasoning to be disabled.
  if (modelId === 'gpt-6-luna') {
    delete body.temperature;
    delete body.max_tokens;
    body.max_completion_tokens = options.maxOutputTokens ?? 500;
    body.reasoning_effort = 'none';
  }

  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, options.timeoutMs ?? 15_000));
  try {
    const res = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });

    if (!res.ok) {
      throw new Error(`AI API error (${res.status})`);
    }

    const data = await res.json();
    const message = data?.choices?.[0]?.message;
    const trace = (finishReason: string | undefined) => {
      onResponse?.({ model: data?.model ?? model, ...tierTrace(data), latencyMs: Date.now() - startedAt, finishReason, usage: data?.usage });
    };
    const invalid = () => {
      trace(data?.choices?.[0]?.finish_reason ?? 'invalid');
      return new InvalidAiResponseError(Array.isArray(message?.tool_calls)
        ? message.tool_calls.map((call: ToolCall | null) => call?.function?.name) : []);
    };
    if (!message || typeof message !== 'object' || (message.content != null && typeof message.content !== 'string') ||
      (message.tool_calls !== undefined && (!Array.isArray(message.tool_calls) || message.tool_calls.some((call: ToolCall) =>
        !call || typeof call.id !== 'string' || call.type !== 'function' || typeof call.function?.name !== 'string' || typeof call.function?.arguments !== 'string')))) {
      throw invalid();
    }
    validateToolCalls(message.tool_calls ?? [], invalid, !options.lenientToolArgs);
    if (['length', 'content_filter'].includes(data.choices?.[0]?.finish_reason)) throw invalid();
    trace(data.choices?.[0]?.finish_reason);
    const choice = data.choices?.[0]?.message;

    return {
      content: choice?.content ?? null,
      tool_calls: choice?.tool_calls,
      ...(data.choices?.[0]?.finish_reason ? { finishReason: data.choices[0].finish_reason } : {})
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function classifyComplexity(message: string): 'simple' | 'complex' {
  // This is only a routing hint for an explicitly configured complex model.
  // Constraint count is not a capability boundary; both routes default to Luna.
  const decision = /\b(?:compar\w*|recommend\w*|plan\w*|choose|decide|best|optimi[sz]\w*|trade.?offs?)\b|เปรียบเทียบ|แนะนำ|วางแผน|เลือก|คุ้มที่สุด|비교|추천|계획|선택|최적/i;
  const constraints = [
    /\b(?:budget|under|at most|no more than|cheapest|afford\w*)\b|งบ|ไม่เกิน|예산|이하/i,
    /\b\d+\s*(?:adults?|children|kids?|guests?|people|persons?)\b|\b(?:family|couple|group)\b|ผู้ใหญ่|เด็ก|ครอบครัว|성인|아이|가족|\d+\s*명/i,
    /\b\d+\s*(?:nights?|days?|weeks?)\b|\b(?:dates?|weekend|itinerary)\b|\d{4}-\d{2}-\d{2}|\d+\s*(?:คืน|วัน|박|일)|วันที่|일정/i,
    /\b(?:quiet|private|accessible|wheelchair|bedrooms?|pool|garden)\b|เงียบ|ส่วนตัว|รถเข็น|ห้องนอน|สระ|조용|프라이빗|휠체어|침실|수영장/i,
    /\b(?:spa|massage|services?|activities|treatments?)\b|สปา|นวด|กิจกรรม|스파|마사지|서비스|활동/i
  ];
  if (decision.test(message) && constraints.filter(pattern => pattern.test(message)).length >= 3) return 'complex';
  return 'simple';
}

/** Sol requires Responses for function calling and reasoning across tool rounds. */
async function callResponses(
  apiBase: string, apiKey: string, model: string, messages: ChatMessage[], tools: ToolDef[],
  onResponse: ((trace: LlmCallTrace) => void) | undefined,
  options: CallOptions
): Promise<LlmResponse> {
  const serviceTier = fastTier(apiBase, options);
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content });
    } else if (message.role === 'assistant' && message.providerItems) {
      input.push(...message.providerItems);
    } else {
      if (message.content !== null) input.push({ role: message.role, content: message.content });
      if (message.role === 'assistant') {
        for (const call of message.tool_calls ?? []) input.push({ type: 'function_call', call_id: call.id, ...call.function });
      }
    }
  }
  const body = {
    model, input, store: false, include: ['reasoning.encrypted_content'], reasoning: { effort: 'low' },
    // This budget includes reasoning tokens as well as the visible reply.
    max_output_tokens: options.maxOutputTokens ?? 4096,
    ...(serviceTier ? { service_tier: serviceTier } : {}),
    ...(tools.length ? {
      tools: tools.map(tool => ({ type: 'function', ...tool.function, strict: false })),
      tool_choice: 'auto'
    } : {})
  };
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Math.max(1, options.timeoutMs ?? 15_000));
  try {
    const res = await fetch(`${apiBase}/responses`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body), signal: controller.signal
    });
    if (!res.ok) throw new Error(`AI API error (${res.status})`);
    const data = await res.json();
    const trace = (finishReason: string) => {
      onResponse?.({
        model: data?.model ?? model, ...tierTrace(data), latencyMs: Date.now() - startedAt, finishReason, usage: data?.usage ? {
          prompt_tokens: data.usage.input_tokens, completion_tokens: data.usage.output_tokens,
          total_tokens: data.usage.total_tokens, cost: data.usage.cost,
          prompt_tokens_details: data.usage.input_tokens_details,
          completion_tokens_details: data.usage.output_tokens_details
        } : undefined
      });
    };
    const invalid = () => {
      trace(data?.status === 'incomplete' ? 'length' : 'invalid');
      return new InvalidAiResponseError(Array.isArray(data?.output)
        ? data.output.map((item: { type?: unknown; name?: unknown } | null) => item?.type === 'function_call' ? item.name : undefined) : []);
    };
    if (!data || !Array.isArray(data.output) || !['completed', 'incomplete'].includes(data.status) || data.error) throw invalid();
    const toolCalls: ToolCall[] = [];
    const text: string[] = [];
    for (const item of data.output) {
      if (!item || typeof item !== 'object' || Array.isArray(item) ||
        (item.status !== undefined && item.status !== 'completed')) throw invalid();
      if (item.type === 'function_call') {
        if (typeof item.call_id !== 'string' || !item.call_id || typeof item.name !== 'string' || typeof item.arguments !== 'string') throw invalid();
        toolCalls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
      } else if (item.type === 'message') {
        if (item.role !== 'assistant' || !Array.isArray(item.content)) throw invalid();
        for (const part of item.content) {
          if (part?.type === 'output_text' && typeof part.text === 'string') text.push(part.text);
          else if (part?.type === 'refusal' && typeof part.refusal === 'string') text.push(part.refusal);
          else throw invalid();
        }
      } else if (item.type === 'reasoning') {
        if (!Array.isArray(item.summary) || item.summary.some((part: { type?: unknown; text?: unknown } | null) =>
          !part || part.type !== 'summary_text' || typeof part.text !== 'string') ||
          (item.encrypted_content !== undefined && typeof item.encrypted_content !== 'string')) throw invalid();
      } else throw invalid();
    }
    validateToolCalls(toolCalls, invalid, !options.lenientToolArgs);
    // All incomplete output is unsafe for tools, even if the partial arguments parse.
    if (data.status === 'incomplete') throw invalid();
    const finishReason = toolCalls.length ? 'tool_calls' : 'stop';
    trace(finishReason);
    return { content: text.join('\n') || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}), finishReason, providerItems: data.output };
  } finally {
    clearTimeout(timeout);
  }
}
