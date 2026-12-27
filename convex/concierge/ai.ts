// invariant-only: plain Errors here are AI turn plumbing, read by the turn. User-facing refusals use shared/refuse.
import { internal } from '../_generated/api';
import type { ActionCtx } from '../auth/model';
import { aiModel } from '../lib/env';
import { InvalidAiResponseError, type ChatMessage, type ClaudeAnswer, type ClaudeRequest, type LlmCallTrace, type LlmResponse, type ToolDef } from './llm';
import { CONVERSATION_MARK } from './prompt';
import { TODAY_MARK } from './staffAssistantPrompt';

/**
 * The one way to ask the AI. The turn loops know only `Ai.request`. Guest chat and Ask AI each have their own model
 * (AI_GUEST_MODEL, AI_STAFF_MODEL) and are off without it (lib/env `aiModel`).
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
  /** A guest's planning question (classifyComplexity): more thinking. */
  hard?: boolean;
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

/** The AI for one turn, or null while this use is off. */
export function aiFor(ctx: Pick<ActionCtx, 'runAction'>, use: AiUse, { hard = false, showIn, onResponse }: AiSetup = {}): Ai | null {
  const model = aiModel(use);
  if (!model) return null;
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
      if ('refused' in answer) return { content: refused };
      if ('invalid' in answer) throw new InvalidAiResponseError(answer.invalid);
      throw new Error(`AI API error (${answer.failed})`);
    },
  };
}
