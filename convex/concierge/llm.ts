// invariant-only: plain Errors here are AI turn and tool plumbing, read by the model rather than a person. User-facing refusals use shared/refuse.
import type { Id } from '../_generated/dataModel';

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
  /** The provider's own answer with its reasoning (Claude's blocks, OpenAI's items, OpenRouter's reasoning), sent back as it came, only within this turn. */
  providerItems?: Record<string, unknown>[];
};

export type LlmCallTrace = {
  model: string;
  /** The tier OpenAI actually used; a `fast` request can run, and is billed, as `default`, and newer models call it `priority`. */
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

/** Names the sender of a note that comes in the middle of a conversation. */
export const APP_NOTE = 'This app sent the following while you were working.\n';

/** One question, the same for every provider, as plain JSON: Claude's goes through an action (./claude). Each kind takes what it knows. */
export type AiQuestion = {
  model: string;
  /** The turn so far; the first message is its system text. */
  messages: ChatMessage[];
  /** Every tool of the turn, on its last call too. */
  tools: ToolDef[];
  noTools: boolean;
  /** Claude: the system text before this mark is the same for everybody, so its cache may keep it. */
  changesAfter: string;
  /** Claude: how much it thinks. */
  effort: 'low' | 'medium' | 'high';
  /** OpenAI: its quicker tier, billed double. */
  fast?: boolean;
  /** Reasoning counts too. */
  maxTokens: number;
  timeoutMs: number;
  /** Read it word by word. Without this the answer is read whole. */
  stream?: boolean;
  /** Keep an answer whose tool arguments are not a JSON object, for a turn that refuses such a call by itself. */
  lenientToolArgs?: boolean;
  /** The Ask AI chat, and the message there it answers, that shows a streamed answer's words as they come. */
  showIn?: { threadId: Id<'staffAssistantThreads'>; messageId: Id<'staffAssistantMessages'> };
};

/** `refused`: its own safety check. `failed`: a status, `timeout`, `connection` or an error's class. `invalid`: the names an unusable answer called. */
export type AiAnswer = { trace: LlmCallTrace } & (
  | { response: LlmResponse } | { refused: true } | { invalid: unknown[] } | { failed: string });

/** An answer that must be thrown away. Carries the names it called as hints for the turn, never its text or arguments. */
export class InvalidAiResponseError extends Error {
  readonly toolNames: string[];

  constructor(toolNames: unknown[] = []) {
    super('Invalid AI response');
    this.toolNames = [...new Set(toolNames.filter(name => typeof name === 'string'))];
  }
}

/**
 * Reject the whole provider batch before any tool can execute. With `checkArgs` false (AiQuestion.lenientToolArgs)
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

export function classifyComplexity(message: string): 'simple' | 'complex' {
  // Only a hint: more thinking for Claude, or a second model (AI_COMPLEX_MODEL). Constraint count is not a capability boundary.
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
