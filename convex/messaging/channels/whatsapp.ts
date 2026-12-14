// invariant-only: plain Errors here are provider API failures and channel configuration. User-facing refusals use shared/refuse.
import { array, echoKind, eventDigest, number, object, string, verifyHmac, type ChannelAdapter, type InboundEvent } from './adapter';
import { graphSend, graphUrl } from './graphClient';
import type { MessageAttachment } from '../validators';
import { eventReplyLocale } from '../../shared/conciergeLocale';
import { cardBrowseMessage } from '../../shared/replyCards';
import { richReplyFallback, whatsappAddressFields, whatsappReplyMessages, whatsappText } from '../../shared/richMessages';
import { resolveWhatsAppAccount } from '../../shared/socialAccounts';
import { readEnv, runtimeEnv } from '../../lib/env';

/** Digits only (6–15, an optional leading + dropped), or undefined: the one phone form stored for WhatsApp guests. */
export function normalizeWhatsAppPhone(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim();
  if (!/^\+?\d{6,15}$/.test(cleaned)) return undefined;
  return cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
}

function whatsappTimestamp(value: unknown) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

const WHATSAPP_MEDIA: Record<string, MessageAttachment['type']> = { image: 'image', audio: 'audio', video: 'video', document: 'file', sticker: 'sticker' };

/** Text, a decoded button, or media described by its media ID (downloading it is a separate step). */
function whatsappContent(message: Record<string, unknown>): { text?: string; postbackData?: string; attachments: MessageAttachment[] } {
  const type = string(message.type) ?? '';
  if (type === 'text') return { text: string(object(message.text).body), attachments: [] };
  if (type === 'interactive') {
    const interactive = object(message.interactive);
    const id = string(object(interactive.type === 'button_reply' ? interactive.button_reply : interactive.list_reply).id);
    return { text: cardBrowseMessage(id), postbackData: id, attachments: [] };
  }
  if (type === 'button') {
    // A quick-reply button on one of our approved templates: its label is ours, not guest-typed.
    const button = object(message.button), id = string(button.payload);
    return { text: cardBrowseMessage(id) ?? string(button.text), postbackData: id, attachments: [] };
  }
  const mediaType = WHATSAPP_MEDIA[type];
  if (mediaType) {
    const media = object(message[type]);
    return {
      text: string(media.caption),
      attachments: [{
        type: mediaType,
        ...(string(media.id) ? { mediaId: string(media.id) } : {}),
        ...(string(media.mime_type) ? { mimeType: string(media.mime_type) } : {}),
        ...(string(media.filename) ? { title: string(media.filename)!.slice(0, 200) } : {}),
      }],
    };
  }
  if (type === 'location') {
    const location = object(message.location);
    const lat = number(location.latitude), long = number(location.longitude);
    const title = [string(location.name), string(location.address)].filter(Boolean).join(', ');
    return { attachments: [{ type: 'location', ...(lat !== undefined && long !== undefined ? { url: `https://maps.google.com/?q=${lat},${long}` } : {}), ...(title ? { title: title.slice(0, 200) } : {}) }] };
  }
  if (type === 'contacts') {
    return { attachments: array(message.contacts).map(contact => {
      const name = string(object(object(contact).name).formatted_name);
      return { type: 'contact' as const, ...(name ? { title: name.slice(0, 200) } : {}) };
    }) };
  }
  return { attachments: [] };
}

