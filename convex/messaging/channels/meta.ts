// invariant-only: plain Errors here are provider API failures and channel configuration. User-facing refusals use shared/refuse.
import { array, eventDigest, graphVersion, number, object, providerRequest, string, verifyHmac, type ChannelAdapter, type InboundEvent, type SendResult } from './adapter';
import { questionFromLinePostback } from '../../shared/conciergeCopy';
import { eventReplyLocale } from '../../shared/conciergeLocale';
import { cardBrowseMessage } from '../../shared/replyCards';
import { metaReplyMessages, metaTextMessages, richReplyFallback, type MetaMessagePayload } from '../../shared/richMessages';
import { channelDisplayName, resolveMetaAccount } from '../../shared/socialAccounts';
import { channelEnv, readEnv, runtimeEnv } from '../../lib/env';

function decodeMetaPayload(payload?: string): string | undefined {
  if (!payload) return undefined;
  return cardBrowseMessage(payload) ?? questionFromLinePostback(payload);
}

export function meta(channel: 'facebook' | 'instagram', graphHost: 'graph.facebook.com' | 'graph.instagram.com'): ChannelAdapter {
  return {
    replyWindowMs: 24 * 60 * 60_000,
    verify: (raw, signature) => verifyHmac(raw, signature, channelEnv(channel, 'APP_SECRET') || readEnv('META_APP_SECRET'), 'hex'),
    async normalize(body) {
      const payload = object(body);
      if (payload.object !== (channel === 'facebook' ? 'page' : 'instagram')) throw new Error('Unsupported webhook object');
      const events = array(payload.entry).flatMap(entry => {
        const entryObj = object(entry);
        const entryAccountId = string(entryObj.id);
        return array(entryObj.messaging).map(value => ({ value, entryAccountId }));
      });
      return await Promise.all(events.map(async ({ value, entryAccountId }) => {
        const event = object(value), message = object(event.message), postback = object(event.postback);
        const quickReplyPayload = string(object(message.quick_reply).payload);
        const rawPostback = string(postback.payload);
        const rawText = string(message.text);
        const transportNoise = Boolean(event.delivery || event.read);
        const kind = message.is_echo || transportNoise
          ? 'unsupported'
          : rawText || quickReplyPayload
            ? 'message'
            : rawPostback
              ? 'postback'
              : 'unsupported';
        const decodedQuickReply = kind === 'message' ? decodeMetaPayload(quickReplyPayload) : undefined;
        const decodedPostback = kind === 'postback' ? decodeMetaPayload(rawPostback) : undefined;
        const eventKey = string(message.mid)
          ? `message:${message.mid}`
          : string(postback.mid)
            ? `postback:${postback.mid}`
            : await eventDigest(event);
        return {
          eventKey,
          eventType: kind,
          recipient: string(object(event.sender).id),
          accountId: string(object(event.recipient).id) ?? entryAccountId,
          messageText: kind === 'message' ? (decodedQuickReply ?? rawText) : kind === 'postback' ? decodedPostback : undefined,
          postbackData: kind === 'message' ? quickReplyPayload : rawPostback,
          eventTimestamp: number(event.timestamp),
          ...(transportNoise ? { transportNoise: true } : {}),
        } satisfies InboundEvent;
      }));
    },
    async send({ event, text, card, plainText, locale, transport }) {
      const label = channelDisplayName(channel);
      if (!event.recipient) return { state: 'rejected', reason: `${label} reply has no recipient`, retryable: false };
      const account = resolveMetaAccount(channel, event.accountId, runtimeEnv());
      if (!account.ok) return { state: 'rejected', reason: account.reason, retryable: false };
      const url = `https://${graphHost}/${graphVersion(channelEnv(channel, 'GRAPH_API_VERSION'))}/${account.pathId}/messages`;
      const messages = plainText ? metaTextMessages(channel, text)
        : metaReplyMessages(channel, text, card, eventReplyLocale({ ...event, locale: locale ?? event.locale }));

      const dispatch = (message: MetaMessagePayload): Promise<SendResult> => providerRequest(url, account.token, {
        ...(channel === 'facebook' ? { messaging_type: 'RESPONSE' } : {}),
        recipient: { id: event.recipient },
        message,
      }, transport);

      const sendSequence = async (sequence: MetaMessagePayload[], alreadyAccepted: boolean): Promise<SendResult> => {
        let accepted = alreadyAccepted;
        const providerMessageIds: string[] = [];
        for (const message of sequence) {
          const result = await dispatch(message);
          if (result.state !== 'sent') {
            if (!accepted && result.state === 'rejected' && result.invalidPayload && ('attachment' in message || Boolean(message.quick_replies?.length))) {
              const fallbackMessages = metaTextMessages(channel, richReplyFallback(text, card));
              return await sendSequence(fallbackMessages, false);
            }
            return accepted
              ? { state: 'uncertain', reason: `${label} accepted part of the reply; check before resending`, ...(providerMessageIds.length ? { providerMessageIds } : {}) }
              : result;
          }
          if (result.providerMessageId) providerMessageIds.push(result.providerMessageId);
          accepted = true;
        }
        return { state: 'sent', status: 200, ...(providerMessageIds.length ? { providerMessageIds } : {}) };
      };

      return await sendSequence(messages, false);
    },
  };
}
