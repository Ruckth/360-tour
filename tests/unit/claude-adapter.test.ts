import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiFor } from '../../convex/concierge/ai';
import { callCost, callRow, spendOf } from '../../convex/concierge/aiPrices';
import { askClaude } from '../../convex/concierge/claude';
import type { ChatMessage, ClaudeRequest, LlmCallTrace, ToolDef } from '../../convex/concierge/llm';
import { CONVERSATION_MARK } from '../../convex/concierge/prompt';
import { runAssistantLoop } from '../../convex/concierge/staffAssistantLoop';
import { TODAY_MARK } from '../../convex/concierge/staffAssistantPrompt';
import { assistantToolsFor } from '../../convex/concierge/staffTasks/tools';
import { runConciergeTurn } from '../../convex/concierge/turn';
import { claudeEvents, eventText, type ClaudeBlock as Block, type ClaudeMessage } from '../../convex/testing/claude.test-support';

/** The Claude adapter over real HTTP, against a stand-in server that answers and caches the way the API is documented to. */

type Body = {
  model: string; max_tokens: number; system: Block[]; tools?: Block[]; tool_choice?: { type: string }; output_config: { effort: string };
  cache_control?: Block; messages: Array<{ role: string; content: string | Block[] }>; stream?: true;
};
type Reply = {
  content?: unknown; stop?: string | null; details?: Block; status?: number; headers?: Record<string, string>; hang?: boolean; raw?: unknown; broken?: string;
  /** Goes silent in the middle of the answer. */
  half?: boolean;
  /** Streamed only: breaks off after its words, with this error or by dropping the line, and milliseconds between two pieces. */
  midway?: string; pace?: number;
};

let server: Server;
let bodies: Body[];
let requests: IncomingMessage[];
let replies: Reply[];
let cache: Set<string>;
/** Whether `question` and the turns below read the answer word by word. The stand-in answers the way it is asked. */
let streamed = false;

const text = (value: string): Block => ({ type: 'text', text: value, citations: null });
const thinking = (signature: string): Block => ({ type: 'thinking', thinking: '', signature });
const use = (id: string, name: string, input: unknown = {}): Block => ({ type: 'tool_use', id, name, input, caller: { type: 'direct' } });

/** Every block in the order the API reads it (tools, system, messages), without the cache marks, and where the marks are. */
function prefixes(body: Body) {
  const blocks = [
    ...(body.tools ?? []), ...body.system,
    ...body.messages.flatMap(({ role, content }) => (typeof content === 'string' ? [text(content)] : content).map(block => ({ role, ...block }))),
  ];
  const marked = blocks.flatMap((block, index) => ('cache_control' in block ? [index] : []));
  if (body.cache_control) marked.push(blocks.length - 1);
  let read = '';
  const upTo = blocks.map(block => read += JSON.stringify({ ...block, cache_control: undefined }));
  return { upTo, marked };
}

/** Tokens as the API counts them (here one per character): read from the cache up to the longest known prefix, the rest up to the last mark written. */
function usageOf(body: Body) {
  const { upTo, marked } = prefixes(body);
  const all = upTo[upTo.length - 1].length;
  const cached = upTo.filter(prefix => cache.has(prefix)).reduce((most, prefix) => Math.max(most, prefix.length), 0);
  for (const index of marked) cache.add(upTo[index]);
  return { input_tokens: 0, cache_read_input_tokens: cached, cache_creation_input_tokens: all - cached, output_tokens: 20, output_tokens_details: { thinking_tokens: 8 } };
}

async function stream(res: ServerResponse, reply: Reply, message: ClaudeMessage) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (event: Block) => res.write(eventText(event));
  for (const event of claudeEvents(message)) {
    if (reply.pace) await new Promise(resolve => setTimeout(resolve, reply.pace));
    if (event.type === 'content_block_stop' && reply.half) return;
    if (event.type === 'message_delta' && reply.midway === 'dropped') { res.destroy(); return; }
    if (event.type === 'message_delta' && reply.midway) {
      send({ type: 'error', error: { type: reply.midway, message: 'private words about the guest' } });
      res.end();
      return;
    }
    send(event);
  }
  res.end();
}

