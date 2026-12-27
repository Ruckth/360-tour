import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiFor } from '../../convex/concierge/ai';
import type { SaveWords } from '../../convex/concierge/aiCall';
import { callCost } from '../../convex/concierge/aiPrices';
import { askClaude } from '../../convex/concierge/claude';
import type { AiQuestion, ChatMessage, LlmCallTrace, ToolDef } from '../../convex/concierge/llm';
import { CONVERSATION_MARK } from '../../convex/concierge/prompt';
import { runAssistantLoop } from '../../convex/concierge/staffAssistantLoop';
import { TODAY_MARK } from '../../convex/concierge/staffAssistantPrompt';
import { assistantToolsFor } from '../../convex/concierge/staffTasks/tools';
import { runConciergeTurn } from '../../convex/concierge/turn';
import { AI_KINDS, type AiSays, type StreamOptions } from '../../convex/testing/ai.test-support';

/** The same rules whoever answers: every provider kind behind `Ai.request`, from the request it sends to the answer the turn gets. */

type Body = Record<string, unknown> & { stream?: boolean; tool_choice?: unknown; messages?: Record<string, unknown>[]; input?: Record<string, unknown>[] };
type Reply = AiSays & StreamOptions & { status?: number; retryAfter?: string; raw?: unknown; hang?: boolean };

/** What each kind says about a request and an error, on top of the shared scripted answers. */
type Kind = typeof AI_KINDS[number] & {
  model: string;
  /** How a request says that no tool may be called, and as whom it takes the app's note right after the AI's own words. */
  none: unknown; note: 'system' | 'user';
  /** Everything the request says before the model answers, in order. */
  history: (body: Body) => unknown[];
  /** An error in the middle of a stream, and the same inside an answer that came with status 200. */
  error: (status: 429 | 500) => Record<string, unknown>;
};
const failures = { 429: 'rate_limit_exceeded', 500: 'server_error' };
const [anthropic, openAi, openRouter] = AI_KINDS;
const KINDS: Record<'Anthropic' | 'OpenAI' | 'OpenRouter', Kind> = {
  Anthropic: {
    ...anthropic, model: 'claude-haiku-5-5', none: { type: 'none' }, note: 'user', history: body => [body.system, ...body.messages!],
    error: () => ({ type: 'error', error: { type: 'overloaded_error', message: 'private words' } }),
  },
  OpenAI: {
    ...openAi, model: 'gpt-6.2-sol', none: 'none', note: 'system', history: body => body.input!,
    error(status) {
      const failed = { status: 'failed', output: [], error: { code: failures[status], message: 'private words' } };
      return { ...failed, type: 'response.failed', response: failed };
    },
  },
  OpenRouter: {
    ...openRouter, model: 'openai/gpt-6.2-sol', none: 'none', note: 'user', history: body => body.messages!,
    error: status => ({ error: { code: status, message: 'private words' }, choices: [{ index: 0, delta: {}, finish_reason: 'error' }] }),
  },
};
const names = ['Anthropic', 'OpenAI', 'OpenRouter'] as const;
/** The two without an SDK; Claude's own file is claude-adapter.test.ts. */
const plain = ['OpenAI', 'OpenRouter'] as const;
const uses = [['a guest, read whole', 'guest'], ['Ask AI, read word by word', 'staff']] as const;

let bodies: Body[];
let sent: { url: string; init: RequestInit }[];
let replies: Reply[];
let kind: Kind;
/** What Ask AI's owner would have seen at each save. */
let seen: string[];
let waiting = true;

function choose(name: keyof typeof KINDS) {
  kind = KINDS[name];
  vi.stubEnv(kind.key, 'test-secret-key');
  vi.stubEnv('AI_GUEST_MODEL', kind.setting);
  vi.stubEnv('AI_STAFF_MODEL', kind.setting);
}

