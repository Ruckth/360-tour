// invariant-only: plain Errors here are AI turn plumbing, read by the turn. User-facing refusals use shared/refuse.
import { internal } from '../_generated/api';
import type { ActionCtx } from '../auth/model';
import { aiKeyName, readEnv } from '../lib/env';
import {
  callAI, DEFAULT_AI_API_BASE_URL, DEFAULT_AI_MODEL, InvalidAiResponseError, usesResponsesApi,
  type ChatMessage, type ClaudeAnswer, type ClaudeRequest, type LlmCallTrace, type LlmResponse, type ToolDef,
} from './llm';
import { CONVERSATION_MARK } from './prompt';
import { TODAY_MARK } from './staffAssistantPrompt';

/**
 * Which AI answers, and the one way to ask it. The turn loops know only `Ai.request`.
 * A use gets Claude when its own setting (AI_GUEST_MODEL, AI_STAFF_MODEL) names a `claude-…` model. Every other name goes
 * to the provider behind AI_API_BASE_URL, as before; a stored Claude key alone changes nothing (lib/env `aiKeyName`).
 */
export type AiUse = 'guest' | 'staff';

export type AiRequestOptions = {
  timeoutMs: number;
  /** The turn's last call: no tool may be called any more. Pass the turn's tools all the same. */
  noTools?: boolean;
};

export type Ai = {
  model: string;
  /** `messages` starts with the system text and only ever grows within a turn; `tools` stays the same for all of it. */
  request: (messages: ChatMessage[], tools: ToolDef[], options: AiRequestOptions) => Promise<LlmResponse>;
};

type AiSetup = {
  /** A guest's planning question (classifyComplexity): the complex model of today's provider, more thinking with Claude. */
  hard?: boolean;
  /** The account's Fast replies setting; OpenAI only. */
  fast?: boolean;
  /** Ask AI only: the chat that shows the answer's words while they are written. */
  showIn?: ClaudeRequest['showIn'];
  onResponse?: (trace: LlmCallTrace) => void;
};

/** Reasoning counts towards it, so a small cap would cut answers off. */
const CLAUDE_MAX_TOKENS = 4096;

/**
 * Where each use's system text starts to change, the answer when Claude's safety check refuses, and whether the answer is
 * read word by word: a guest sees an answer only after its checks, so only Ask AI's is.
 */
const CLAUDE_USES = {
  // The guest's turn reads this as "not known" and hands the chat to a person.
  guest: { changesAfter: CONVERSATION_MARK, refused: '[[UNKNOWN]]', stream: false },
  staff: { changesAfter: TODAY_MARK, refused: "I can't help with that one. Please ask in another way, or use the Tasks menu.", stream: true },
} as const;

/**
 * One staff reply's token budget with today's provider. Chat Completions counts only the visible reply, so it stays short;
 * on the Responses API reasoning tokens count too, so those models get the concierge's 4096 (a small cap there cuts replies off).
 */
export function assistantOutputTokens(model: string): number {
  return usesResponsesApi(model) ? 4096 : 600;
}

function modelFor(use: AiUse, hard: boolean): string {
  const own = readEnv(use === 'guest' ? 'AI_GUEST_MODEL' : 'AI_STAFF_MODEL')?.trim();
  return own || (use === 'guest' && hard && readEnv('AI_COMPLEX_MODEL')?.trim()) || readEnv('AI_SIMPLE_MODEL')?.trim() || DEFAULT_AI_MODEL;
}

/** The AI for one turn, or null when the key it needs is not set. */
export function aiFor(ctx: Pick<ActionCtx, 'runAction'>, use: AiUse, { hard = false, fast, showIn, onResponse }: AiSetup = {}): Ai | null {
  const model = modelFor(use, hard);
  const keyName = aiKeyName(use);
  const apiKey = readEnv(keyName)?.trim();
  if (!apiKey) return null;
  if (keyName === 'ANTHROPIC_API_KEY') {
    const { changesAfter, refused, stream } = CLAUDE_USES[use];
    // One guest model: a hard question gets more thinking instead of another model. The same for every call of a turn.
    const effort = use === 'guest' && !hard ? 'low' : 'medium';
    return {
      model,
      request: async (messages, tools, { timeoutMs, noTools = false }) => {
        const question: ClaudeRequest = { model, messages, tools, noTools, changesAfter, effort, maxTokens: CLAUDE_MAX_TOKENS, timeoutMs, stream, showIn };
        const answer = JSON.parse(await ctx.runAction(internal.concierge.claude.request, { json: JSON.stringify(question) })) as ClaudeAnswer;
        if (answer.trace) onResponse?.(answer.trace);
        if ('response' in answer) return answer.response;
        if ('refused' in answer) return { content: refused, finishReason: 'refusal' };
        if ('invalid' in answer) throw new InvalidAiResponseError(answer.invalid);
        throw new Error(`AI API error (${answer.failed})`);
      },
    };
  }
  const apiBase = readEnv('AI_API_BASE_URL') || DEFAULT_AI_API_BASE_URL;
  return {
    model,
    request: async (messages, tools, { timeoutMs, noTools }) => {
      const startedAt = Date.now();
      let answered = false;
      try {
        return await callAI(apiBase, apiKey, model, messages, noTools ? [] : tools, trace => { answered = true; onResponse?.(trace); }, {
          timeoutMs, fast,
          // A malformed call is refused by the staff loop (invalid_args) instead of failing the whole turn.
          ...(use === 'staff' ? { maxOutputTokens: assistantOutputTokens(model), lenientToolArgs: true } : {}),
        });
      } catch (error) {
        // A call without an answer leaves a trace too, as with Claude: it took time and may cost money.
        const { name, message } = error as Error;
        if (!answered) onResponse?.({ model, latencyMs: Date.now() - startedAt, finishReason: `failed:${name === 'AbortError' ? 'timeout' : /^AI API error \((\d+)\)$/.exec(message)?.[1] ?? 'connection'}` });
        throw error;
      }
    },
  };
}
