/** Which chat a social event belongs to: the one with the same channel, account and recipient. */
import type { Doc } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import type { InboundEvent, SocialChannel } from './channels/adapter';
import { normalizeWhatsAppPhone } from './channels/whatsapp';

type Addressed = Pick<InboundEvent, 'recipient' | 'recipientPhone' | 'accountId'>;

function accountCompatible(row: Doc<'conversations'>, accountId?: string): boolean {
  if (!accountId) return true;
  const storedAccountId =
    row.channelAccountId ??
    row.lastDeliveryStatus?.accountId ??
    (row.channel === 'facebook' ? row.lastDeliveryStatus?.pageId : undefined) ??
    (row.channel === 'instagram' ? row.lastDeliveryStatus?.instagramAccountId : undefined) ??
    (row.channel === 'whatsapp' ? row.lastDeliveryStatus?.phoneNumberId : undefined);
  if (storedAccountId && storedAccountId !== accountId) return false;
  return true;
}

export function whatsappPhoneOf(channel: SocialChannel, event: Addressed) {
  return channel === 'whatsapp' ? (normalizeWhatsAppPhone(event.recipientPhone) ?? normalizeWhatsAppPhone(event.recipient)) : undefined;
}

/** The chat an event's `recipient` belongs to; events of our own side (echoes) are kept without its id. */
export async function findSocialSession(ctx: QueryCtx, channel: SocialChannel, event: Addressed): Promise<Doc<'conversations'> | null> {
  const recipient = event.recipient;
  if (!recipient) return null;
  const accountId = event.accountId;
  const recipientPhone = whatsappPhoneOf(channel, event);

  // 1. Exact account-scoped canonical recipient lookup.
  let session = await ctx.db
    .query('conversations')
    .withIndex('by_channel_and_channelAccountId_and_channelRecipientId', q =>
      q.eq('channel', channel).eq('channelAccountId', accountId).eq('channelRecipientId', recipient),
    )
    .order('desc')
    .first();

  // 2. Match existing unscoped conversations keyed only by `${channel}:${recipient}`.
  if (!session) {
    const recipientCandidates = await ctx.db
      .query('conversations')
      .withIndex('by_visitor', q => q.eq('visitorId', `${channel}:${recipient}`))
      .order('desc')
      .take(10);
    session = recipientCandidates.find(
      row =>
        row.channel === channel &&
        accountCompatible(row, accountId) &&
        (!row.channelRecipientId || row.channelRecipientId === recipient),
    ) ?? null;
  }

  // 3. WhatsApp phone-only continuity when a previously phone-keyed conversation now includes a BSUID.
  //    Never merge into a conversation already bound to a different BSUID or a different business account.
  if (!session && channel === 'whatsapp' && recipientPhone && recipient !== recipientPhone) {
    const phoneCandidates = await ctx.db
      .query('conversations')
      .withIndex('by_visitor', q => q.eq('visitorId', `whatsapp:${recipientPhone}`))
      .order('desc')
      .take(10);
    session = phoneCandidates.find(
      row =>
        row.channel === 'whatsapp' &&
        accountCompatible(row, accountId) &&
        (!row.channelRecipientId || row.channelRecipientId === recipientPhone),
    ) ?? null;
  }
  return session;
}
