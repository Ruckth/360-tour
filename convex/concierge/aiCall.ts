import type { AiAnswer, AiQuestion } from './llm';
import { wordsSaver } from './wordsSaver';

/**
 * What one question to an AI needs whoever answers it: a time limit, one second try, the words saved while they come, and a
 * trace however it ends. Each provider kind (./claude, ./openai, ./chatCompletions) brings only how it is asked and read.
 */

/** One second try after a busy or broken answer, and only when this much time would be left for it. */
export const RETRY_WAIT_MS = 500;
const RETRY_NEEDS_MS = 3_000;

/** Hears a streamed answer's words as they come, up to its first tool call (`called`); never its reasoning, nor a call. `clear`: it starts (again). */
export type Words = { add: (text: string) => void; called: () => void; clear: () => void };
/** Saves all words so far, and says whether anybody still waits for them. */
export type SaveWords = (text: string) => Promise<boolean>;
/** `code`: a status or a class name, never the message: that one can quote the request. No `retryMs` when trying again cannot help. */
export type Failure = { code: string; retryMs?: number };

/** Never throws for what a provider or the network did, and never passes on the provider's own words. */
export async function askOnce<Raw>({ model, timeoutMs, stream }: AiQuestion, save: SaveWords = async () => false, { send, failure, read }: {
  send: (signal: AbortSignal, words?: Words) => Promise<Raw>;
  failure: (error: unknown) => Failure;
  read: (raw: Raw, latencyMs: number) => AiAnswer;
}): Promise<AiAnswer> {
  const startedAt = Date.now();
  const took = () => Date.now() - startedAt;
  let firstWordMs: number | undefined;
  let called = false;
  const saver = wordsSaver(save);
  const words: Words | undefined = stream ? {
    add(text) {
      if (called) return;
      if (text.trim()) firstWordMs ??= took();
      saver.add(text);
    },
    // Those words only lead up to a call. They stay until the next answer's first words, or the reply, take their place.
    called() { called = true; firstWordMs = undefined; saver.pause(); },
    clear() { called = false; firstWordMs = undefined; saver.clear(); },
  } : undefined;
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), timeoutMs);
  const attempt = async (tries: number): Promise<Raw> => {
    try {
      return await send(late.signal, words);
    } catch (error) {
      const { retryMs } = failure(error);
      if (tries > 1 || retryMs === undefined || took() + retryMs + RETRY_NEEDS_MS > timeoutMs) throw error;
      await new Promise(resolve => setTimeout(resolve, retryMs));
      return await attempt(tries + 1);
    }
  };
  let raw: Raw;
  let latencyMs: number;
  try {
    raw = await attempt(1);
    latencyMs = took();
  } catch (error) {
    const failed = late.signal.aborted ? 'timeout' : failure(error).code;
    return { failed, trace: { model, latencyMs: took(), finishReason: `failed:${failed}` } };
  } finally {
    clearTimeout(timer);
    await saver.end();
  }
  const answer = read(raw, latencyMs);
  return { ...answer, trace: { ...answer.trace, ...(firstWordMs === undefined ? {} : { firstWordMs }) } };
}

// ---------- Providers without an SDK of their own: JSON over fetch ----------

/** A provider's error by its status, also one that came inside a 200 answer. Never its words. */
export class ProviderError extends Error {
  readonly status: number;
  readonly retryAfter: string | null;

  constructor(status: number, retryAfter: string | null = null) {
    super(`AI API error (${status})`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** How long to wait before the one second try; undefined when the same question would fail again. */
export function retryWait(status: number, retryAfter: string | null | undefined): number | undefined {
  if (![408, 409, 429].includes(status) && status < 500) return undefined;
  const seconds = Number(retryAfter ?? NaN);
  return seconds > 0 ? seconds * 1000 : RETRY_WAIT_MS;
}

export function fetchFailure(error: unknown): Failure {
  if (error instanceof ProviderError) return { code: String(error.status), retryMs: retryWait(error.status, error.retryAfter) };
  // What fetch throws when the connection fails, and what a broken-off stream throws here.
  if (error instanceof TypeError) return { code: 'connection', retryMs: RETRY_WAIT_MS };
  return { code: error instanceof Error ? error.name : 'unknown' };
}

export async function post(url: string, apiKey: string, body: unknown, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body), signal });
  if (!response.ok) throw new ProviderError(response.status, response.headers.get('retry-after'));
  return response;
}

const LINE_FEED = 10;

/** The events of a streamed answer, in both APIs one line of JSON each. Lines are cut as bytes, so no letter is ever halved. */
export async function* eventsOf<Event>(response: Response): AsyncGenerator<Event> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let held = new Uint8Array(0);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      // A line without its end is a broken-off one.
      if (done) return;
      const bytes = new Uint8Array(held.length + value.length);
      bytes.set(held);
      bytes.set(value, held.length);
      const end = bytes.lastIndexOf(LINE_FEED) + 1;
      held = bytes.slice(end);
      for (const line of decoder.decode(bytes.subarray(0, end)).split('\n')) {
        const data = line.startsWith('data:') ? line.slice(5).trim() : '';
        if (data && data !== '[DONE]') yield JSON.parse(data) as Event;
      }
    }
  } finally {
    // Nobody reads on after an error, or after the answer's last event.
    void reader.cancel().catch(() => {});
  }
}

/** The stream ended before the answer did. */
export const brokenOff = () => new TypeError('The answer broke off');
