import { v } from 'convex/values';
import { array, eventDigest, number, object, providerRequest, string, verifyHmac, type ChannelAdapter, type InboundEvent, type SendResult } from './adapter';
import { adminAction, canAccessResortDesk, internalQuery, type QueryCtx } from '../../auth/model';
import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import { buildLineQuickReplyItems, parseLineLocaleFromPostback, questionFromLinePostback } from '../../concierge/model';
import { computeLinePushQuota, linePushQuotaValidator, type LinePushQuota } from '../../shared/lineQuota';
import { lineReplyMessages, richReplyFallback } from '../../shared/richMessages';
import {
  parseScopedVisitorAccountId,
  resolveLineAccount,
  resolveLineWebhookSecret,
  type EnvMap,
} from '../../shared/socialAccounts';
import { refuse } from '../../shared/refuse';
import { readEnv, runtimeEnv } from '../../lib/env';

const LINE_LOADING_URL = 'https://api.line.me/v2/bot/chat/loading/start';
const LINE_QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
const LINE_QUOTA_CONSUMPTION_URL = 'https://api.line.me/v2/bot/message/quota/consumption';
const LINE_BASE64_HMAC = /^[A-Za-z0-9+/]{43}=$/;

function extractLineDestination(raw: string | ArrayBuffer): string | undefined {
  try {
    const text = typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true }).decode(raw);
    return string(object(JSON.parse(text)).destination);
  } catch {
    return undefined;
  }
}

async function resolveLineSessionAccountId(ctx: QueryCtx, session: Doc<'conversations'>): Promise<string | null> {
  const direct =
    session.channelAccountId?.trim() ||
    session.lastDeliveryStatus?.accountId?.trim() ||
    parseScopedVisitorAccountId('line', session.visitorId);
  if (direct) return direct;
  const latestEvent = await ctx.db
    .query('channelEvents')
    .withIndex('by_channel_and_sessionId', (q) => q.eq('channel', 'line').eq('sessionId', session._id))
    .order('desc')
    .first();
  return latestEvent?.accountId?.trim() || null;
}

type LinePushQuotaAccess = {
  allowed: boolean;
  sessionFound: boolean;
  isLine: boolean;
  accountId: string | null;
};

function normalizeLoadingSeconds(seconds?: number): number {
  const raw = typeof seconds === 'number' && Number.isFinite(seconds) ? seconds : 20;
  const clamped = Math.min(60, Math.max(5, Math.round(raw / 5) * 5));
  return clamped;
}

/**
 * Best-effort LINE 1:1 loading animation while an admitted AI turn runs.
 * Stops automatically when the reply arrives or `loadingSeconds` elapses.
 * Never throws and never blocks reply generation or delivery.
 */
