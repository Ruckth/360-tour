import type { Doc } from '../../_generated/dataModel';
import { classifyMetaError } from '../../shared/metaErrors';
import type { ReplyCard } from '../../shared/replyCards';
import { v } from 'convex/values';
import { channelEventTypeValidator, messageAttachmentValidator, type MessageAttachment } from '../validators';
import { readEnv } from '../../lib/env';

export const socialChannel = v.union(v.literal('line'), v.literal('facebook'), v.literal('instagram'), v.literal('whatsapp'));
export type SocialChannel = 'line' | 'facebook' | 'instagram' | 'whatsapp';
export const inboundValidator = v.object({
  eventKey: v.string(), recipient: v.optional(v.string()), recipientPhone: v.optional(v.string()), accountId: v.optional(v.string()),
  profileName: v.optional(v.string()), eventType: channelEventTypeValidator,
  messageText: v.optional(v.string()), postbackData: v.optional(v.string()), eventTimestamp: v.optional(v.number()),
  replyToken: v.optional(v.string()), sourceType: v.optional(v.string()),
  attachments: v.optional(v.array(messageAttachmentValidator)), appId: v.optional(v.string()),
  standby: v.optional(v.boolean()), previousRecipient: v.optional(v.string()),
});
/**
 * `echo`: a message the business side sent; `recipient` is still the guest. `user_id_change`: WhatsApp moved the
 * guest from `previousRecipient` to `recipient`. Media arrives as `attachments`, with any caption in `messageText`.
 */
export type InboundEvent = {
  eventKey: string; recipient?: string; recipientPhone?: string; accountId?: string; profileName?: string;
  eventType: 'message' | 'follow' | 'postback' | 'unsupported' | 'echo' | 'user_id_change'; messageText?: string;
  postbackData?: string; eventTimestamp?: number; replyToken?: string; sourceType?: string;
  attachments?: MessageAttachment[]; appId?: string; standby?: boolean; previousRecipient?: string;
  transportNoise?: boolean;
};

/**
 * Echo handling is off until META_APP_ID is configured: echoes then stay `unsupported`, as before. With it set,
 * our own app's echoes are dropped and every other echo is a staff reply written in a Meta app.
 */
export function echoKind(appId: string | undefined): Pick<InboundEvent, 'eventType' | 'transportNoise'> {
  const ownAppId = readEnv('META_APP_ID')?.trim();
  if (!ownAppId) return { eventType: 'unsupported' };
  return appId === ownAppId ? { eventType: 'unsupported', transportNoise: true } : { eventType: 'echo' };
}

/** Messenger's 👍 like sticker in its three sizes. */
const LIKE_STICKER_IDS = new Set(['369239263222822', '369239343222814', '369239383222810']);
/**
 * One readable transcript line per attachment; the AI and staff see these in place of the media. Instagram and
 * Messenger CDN links expire, so they stay in the attachment metadata only; a shared link is shown once.
 */
function attachmentLine(attachment: MessageAttachment, text = ''): string {
  const { type, url, title } = attachment;
  switch (type) {
    case 'image': return '📷 Photo';
    case 'audio': return '🎤 Voice message';
    case 'video': return '🎬 Video';
    case 'file': return `📎 File${title ? `: ${title}` : ''}`;
    case 'sticker': return attachment.mediaId && LIKE_STICKER_IDS.has(attachment.mediaId) ? '👍' : '🙂 Sticker';
    case 'location': return `📍 Location${title ? `: ${title}` : ''}${url ? ` ${url}` : ''}`;
    case 'contact': return `👤 Contact${title ? `: ${title}` : ''}`;
    case 'link': return `🔗 ${title ?? 'Link'}${url && !text.includes(url) ? `: ${url}` : ''}`;
    case 'post': return '🖼️ Shared a post';
    case 'reel': return `🎞️ Shared a reel${title ? `: ${title}` : ''}`;
    case 'story': return '📖 Shared a story';
    case 'story_mention': return '📣 Mentioned you in their story';
    case 'story_reply': return '↩️ Replied to your story';
    case 'template': return '🗂️ Card';
  }
}

/** Text first, then one line per attachment, so a caption reads naturally above its media. */
export function inboundContent(event: Pick<InboundEvent, 'messageText' | 'attachments'>): string | undefined {
  const text = event.messageText ?? '';
  return [text, ...(event.attachments ?? []).map(attachment => attachmentLine(attachment, text))].filter(Boolean).join('\n') || undefined;
}

/** A sticker with no text (the 👍 like and similar acknowledgements) asks for nothing in an ongoing chat. */
export function stickerOnly(event: Pick<InboundEvent, 'messageText' | 'attachments'>): boolean {
  return !event.messageText && !!event.attachments?.length && event.attachments.every(attachment => attachment.type === 'sticker');
}

/** Only the 👍 like needs nothing even as a first message. */
export function likeOnly(event: Pick<InboundEvent, 'messageText' | 'attachments'>): boolean {
  return stickerOnly(event) && event.attachments!.every(attachment => !!attachment.mediaId && LIKE_STICKER_IDS.has(attachment.mediaId));
}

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
