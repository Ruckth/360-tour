import type { AiConnection } from '../settings/model';
import { askOnce, brokenOff, eventsOf, fetchFailure, post, ProviderError, type SaveWords, type Words } from './aiCall';
import { APP_NOTE, InvalidAiResponseError, validateToolCalls, type AiAnswer, type AiQuestion, type ChatMessage, type LlmCallTrace, type ToolCall } from './llm';
import { openAiEffort } from './openai';

/** The Chat Completions API as OpenRouter speaks it, and any other service that copies it. */

type Delta = { content?: string | null; refusal?: string | null; reasoning_details?: unknown[]; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] };
type Choice = { finish_reason?: string | null; error?: { code?: unknown }; message?: Record<string, unknown> | null; delta?: Delta };
type Answer = { model?: string; service_tier?: unknown; usage?: LlmCallTrace['usage'] | null; error?: { code?: unknown } | null; choices?: Choice[] } | null;

/** The turn as this API takes it. A note of the app right after the AI's own words goes as the guest's or owner's side: not every model takes a system message there. */
const conversation = (messages: ChatMessage[]) => messages.map((message, index) => {
  if (message.role === 'system' && messages[index - 1]?.role === 'assistant') return { role: 'user', content: APP_NOTE + message.content };
  if (message.role !== 'assistant') return message;
  const { providerItems, ...own } = message;
  // Only its reasoning: the rest of the answer is in the message already.
  return { ...own, ...providerItems?.[0] };
});

/** What only OpenRouter takes. Its OpenAI models think as much as at OpenAI itself, and Claude caches nothing unless it is asked to. */
function openRouterOnly(model: string) {
  const effort = model.startsWith('openai/') ? openAiEffort(model.slice('openai/'.length)) : undefined;
  return { ...(effort ? { reasoning: { effort } } : {}), ...(model.startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } } : {}) };
}

/** Another service often passes a question on to OpenAI, whose Luna calls tools in this API only without thinking. */
const limitOf = (model: string, maxTokens: number) =>
  openAiEffort(model.replace(/^openai\//, '')) === 'none' ? { max_completion_tokens: maxTokens, reasoning_effort: 'none' } : { max_tokens: maxTokens };

function throwError(answer: Answer) {
  const choice = answer?.choices?.[0], error = answer?.error ?? choice?.error;
  if (error || choice?.finish_reason === 'error') throw new ProviderError(Number(error?.code) || 500);
}

/** Puts a streamed answer together in the shape of a whole one, so both are read the same. */
async function readStream(response: Response, words: Words): Promise<Answer> {
  words.clear();
  const whole: NonNullable<Answer> = {};
  const calls: ToolCall[] = [];
  const reasoning: unknown[] = [];
  let content = '', refusal = '', finish_reason: string | undefined;
  for await (const chunk of eventsOf<NonNullable<Answer>>(response)) {
    throwError(chunk);
    const { model, service_tier, usage, choices } = chunk;
    Object.assign(whole, model && { model }, service_tier && { service_tier }, usage && { usage });
    const { delta, finish_reason: ended } = choices?.[0] ?? {};
    finish_reason = ended ?? finish_reason;
    if (!delta) continue;
    if (delta.content) { content += delta.content; words.add(delta.content); }
    refusal += delta.refusal ?? '';
    reasoning.push(...delta.reasoning_details ?? []);
    for (const { index: at, id, function: { name = '', arguments: args = '' } = {} } of delta.tool_calls ?? []) {
      words.called();
      // A service that sends no number starts each call with its id.
      const index = at ?? Math.max(0, id ? calls.length : calls.length - 1);
      const call = calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
      call.id ||= id ?? '';
      call.function.name += name;
      call.function.arguments += args;
    }
  }
  if (!finish_reason) throw brokenOff();
  return { ...whole, choices: [{ finish_reason, message: { content, refusal, reasoning_details: reasoning, ...(calls.length ? { tool_calls: Array.from(calls) } : {}) } }] };
}

const isCall = (call: ToolCall | null) =>
  typeof call?.id === 'string' && call.type === 'function' && typeof call.function?.name === 'string' && typeof call.function.arguments === 'string';

/** Reads a whole answer. Anything cut off or malformed is thrown away with its calls. */
function readAnswer(answer: Answer, asked: AiQuestion, latencyMs: number): AiAnswer {
  const { finish_reason: ended, message } = answer?.choices?.[0] ?? {};
  const trace = (finishReason: string | undefined): LlmCallTrace => ({
    model: answer?.model ?? asked.model, latencyMs, finishReason, ...(typeof answer?.service_tier === 'string' ? { serviceTier: answer.service_tier } : {}),
    ...(answer?.usage ? { usage: answer.usage } : {}),
  });
  const calls = (message?.tool_calls ?? []) as (ToolCall | null)[];
  const invalid = () => new InvalidAiResponseError(Array.isArray(calls) ? calls.map(call => call?.function?.name) : []);
  try {
    const content = message?.content ?? null;
    if (!message || typeof message !== 'object' || (content !== null && typeof content !== 'string') || !Array.isArray(calls) || !calls.every(isCall)) throw invalid();
    // A refused answer that had begun to call a tool is a broken one: the turn must drop what that call was replacing.
    if (!calls.length && (message.refusal || ended === 'content_filter')) return { refused: true, trace: trace(`refusal${message.refusal ? '' : ':content_filter'}`) };
    if (ended === 'length' || ended === 'content_filter' || message.refusal) throw invalid();
    validateToolCalls(calls as ToolCall[], invalid, !asked.lenientToolArgs);
    const reasoning = message.reasoning_details;
    return {
      response: {
        content: content?.trim() ? content : null, ...(calls.length ? { tool_calls: calls as ToolCall[] } : {}), ...(ended ? { finishReason: ended } : {}),
        ...(Array.isArray(reasoning) && reasoning.length ? { providerItems: [{ reasoning_details: reasoning }] } : {}),
      },
      trace: trace(ended ?? undefined),
    };
  } catch (error) {
    if (!(error instanceof InvalidAiResponseError)) throw error;
    return { invalid: error.toolNames, trace: trace(ended ?? 'invalid') };
  }
}

export async function askChatCompletions(question: AiQuestion, { id, address, apiKey = '' }: Pick<AiConnection, 'id' | 'address' | 'apiKey'>, save?: SaveWords): Promise<AiAnswer> {
  const { model, messages, tools, noTools, maxTokens, stream } = question;
  const body = {
    model, messages: conversation(messages),
    ...(stream ? { stream, stream_options: { include_usage: true } } : {}),
    // The last call still names the tools: the history holds calls, and the cache keeps what came before.
    ...(tools.length ? { tools, tool_choice: noTools ? 'none' : 'auto' } : {}),
    ...(id === 'openrouter' ? { max_tokens: maxTokens, ...openRouterOnly(model) } : limitOf(model, maxTokens)),
  };
  return await askOnce<Answer>(question, save, {
    async send(signal, words) {
      const response = await post(`${address}/chat/completions`, apiKey, body, signal);
      const answer = words ? await readStream(response, words) : await response.json() as Answer;
      throwError(answer);
      return answer;
    },
    failure: fetchFailure,
    read: (answer, latencyMs) => readAnswer(answer, question, latencyMs),
  });
}
