// invariant-only: plain Errors here are AI turn plumbing, read by the turn. User-facing refusals use shared/refuse.
import { BaseAnthropic } from '@anthropic-ai/sdk/client';
import { APIConnectionError, APIError } from '@anthropic-ai/sdk/core/error';
import {
  Messages, type ContentBlock, type ContentBlockParam, type Message, type MessageCreateParamsNonStreaming, type MessageParam, type MessageStreamEvent, type ToolUseBlock,
} from '@anthropic-ai/sdk/resources/messages';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import { internalAction } from '../_generated/server';
import { readEnv } from '../lib/env';
import { InvalidAiResponseError, validateToolCalls, type ChatMessage, type ClaudeAnswer, type ClaudeRequest, type LlmCallTrace, type ToolCall } from './llm';
import { wordsSaver } from './wordsSaver';

/**
 * Claude, through its own SDK. This is the only file that imports the SDK (about 0.3 MB), and only `request` below runs
 * it, so no other function loads it: every file a Convex function's code can reach is loaded on each of its calls.
 * Don't export it through ./model; ask through ./ai. tests/unit/claude-sdk-scope.test.ts fails when more code reaches it.
 *
 * The conversation only grows within a turn: tools, system text and earlier messages stay byte for byte the same, because
 * Claude refuses its own reasoning back after any of them changed, and its cache reads up to the first difference.
 */

/** One second try after a busy or broken answer, and only when this much time would be left for it. */
const RETRY_WAIT_MS = 500;
const RETRY_NEEDS_MS = 3_000;

/** Names the sender, which Claude needs to follow a system message that comes after tool results. */
const APP_NOTE = 'This app sent the following while you were working.\n';

/** The conversation must open with the guest or owner; a cut history can open with an answer. */
const EARLIER = '[Earlier messages are not shown.]';

function assistantBlocks(message: Extract<ChatMessage, { role: 'assistant' }>): ContentBlockParam[] {
  // Claude's own answer goes back as it came, its reasoning included.
  if (message.providerItems) return message.providerItems as unknown as ContentBlockParam[];
  return [
    ...(message.content?.trim() ? [{ type: 'text' as const, text: message.content }] : []),
    ...(message.tool_calls ?? []).map(call => ({ type: 'tool_use' as const, id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments) as unknown })),
  ];
}

/** The turn's messages after its first system text, as Claude takes them. */
function conversation(messages: ChatMessage[]): MessageParam[] {
  const out: MessageParam[] = [];
  /** The open message of tool results: all results of one answer go back together. */
  let results: ContentBlockParam[] | null = null;
  for (const message of messages) {
    if (message.role === 'tool') {
      if (!results) out.push({ role: 'user', content: results = [] });
      results.push({ type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content });
      continue;
    }
    results = null;
    if (message.role === 'system') out.push({ role: 'system', content: APP_NOTE + message.content });
    else if (message.role === 'user') { if (message.content.trim()) out.push({ role: 'user', content: message.content }); }
    else {
      const blocks = assistantBlocks(message);
      if (blocks.length) out.push({ role: 'assistant', content: blocks });
    }
  }
  if (out[0]?.role !== 'user') out.unshift({ role: 'user', content: EARLIER });
  return out;
}

function claudeParams({ model, messages, tools, noTools, changesAfter, effort, maxTokens }: ClaudeRequest): MessageCreateParamsNonStreaming {
  const [first, ...rest] = messages;
  if (first?.role !== 'system') throw new Error('A Claude turn starts with its system text');
  const cut = first.content.indexOf(changesAfter);
  const fixed = cut > 0 ? first.content.slice(0, cut) : first.content;
  const changing = first.content.slice(fixed.length);
  return {
    model, max_tokens: maxTokens,
    output_config: { effort },
    // Two cache marks: the tools and fixed text every conversation shares, then this turn's growing end.
    cache_control: { type: 'ephemeral' },
    system: [{ type: 'text', text: fixed, cache_control: { type: 'ephemeral' } }, ...(changing ? [{ type: 'text' as const, text: changing }] : [])],
    messages: conversation(rest),
    ...(tools.length ? {
      tools: tools.map(({ function: { name, description, parameters } }) => ({ name, description, input_schema: parameters })),
      // The last call of a turn still names the tools, so nothing before it changes.
      ...(noTools ? { tool_choice: { type: 'none' as const } } : {}),
    } : {}),
  };
}