beforeEach(async () => {
  streamed = false;
  bodies = []; requests = []; replies = []; cache = new Set();
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let raw = '';
    req.on('data', chunk => { raw += String(chunk); });
    req.on('end', () => {
      const body = JSON.parse(raw) as Body;
      bodies.push(body);
      requests.push(req);
      const reply = replies[bodies.length - 1] ?? { status: 500 };
      if (reply.hang) return;
      const message = {
        id: `msg_${bodies.length}`, type: 'message', role: 'assistant', model: body.model, content: (reply.content ?? []) as (Block | null)[], stop_sequence: null,
        stop_reason: 'stop' in reply ? reply.stop : 'end_turn', stop_details: reply.details ?? null, usage: usageOf(body),
      };
      if (body.stream && !reply.status && !('raw' in reply) && !reply.broken) { void stream(res, reply, message); return; }
      if (reply.half) { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"id":'); return; }
      if (reply.status) {
        res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers });
        res.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'private words about the guest' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(reply.broken ?? JSON.stringify('raw' in reply ? reply.raw : message));
    });
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  vi.stubEnv('ANTHROPIC_BASE_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-claude-key');
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => { server.close(resolve); });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const tool = (name: string): ToolDef => ({ type: 'function', function: { name, description: `Runs ${name}.`, parameters: { type: 'object', properties: { q: { type: 'string' } } } } });
const tools = [tool('list_services'), tool('prepare_booking'), tool('confirm_booking')];
const system = (rest: string) => `You answer guests.${CONVERSATION_MARK}${rest}`;
const question = (over: Partial<ClaudeRequest> = {}): ClaudeRequest => ({
  model: 'claude-haiku-5-5', messages: [{ role: 'system', content: system('Today is Monday.') }, { role: 'user', content: 'Hello' }], tools, noTools: false,
  changesAfter: CONVERSATION_MARK, effort: 'low', maxTokens: 4096, timeoutMs: 5_000, ...(streamed ? { stream: true } : {}), ...over,
});
/** The action ctx of a turn: its one Claude action, run here instead of in Convex. */
const ctx = {
  runAction: (async (_ref: unknown, { json }: { json: string }) => {
    const asked = JSON.parse(json) as ClaudeRequest;
    return JSON.stringify(await askClaude(streamed ? { ...asked, stream: true } : asked));
  }) as never,
};

async function guestTurn(messages: ChatMessage[], options: { hard?: boolean; lookups?: { name: string; args: Record<string, unknown> }[] } = {}) {
  vi.stubEnv('AI_GUEST_MODEL', 'claude-haiku-5-5');
  const calls: LlmCallTrace[] = [];
  const ai = aiFor(ctx, 'guest', { hard: options.hard, onResponse: call => { calls.push(call); } })!;
  const execute = vi.fn(async (name: string) => JSON.stringify({ from: name }));
  const invalidateProposal = vi.fn(async () => {});
  const result = await runConciergeTurn({
    message: 'Which massage?', messages, tools, deadlineAt: Date.now() + 20_000, execute, invalidateProposal, lookups: options.lookups as never,
    request: (current, offered, timeoutMs) => ai.request(current, tools, { timeoutMs, noTools: !offered.length }),
  });
  return { result, calls, execute, invalidateProposal };
}
const opening = (day = 'Monday'): ChatMessage[] => [{ role: 'system', content: system(`Today is ${day}.`) }, { role: 'user', content: 'Which massage?' }];

/** Everything an answer can be is the same whether it is read whole (guest chat) or word by word (Ask AI). */
const readings = [['read whole', false], ['read word by word', true]] as const;

describe.each(readings)('a tool turn with Claude, %s', (_reading, wordByWord) => {
  beforeEach(() => { streamed = wordByWord; });

  it('sends its own answer back unchanged, all results of one answer together, and nothing earlier changed', async () => {
    const first = [thinking('sig-1'), text('Let me look.'), use('tu_1', 'list_services', { q: 'spa' }), use('tu_2', 'list_services', { q: 'thai' })];
    replies = [{ content: first, stop: 'tool_use' }, { content: [thinking('sig-2'), text('The Thai massage.')] }];
    const { result, calls, execute } = await guestTurn(opening());
    expect(result).toMatchObject({ content: 'The Thai massage.', failed: false });
    expect(execute).toHaveBeenCalledTimes(2);

    const [one, two] = bodies;
    expect(requests.map(req => req.url)).toEqual(['/v1/messages', '/v1/messages']);
    expect(requests[0].headers['anthropic-version']).toBe('2026-10-21');
    expect(one).toEqual({
      ...(wordByWord ? { stream: true } : {}),
      model: 'claude-haiku-5-5', max_tokens: 4096, output_config: { effort: 'low' }, cache_control: { type: 'ephemeral' },
      system: [
        { type: 'text', text: 'You answer guests.', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: `${CONVERSATION_MARK}Today is Monday.` },
      ],
      tools: tools.map(({ function: { name, description, parameters } }) => ({ name, description, input_schema: parameters })),
      messages: [{ role: 'user', content: 'Which massage?' }],
    });
    expect(two.messages.slice(0, 1)).toEqual(one.messages);
    expect(two.messages.slice(1)).toEqual([
      { role: 'assistant', content: first },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'tu_1', content: '{"from":"list_services"}' },
        { type: 'tool_result', tool_use_id: 'tu_2', content: '{"from":"list_services"}' },
      ] },
    ]);
    expect({ ...two, messages: [] }).toEqual({ ...one, messages: [] });

    // The second call reads the whole first one from the cache.
    expect(calls.map(call => call.finishReason)).toEqual(['tool_use', 'end_turn']);
    expect(calls[0].usage?.prompt_tokens_details?.cached_tokens).toBe(0);
    expect(calls[1].usage?.prompt_tokens_details?.cached_tokens).toBe(calls[0].usage?.prompt_tokens);
    expect(calls[1].usage).toMatchObject({ completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 8 } });
  });

  it('shares the tools and fixed text between conversations and days', async () => {
    replies = [{ content: [text('One.')] }, { content: [text('Two.')] }];
    await guestTurn(opening('Monday'));
    const { calls } = await guestTurn(opening('Tuesday'));
    const fixed = JSON.stringify(bodies[0].tools).length;
    expect(calls[0].usage?.prompt_tokens_details?.cached_tokens).toBeGreaterThan(fixed - 10);
  });

  it('keeps the tools on the last call, but lets none be called', async () => {
    vi.stubEnv('AI_STAFF_MODEL', 'claude-opus-5-6');
    const owner = assistantToolsFor({ role: 'owner', capabilities: [], companyScope: true } as never);
    replies = [1, 2, 3].map(n => ({ content: [thinking(`sig-${n}`), use(`tu_${n}`, 'list_recent_changes', { everyone: n > 1 })], stop: 'tool_use' }));
    replies.push({ content: [text('Nothing to undo.')] });
    const ai = aiFor(ctx, 'staff')!;
    const result = await runAssistantLoop({
      messages: [{ role: 'system', content: `You help the owner.${TODAY_MARK}Monday.` }, { role: 'user', content: 'undo that' }], tools: owner, deadlineAt: Date.now() + 20_000,
      request: (current, offered, timeoutMs) => ai.request(current, owner.defs, { timeoutMs, noTools: !offered.length }), execute: async () => ({ content: '{"changes":[]}' }),
    });
    expect(result.text).toBe('Nothing to undo.');
    expect(bodies.map(body => body.tool_choice)).toEqual([undefined, undefined, undefined, { type: 'none' }]);
    expect(new Set(bodies.map(body => JSON.stringify([body.tools, body.system, body.output_config]))).size).toBe(1);
    expect(bodies[0]).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'medium' } });
    // A system message after tool results says who sent it.
    expect(bodies[3].messages[bodies[3].messages.length - 1]).toEqual({ role: 'system', content: expect.stringMatching(/^This app sent the following while you were working\.\nTool budget ended/) });
    for (const [index, body] of bodies.slice(1).entries()) expect(body.messages.slice(0, bodies[index].messages.length)).toEqual(bodies[index].messages);
  });

  it('takes look-ups made before the first call, and a history that opens with an answer', async () => {
    replies = [{ content: [text('The Thai massage.')] }];
    await guestTurn(
      [{ role: 'system', content: system('Today.') }, { role: 'assistant', content: 'Good morning.' }, { role: 'assistant', content: ' ' }, { role: 'user', content: 'Which massage?' }],
      { lookups: [{ name: 'list_services', args: { q: 'spa' } }] },
    );
    expect(bodies[0].messages).toEqual([
      { role: 'user', content: '[Earlier messages are not shown.]' },
      { role: 'assistant', content: [{ type: 'text', text: 'Good morning.' }] },
      { role: 'user', content: 'Which massage?' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 'lookup_1', name: 'list_services', input: { q: 'spa' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'lookup_1', content: '{"from":"list_services"}' }] },
    ]);
  });

  it('gives a hard guest question more thinking', async () => {
    replies = [{ content: [text('A plan.')] }];
    await guestTurn(opening(), { hard: true });
    expect(bodies[0].output_config).toEqual({ effort: 'medium' });
  });
});

