// invariant-only: plain Errors here are provider API failures and channel configuration. User-facing refusals use shared/refuse.
import { array, echoKind, eventDigest, graphVersion, number, object, providerRequest, string, verifyHmac, type ChannelAdapter, type InboundEvent, type SendResult } from './adapter';
import type { MessageAttachment } from '../validators';
import { questionFromLinePostback } from '../../shared/conciergeCopy';
import { eventReplyLocale } from '../../shared/conciergeLocale';
import { cardBrowseMessage } from '../../shared/replyCards';
import { metaReplyMessages, metaTextMessages, richReplyFallback, type MetaMessagePayload } from '../../shared/richMessages';
import { channelDisplayName, resolveMetaAccount } from '../../shared/socialAccounts';
import { channelEnv, readEnv, runtimeEnv } from '../../lib/env';

const stringId = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? String(value) : string(value);

const META_ATTACHMENT_TYPES: Record<string, MessageAttachment['type']> = {
  image: 'image', audio: 'audio', video: 'video', file: 'file', sticker: 'sticker', location: 'location', template: 'template',
  fallback: 'link', share: 'link', post: 'post', ig_post: 'post', reel: 'reel', ig_reel: 'reel', story: 'story', ig_story: 'story',
  story_mention: 'story_mention',
};

/** Messenger and Instagram media, shares and story replies, described without downloading anything. */
function metaAttachments(message: Record<string, unknown>): MessageAttachment[] {
  const attachments = array(message.attachments).flatMap((raw): MessageAttachment[] => {
    const attachment = object(raw), payload = object(attachment.payload);
    const type = META_ATTACHMENT_TYPES[string(attachment.type) ?? ''];
    if (!type) return [];
    const stickerId = stringId(payload.sticker_id) ?? stringId(message.sticker_id);
    const coordinates = object(payload.coordinates);
    const lat = number(coordinates.lat), long = number(coordinates.long);
    const url = type === 'location' && lat !== undefined && long !== undefined
      ? `https://maps.google.com/?q=${lat},${long}`
      : string(payload.url);
    const mediaId = stickerId ?? stringId(payload.reel_video_id) ?? stringId(payload.id);
    const title = string(payload.title) ?? string(attachment.title);
    return [{
      type: stickerId && type === 'image' ? 'sticker' : type,
      ...(url ? { url: url.slice(0, 2000) } : {}),
      ...(mediaId ? { mediaId } : {}),
      ...(title ? { title: title.slice(0, 200) } : {}),
    }];
  });
  const story = object(object(message.reply_to).story);
  const storyUrl = string(story.url), storyId = string(story.id);
  if (storyUrl || storyId) {
    attachments.push({ type: 'story_reply', ...(storyUrl ? { url: storyUrl.slice(0, 2000) } : {}), ...(storyId ? { mediaId: storyId } : {}) });
  }
  return attachments;
}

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
      // `standby` carries guest messages while another app (Page Inbox, Business AI) owns the thread.
      const events = array(payload.entry).flatMap(entry => {
        const entryObj = object(entry);
        const entryAccountId = string(entryObj.id);
        return [
          ...array(entryObj.messaging).map(value => ({ value, entryAccountId, standby: false })),
          ...array(entryObj.standby).map(value => ({ value, entryAccountId, standby: true })),
        ];
      });
      return await Promise.all(events.map(async ({ value, entryAccountId, standby }) => {
        const event = object(value), message = object(event.message), postback = object(event.postback);
        const quickReplyPayload = string(object(message.quick_reply).payload);
        const rawPostback = string(postback.payload);
        const rawText = string(message.text);
        const attachments = metaAttachments(message);
        // Receipts and reactions carry no guest turn: dropped before any write.
        const transportNoise = Boolean(event.delivery || event.read || event.reaction);
        const unreadable = Boolean(message.is_deleted || message.is_unsupported);
        const echo = Boolean(message.is_echo) && !transportNoise && !unreadable ? echoKind(stringId(message.app_id)) : undefined;
        const kind = echo?.eventType
          ?? (transportNoise || unreadable
            ? 'unsupported'
            : rawText || quickReplyPayload || attachments.length
              ? 'message'
              : rawPostback
                ? 'postback'
                : 'unsupported');
        const decodedQuickReply = kind === 'message' ? decodeMetaPayload(quickReplyPayload) : undefined;
        const decodedPostback = kind === 'postback' ? decodeMetaPayload(rawPostback) : undefined;
        const eventKey = string(message.mid)
          ? `message:${message.mid}`
          : string(postback.mid)
            ? `postback:${postback.mid}`
            : await eventDigest(event);
        // On an echo the page is the sender and the guest the recipient.
        const guest = string(object(message.is_echo ? event.recipient : event.sender).id);
        const account = string(object(message.is_echo ? event.sender : event.recipient).id) ?? entryAccountId;
        return {
          eventKey,
          eventType: kind,
          recipient: guest,
          accountId: account,
          messageText: kind === 'message' || kind === 'echo' ? (decodedQuickReply ?? rawText) : kind === 'postback' ? decodedPostback : undefined,
          postbackData: kind === 'message' ? quickReplyPayload : rawPostback,
          eventTimestamp: number(event.timestamp),
          ...((kind === 'message' || kind === 'echo') && attachments.length ? { attachments } : {}),
          ...(kind === 'echo' && stringId(message.app_id) ? { appId: stringId(message.app_id) } : {}),
          ...(standby && kind !== 'echo' && kind !== 'unsupported' ? { standby: true } : {}),
          ...(transportNoise || echo?.transportNoise ? { transportNoise: true } : {}),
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
