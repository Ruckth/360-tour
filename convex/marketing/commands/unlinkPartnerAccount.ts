import { v } from 'convex/values';
import { marketingMutation, revokePartnerInviteRecords, unlinkPartnerAccountRecords } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { refuse } from '../../shared/refuse';

/**
 * Remove sign-in. The partner's sign-in is unbound at once (the portal refuses it from
 * the next call) and any open join link stops working. Payout details and referral history stay.
 */
export const unlinkPartnerAccount = marketingMutation({
  permission: 'partners',
  args: { affiliateId: v.id('marketingAffiliates'), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { affiliateId, reason }) => {
    const why = reason.trim();
    if (!why || why.length > 500) refuse('refused', 'Enter a reason of 1–500 characters.');
    const partner = await ctx.db.get(affiliateId);
    if (!partner) refuse('not_found', 'Partner not found');
    const removed = await unlinkPartnerAccountRecords(ctx, affiliateId);
    await revokePartnerInviteRecords(ctx, affiliateId);
    if (!removed.length && partner.portal !== 'active') refuse('refused', 'This partner has no sign-in to remove.');
    await ctx.db.patch(affiliateId, { portal: 'off' });
    for (const account of removed)
      await appendRecordHistory(ctx, {
        entityType: 'partnerAccount', entityId: account.accountId, actor: ctx.marketing.email, kind: 'unlinked', reason: why,
        before: { affiliateId, linkedVia: account.linkedVia, linkedAt: account.linkedAt },
      });
    await appendRecordHistory(ctx, {
      entityType: 'marketingAffiliate', entityId: affiliateId, actor: ctx.marketing.email, kind: 'portal_sign_in_removed', reason: why,
      before: { portal: partner.portal ?? 'off' }, after: { portal: 'off' },
    });
    return null;
  },
});
