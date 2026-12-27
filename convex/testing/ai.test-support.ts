import { claudeResponse } from './claude.test-support';

/** One scripted answer for tests, in the words of every provider kind: whole, or as the events of a stream, the way it was asked. */

/** Arguments given as text go out as they are, also when they are no JSON. */
type ScriptedCall = [name: string, args?: Record<string, unknown> | string];
export type AiSays = {
  text?: string | null; calls?: ScriptedCall[];
  /** The sealed reasoning that comes with the answer. */
  reasoning?: string;
  refusal?: string; ended?: 'length' | 'content_filter';
  model?: string; tier?: string; usage?: Record<string, unknown>;
};
type Asked = { model?: string; stream?: boolean; input?: unknown[]; messages?: unknown[] };
/** `pace`: milliseconds between two events. `bytes`: the stream comes in pieces of this size, whatever they cut in two. `breaks`: what comes in place of the last events, which carry how the answer ended. */
export type StreamOptions = { pace?: number; bytes?: number; breaks?: 'dropped' | 'silent' | Record<string, unknown>; signal?: AbortSignal | null; before?: () => unknown };

const DONE = '[DONE]';
const pieces = (value: string) => value.match(/[\s\S]{1,10}/gu) ?? [];

/** `last`: how many events tell how the answer ended. */
function streamed(events: unknown[], last: number, { pace = 0, bytes, breaks, signal, before }: StreamOptions): Response {
  const line = (event: unknown) => `data: ${event === DONE ? DONE : JSON.stringify(event)}\n\n`;
  const lines = [': still working\n\n', ...events.map(line)];
  if (breaks) lines.splice(lines.length - last, last, ...(typeof breaks === 'object' ? [line(breaks)] : []));
  const all = new TextEncoder().encode(lines.join(''));
  const parts = bytes ? Array.from({ length: Math.ceil(all.length / bytes) }, (_, index) => all.slice(index * bytes, (index + 1) * bytes)) : lines.map(text => new TextEncoder().encode(text));
  let at = 0;
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (at === parts.length) {
        if (breaks === 'silent') await new Promise(resolve => { signal?.addEventListener('abort', resolve, { once: true }); });
        if (breaks === 'silent' || breaks === 'dropped') controller.error(new TypeError('terminated')); else controller.close();
        return;
      }
      if (pace) await new Promise(resolve => { setTimeout(resolve, pace); });
      await before?.();
      controller.enqueue(parts[at++]);
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

const callsOf = (asked: Asked, calls: ScriptedCall[] = []) => calls.map(([name, args = {}], index) => ({
  id: `call_${(asked.input ?? asked.messages ?? []).length}_${index}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args),
}));

/** The Responses API. */
export function openAiSays({ text, calls, reasoning, refusal, ended, model, tier, usage = { input_tokens: 10, output_tokens: 5 } }: AiSays, asked: Asked, options: StreamOptions = {}): Response {
  const status = ended ? 'incomplete' : 'completed';
  const content = [...(text ? [{ type: 'output_text', text, annotations: [] }] : []), ...(refusal ? [{ type: 'refusal', refusal }] : [])];
  const output = [
    ...(reasoning ? [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: reasoning }] : []),
    ...(content.length ? [{ type: 'message', id: 'msg_1', role: 'assistant', status, content }] : []),
    ...callsOf(asked, calls).map(({ id, ...call }) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, status: 'completed', ...call })),
  ];
  const response = {
    model: model ?? asked.model, status, output, usage, service_tier: tier ?? 'default', error: null,
    incomplete_details: ended ? { reason: ended === 'length' ? 'max_output_tokens' : ended } : null,
  };
  if (!asked.stream) return Response.json(response);
  return streamed([
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    ...output.flatMap((item, output_index) => [
      { type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress', ...('content' in item ? { content: [] } : {}), ...('arguments' in item ? { arguments: '' } : {}) } },
      ...('content' in item ? [...pieces(text ?? '').map(delta => ({ type: 'response.output_text.delta', output_index, delta })), ...pieces(refusal ?? '').map(delta => ({ type: 'response.refusal.delta', output_index, delta }))] : []),
      ...('arguments' in item ? pieces(item.arguments).map(delta => ({ type: 'response.function_call_arguments.delta', output_index, delta })) : []),
      { type: 'response.output_item.done', output_index, item },
    ]),
    { type: `response.${status}`, response },
  ], 1, options);
}

/** The Chat Completions API, as OpenRouter speaks it. */
export function chatSays({ text, calls, reasoning, refusal, ended, model, tier, usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, cost: 0.001 } }: AiSays, asked: Asked, options: StreamOptions = {}): Response {
  const asking = callsOf(asked, calls);
  const finish_reason = ended ?? (asking.length ? 'tool_calls' : 'stop');
  const base = { model: model ?? asked.model, ...(tier ? { service_tier: tier } : {}) };
  const detail = (data: string) => ({ type: 'reasoning.encrypted', format: 'openai-responses-v1', index: 0, data });
  if (!asked.stream) {
    return Response.json({ ...base, usage, choices: [{ finish_reason, message: {
      role: 'assistant', content: text ?? null, refusal: refusal ?? null, ...(reasoning ? { reasoning_details: [detail(reasoning)] } : {}),
      ...(asking.length ? { tool_calls: asking.map(({ id, ...call }) => ({ id, type: 'function', function: call })) } : {}),
    } }] });
  }
  const chunk = (delta: Record<string, unknown>, ending: string | null = null) => ({ ...base, choices: [{ index: 0, delta, finish_reason: ending }] });
  return streamed([
    chunk({ role: 'assistant', content: '' }),
    ...(reasoning ? [chunk({ content: '', reasoning_details: [detail(reasoning)] })] : []),
    ...pieces(text ?? '').map(content => chunk({ content })),
    ...pieces(refusal ?? '').map(part => chunk({ refusal: part })),
    ...asking.flatMap(({ id, name, arguments: args }, index) => [
      chunk({ tool_calls: [{ index, id, type: 'function', function: { name, arguments: '' } }] }),
      ...pieces(args).map(part => chunk({ tool_calls: [{ index, function: { arguments: part } }] })),
    ]),
    chunk({}, finish_reason),
    { ...base, choices: [], usage },
    DONE,
  ], 3, options);
}

function claudeSays({ text, calls = [], reasoning, refusal, ended }: AiSays, asked: Asked, { before }: StreamOptions = {}): Response {
  return claudeResponse(asked, {
    content: [
      ...(reasoning ? [{ type: 'thinking', thinking: '', signature: reasoning }] : []), ...(text ? [{ type: 'text', text }] : []),
      ...calls.map(([name, input = {}], index) => ({ type: 'tool_use', id: `call_${asked.messages!.length}_${index}`, name, input })),
    ],
    ...(refusal ? { stop_reason: 'refusal' } : ended ? { stop_reason: 'max_tokens' } : {}),
  }, before);
}

/** Every provider kind: a model setting, its key, where it is asked, and how it answers. */
export const AI_KINDS = [
  { name: 'Anthropic', setting: 'anthropic:claude-haiku-5-5', key: 'ANTHROPIC_API_KEY', url: 'https://api.anthropic.com/v1/messages', says: claudeSays },
  { name: 'OpenAI', setting: 'openai:gpt-6.2-sol', key: 'OPENAI_API_KEY', url: 'https://api.openai.com/v1/responses', says: openAiSays },
  { name: 'OpenRouter', setting: 'openrouter:openai/gpt-6.2-sol', key: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1/chat/completions', says: chatSays },
] as const;