beforeEach(() => {
  bodies = []; sent = []; replies = []; seen = []; waiting = true;
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    sent.push({ url: String(url), init });
    const reply = replies[bodies.length - 1] ?? { status: 400 };
    const { signal } = init;
    if (reply.hang) return await new Promise<Response>((_resolve, reject) => { signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); });
    if (reply.status) return new Response('private words of the provider', { status: reply.status, headers: { 'retry-after': reply.retryAfter ?? '0.01' } });
    if ('raw' in reply) return new Response(typeof reply.raw === 'string' ? reply.raw : JSON.stringify(reply.raw));
    return kind.says(reply, body, { ...reply, signal });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const save: SaveWords = async words => { seen.push(words.trim()); return waiting; };
const ctx = {
  runAction: (async (_ref: unknown, { json }: { json: string }) => {
    const asked = JSON.parse(json) as AiQuestion;
    return JSON.stringify(await askClaude(asked, asked.showIn && save));
  }) as never,
  runMutation: (async (_ref: unknown, { text }: { text: string }) => await save(text)) as never,
};
const showIn = { threadId: 't', messageId: 'm' } as never;

const tool = (name: string): ToolDef => ({ type: 'function', function: { name, description: `Runs ${name}.`, parameters: { type: 'object', properties: { q: { type: 'string' } } } } });
const tools = [tool('list_services'), tool('prepare_booking')];
const opening = (use: 'guest' | 'staff' = 'guest'): ChatMessage[] => [
  { role: 'system', content: `You help.${use === 'guest' ? CONVERSATION_MARK : TODAY_MARK}Today is Monday.` }, { role: 'user', content: 'Which massage?' },
];
/** One question as the turns ask it. */
async function ask(use: 'guest' | 'staff' = 'guest', { timeoutMs = 8_000, messages = opening(use), noTools, fast }: { timeoutMs?: number; messages?: ChatMessage[]; noTools?: boolean; fast?: boolean } = {}) {
  const calls: LlmCallTrace[] = [];
  const ai = aiFor(ctx, use, { fast, ...(use === 'staff' ? { showIn } : {}), onResponse: call => { calls.push(call); } })!;
  const answer = await ai.request(messages, tools, { timeoutMs, noTools }).catch((error: Error) => error);
  return { answer, trace: calls[0], calls };
}
async function guestTurn(message = 'Which massage?', execute = vi.fn<(name: string, args: unknown) => Promise<string>>(async name => JSON.stringify({ from: name }))) {
  const invalidateProposal = vi.fn(async () => {});
  const ai = aiFor(ctx, 'guest')!;
  const result = await runConciergeTurn({
    message, messages: opening(), tools, deadlineAt: Date.now() + 20_000, execute, invalidateProposal,
    request: (current, offered, timeoutMs) => ai.request(current, tools, { timeoutMs, noTools: !offered.length }),
  });
  return { result, execute, invalidateProposal };
}

/** The conversation of a turn only grows, and nothing else about the requests changes but whether a tool may still be called. */
function onlyGrows() {
  for (const [index, body] of bodies.slice(1).entries()) {
    const before = kind.history(bodies[index]);
    expect(kind.history(body).slice(0, before.length)).toEqual(before);
    expect(kind.history(body).length).toBeGreaterThan(before.length);
  }
  const settings = bodies.map(body => ({ ...body, messages: 0, input: 0, tool_choice: 0 }));
  for (const later of settings) expect(later).toEqual(settings[0]);
}

describe.each(names)('a turn with %s', name => {
  beforeEach(() => { choose(name); });

  it('a guest: look-ups run together and go back in order, a refused answer is written again without tools, and the conversation only grows', async () => {
    replies = [
      { reasoning: 'sealed-1', calls: [['list_services', { q: 'slow' }], ['list_services', { q: 'quick' }]] },
      { reasoning: 'sealed-2', text: 'Your booking is confirmed.' },
      { text: 'The Thai massage is 60 minutes.' },
    ];
    const { result } = await guestTurn('Which massage?', vi.fn(async (_name: string, args: unknown) => {
      const { q } = args as { q: string };
      if (q === 'slow') await new Promise(resolve => { setTimeout(resolve, 30); });
      return JSON.stringify({ q });
    }));
    expect(result).toEqual({ content: 'The Thai massage is 60 minutes.', failed: false, rewritten: 'booking_claim' });
    expect(sent.map(({ url }) => url)).toEqual([kind.url, kind.url, kind.url]);
    onlyGrows();
    expect(bodies.map(body => JSON.stringify(body.tool_choice === undefined ? 'auto' : body.tool_choice))).toEqual(['"auto"', '"auto"', JSON.stringify(kind.none)]);
    const last = JSON.stringify(bodies[2]);
    // Its sealed reasoning goes back as it came.
    expect(last).toMatch(/sealed-1.*sealed-2/);
    expect(kind.history(bodies[2]).pop()).toEqual({ role: kind.note, content: expect.stringMatching(kind.note === 'user' ? /^This app sent the following/ : /^The guest did not get/) });
    // Both calls, then both results in the same order, though the second was there first.
    expect(last.match(/slow|quick/g)).toEqual(['slow', 'quick', 'slow', 'quick']);
    expect(last).toMatch(/Which massage\?.*quick.*Your booking is confirmed\..*The guest did not get your last answer/);
  });

  it('Ask AI: the tools stay on the last question, but none may be called', async () => {
    const owner = assistantToolsFor({ role: 'owner', capabilities: [], companyScope: true } as never);
    replies = [1, 2, 3].map(n => ({ reasoning: `sealed-${n}`, calls: [['list_recent_changes', { everyone: n > 1 }]] }));
    replies.push({ text: 'Nothing to undo.' });
    const ai = aiFor(ctx, 'staff', { showIn })!;
    const result = await runAssistantLoop({
      messages: opening('staff'), tools: owner, deadlineAt: Date.now() + 20_000, execute: async () => ({ content: '{"changes":[]}' }),
      request: (current, offered, timeoutMs) => ai.request(current, owner.defs, { timeoutMs, noTools: !offered.length }),
    });
    expect(result.text).toBe('Nothing to undo.');
    expect(bodies.map(body => [body.stream, body.tool_choice ?? 'auto'])).toEqual([[true, 'auto'], [true, 'auto'], [true, 'auto'], [true, kind.none]]);
    onlyGrows();
    expect(JSON.stringify(bodies[3])).toMatch(/sealed-1.*sealed-2.*sealed-3.*Tool budget ended/);
  });

  it.each(uses)('%s: stops at its time limit when no answer comes', async (_label, use) => {
    replies = [{ hang: true }];
    const startedAt = Date.now();
    const { answer, trace } = await ask(use, { timeoutMs: 200 });
    expect(answer).toEqual(new Error('AI API error (timeout)'));
    expect(trace).toEqual({ model: kind.model, latencyMs: expect.any(Number), finishReason: 'failed:timeout' });
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(bodies).toHaveLength(1);
  });

  it('is off without its key', () => {
    vi.stubEnv(kind.key, ' ');
    expect(aiFor(ctx, 'guest')).toBeNull();
    expect(aiFor(ctx, 'staff')).toBeNull();
  });
});

describe('what is asked', () => {
  const asked = async (setting: string, options: Parameters<typeof ask>[1] & { use?: 'guest' | 'staff' } = {}) => {
    choose(setting.startsWith('openai:') ? 'OpenAI' : 'OpenRouter');
    vi.stubEnv('AI_GUEST_MODEL', setting);
    vi.stubEnv('AI_STAFF_MODEL', setting);
    replies[bodies.length] = { text: 'Hello.' };
    expect((await ask(options.use, options)).answer).toMatchObject({ content: 'Hello.' });
    return bodies[bodies.length - 1];
  };
  const [system, user] = opening();

  it('OpenAI: its Responses API, which keeps nothing there', async () => {
    expect(await asked('openai:gpt-6.2-sol')).toEqual({
      model: 'gpt-6.2-sol', input: [system, user], store: false, max_output_tokens: 4096, reasoning: { effort: 'low' }, include: ['reasoning.encrypted_content'],
      tools: tools.map(({ function: definition }) => ({ type: 'function', ...definition, strict: false })), tool_choice: 'auto',
    });
    expect(sent[0].init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer test-secret-key' });
    expect(await asked('openai:gpt-6.2-sol', { use: 'staff' })).toMatchObject({ stream: true });
  });

  it('OpenAI: Luna answers without thinking, and a model from before thinking is not asked to', async () => {
    expect((await asked('openai:gpt-6-luna')).reasoning).toEqual({ effort: 'none' });
    expect((await asked('openai:openai/gpt-6-luna'))).toMatchObject({ model: 'gpt-6-luna', reasoning: { effort: 'none' } });
    expect((await asked('openai:ft:gpt-6-luna:resort::1')).reasoning).toEqual({ effort: 'none' });
    expect((await asked('openai:gpt-6-luna-pro')).reasoning).toEqual({ effort: 'low' });
    for (const model of ['gpt-4.1-mini', 'ft:gpt-4.1-mini:resort::1']) {
      const older = await asked(`openai:${model}`);
      expect(older).not.toHaveProperty('reasoning');
      expect(older).not.toHaveProperty('include');
    }
  });

  it('OpenRouter: Chat Completions, thinking as much as at OpenAI, and a cache for Claude', async () => {
    expect(await asked('openrouter:openai/gpt-6.2-sol')).toEqual({ model: 'openai/gpt-6.2-sol', messages: [system, user], max_tokens: 4096, tools, tool_choice: 'auto', reasoning: { effort: 'low' } });
    expect(await asked('openrouter:z-ai/glm-5.3-flash')).toEqual({ model: 'z-ai/glm-5.3-flash', messages: [system, user], max_tokens: 4096, tools, tool_choice: 'auto' });
    expect(await asked('openrouter:anthropic/claude-opus-5-6')).toMatchObject({ model: 'anthropic/claude-opus-5-6', cache_control: { type: 'ephemeral' } });
    expect(sent.every(({ url }) => url === KINDS.OpenRouter.url)).toBe(true);
    // What the answer cost comes with a stream only when it is asked for.
    expect(await asked('openrouter:z-ai/glm-5.3-flash', { use: 'staff' })).toMatchObject({ stream: true, stream_options: { include_usage: true } });
  });

  it('any other service gets plain Chat Completions, and OpenAI\'s own models what they need for tools', async () => {
    kind = KINDS.OpenRouter;
    vi.stubEnv('AI_API_KEY', 'k');
    vi.stubEnv('AI_API_BASE_URL', 'https://ai.example.test/v1');
    replies = Array.from({ length: 3 }, () => ({ text: 'Hello.' }));
    const common = { messages: [system, user], tools, tool_choice: 'auto' };
    vi.stubEnv('AI_GUEST_MODEL', 'llama:70b');
    await ask('guest', { fast: true });
    expect(sent[0].url).toBe('https://ai.example.test/v1/chat/completions');
    expect(bodies[0]).toEqual({ ...common, model: 'llama:70b', max_tokens: 4096 });
    vi.stubEnv('AI_GUEST_MODEL', 'openai/gpt-6-luna');
    await ask();
    expect(bodies[1]).toEqual({ ...common, model: 'openai/gpt-6-luna', max_completion_tokens: 4096, reasoning_effort: 'none' });
    vi.stubEnv('AI_GUEST_MODEL', 'openai/gpt-6.2-sol');
    await ask('guest', { fast: true }).catch(() => {});
    expect(sent[2].url).toBe('https://ai.example.test/v1/responses');
    expect(bodies[2]).not.toHaveProperty('service_tier');
  });

  it('Fast replies ask OpenAI for its quicker tier, and nobody else', async () => {
    expect(await asked('openai:gpt-6-luna', { fast: true })).toMatchObject({ service_tier: 'fast' });
    expect(await asked('openai:gpt-6-luna', { fast: false })).not.toHaveProperty('service_tier');
    expect(await asked('openrouter:openai/gpt-6-luna', { fast: true })).not.toHaveProperty('service_tier');
  });
});

describe.each(plain)('an answer of %s', name => {
  beforeEach(() => { choose(name); });

  describe.each(uses)('to %s', (_label, use) => {
    it('is read with its cost, whatever way it comes', async () => {
      const usage = name === 'OpenAI'
        ? { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, output_tokens_details: { reasoning_tokens: 8 } }
        : { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, cost: 0.0042, prompt_tokens_details: { cached_tokens: 60 } };
      replies = [{ text: 'Sawasdee ka, สวัสดีค่ะ 🙏', usage, model: `${kind.model}-2026-11-01`, tier: 'priority' }];
      const { answer, trace } = await ask(use);
      expect(answer).toMatchObject({ content: 'Sawasdee ka, สวัสดีค่ะ 🙏', finishReason: 'stop' });
      expect(trace).toMatchObject({
        model: `${kind.model}-2026-11-01`, serviceTier: 'priority', finishReason: 'stop',
        usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } },
      });
      // OpenAI: 30 new at $2, 60 cached at $0.10, 10 written at $2.50 and 20 out at $10 a million, twice for the quicker tier. OpenRouter says it itself.
      expect(callCost(trace)).toBeCloseTo(name === 'OpenAI' ? 2 * (30 * 2 + 60 * 0.1 + 10 * 2.5 + 20 * 10) / 1e6 : 0.0042, 12);
    });

    it.each([
      ['a refusal', { refusal: 'I cannot help.' }, 'refusal'],
      ['a refusal after some words', { text: 'I can', refusal: ' not help.' }, 'refusal'],
      ['a stop by its safety filter', { text: 'Half an', ended: 'content_filter' }, 'refusal:content_filter'],
    ] as const)('%s gives the use its own sentence', async (_what, reply, stop) => {
      replies = [reply];
      const { answer, trace } = await ask(use);
      expect(answer).toEqual({ content: use === 'guest' ? '[[UNKNOWN]]' : "I can't help with that one. Please ask in another way, or use the Tasks menu.", finishReason: 'refusal' });
      expect(trace.finishReason).toBe(stop);
      expect(trace.usage).toBeDefined();
    });

    it.each([
      ['cut off in the middle of a call', { calls: [['prepare_booking', '{"q":']], ended: 'length' }],
      ['cut off after a call', { calls: [['prepare_booking']], ended: 'length' }],
      ['stopped by its safety filter after a call', { calls: [['prepare_booking']], ended: 'content_filter' }],
      ['refused after a call', { refusal: 'No.', calls: [['prepare_booking']] }],
      ['a call without a name', { calls: [['prepare_booking'], ['']] }],
    ] as const)('%s is thrown away whole, but not its cost', async (_what, reply) => {
      replies = [reply as unknown as Reply];
      const { answer, calls } = await ask(use);
      expect(answer).toMatchObject({ message: 'Invalid AI response', toolNames: expect.arrayContaining(['prepare_booking']) });
      expect(calls).toHaveLength(1);
      expect(calls[0].usage).toBeDefined();
      expect(bodies).toHaveLength(1);
    });

    it('cut off in its words is no answer either', async () => {
      replies = [{ text: 'Your booking has been conf', ended: 'length' }];
      expect((await ask(use)).answer).toMatchObject({ message: 'Invalid AI response', toolNames: [] });
    });

    it.each(['{invalid', 'null', '[]', ''])('arguments that are no object (%j): a guest\'s answer is thrown away, Ask AI refuses the call by itself', async args => {
      replies = [{ calls: [['list_services'], ['prepare_booking', args]] }];
      const { answer } = await ask(use);
      if (use === 'guest') expect(answer).toMatchObject({ toolNames: ['list_services', 'prepare_booking'] });
      else expect(answer).toMatchObject({ tool_calls: [{ function: { arguments: '{}' } }, { function: { name: 'prepare_booking', arguments: args } }] });
    });

    it.each([500, 503, 429])('%i: asks once more after a short wait, and no more than once', async status => {
      replies = [{ status }, { text: 'Hello.' }];
      expect((await ask(use)).answer).toMatchObject({ content: 'Hello.' });
      replies = [...replies, { status }, { status }, { text: 'Too late.' }];
      const { answer, trace } = await ask(use);
      expect(answer).toEqual(new Error(`AI API error (${status})`));
      expect(trace).toEqual({ model: kind.model, latencyMs: expect.any(Number), finishReason: `failed:${status}` });
      expect(bodies).toHaveLength(4);
    });

    it.each([
      ['a wrong key', { status: 401 }, 8_000], ['a question it will never take', { status: 400 }, 8_000],
      ['a wait longer than the turn has', { status: 429, retryAfter: '60' }, 8_000], ['too little time left', { status: 500 }, 2_900],
    ])('gives up at once on %s, and never repeats the provider\'s words', async (_what, reply, timeoutMs) => {
      const written = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => {}));
      replies = [reply, { text: 'Hello.' }];
      const { answer, trace } = await ask(use, { timeoutMs });
      expect(answer).toEqual(new Error(`AI API error (${reply.status})`));
      expect(bodies).toHaveLength(1);
      expect(JSON.stringify([String(answer), trace, written.flatMap(spy => spy.mock.calls)])).not.toMatch(/private|secret/);
    });

    it('an error inside an answer with status 200 is an error', async () => {
      const failed = (status: 429 | 500): Reply => use === 'staff' ? { text: 'The villa', breaks: kind.error(status) } : { raw: kind.error(status) };
      replies = [failed(500), { text: 'Hello.' }, failed(429), failed(429)];
      expect((await ask(use)).answer).toMatchObject({ content: 'Hello.' });
      const { answer, trace } = await ask(use);
      expect(answer).toEqual(new Error('AI API error (429)'));
      expect(JSON.stringify(trace)).not.toContain('private');
    });

  });

  it.each([{}, null, { choices: [] }, { choices: [{ message: { content: 42 } }] }, { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 42 }] }] }, { status: 'completed', output: [{ type: 'something_new' }] }])('a body that is no answer (%j) never reaches a guest', async raw => {
    replies = [{ raw }];
    const { answer, trace } = await ask();
    expect(answer).toMatchObject({ message: 'Invalid AI response' });
    expect(trace.finishReason).toBe('invalid');
  });

  it('a stream without an answer in it is a broken-off one', async () => {
    replies = [{ raw: {} }, { raw: ': still working\n\ndata: {"model":"m"}\n\n' }];
    expect((await ask('staff')).answer).toEqual(new Error('AI API error (connection)'));
    expect(bodies).toHaveLength(2);
  });

  it('a guest turn runs nothing of a broken answer, and drops the draft it was about to replace', async () => {
    replies = [{ calls: [['prepare_booking', { q: 'x' }], ['prepare_booking', '{"q":']] }];
    const { result, execute, invalidateProposal } = await guestTurn('yes');
    expect(result.failed).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(invalidateProposal).toHaveBeenCalledExactlyOnceWith('prepare_booking', expect.any(String));
  });

  it('a copy of the API that does not number its calls, or only sends them whole, is read all the same', async () => {
    choose('OpenRouter');
    const delta = (calls: unknown[], finish_reason: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: calls }, finish_reason }] })}\n\n`;
    replies = [{ raw: [
      delta([{ id: 'a', type: 'function', function: { name: 'list_services', arguments: '{"q":' } }]), delta([{ function: { arguments: '"spa"}' } }]),
      delta([{ id: 'b', type: 'function', function: { name: 'list_services', arguments: '{}' } }], 'tool_calls'),
    ].join('') }];
    expect((await ask('staff')).answer).toMatchObject({ tool_calls: [{ id: 'a', function: { arguments: '{"q":"spa"}' } }, { id: 'b', function: { arguments: '{}' } }] });
  });

  it('a call already in the conversation, without the provider\'s own copy, goes back as a call', async () => {
    replies = [{ text: 'Hello.' }];
    const call = { id: 'lookup_1', type: 'function' as const, function: { name: 'list_services', arguments: '{"q":"spa"}' } };
    await ask('guest', { messages: [...opening(), { role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'lookup_1', content: '{}' }] });
    expect(kind.history(bodies[0]).slice(2)).toEqual(name === 'OpenAI'
      ? [{ type: 'function_call', call_id: 'lookup_1', name: 'list_services', arguments: '{"q":"spa"}' }, { type: 'function_call_output', call_id: 'lookup_1', output: '{}' }]
      : [{ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: 'lookup_1', content: '{}' }]);
  });
});

describe.each(plain)('the words of %s while they are written', name => {
  const LONG = 'The Thai massage is sixty minutes, and the oil massage is ninety minutes. Both are at the spa.';
  beforeEach(() => { choose(name); });

  it('come in steps, the first one early', async () => {
    replies = [{ reasoning: 'secret plan', text: LONG, pace: 50 }];
    const { trace } = await ask('staff');
    expect(seen.length).toBeGreaterThan(1);
    for (const words of seen) expect(LONG.startsWith(words) && words).toBeTruthy();
    expect(seen).toEqual([...seen].sort((a, b) => a.length - b.length));
    expect(trace.firstWordMs).toBeLessThan(trace.latencyMs - 200);
  });

  it('arrive whole, however the line cuts them', async () => {
    replies = [{ text: 'สวัสดีค่ะ 🙏 นวดไทยหกสิบนาที', calls: [['list_services', { q: 'นวดไทย' }]], bytes: 7 }];
    expect((await ask('staff')).answer).toMatchObject({ content: 'สวัสดีค่ะ 🙏 นวดไทยหกสิบนาที', tool_calls: [{ function: { name: 'list_services', arguments: '{"q":"นวดไทย"}' } }] });
  });

  it('stop at a call, of which nothing is shown', async () => {
    replies = [{ text: 'Let me look at the spa list first.', calls: [['list_services', { q: 'a very long search text here' }]], pace: 20 }];
    const { trace } = await ask('staff');
    for (const words of seen) expect('Let me look at the spa list first.').toContain(words);
    expect(trace.firstWordMs).toBeUndefined();
  });

  it.each(['dropped', 'an error'])('start again when the answer breaks off (%s)', async how => {
    replies = [{ text: 'The villa costs nothing at all today', pace: 20, breaks: how === 'dropped' ? how : kind.error(500) }, { text: LONG }];
    expect((await ask('staff')).answer).toMatchObject({ content: LONG });
    expect(seen.slice(0, 2)).toEqual([expect.stringMatching(/^The villa/), '']);
  });

  it('stop at the time limit when the answer goes silent in the middle', async () => {
    replies = [{ text: 'The villa costs', breaks: 'silent' }, { text: 'Hello.' }];
    expect((await ask('staff', { timeoutMs: 300 })).trace.finishReason).toBe('failed:timeout');
    expect(bodies).toHaveLength(1);
  });

  it('stop being saved once nobody waits for them', async () => {
    waiting = false;
    replies = [{ text: LONG, pace: 40 }];
    expect((await ask('staff')).answer).toMatchObject({ content: LONG });
    expect(seen).toHaveLength(1);
  });
});
