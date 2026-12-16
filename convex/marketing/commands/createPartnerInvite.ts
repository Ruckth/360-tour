import { v } from 'convex/values';
import { createPartnerInviteRecord, marketingMutation } from '../../auth/model';
import { appendRecordHistory } from '../../audit/model';
import { flags, readEnv } from '../../lib/env';
import { refuse } from '../../shared/refuse';

/** The site's address without a trailing slash, when it is a real one; else null (the admin adds its own origin). */
function siteOrigin() {
  const url = readEnv('SITE_URL')?.trim().replace(/\/+$/, '');
  return url && (/^https:\/\/[^\s/]+$/.test(url) || /^http:\/\/localhost(?::\d+)?$/.test(url)) ? url : null;
}

/**
 * A one-time join link for the partner's portal, valid 14 days. The token is in the
 * answer only (stored hashed); older open links stop working. Nothing is sent: the owner shares it.
 */
export const createPartnerInvite = marketingMutation({
  permission: 'partners',
  args: { affiliateId: v.id('marketingAffiliates') },
  returns: v.object({ url: v.string(), expiresAt: v.number() }),
  handler: async (ctx, { affiliateId }) => {
    if (!flags.partnerPortal()) refuse('refused', 'Partner sign-in is not switched on.');
    const partner = await ctx.db.get(affiliateId);
    if (!partner) refuse('not_found', 'Partner not found');
    if (partner.status === 'archived') refuse('refused', 'Archived partners cannot be invited');
    if (partner.portal === 'active') refuse('refused', 'This partner already signed in. Remove the sign-in before sending a new link.');
    const invite = await createPartnerInviteRecord(ctx, affiliateId, ctx.marketing.email);
    if (partner.portal !== 'invited') await ctx.db.patch(affiliateId, { portal: 'invited' });
    await appendRecordHistory(ctx, {
      entityType: 'marketingAffiliate', entityId: affiliateId, actor: ctx.marketing.email, kind: 'portal_invited',
      before: { portal: partner.portal ?? 'off' }, after: { portal: 'invited', expiresAt: invite.expiresAt },
    });
    return { url: `${siteOrigin() ?? ''}${invite.path}`, expiresAt: invite.expiresAt };
  },
});
