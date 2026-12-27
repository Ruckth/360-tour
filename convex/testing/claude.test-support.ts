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
