import type { Doc } from '../../_generated/dataModel';
import { classifyMetaError } from '../../shared/metaErrors';
import type { ReplyCard } from '../../shared/replyCards';
import { v } from 'convex/values';

export const socialChannel = v.union(v.literal('line'), v.literal('facebook'), v.literal('instagram'), v.literal('whatsapp'));
export type SocialChannel = 'line' | 'facebook' | 'instagram' | 'whatsapp';
export const inboundValidator = v.object({
  eventKey: v.string(), recipient: v.optional(v.string()), recipientPhone: v.optional(v.string()), accountId: v.optional(v.string()),
  profileName: v.optional(v.string()), eventType: v.union(v.literal('message'), v.literal('follow'), v.literal('postback'), v.literal('unsupported')),
  messageText: v.optional(v.string()), postbackData: v.optional(v.string()), eventTimestamp: v.optional(v.number()),
  replyToken: v.optional(v.string()), sourceType: v.optional(v.string()),
});
export type InboundEvent = {
  eventKey: string; recipient?: string; recipientPhone?: string; accountId?: string; profileName?: string;
  eventType: 'message' | 'follow' | 'postback' | 'unsupported'; messageText?: string;
  postbackData?: string; eventTimestamp?: number; replyToken?: string; sourceType?: string;
  transportNoise?: boolean;
};
export type SendResult = {
  state: 'sent' | 'rejected' | 'uncertain';
  status?: number;
  reason?: string;
  invalidPayload?: boolean;
  retryable?: boolean;
  retryAfterMs?: number;
  pairRateLimited?: boolean;
  fbtraceId?: string;
  providerMessageId?: string;
  providerMessageIds?: string[];
};
export type SendArgs = { event: Doc<'channelEvents'>; text: string; card?: ReplyCard; plainText?: boolean; locale?: string; siteUrl: string; transport?: typeof fetch };
export type ChannelAdapter = {
  verify: (raw: string | ArrayBuffer, signature: string | null) => Promise<boolean>;
  normalize: (body: unknown) => Promise<InboundEvent[]>;
  send: (args: SendArgs) => Promise<SendResult>;
  replyWindowMs: number;
};
export const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
export const string = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
export const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
export async function eventDigest(value: unknown) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return `derived:${Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('')}`;
}
/** Verify exactly the received bytes, before parsing or normalizing JSON. */
export async function verifyHmac(raw: string | ArrayBuffer, signature: string | null, secret: string | undefined, encoding: 'hex' | 'base64') {
  if (!secret || !signature) return false;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    if (encoding === 'hex') {
      if (!/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
      bytes = Uint8Array.from(signature.slice(7).match(/../g)!, hex => parseInt(hex, 16));
    } else {
      if (!/^[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
      bytes = Uint8Array.from(atob(signature), char => char.charCodeAt(0));
    }
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('HMAC', key, bytes, typeof raw === 'string' ? new TextEncoder().encode(raw) : raw);
  } catch { return false; }
}
export const graphVersion = (value?: string) => value && /^v\d+\.\d+$/.test(value) ? value : 'v25.0';
const META_GRAPH_URL = /^https:\/\/graph\.(?:facebook|instagram)\.com\//i;

function parseRetryAfterSecondsMs(raw: string | null): number | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(Math.ceil(seconds * 1000), 60 * 60_000);
}

/** A network failure or server error cannot prove that delivery did not occur. */
export async function providerRequest(url: string, token: string, body: object, transport: typeof fetch = fetch): Promise<SendResult> {
  const isMetaGraph = META_GRAPH_URL.test(url);
  try {
    const response = await transport(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (response.ok) {
      let providerMessageId: string | undefined;
      try {
        const parsed = object(await response.json());
        providerMessageId = string(parsed.message_id)
          ?? string(object(array(parsed.messages)[0]).id)
          ?? string(object(array(parsed.sentMessages)[0]).id);
      } catch {
        // Empty or non-JSON success responses are valid (e.g., LINE or mock transports).
      }
      return {
        state: 'sent',
        status: response.status,
        ...(providerMessageId ? { providerMessageId, providerMessageIds: [providerMessageId] } : {}),
      };
    }
    if (!isMetaGraph) {
      if (response.status >= 500) {
        return { state: 'uncertain', status: response.status, reason: 'Provider did not confirm delivery' };
      }
      const retryAfterMs = response.status === 429 ? parseRetryAfterSecondsMs(response.headers.get('retry-after')) : undefined;
      return {
        state: 'rejected',
        status: response.status,
        reason: response.status === 429 ? 'Provider rate limit reached.' : 'Provider did not confirm delivery',
        retryable: response.status === 429,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }
    let errorBody: unknown;
    try {
      errorBody = await response.json();
    } catch {
      errorBody = undefined;
    }
    const classified = classifyMetaError(response.status, errorBody, {
      retryAfter: response.headers.get('retry-after'),
      businessUseCaseUsage: response.headers.get('x-business-use-case-usage'),
    });
    if (response.status >= 500) {
      const hasGraphError = classified.code !== undefined || classified.subcode !== undefined || classified.fbtraceId !== undefined;
      return {
        state: 'uncertain',
        status: response.status,
        reason: hasGraphError ? classified.reason : 'Provider did not confirm delivery',
        ...(classified.fbtraceId ? { fbtraceId: classified.fbtraceId } : {}),
      };
    }
    return {
      state: 'rejected',
      status: response.status,
      reason: classified.reason,
      retryable: classified.retryable,
      ...(classified.invalidPayload ? { invalidPayload: true } : {}),
      ...(classified.retryAfterMs !== undefined ? { retryAfterMs: classified.retryAfterMs } : {}),
      ...(classified.pairRateLimited ? { pairRateLimited: true } : {}),
      ...(classified.fbtraceId ? { fbtraceId: classified.fbtraceId } : {}),
    };
  } catch { return { state: 'uncertain', reason: 'Provider delivery may have succeeded' }; }
}
