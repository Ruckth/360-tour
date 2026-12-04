import type { Doc } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { normalizeSmsDestination } from '../../shared/sms';

export type ConversationSmsConsent = NonNullable<Doc<'conversations'>['smsConsent']>;

export function toConversationSmsConsent(consent: Doc<'smsConsents'>): ConversationSmsConsent {
  return {
    phoneE164: consent.phoneE164,
    accountAddress: consent.accountAddress,
    status: consent.status,
    at: consent.updatedAt,
    source: consent.source,
    ...(consent.recordedBy ? { recordedBy: consent.recordedBy } : {}),
    ...(consent.wordingVersion ? { wordingVersion: consent.wordingVersion } : {}),
  };
}

/**
 * Resolves the authoritative per-resort SMS consent for a conversation ONLY from the `smsConsents`
 * ledger bound to `(staffChannelAddress, exact normalized E.164 destination)`.
 *
 * Fails closed: any cached `session.smsConsent` is stripped whenever the authoritative ledger row is
 * missing, or when the resort sender, E.164 destination, contact handle, visitor ID, customer, or
 * property scope does not match exactly.
 */
export async function sessionWithLiveSmsConsent(
  ctx: QueryCtx,
  session: Doc<'conversations'>,
): Promise<Doc<'conversations'>> {
  if (session.channel !== 'sms') return session;
  const accountAddress = session.staffChannelAddress?.trim();
  const phoneE164 = normalizeSmsDestination(session.visitorPhone);
  if (!accountAddress || !phoneE164) {
    return { ...session, smsConsent: undefined };
  }
  if (session.visitorContactHandle !== undefined) {
    const handlePhone = normalizeSmsDestination(session.visitorContactHandle);
    if (!handlePhone || handlePhone !== phoneE164) {
      return { ...session, smsConsent: undefined };
    }
  }
  if (session.visitorId?.startsWith('sms:') && session.visitorId !== `sms:${phoneE164}`) {
    return { ...session, smsConsent: undefined };
  }

  const live = await ctx.db
    .query('smsConsents')
    .withIndex('by_accountAddress_and_phoneE164', (q) =>
      q.eq('accountAddress', accountAddress).eq('phoneE164', phoneE164),
    )
    .unique();

  if (
    !live
    || live.accountAddress !== accountAddress
    || live.phoneE164 !== phoneE164
    || (live.customerId && session.customerId !== live.customerId)
    || (live.propertyId && session.propertyId !== live.propertyId)
  ) {
    return { ...session, smsConsent: undefined };
  }

  return { ...session, smsConsent: toConversationSmsConsent(live) };
}