export const whatsapp: ChannelAdapter = {
  replyWindowMs: 24 * 60 * 60_000,
  verify: (raw, signature) => verifyHmac(raw, signature, readEnv('WHATSAPP_APP_SECRET') || readEnv('META_APP_SECRET'), 'hex'),
  async normalize(body) {
    const payload = object(body);
    if (payload.object !== 'whatsapp_business_account') throw new Error('Unsupported webhook object');
    const changes = array(payload.entry).flatMap(entry => array(object(entry).changes));
    const events: InboundEvent[] = [];
    for (const change of changes) {
      const value = object(object(change).value);
      const contacts = array(value.contacts).map(object);
      const accountId = string(object(value.metadata).phone_number_id);
      for (const rawMessage of array(value.messages)) {
        const message = object(rawMessage);
        const rawBsuid = string(message.from_user_id) ?? string(message.user_id);
        const rawFrom = string(message.from);
        const contact = (rawBsuid ? contacts.find(entry => string(entry.user_id) === rawBsuid) : undefined)
          ?? (rawFrom ? contacts.find(entry => string(entry.wa_id) === rawFrom) : undefined)
          ?? (!rawBsuid && !rawFrom && contacts.length === 1 ? contacts[0] : undefined);
        const bsuid = rawBsuid ?? string(contact?.user_id);
        const phoneCandidate = rawFrom ?? string(contact?.wa_id);
        const recipientPhone = normalizeWhatsAppPhone(phoneCandidate);
        const eventKey = string(message.id) ? `message:${message.id}` : await eventDigest(message);
        const eventTimestamp = whatsappTimestamp(message.timestamp);
        const system = object(message.system);
        if (message.type === 'system' && (system.type === 'user_changed_user_id' || system.type === 'user_changed_number')) {
          // https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids: the guest's old BSUID is retired
          // (`user_id` replaces `previous_user_id`); a number change may carry the same pair plus the new `wa_id`.
          const next = string(system.user_id), previous = string(system.previous_user_id);
          const newPhone = normalizeWhatsAppPhone(string(system.wa_id) ?? string(system.new_wa_id));
          events.push({ eventKey, eventType: next && previous ? 'user_id_change' : 'unsupported', recipient: next, previousRecipient: previous,
            ...(newPhone ? { recipientPhone: newPhone } : {}), accountId, eventTimestamp });
          continue;
        }
        if (message.type === 'reaction') continue;
        const content = whatsappContent(message);
        // Business-scoped user ID (BSUID) is the durable recipient when supplied; phone stays optional.
        events.push({
          eventKey,
          eventType: content.text || content.attachments.length ? 'message' : 'unsupported',
          recipient: bsuid ?? phoneCandidate,
          ...(recipientPhone ? { recipientPhone } : {}),
          accountId,
          profileName: string(object(contact?.profile).name),
          messageText: content.text,
          ...(content.text && content.postbackData ? { postbackData: content.postbackData } : {}),
          ...(content.attachments.length ? { attachments: content.attachments } : {}),
          eventTimestamp,
        });
      }
      // Coexistence: replies staff send from the WhatsApp Business app (`smb_message_echoes`); none come from our API sends.
      const echoesEnabled = object(change).field === 'smb_message_echoes' && echoKind(undefined).eventType === 'echo';
      for (const rawEcho of echoesEnabled ? array(value.message_echoes) : []) {
        const message = object(rawEcho);
        // Reactions, edits and deletions from the app are not replies.
        if (message.type === 'reaction' || message.type === 'edit' || message.type === 'revoke') continue;
        const to = string(message.to);
        const content = whatsappContent(message);
        events.push({
          eventKey: string(message.id) ? `message:${message.id}` : await eventDigest(message),
          eventType: content.text || content.attachments.length ? 'echo' : 'unsupported',
          recipient: string(message.to_user_id) ?? to,
          ...(normalizeWhatsAppPhone(to) ? { recipientPhone: normalizeWhatsAppPhone(to) } : {}),
          accountId,
          messageText: content.text,
          ...(content.attachments.length ? { attachments: content.attachments } : {}),
          eventTimestamp: whatsappTimestamp(message.timestamp),
        });
      }
      // Delivery and read statuses contain no guest turn and are acknowledged without fabricating receipts.
    }
    return events;
  },
  async send({ event, text, card, plainText, locale, transport }) {
    if (!event.recipient) return { state: 'rejected', reason: 'WhatsApp reply has no recipient', retryable: false };
    const account = resolveWhatsAppAccount(event.accountId, runtimeEnv());
    if (!account.ok) return { state: 'rejected', reason: account.reason, retryable: false };
    const url = graphUrl('whatsapp', runtimeEnv(), `${account.pathId}/messages`);
    const messages = plainText
      ? [whatsappText(text)]
      : whatsappReplyMessages(text, card, eventReplyLocale({ ...event, locale: locale ?? event.locale }));
    const address = whatsappAddressFields(event.recipient);
    let accepted = false;
    const providerMessageIds: string[] = [];
    for (const content of messages) {
      const result = await graphSend(url, account.token, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, ...content }, { transport });
      if (result.state !== 'sent') {
        // A known invalid card can fall back only when no earlier message was accepted.
        if (!accepted && result.state === 'rejected' && result.invalidPayload && content.type === 'interactive') {
          return await graphSend(url, account.token, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, ...whatsappText(richReplyFallback(text, card)) }, { transport });
        }
        return accepted
          ? { state: 'uncertain', reason: 'WhatsApp accepted part of the reply; check before resending', ...(providerMessageIds.length ? { providerMessageIds } : {}) }
          : result;
      }
      if (result.providerMessageId) providerMessageIds.push(result.providerMessageId);
      accepted = true;
    }
    return { state: 'sent', status: 200, ...(providerMessageIds.length ? { providerMessageIds } : {}) };
  },
};