export async function startLineLoadingIndicator(
  chatId: string,
  options: { loadingSeconds?: number; accountId?: string | null; token?: string; env?: EnvMap; transport?: typeof fetch; controller?: AbortController } = {},
): Promise<boolean> {
  let token: string | undefined;
  if (options.token !== undefined) {
    token = options.token.trim() || undefined;
  } else {
    const account = resolveLineAccount(options.accountId, options.env ?? runtimeEnv());
    if (!account.ok) return false;
    token = account.token;
  }
  const trimmedChatId = chatId.trim();
  if (!token || !trimmedChatId) return false;
  const transport = options.transport ?? fetch;
  const controller = options.controller ?? new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3_000);
  try {
    const response = await transport(LINE_LOADING_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ chatId: trimmedChatId, loadingSeconds: normalizeLoadingSeconds(options.loadingSeconds) }),
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** Fetch current monthly LINE push-message quota and usage from LINE's official quota endpoints. */
export async function fetchLinePushQuota(
  options: { token?: string; accountId?: string | null; env?: EnvMap; transport?: typeof fetch; now?: number } = {},
): Promise<LinePushQuota> {
  let token: string | undefined;
  if (options.token !== undefined) {
    token = options.token.trim() || undefined;
    if (!token) return { state: 'unconfigured' };
  } else {
    const account = resolveLineAccount(options.accountId, options.env ?? runtimeEnv());
    if (!account.ok) {
      if (account.code === 'unconfigured') return { state: 'unconfigured' };
      throw new Error(account.reason); // invariant-only: provider API failure or channel configuration
    }
    token = account.token;
  }
  const transport = options.transport ?? fetch;
  const headers = { authorization: `Bearer ${token}` };
  const [quotaResponse, consumptionResponse] = await Promise.all([
    transport(LINE_QUOTA_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
    transport(LINE_QUOTA_CONSUMPTION_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
  ]);
  if (!quotaResponse.ok || !consumptionResponse.ok) {
    throw new Error(`LINE push quota lookup failed (${!quotaResponse.ok ? quotaResponse.status : consumptionResponse.status})`); // invariant-only: provider API failure or channel configuration
  }
  const [quotaBody, consumptionBody] = await Promise.all([
    quotaResponse.json() as Promise<unknown>,
    consumptionResponse.json() as Promise<unknown>,
  ]);
  const parsed = computeLinePushQuota(
    object(quotaBody),
    object(consumptionBody),
    options.now ?? Date.now(),
  );
  if (!parsed) throw new Error('LINE returned an unexpected push quota response'); // invariant-only: provider API failure or channel configuration
  return parsed;
}

export const canReadLinePushQuota = internalQuery({
  args: { sessionId: v.optional(v.id('conversations')) },
  handler: async (ctx, args): Promise<LinePushQuotaAccess> => {
    const allowed = await canAccessResortDesk(ctx, 'chats');
    if (!allowed) return { allowed: false, sessionFound: false, isLine: false, accountId: null };
    if (!args.sessionId) return { allowed: true, sessionFound: false, isLine: true, accountId: null };
    const session = await ctx.db.get(args.sessionId);
    if (!session) return { allowed: true, sessionFound: false, isLine: false, accountId: null };
    if (session.channel !== 'line') return { allowed: true, sessionFound: true, isLine: false, accountId: null };
    const accountId = await resolveLineSessionAccountId(ctx, session);
    return { allowed: true, sessionFound: true, isLine: true, accountId };
  },
});

export const getPushQuota = adminAction({
  args: { sessionId: v.optional(v.id('conversations')) },
  returns: linePushQuotaValidator,
  handler: async (ctx, args): Promise<LinePushQuota> => {
    const access: LinePushQuotaAccess = await ctx.runQuery(
      internal.messaging.channels.line.canReadLinePushQuota,
      args.sessionId ? { sessionId: args.sessionId } : {},
    );
    if (!access.allowed) refuse('not_authorized', 'Chat desk access required');
    if (args.sessionId && (!access.sessionFound || !access.isLine)) return { state: 'unconfigured' };
    return await fetchLinePushQuota({ accountId: access.accountId });
  },
});

export const line: ChannelAdapter = {
  replyWindowMs: 60_000,
  verify: async (raw, signature) => {
    if (!signature || !LINE_BASE64_HMAC.test(signature)) return false;
    const scoped = Boolean(
      readEnv('LINE_CHANNEL_SECRETS')?.trim() ||
      readEnv('LINE_CHANNEL_DESTINATION')?.trim() ||
      readEnv('LINE_CHANNEL_ACCESS_TOKENS')?.trim(),
    );
    const claimedDestination = scoped ? extractLineDestination(raw) : undefined;
    const resolved = resolveLineWebhookSecret(claimedDestination, runtimeEnv());
    if (!resolved.ok) return false;
    return await verifyHmac(raw, signature, resolved.secret, 'base64');
  },
  async normalize(body) {
    // The signed body's `destination` is the receiving bot's user ID: the LINE account that received the event.
    const accountId = string(object(body).destination);
    return await Promise.all(array(object(body).events).map(async value => {
      const event = object(value), message = object(event.message), source = object(event.source);
      const postbackData = string(object(event.postback).data);
      const kind = event.type === 'message' && message.type === 'text' ? 'message' : event.type === 'follow' ? 'follow' : event.type === 'postback' ? 'postback' : 'unsupported';
      return {
        eventKey: string(event.webhookEventId) ?? (string(message.id) ? `message:${message.id}` : await eventDigest({ source, type: event.type, timestamp: event.timestamp, message, postback: event.postback })),
        eventType: kind, ...(source.type === 'user' && string(source.userId) ? { recipient: string(source.userId) } : {}),
        ...(accountId ? { accountId } : {}),
        sourceType: string(source.type), replyToken: string(event.replyToken), eventTimestamp: number(event.timestamp), postbackData,
        messageText: kind === 'message' ? string(message.text) : kind === 'postback' ? questionFromLinePostback(postbackData) : undefined,
      } satisfies InboundEvent;
    }));
  },
  async send({ event, text, card, locale, transport = fetch }) {
    if (!event.replyToken) return { state: 'rejected', reason: 'LINE reply has no reply token', retryable: false };
    const account = resolveLineAccount(event.accountId, runtimeEnv());
    if (!account.ok) return { state: 'rejected', reason: account.reason, retryable: false };
    const token = account.token;
    const quickReplies = buildLineQuickReplyItems(locale ?? parseLineLocaleFromPostback(event.postbackData));
    const result = await lineReply(event, token, lineReplyMessages(text, card, quickReplies), transport);
    // A card LINE refuses as invalid takes the text down with it (one request); a 400 sends nothing, so resend as plain text.
    if (card && result.invalidPayload) return await lineReply(event, token, lineReplyMessages(richReplyFallback(text, card), undefined, quickReplies), transport);
    return result;
  },
};

async function lineReply(
  event: InboundEvent,
  token: string,
  messages: object[],
  transport: typeof fetch,
): Promise<SendResult> {
  try {
    const response = await transport('https://api.line.me/v2/bot/message/reply', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ replyToken: event.replyToken, messages }), signal: AbortSignal.timeout(15_000) });
    if (response.ok) return { state: 'sent', status: response.status };
    const body = await response.text();
    // LINE documents "Invalid reply token" for BOTH expiry and reuse. That response
    // cannot safely authorize a push. Keep explicit-expiry handling defensive only;
    // it is not a documented promise that the live API distinguishes expiration.
    // https://developers.line.biz/en/reference/messaging-api/nojs/#error-messages
    if (response.status === 400 && /(?:reply token[^\n]*expired|expired[^\n]*reply token)/i.test(body) && event.recipient) {
      return await providerRequest('https://api.line.me/v2/bot/message/push', token, { to: event.recipient, messages }, transport);
    }
    if (response.status === 400 && !/reply token/i.test(body)) return { state: 'rejected', status: 400, reason: 'LINE refused the reply payload', invalidPayload: true };
    return { state: response.status >= 500 || /invalid reply token/i.test(body) ? 'uncertain' : 'rejected', status: response.status, reason: 'LINE did not confirm delivery' };
  } catch { return { state: 'uncertain', reason: 'LINE reply may have been delivered; check before sending again' }; }
}
