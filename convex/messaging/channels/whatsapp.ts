// invariant-only: plain Errors here are provider API failures and channel configuration. User-facing refusals use shared/refuse.
import { array, eventDigest, graphVersion, object, providerRequest, string, verifyHmac, type ChannelAdapter, type InboundEvent } from './adapter';
import { eventReplyLocale } from '../../shared/conciergeLocale';
import { cardBrowseMessage } from '../../shared/replyCards';
import { richReplyFallback, whatsappAddressFields, whatsappReplyMessages, whatsappText } from '../../shared/richMessages';
import { resolveWhatsAppAccount } from '../../shared/socialAccounts';
import { readEnv, runtimeEnv } from '../../lib/env';

function normalizeWhatsAppPhone(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = value.trim();
  if (!/^\+?\d{6,15}$/.test(cleaned)) return undefined;
  return cleaned.startsWith('+') ? cleaned.slice(1) : cleaned;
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
        const message = object(rawMessage), interactive = object(message.interactive);
        const rawBsuid = string(message.from_user_id) ?? string(message.user_id);
        const rawFrom = string(message.from);
        const contact = (rawBsuid ? contacts.find(entry => string(entry.user_id) === rawBsuid) : undefined)
          ?? (rawFrom ? contacts.find(entry => string(entry.wa_id) === rawFrom) : undefined)
          ?? (!rawBsuid && !rawFrom && contacts.length === 1 ? contacts[0] : undefined);
        const bsuid = rawBsuid ?? string(contact?.user_id);
        const phoneCandidate = rawFrom ?? string(contact?.wa_id);
        const recipientPhone = normalizeWhatsAppPhone(phoneCandidate);
        // Business-scoped user ID (BSUID) is the durable recipient when supplied; phone stays optional.
        const recipient = bsuid ?? phoneCandidate;
        const interactiveId = message.type === 'interactive'
          ? string(object(interactive.type === 'button_reply' ? interactive.button_reply : interactive.list_reply).id)
          : undefined;
        const text = message.type === 'text'
          ? string(object(message.text).body)
          : message.type === 'interactive'
            ? cardBrowseMessage(interactiveId)
            : undefined;
        const seconds = Number(message.timestamp);
        events.push({
          eventKey: string(message.id) ? `message:${message.id}` : await eventDigest(message),
          eventType: text ? 'message' : 'unsupported',
          recipient,
          ...(recipientPhone ? { recipientPhone } : {}),
          accountId,
          profileName: string(object(contact?.profile).name),
          messageText: text,
          ...(text && interactiveId ? { postbackData: interactiveId } : {}),
          eventTimestamp: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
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
    const url = `https://graph.facebook.com/${graphVersion(readEnv('WHATSAPP_GRAPH_API_VERSION'))}/${account.pathId}/messages`;
    const messages = plainText
      ? [whatsappText(text)]
      : whatsappReplyMessages(text, card, eventReplyLocale({ ...event, locale: locale ?? event.locale }));
    const address = whatsappAddressFields(event.recipient);
    let accepted = false;
    const providerMessageIds: string[] = [];
    for (const content of messages) {
      const result = await providerRequest(url, account.token, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, ...content }, transport);
      if (result.state !== 'sent') {
        // A known invalid card can fall back only when no earlier message was accepted.
        if (!accepted && result.state === 'rejected' && result.invalidPayload && content.type === 'interactive') {
          return await providerRequest(url, account.token, { messaging_product: 'whatsapp', recipient_type: 'individual', ...address, ...whatsappText(richReplyFallback(text, card)) }, transport);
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