/** An error in the middle of a streamed answer comes without a status: this is the one it has when it comes at once. */
const STREAM_ERRORS: Record<string, number> = { rate_limit_error: 429, api_error: 500, timeout_error: 504, overloaded_error: 529 };
const statusOf = (error: unknown) => (error instanceof APIError ? error.status ?? STREAM_ERRORS[error.type ?? ''] : undefined);

/** How long to wait before the one second try, or null when trying again cannot help. */
function retryWait(error: unknown): number | null {
  if (error instanceof APIConnectionError) return RETRY_WAIT_MS;
  const status = statusOf(error);
  if (status === undefined) return null;
  const headers = (error as APIError).headers as Headers | undefined;
  if (headers?.get('x-should-retry') === 'false' || !([408, 409, 429].includes(status) || status >= 500)) return null;
  const seconds = Number(headers?.get('retry-after') ?? NaN);
  return seconds > 0 ? seconds * 1000 : RETRY_WAIT_MS;
}

/** Hears a streamed answer's words as they come, up to its first tool call (`called`); never its reasoning, nor a call. `clear`: it starts (again). */
type Words = { add: (text: string) => void; called: () => void; clear: () => void };

/**
 * Tool arguments are not read as they come (`eager_input_streaming` stays off): a call runs only once it is whole, and the
 * API checks the arguments of a whole call.
 */
function readStream(client: Messages, params: MessageCreateParamsNonStreaming, signal: AbortSignal, words: Words): Promise<Message> {
  let called = false;
  words.clear();
  return client.stream(params, { signal }).on('streamEvent', (event: MessageStreamEvent) => {
    if (event.type === 'content_block_start' && event.content_block.type === 'tool_use') { called = true; words.called(); }
    if (called) return;
    // Text blocks are joined the way readAnswer joins them.
    if (event.type === 'content_block_start' && event.content_block.type === 'text') words.add('\n');
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') words.add(event.delta.text);
  }).finalMessage();
}