describe.each(readings)('how an answer ends, %s', (_reading, wordByWord) => {
  beforeEach(() => { streamed = wordByWord; });

  it.each(['end_turn', 'stop_sequence'])('%s: reads the text', async stop => {
    replies = [{ content: [thinking('s'), text('Hello'), text('there.')], stop }];
    expect(await askClaude(question())).toMatchObject({ response: { content: 'Hello\nthere.', finishReason: stop } });
  });

  // One finished tool call in each, as if it had been written before the answer broke off.
  it.each(['max_tokens', 'schema_enforcement_failed', 'refusal', 'pause_turn', 'model_context_window_exceeded', 'end_turn', 'something_new', null])('%s with a tool call: throws the answer away and runs no tool', async stop => {
    replies = [{ content: [text('Booking it.'), use('tu_1', 'prepare_booking', { q: 'x' })], stop }];
    const { result, execute, invalidateProposal, calls } = await guestTurn(opening());
    expect(result.failed).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(1);
    // The draft this call was replacing must not wait for a later "yes".
    expect(invalidateProposal).toHaveBeenCalledExactlyOnceWith('prepare_booking', expect.any(String));
    expect(calls).toHaveLength(1);
  });

  it.each(['max_tokens', 'schema_enforcement_failed', 'something_new'])('%s without a tool call: half an answer is no answer', async stop => {
    replies = [{ content: [text('The villa costs')], stop }];
    expect(await askClaude(question())).toEqual({ invalid: [], trace: expect.objectContaining({ finishReason: stop }) });
  });

  it('refusal: the guest turn reads "not known", the owner gets a sentence, and the trace says why', async () => {
    replies = [{ content: [], stop: 'refusal', details: { type: 'refusal', category: 'cyber', explanation: 'private words' } }];
    const { result, calls } = await guestTurn(opening());
    expect(result).toMatchObject({ content: '[[UNKNOWN]]', failed: false });
    expect(calls[0].finishReason).toBe('refusal:cyber');

    replies.push({ content: [text('I can')], stop: 'refusal' });
    vi.stubEnv('AI_STAFF_MODEL', 'claude-opus-5-6');
    const answer = await aiFor(ctx, 'staff')!.request([{ role: 'system', content: 'Hi' }, { role: 'user', content: 'x' }], [], { timeoutMs: 5_000 });
    expect(answer).toEqual({ content: "I can't help with that one. Please ask in another way, or use the Tasks menu.", finishReason: 'refusal' });
  });

  it.each([
    ['arguments that are not an object', [use('tu_1', 'list_services', 'spa')]],
    ['a list as arguments', [use('tu_1', 'list_services', [])]],
    ['no arguments', [{ type: 'tool_use', id: 'tu_1', name: 'list_services' }]],
    ['two calls with one id', [use('tu_1', 'list_services'), use('tu_1', 'list_services')]],
    ['a call without a name', [use('tu_1', '')]],
    ['no call at all', [text('I will look.')]],
  ])('tool_use with %s: runs nothing', async (_label, content) => {
    replies = [{ content, stop: 'tool_use' }];
    const { result, execute } = await guestTurn(opening());
    expect(result.failed).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([{}, '<html>', null])('a body that is no answer (%j) is thrown away', async raw => {
    replies = [{ raw }];
    // A stream without an answer in it is one that never began.
    const [answer, finishReason] = wordByWord ? [{ failed: 'AnthropicError' }, 'failed:AnthropicError'] : [{ invalid: [] }, 'invalid'];
    expect(await askClaude(question())).toEqual({ ...answer, trace: { model: 'claude-haiku-5-5', latencyMs: expect.any(Number), finishReason } });
  });
});

it('an empty block beside a call is a malformed answer, and the guest turn hears which call it lost', async () => {
  replies = [{ content: [null, use('tu_1', 'prepare_booking')], stop: 'tool_use' }];
  expect(await askClaude(question())).toMatchObject({ invalid: ['prepare_booking'], trace: { finishReason: 'tool_use' } });
});

describe.each(readings)('when Claude is busy or silent, %s', (_reading, wordByWord) => {
  beforeEach(() => { streamed = wordByWord; });

  it('tries once more after a short wait, and no more than once', async () => {
    replies = [{ status: 529 }, { content: [text('Hello')] }];
    expect(await askClaude(question())).toMatchObject({ response: { content: 'Hello' } });
    replies = [...replies, { status: 500 }, { status: 503 }, { content: [text('Too late')] }];
    expect(await askClaude(question())).toEqual({ failed: '503', trace: { model: 'claude-haiku-5-5', latencyMs: expect.any(Number), finishReason: 'failed:503' } });
    expect(bodies).toHaveLength(4);
  });

  it.each([
    ['a wait longer than the turn has', { status: 429, headers: { 'retry-after': '60' } }, 5_000, '429'],
    ['too little time left', { status: 529 }, 3_000, '529'],
    ['a question Claude will never take', { status: 400 }, 5_000, '400'],
    ['a wrong key', { status: 401 }, 5_000, '401'],
    ['a server that says no', { status: 500, headers: { 'x-should-retry': 'false' } }, 5_000, '500'],
  ])('gives up at once on %s', async (_label, reply, timeoutMs, failed) => {
    replies = [reply, { content: [text('Hello')] }];
    const startedAt = Date.now();
    expect(await askClaude(question({ timeoutMs }))).toMatchObject({ failed });
    expect(bodies).toHaveLength(1);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it.each([['before', { hang: true }], ['in the middle of', { half: true, content: [text('The villa costs')] }]])('stops at the time limit it was given when Claude goes silent %s its answer, without a second try', async (_when, reply) => {
    replies = [reply, { content: [text('Hello')] }];
    const startedAt = Date.now();
    expect(await askClaude(question({ timeoutMs: 300 }))).toEqual({ failed: 'timeout', trace: expect.objectContaining({ finishReason: 'failed:timeout' }) });
    expect(Date.now() - startedAt).toBeLessThan(1_500);
    expect(bodies).toHaveLength(1);
    // The SDK's own limit, which it sends along in seconds, breaks a Convex action when it fires: ours must come first.
    expect(Number(requests[0].headers['x-stainless-timeout'])).toBeGreaterThan(10);
  });

  it('never repeats or logs the words of the provider, the guest or the key', async () => {
    const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => {}));
    vi.stubEnv('ANTHROPIC_LOG', 'debug');
    vi.stubEnv('AI_GUEST_MODEL', 'claude-haiku-5-5');
    replies = [{ status: 400 }];
    await expect(aiFor(ctx, 'guest')!.request(question().messages, tools, { timeoutMs: 5_000 })).rejects.toThrow(/^AI API error \(400\)$/);
    // An answer cut off on its way: the reader's own error would quote it.
    replies.push({ broken: '{"content":[{"text":"private words' });
    expect(await askClaude(question())).toMatchObject({ failed: wordByWord ? 'AnthropicError' : 'SyntaxError' });
    expect(written.flatMap(spy => spy.mock.calls)).toEqual([]);
  });
});

describe('the words of an answer while it is written', () => {
  const LONG = 'The Thai massage is sixty minutes, and the oil massage is ninety minutes. Both are at the spa.';
  beforeEach(() => { streamed = true; });
  /** Asks, and collects what the owner would have seen at each save. */
  const watch = async (over: Partial<ClaudeRequest> = {}, goOn = true) => {
    const seen: string[] = [];
    const answer = await askClaude(question(over), async words => { seen.push(words.trim()); return goOn; });
    return { answer, seen };
  };

  it('come in steps, each with everything so far, and the first one early', async () => {
    replies = [{ content: [thinking('sig'), text(LONG)], pace: 60 }];
    const { answer, seen } = await watch();
    expect(seen.length).toBeGreaterThan(1);
    // Twelve pieces, 60 ms apart: a save for each would be twelve.
    expect(seen.length).toBeLessThan(7);
    for (const words of seen) expect(LONG.startsWith(words) && words).toBeTruthy();
    expect(seen).toEqual([...seen].sort((a, b) => a.length - b.length));
    expect(answer).toMatchObject({ response: { content: LONG } });
    expect(answer.trace!.firstWordMs).toBeGreaterThan(0);
    expect(answer.trace!.firstWordMs).toBeLessThan(answer.trace!.latencyMs);
  });

  it('stay whole when a tool call follows them, and nothing of the call or the reasoning is ever shown', async () => {
    replies = [{ content: [{ ...thinking('sig'), thinking: 'secret plan' }, text('Let me look at the spa list first.'), use('tu_1', 'list_services', { q: 'a very long search text here' }), text('And some words after the call.')], stop: 'tool_use', pace: 20 }];
    const { answer, seen } = await watch();
    expect(seen[0]).toMatch(/^Let me look/);
    expect(seen[seen.length - 1]).toBe('Let me look at the spa list first.');
    for (const words of seen) expect('Let me look at the spa list first.').toContain(words);
    // Those were not the answer's first words.
    expect(answer.trace!.firstWordMs).toBeUndefined();
  });

  it.each(['overloaded_error', 'dropped'])('start again when the answer breaks off (%s) and the second try answers', async midway => {
    replies = [{ content: [text('The villa costs nothing at all today')], midway, pace: 20 }, { content: [text(LONG)] }];
    const { answer, seen } = await watch();
    expect(answer).toMatchObject({ response: { content: LONG } });
    expect(bodies).toHaveLength(2);
    expect(seen.slice(0, 2)).toEqual([expect.stringMatching(/^The villa costs/), '']);
  });

  it('say which error broke an answer off, by its number', async () => {
    replies = [{ content: [text('One')], midway: 'overloaded_error' }, { content: [text('Two')], midway: 'rate_limit_error' }];
    expect((await watch()).answer).toMatchObject({ failed: '429' });
    replies = [...replies, { content: [text('Three')], midway: 'invalid_request_error' }];
    expect((await watch()).answer).toMatchObject({ failed: 'APIError' });
    expect(bodies).toHaveLength(3);
  });

  it('stop being saved once nobody waits for them, and a save that fails spoils nothing', async () => {
    replies = [{ content: [text(LONG)], pace: 60 }, { content: [text(LONG)], pace: 60 }];
    const { answer, seen } = await watch({}, false);
    expect(seen).toHaveLength(1);
    expect(answer).toMatchObject({ response: { content: LONG } });
    expect(await askClaude(question(), async () => { throw new Error('busy'); })).toMatchObject({ response: { content: LONG } });
  });

  it('are all saved before the answer is given back, so none can land on what comes next', async () => {
    replies = [{ content: [text(LONG)] }];
    let saving = 0;
    await askClaude(question(), async () => {
      saving += 1;
      await new Promise(resolve => { setTimeout(resolve, 50); });
      saving -= 1;
      return true;
    });
    expect(saving).toBe(0);
  });

  it('are asked for by Ask AI only: a guest sees an answer after its checks', async () => {
    streamed = false;
    vi.stubEnv('AI_GUEST_MODEL', 'claude-haiku-5-5');
    vi.stubEnv('AI_STAFF_MODEL', 'claude-haiku-5-5');
    replies = [{ content: [text('Hello')] }, { content: [text('Hello')] }];
    const showIn = { threadId: 't', messageId: 'm' } as never;
    for (const use of ['guest', 'staff'] as const) await aiFor(ctx, use, { showIn })!.request(question().messages, tools, { timeoutMs: 5_000 });
    expect(bodies.map(body => body.stream)).toEqual([undefined, true]);
  });
});

describe('which AI answers', () => {
  const runAction = vi.fn();
  const fetched = vi.fn();
  const ask = async (kind: 'guest' | 'staff', hard = false) => {
    runAction.mockReset().mockResolvedValue(JSON.stringify({ response: { content: 'Claude' } }));
    fetched.mockReset().mockImplementation(async (url: string) => new Response(JSON.stringify(url.endsWith('/responses')
      ? { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Today' }] }] }
      : { choices: [{ message: { content: 'Today' } }] })));
    vi.stubGlobal('fetch', fetched);
    const ai = aiFor({ runAction } as never, kind, { hard });
    if (!ai) return null;
    await ai.request(question().messages, tools, { timeoutMs: 5_000 });
    expect(runAction.mock.calls.length + fetched.mock.calls.length).toBe(1);
    return `${runAction.mock.calls.length ? 'claude' : String(fetched.mock.calls[0][0]).split('/')[2]} ${ai.model}`;
  };
  const env = (values: Record<string, string>) => { for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value); };
  const live = { AI_API_KEY: 'k', AI_API_BASE_URL: 'https://today.test/v1', AI_SIMPLE_MODEL: 'gpt-6-luna', AI_COMPLEX_MODEL: 'gpt-6.2-sol' };
  beforeEach(() => { for (const name of ['AI_API_KEY', 'AI_API_BASE_URL', 'AI_SIMPLE_MODEL', 'AI_COMPLEX_MODEL', 'AI_GUEST_MODEL', 'AI_STAFF_MODEL']) vi.stubEnv(name, ''); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('a stored Claude key alone changes nothing', async () => {
    const all = async () => [await ask('guest'), await ask('guest', true), await ask('staff')];
    env({ ...live, ANTHROPIC_API_KEY: '' });
    const before = await all();
    expect(before).toEqual(['today.test gpt-6-luna', 'today.test gpt-6.2-sol', 'today.test gpt-6-luna']);
    env({ ANTHROPIC_API_KEY: 'claude-key' });
    expect(await all()).toEqual(before);
    // Without today's key there is still no AI, instead of a silent switch.
    env({ AI_API_KEY: '' });
    expect(await all()).toEqual([null, null, null]);
  });

  it('each use switches on its own', async () => {
    env({ ...live, AI_GUEST_MODEL: 'claude-haiku-5-5' });
    expect([await ask('guest'), await ask('guest', true), await ask('staff')]).toEqual(['claude claude-haiku-5-5', 'claude claude-haiku-5-5', 'today.test gpt-6-luna']);
    env({ AI_GUEST_MODEL: '', AI_STAFF_MODEL: 'claude-opus-5-6' });
    expect([await ask('guest'), await ask('staff')]).toEqual(['today.test gpt-6-luna', 'claude claude-opus-5-6']);
    env({ ANTHROPIC_API_KEY: '' });
    expect([await ask('guest'), await ask('staff')]).toEqual(['today.test gpt-6-luna', null]);
  });

  it("any other name goes to today's provider", async () => {
    env({ ...live, AI_GUEST_MODEL: 'gpt-6.1-sol', AI_STAFF_MODEL: 'anthropic/claude-opus-5-6' });
    expect([await ask('guest'), await ask('guest', true)]).toEqual(['today.test gpt-6.1-sol', 'today.test gpt-6.1-sol']);
    expect(await ask('staff')).toBe('today.test anthropic/claude-opus-5-6');
  });
});

describe('what an answer cost', () => {
  const call = (over: Partial<LlmCallTrace> = {}): LlmCallTrace => ({
    model: 'claude-opus-5-6', latencyMs: 900, finishReason: 'end_turn',
    usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_tokens_details: { cached_tokens: 500_000, cache_write_tokens: 200_000 } }, ...over,
  });

  it('adds new, cached and written input and the output', () => {
    // 300K new at $4, 500K read at $0.20, 200K written at $5, 100K out at $20.
    expect(callCost(call())).toBeCloseTo(1.2 + 0.1 + 1 + 2, 10);
    expect(callCost(call({ model: 'gpt-6-luna-2026-11-01' }))).toBeCloseTo(0.03 + 0.005 + 0.025 + 0.05, 10);
    expect(callCost(call({ model: 'openai/gpt-6-luna', serviceTier: 'fast' }))).toBeCloseTo(0.22, 10);
  });

  it("takes the provider's own figure first, and never guesses", () => {
    expect(callCost(call({ usage: { cost: 0.5, prompt_tokens: 9 } }))).toBe(0.5);
    expect(callCost(call({ model: 'gpt-6-luna-pro' }))).toBeUndefined();
    expect(spendOf([call(), call({ model: 'unknown' }), call()]).cost).toBeNull();
    expect(callRow({ model: 'claude-opus-5-6', latencyMs: 15_000, finishReason: 'failed:timeout' })).toEqual({ ms: 15_000, firstWordMs: null, stop: 'failed:timeout', tokensIn: 0, cached: 0, tokensOut: 0, cost: 0 });
  });
});
