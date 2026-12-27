// invariant-only: plain Errors here are AI turn plumbing, read by the turn. User-facing refusals use shared/refuse.
import { internal } from '../_generated/api';
import type { ActionCtx } from '../auth/model';
import { aiModel, type AiConnection, type AiUse } from '../settings/model';
import type { SaveWords } from './aiCall';
import { askChatCompletions } from './chatCompletions';
import { InvalidAiResponseError, type AiAnswer, type AiQuestion, type ChatMessage, type LlmCallTrace, type LlmResponse, type ToolDef } from './llm';
import { askOpenAi } from './openai';
import { CONVERSATION_MARK } from './prompt';
import { TODAY_MARK } from './staffAssistantPrompt';

/**
 * Which AI answers, and the one way to ask it. The turn loops know only `Ai.request`; who answers a use is read from the
 * settings once, in `aiFor`, so a turn stays with one provider from start to end.
 */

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
  /** A guest's planning question (classifyComplexity): more thinking with Claude, or the model of AI_COMPLEX_MODEL. */
  hard?: boolean;
  /** The account's Fast replies setting; only OpenAI has it. */
  fast?: boolean;
  /** Ask AI only: the chat that shows the answer's words while they are written. */
  showIn?: AiQuestion['showIn'];
  onResponse?: (trace: LlmCallTrace) => void;
};

type AskCtx = Pick<ActionCtx, 'runAction' | 'runMutation'>;

/** Reasoning counts towards it, so a small cap would cut answers off. */
const MAX_TOKENS = 4096;

/**
 * Where each use's system text starts to change, the answer when the AI's own safety check refuses, and whether the answer
 * is read word by word: a guest sees an answer only after its checks, so only Ask AI's is.
 */
const USES = {
  // The guest's turn reads this as "not known" and hands the chat to a person.
  guest: { changesAfter: CONVERSATION_MARK, refused: '[[UNKNOWN]]', stream: false, lenientToolArgs: false },
  // A malformed call is refused by the staff loop (invalid_args) instead of failing the whole turn.
  staff: { changesAfter: TODAY_MARK, refused: "I can't help with that one. Please ask in another way, or use the Tasks menu.", stream: true, lenientToolArgs: true },
} as const;

/** Claude's SDK is large, so only its own action loads it. The others are plain requests from here. */
async function ask(ctx: AskCtx, question: AiQuestion, connection: AiConnection): Promise<AiAnswer> {
  if (connection.kind === 'claude') return JSON.parse(await ctx.runAction(internal.concierge.claude.request, { json: JSON.stringify(question) })) as AiAnswer;
  const { showIn } = question;
  const save: SaveWords | undefined = showIn && (text => ctx.runMutation(internal.concierge.liveWords.save, { ...showIn, text }));
  return await (connection.kind === 'responses' ? askOpenAi : askChatCompletions)(question, connection, save);
}

/** The AI for one turn, or null when the model its settings name cannot be asked (settings/aiProviders says why). */
export function aiFor(ctx: AskCtx, use: AiUse, { hard = false, fast = false, showIn, onResponse }: AiSetup = {}): Ai | null {
  const { model, connection, problem } = aiModel(use, hard);
  if (problem !== null) return null;
  const { refused, ...rules } = USES[use];
  // One guest model: a hard question gets more thinking instead of another model. The same for every call of a turn.
  const effort = use === 'guest' && !hard ? 'low' : 'medium';
  return {
    model,
    request: async (messages, tools, { timeoutMs, noTools = false }) => {
      const answer = await ask(ctx, { ...rules, model, messages, tools, noTools, effort, fast: fast && connection.id === 'openai', maxTokens: MAX_TOKENS, timeoutMs, showIn }, connection);
      onResponse?.(answer.trace);
      if ('response' in answer) return answer.response;
      if ('refused' in answer) return { content: refused, finishReason: 'refusal' };
      if ('invalid' in answer) throw new InvalidAiResponseError(answer.invalid);
      throw new Error(`AI API error (${answer.failed})`);
    },
  };
}