/** The SDK never tries again by itself: its own wait can outlast the turn, so a long "try later" fails here at once. */
async function send(params: MessageCreateParamsNonStreaming, timeoutMs: number, signal: AbortSignal, words?: Words): Promise<Message> {
  const deadlineAt = Date.now() + timeoutMs;
  const client = new Messages(new BaseAnthropic({
    apiKey: readEnv('ANTHROPIC_API_KEY')?.trim(), baseURL: readEnv('ANTHROPIC_BASE_URL'), maxRetries: 0,
    // `signal` keeps the time limit. The SDK's own must never fire first: in Convex's runtime it breaks the whole action
    // ("The stream is not in a state that permits close") instead of failing this one call.
    timeout: Math.ceil(timeoutMs) + 30_000, streamIdleTimeout: null,
    // The SDK's own logs and traces could carry a prompt.
    logLevel: 'off', openTelemetry: false,
  }));
  for (let tries = 1; ; tries++) {
    try {
      return words ? await readStream(client, params, signal, words) : await client.create(params, { signal });
    } catch (error) {
      const wait = tries === 1 ? retryWait(error) : null;
      if (wait === null || Date.now() + wait + RETRY_NEEDS_MS > deadlineAt) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

function traceOf({ model, usage, stop_reason, stop_details }: Message, latencyMs: number): LlmCallTrace {
  const cached = usage.cache_read_input_tokens ?? 0, written = usage.cache_creation_input_tokens ?? 0;
  const prompt = usage.input_tokens + cached + written;
  return {
    model, latencyMs, finishReason: stop_reason === 'refusal' ? `refusal:${stop_details?.category ?? 'other'}` : stop_reason ?? 'invalid',
    usage: {
      prompt_tokens: prompt, completion_tokens: usage.output_tokens, total_tokens: prompt + usage.output_tokens,
      prompt_tokens_details: { cached_tokens: cached, cache_write_tokens: written },
      completion_tokens_details: { reasoning_tokens: usage.output_tokens_details?.thinking_tokens ?? 0 },
    },
  };
}

/** Reads a whole answer. Only `tool_use` lets tools run; anything cut off, refused or malformed is thrown away with its calls. */
function readAnswer(message: Message, trace: LlmCallTrace): ClaudeAnswer {
  const content: ContentBlock[] = Array.isArray(message.content) ? message.content : [];
  const uses = content.filter((block): block is ToolUseBlock => block?.type === 'tool_use');
  const invalid = () => new InvalidAiResponseError(uses.map(use => use.name));
  try {
    if (content.some(block => !block?.type)) throw invalid();
    // A refused answer that had begun to call a tool is a broken one: the turn must drop what that call was replacing.
    if (message.stop_reason === 'refusal' && !uses.length) return { refused: true, trace };
    if (message.stop_reason !== 'tool_use' && (uses.length || !['end_turn', 'stop_sequence'].includes(String(message.stop_reason)))) throw invalid();
    const calls: ToolCall[] = uses.map(({ id, name, input }) => ({ id: String(id ?? ''), type: 'function', function: { name: String(name ?? ''), arguments: JSON.stringify(input) ?? '' } }));
    validateToolCalls(calls, invalid);
    if (message.stop_reason === 'tool_use' && !calls.length) throw invalid();
    const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n');
    return {
      response: {
        content: text.trim() ? text : null, ...(calls.length ? { tool_calls: calls } : {}), finishReason: String(message.stop_reason),
        providerItems: content as unknown as Record<string, unknown>[],
      },
      trace,
    };
  } catch (error) {
    if (!(error instanceof InvalidAiResponseError)) throw error;
    return { invalid: error.toolNames, trace };
  }
}

/** A status or a class name, never the message: that one can quote the request. */
function failureCode(error: unknown): string {
  if (error instanceof APIConnectionError) return 'connection';
  const status = statusOf(error);
  if (status !== undefined) return String(status);
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * One question to Claude. Never throws for what Claude or the network did, and never passes on the provider's own words.
 * `save` gets a streamed answer's words as they grow, and says whether anybody still waits for them.
 */
export async function askClaude(request: ClaudeRequest, save: (text: string) => Promise<boolean> = async () => false): Promise<ClaudeAnswer> {
  const params = claudeParams(request);
  const startedAt = Date.now();
  const took = () => Date.now() - startedAt;
  let firstWordMs: number | undefined;
  const saver = wordsSaver(save);
  const words: Words | undefined = request.stream ? {
    add(text) { if (text.trim()) firstWordMs ??= took(); saver.add(text); },
    // Those words only lead up to a call. They stay until the next answer's first words, or the reply, take their place.
    called() { firstWordMs = undefined; saver.pause(); },
    clear() { firstWordMs = undefined; saver.clear(); },
  } : undefined;
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), request.timeoutMs);
  let message: Message;
  let latencyMs: number;
  try {
    message = await send(params, request.timeoutMs, late.signal, words);
    latencyMs = took();
  } catch (error) {
    const failed = late.signal.aborted ? 'timeout' : failureCode(error);
    return { failed, trace: { model: request.model, latencyMs: took(), finishReason: `failed:${failed}` } };
  } finally {
    clearTimeout(timer);
    await saver.end();
  }
  // No usage means no known bill: the trace says so, and an eval with a dollar limit stops on it.
  if (!message?.usage) return { invalid: [], trace: { model: request.model, latencyMs, finishReason: 'invalid' } };
  return readAnswer(message, { ...traceOf(message, latencyMs), firstWordMs });
}

/** Both sides as JSON text: Claude's blocks must come back exactly as they were, and tool arguments may use any key. */
export const request = internalAction({
  args: { json: v.string() },
  returns: v.string(),
  handler: async (ctx, { json }): Promise<string> => {
    const question = JSON.parse(json) as ClaudeRequest;
    const { showIn } = question;
    return JSON.stringify(await askClaude(question, showIn && (text => ctx.runMutation(internal.concierge.liveWords.save, { ...showIn, text }))));
  },
});
