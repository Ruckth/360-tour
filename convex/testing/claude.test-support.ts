import { vi } from 'vitest';
import type { ChatMessage, ToolDef } from '../concierge/llm';

/** Claude's answers for tests, in the two shapes its API sends: whole, or as the events of a stream. */

export type ClaudeBlock = Record<string, unknown>;
export type ClaudeMessage = {
  id?: string; type?: string; role?: string; model?: string; stop_sequence?: null;
  content: (ClaudeBlock | null)[]; stop_reason: unknown; stop_details?: unknown; usage: ClaudeBlock;
};

/** An answer as the API streams it: every block empty first, then in pieces of ten characters, and the way it ended last. */
export function* claudeEvents({ content, stop_reason, stop_details = null, usage, ...message }: ClaudeMessage): Generator<ClaudeBlock> {
  yield {
    type: 'message_start',
    message: { ...message, content: [], stop_sequence: null, stop_reason: null, stop_details: null, usage: { ...usage, output_tokens: 1, output_tokens_details: null } },
  };
  for (const [index, block] of content.entries()) {
    const pieces = (value: string, piece: (part: string) => ClaudeBlock) =>
      (value.match(/[\s\S]{1,10}/gu) ?? []).map(part => ({ type: 'content_block_delta', index, delta: piece(part) }));
    if (block?.type === 'text') {
      yield { type: 'content_block_start', index, content_block: { ...block, text: '' } };
      yield* pieces(String(block.text), text => ({ type: 'text_delta', text }));
    } else if (block?.type === 'thinking') {
      yield { type: 'content_block_start', index, content_block: { ...block, thinking: '', signature: '' } };
      yield* pieces(String(block.thinking), thinking => ({ type: 'thinking_delta', thinking }));
      yield { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } };
    } else if (block && 'input' in block) {
      yield { type: 'content_block_start', index, content_block: { ...block, input: {} } };
      yield* pieces(JSON.stringify(block.input), partial_json => ({ type: 'input_json_delta', partial_json }));
    } else yield { type: 'content_block_start', index, content_block: block };
    yield { type: 'content_block_stop', index };
  }
  yield { type: 'message_delta', delta: { stop_sequence: null, stop_reason, stop_details }, usage };
  yield { type: 'message_stop' };
}

export const eventText = (event: ClaudeBlock) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`;

/** What a stubbed `fetch` returns for a request to Claude. `before` runs before each event of a streamed answer. */
export function claudeResponse(
  body: { stream?: boolean; model?: string }, { content, stop_reason, ...rest }: Partial<ClaudeMessage>, before?: (event: ClaudeBlock) => unknown,
): Response {
  const calls = content?.some(block => block?.type === 'tool_use');
  const message: ClaudeMessage = {
    id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_sequence: null, stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 }, content: content ?? [], stop_reason: stop_reason ?? (calls ? 'tool_use' : 'end_turn'), ...rest,
  };
  if (!body.stream) return Response.json(message);
  const events = claudeEvents(message);
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = events.next();
      if (done) { controller.close(); return; }
      await before?.(value);
      controller.enqueue(encoder.encode(eventText(value)));
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

// ---------- A scripted Claude for the chat tests ----------

/** The settings that switch guest chat and Ask AI on. */
export function stubClaude() {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
  vi.stubEnv('AI_GUEST_MODEL', 'claude-haiku-5-5');
  vi.stubEnv('AI_STAFF_MODEL', 'claude-haiku-5-5');
}

/** Arguments given as text go out as they are; Claude's own are always an object, so the app must refuse those. */
export type ScriptedCall = [name: string, args?: Record<string, unknown> | string];
export type ScriptedReply = { text?: string | null; calls?: ScriptedCall[]; cutOff?: boolean };
type SentBlock = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: string };
type SentBody = {
  model?: string; stream?: boolean; system?: SentBlock[]; tool_choice?: { type: string };
  messages?: { role: 'user' | 'assistant' | 'system'; content: string | SentBlock[] }[];
  tools?: { name: string; description: string; input_schema: ToolDef['function']['parameters'] }[];
};
const sent = (init?: { body?: unknown }) => JSON.parse(String(init?.body ?? '{}')) as SentBody;

/** What a stubbed `fetch` was asked, read back into the turn's own messages. `tools` are the ones Claude may still call. */
export function askedOf(init?: { body?: unknown }): { model?: string; messages: ChatMessage[]; tools?: ToolDef[] } {
  const { model, system = [], messages = [], tools, tool_choice } = sent(init);
  const textOf = (blocks: SentBlock[]) => blocks.map(block => block.text ?? '').join('');
  return {
    model,
    messages: [{ role: 'system', content: textOf(system) }, ...messages.flatMap(({ role, content }): ChatMessage[] => {
      if (typeof content === 'string') return [{ role, content }];
      if (role !== 'assistant') return content.map(block => ({ role: 'tool', tool_call_id: block.tool_use_id!, content: block.content! }));
      const calls = content.filter(block => block.type === 'tool_use');
      return [{
        role, content: textOf(content) || null,
        ...(calls.length ? { tool_calls: calls.map(({ id, name, input }) => ({ id: id!, type: 'function' as const, function: { name: name!, arguments: JSON.stringify(input) } })) } : {}),
      }];
    })],
    tools: tool_choice?.type === 'none' ? undefined : tools?.map(({ name, description, input_schema }) => ({ type: 'function', function: { name, description, parameters: input_schema } })),
  };
}

/** What a stubbed `fetch` returns. Ask AI's answers are streamed, so pass `init` there; a guest's are read whole. */
export function claudeSays({ text, calls = [], cutOff }: ScriptedReply, init?: { body?: unknown }): Response {
  const { model = 'claude-haiku-5-5', stream, messages = [] } = sent(init);
  return claudeResponse({ model, stream }, {
    content: [
      ...(text ? [{ type: 'text', text }] : []),
      ...calls.map(([name, input = {}], index) => ({ type: 'tool_use', id: `toolu_${messages.length}_${index}`, name, input })),
    ],
    ...(cutOff ? { stop_reason: 'max_tokens' } : {}),
  });
}
