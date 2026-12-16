import { v } from 'convex/values';
import { marketingMutation, revokePartnerInviteRecords } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { refuse } from '../../shared/refuse';

/** The partner's open join links stop working. A partner who never signed in goes back to Not invited. */
export const revokePartnerInvite = marketingMutation({
  permission: 'partners',
  args: { affiliateId: v.id('marketingAffiliates') },
  returns: v.null(),
  handler: async (ctx, { affiliateId }) => {
    const partner = await ctx.db.get(affiliateId);
    if (!partner) refuse('not_found', 'Partner not found');
    const revoked = await revokePartnerInviteRecords(ctx, affiliateId);
    if (partner.portal === 'invited') await ctx.db.patch(affiliateId, { portal: 'off' });
    if (revoked || partner.portal === 'invited')
      await appendRecordHistory(ctx, {
        entityType: 'marketingAffiliate', entityId: affiliateId, actor: ctx.marketing.email, kind: 'portal_invite_revoked',
        before: { portal: partner.portal ?? 'off' }, after: { portal: partner.portal === 'invited' ? 'off' : partner.portal ?? 'off', revoked },
      });
    return null;
  },
});
