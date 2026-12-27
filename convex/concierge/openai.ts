import type { AiConnection } from '../settings/model';
import { askOnce, brokenOff, eventsOf, fetchFailure, post, ProviderError, type SaveWords, type Words } from './aiCall';
import { InvalidAiResponseError, validateToolCalls, type AiAnswer, type AiQuestion, type LlmCallTrace, type ToolCall } from './llm';

/** OpenAI, through its Responses API: the one where its models can both think and call tools. */

/** Models before GPT-5 cannot think. Luna answers without thinking, as fast as it can; the others think a little. */
export function openAiEffort(model: string): 'none' | 'low' | undefined {
  // `ft:` names one's own trained copy of a model.
  const base = model.replace(/^ft:/, '');
  if (/^(?:chatgpt|gpt-[34])/.test(base)) return undefined;
  return /^gpt-6-luna(?:-\d{4}|:|$)/.test(base) ? 'none' : 'low';
}

type OutputItem = {
  type?: unknown; status?: unknown; role?: unknown; call_id?: unknown; name?: unknown; arguments?: unknown;
  content?: ({ type?: unknown; text?: unknown; refusal?: unknown } | null)[];
} | null;
type Answer = {
  model?: string; status?: string; output?: OutputItem[]; service_tier?: unknown;
  error?: { code?: unknown } | null; incomplete_details?: { reason?: unknown } | null;
  usage?: {
    input_tokens?: number; output_tokens?: number; total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number };
  } | null;
} | null;
type StreamEvent = { type?: string; item?: OutputItem; delta?: string; code?: unknown; response?: Answer };

function body({ messages, tools, noTools, maxTokens, stream, fast }: AiQuestion, model: string) {
  const input: Record<string, unknown>[] = [];
  for (const message of messages) {
    if (message.role === 'tool') input.push({ type: 'function_call_output', call_id: message.tool_call_id, output: message.content });
    // Its own answer goes back as it came, its sealed reasoning included.
    else if (message.role === 'assistant' && message.providerItems) input.push(...message.providerItems);
    else {
      if (message.content !== null) input.push({ role: message.role, content: message.content });
      if (message.role === 'assistant') input.push(...(message.tool_calls ?? []).map(call => ({ type: 'function_call', call_id: call.id, ...call.function })));
    }
  }
  const effort = openAiEffort(model);
  return {
    // Nothing is kept there: its reasoning comes back sealed (`include`) and goes along with the next question of the turn.
    model, input, store: false, max_output_tokens: maxTokens,
    ...(effort ? { reasoning: { effort }, include: ['reasoning.encrypted_content'] } : {}),
    ...(stream ? { stream } : {}),
    ...(fast ? { service_tier: 'fast' } : {}),
    // The last call still names the tools, so nothing before it changes and the cache holds.
    ...(tools.length ? { tools: tools.map(tool => ({ type: 'function', ...tool.function, strict: false })), tool_choice: noTools ? 'none' : 'auto' } : {}),
  };
}

const errorOf = (code: unknown) => new ProviderError(code === 'rate_limit_exceeded' ? 429 : 500);

/** The last event of a stream holds the whole answer, so both ways of asking are read the same. */
async function readStream(response: Response, words: Words): Promise<Answer> {
  words.clear();
  for await (const event of eventsOf<StreamEvent>(response)) {
    if (event.type === 'response.output_item.added') {
      if (event.item?.type === 'function_call') words.called();
      // Messages are joined the way readAnswer joins them.
      else if (event.item?.type === 'message') words.add('\n');
    } else if (event.type === 'response.output_text.delta') words.add(event.delta ?? '');
    else if (event.type === 'error') throw errorOf(event.code);
    else if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') return event.response ?? null;
  }
  throw brokenOff();
}

/** Reads a whole answer. Anything cut off or malformed is thrown away with its calls. */
function readAnswer(answer: Answer, asked: AiQuestion, latencyMs: number): AiAnswer {
  const output = Array.isArray(answer?.output) ? answer.output : [];
  const { usage } = answer ?? {};
  const trace = (finishReason: string): LlmCallTrace => ({
    model: answer?.model ?? asked.model, latencyMs, finishReason, ...(typeof answer?.service_tier === 'string' ? { serviceTier: answer.service_tier } : {}),
    ...(usage ? { usage: {
      prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.total_tokens,
      prompt_tokens_details: usage.input_tokens_details, completion_tokens_details: usage.output_tokens_details,
    } } : {}),
  });
  const calling = output.filter(item => item?.type === 'function_call');
  const invalid = () => new InvalidAiResponseError(calling.map(item => item?.name));
  const filtered = answer?.status === 'incomplete' && answer.incomplete_details?.reason === 'content_filter';
  if (filtered && !calling.length) return { refused: true, trace: trace('refusal:content_filter') };
  try {
    if (!answer || !Array.isArray(answer.output) || answer.status !== 'completed') throw invalid();
    const calls: ToolCall[] = [];
    const text: string[] = [];
    let refused = false;
    for (const item of output) {
      if (!item || typeof item !== 'object' || (item.status != null && item.status !== 'completed')) throw invalid();
      if (item.type === 'function_call') {
        if (typeof item.call_id !== 'string' || typeof item.name !== 'string' || typeof item.arguments !== 'string') throw invalid();
        calls.push({ id: item.call_id, type: 'function', function: { name: item.name, arguments: item.arguments } });
      } else if (item.type === 'message') {
        if (item.role !== 'assistant' || !Array.isArray(item.content)) throw invalid();
        for (const part of item.content) {
          if (part?.type === 'output_text' && typeof part.text === 'string') text.push(part.text);
          else if (part?.type === 'refusal') refused = true;
          else throw invalid();
        }
      } else if (item.type !== 'reasoning') throw invalid();
    }
    // A refused answer that had begun to call a tool is a broken one: the turn must drop what that call was replacing.
    if (refused && calls.length) throw invalid();
    if (refused) return { refused: true, trace: trace('refusal') };
    validateToolCalls(calls, invalid, !asked.lenientToolArgs);
    const finishReason = calls.length ? 'tool_calls' : 'stop';
    return {
      response: { content: text.join('\n').trim() ? text.join('\n') : null, ...(calls.length ? { tool_calls: calls } : {}), finishReason, providerItems: output as Record<string, unknown>[] },
      trace: trace(finishReason),
    };
  } catch (error) {
    if (!(error instanceof InvalidAiResponseError)) throw error;
    return { invalid: error.toolNames, trace: trace(filtered ? 'content_filter' : answer?.status === 'incomplete' ? 'length' : 'invalid') };
  }
}

export async function askOpenAi(question: AiQuestion, { address, apiKey = '' }: Pick<AiConnection, 'address' | 'apiKey'>, save?: SaveWords): Promise<AiAnswer> {
  const sent = body(question, question.model.replace(/^openai\//, ''));
  return await askOnce<Answer>(question, save, {
    async send(signal, words) {
      const response = await post(`${address}/responses`, apiKey, sent, signal);
      const answer = words ? await readStream(response, words) : await response.json() as Answer;
      if (answer?.status === 'failed') throw errorOf(answer.error?.code);
      return answer;
    },
    failure: fetchFailure,
    read: (answer, latencyMs) => readAnswer(answer, question, latencyMs),
  });
}
