import { richCardsEnabled } from './richCardsEnabled';
import { array, eventDigest, number, object, providerRequest, string, verifyHmac, type ChannelAdapter, type InboundEvent } from './adapter';
import { adminAction, canAccessResortDesk, internalQuery } from '../../auth/model';
import { internal } from '../../_generated/api';
import { buildLineQuickReplyItems, parseLineLocaleFromPostback, questionFromLinePostback } from '../../concierge/model';
import { computeLinePushQuota, linePushQuotaValidator, type LinePushQuota } from '../../shared/lineQuota';
import { lineReplyMessages, richReplyFallback } from '../../shared/richMessages';

const LINE_LOADING_URL = 'https://api.line.me/v2/bot/chat/loading/start';
const LINE_QUOTA_URL = 'https://api.line.me/v2/bot/message/quota';
const LINE_QUOTA_CONSUMPTION_URL = 'https://api.line.me/v2/bot/message/quota/consumption';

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
  options: { loadingSeconds?: number; token?: string; transport?: typeof fetch; controller?: AbortController } = {},
): Promise<boolean> {
  const token = options.token ?? process.env.LINE_CHANNEL_ACCESS_TOKEN;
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
  options: { token?: string; transport?: typeof fetch; now?: number } = {},
): Promise<LinePushQuota> {
  const token = options.token ?? process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token?.trim()) return { state: 'unconfigured' };
  const transport = options.transport ?? fetch;
  const headers = { authorization: `Bearer ${token.trim()}` };
  const [quotaResponse, consumptionResponse] = await Promise.all([
    transport(LINE_QUOTA_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
    transport(LINE_QUOTA_CONSUMPTION_URL, { method: 'GET', headers, signal: AbortSignal.timeout(8_000) }),
  ]);
  if (!quotaResponse.ok || !consumptionResponse.ok) {
    throw new Error(`LINE push quota lookup failed (${!quotaResponse.ok ? quotaResponse.status : consumptionResponse.status})`);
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
  if (!parsed) throw new Error('LINE returned an unexpected push quota response');
  return parsed;
}

export const canReadLinePushQuota = internalQuery({
  args: {},
  handler: async (ctx) => await canAccessResortDesk(ctx, 'chats'),
});

export const getPushQuota = adminAction({
  args: {},
  returns: linePushQuotaValidator,
  handler: async (ctx): Promise<LinePushQuota> => {
    const allowed: boolean = await ctx.runQuery(internal.messaging.channels.line.canReadLinePushQuota, {});
    if (!allowed) throw new Error('Chat desk access required');
    return await fetchLinePushQuota();
  },
});

export const line: ChannelAdapter = {
  replyWindowMs: 60_000,
  verify: (raw, signature) => verifyHmac(raw, signature, process.env.LINE_CHANNEL_SECRET, 'base64'),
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
    const token = process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim();
    if (!token || !event.replyToken) return { state: 'rejected', reason: 'LINE reply is not configured or has no reply token', retryable: false };
    const rich = richCardsEnabled('line');
    const messages = lineReplyMessages(rich ? text : richReplyFallback(text, card), rich ? card : undefined, buildLineQuickReplyItems(locale ?? parseLineLocaleFromPostback(event.postbackData)));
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
      return { state: response.status >= 500 || /invalid reply token/i.test(body) ? 'uncertain' : 'rejected', status: response.status, reason: 'LINE did not confirm delivery' };
    } catch { return { state: 'uncertain', reason: 'LINE reply may have been delivered; check before sending again' }; }
  },
};
