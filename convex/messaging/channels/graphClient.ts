import { classifyMetaError } from '../../shared/metaErrors';
import type { SendResult } from './adapter';

/**
 * The one Meta Graph API client for Messenger, Instagram and WhatsApp in Convex: guest replies, follow-ups,
 * typing signals, profile reads and template lookups. Staff replies can call `graphSend` from a Convex action too.
 * LINE keeps its own send path in `adapter.ts`.
 */
export type GraphChannel = 'facebook' | 'instagram' | 'whatsapp';
type Env = Readonly<Record<string, string | undefined>>;

/** One default version; `<CHANNEL>_GRAPH_API_VERSION` (e.g. `v25.0`) pins a channel to another. */
const DEFAULT_GRAPH_VERSION = 'v25.0';
const graphVersion = (value?: string) => value && /^v\d+\.\d+$/.test(value) ? value : DEFAULT_GRAPH_VERSION;

/** Instagram API with Instagram Login is served from graph.instagram.com; Messenger and WhatsApp from graph.facebook.com. */
export function graphUrl(channel: GraphChannel, env: Env, path: string): string {
  const host = channel === 'instagram' ? 'graph.instagram.com' : 'graph.facebook.com';
  return `https://${host}/${graphVersion(env[`${channel.toUpperCase()}_GRAPH_API_VERSION`])}/${path}`;
}

export type JsonRequestOptions = { transport?: typeof fetch; timeoutMs?: number; signal?: AbortSignal };
type JsonResponse = { ok: boolean; status: number; headers: Headers; body: unknown };

/**
 * One bearer-authorized request: a GET, or a JSON POST when `body` is given. The timeout also follows the
 * caller's `signal`. An unreadable body is `undefined`. Throws on network failure, timeout or abort.
 */
export async function requestJson(url: string | URL, token: string, body?: object, { transport = fetch, timeoutMs = 15_000, signal }: JsonRequestOptions = {}): Promise<JsonResponse> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await transport(url, body
      ? { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal }
      : { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined; // Empty or non-JSON bodies are valid on success and carry no Graph error.
    }
    return { ok: response.ok, status: response.status, headers: response.headers, body: parsed };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Messenger and Instagram answer `message_id`; WhatsApp answers `messages[0].id`. */
export function graphMessageId(body: unknown): string | undefined {
  const root = record(body);
  return text(root.message_id) ?? (Array.isArray(root.messages) ? text(record(root.messages[0]).id) : undefined);
}

/**
 * POST one message and classify the answer. Never throws: a network failure, timeout or 5xx cannot prove
 * that Meta did not deliver, so those stay `uncertain`; a 4xx is a classified `rejected`.
 */
export async function graphSend(url: string, token: string, body: object, options?: JsonRequestOptions): Promise<SendResult> {
  let response: JsonResponse;
  try {
    response = await requestJson(url, token, body, options);
  } catch {
    return { state: 'uncertain', reason: 'Provider delivery may have succeeded' };
  }
  if (response.ok) {
    const providerMessageId = graphMessageId(response.body);
    return { state: 'sent', status: response.status, ...(providerMessageId ? { providerMessageId, providerMessageIds: [providerMessageId] } : {}) };
  }
  const classified = classifyMetaError(response.status, response.body, {
    retryAfter: response.headers.get('retry-after'),
    businessUseCaseUsage: response.headers.get('x-business-use-case-usage'),
  });
  const trace = classified.fbtraceId ? { fbtraceId: classified.fbtraceId } : {};
  if (response.status >= 500) {
    const hasGraphError = classified.code !== undefined || classified.subcode !== undefined || classified.fbtraceId !== undefined;
    return { state: 'uncertain', status: response.status, reason: hasGraphError ? classified.reason : 'Provider did not confirm delivery.', ...trace };
  }
  return {
    state: 'rejected',
    status: response.status,
    reason: classified.reason,
    retryable: classified.retryable,
    ...(classified.code !== undefined ? { code: classified.code } : {}),
    ...(classified.invalidPayload ? { invalidPayload: true } : {}),
    ...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
    ...(classified.pairRateLimited ? { pairRateLimited: true } : {}),
    ...trace,
  };
}
