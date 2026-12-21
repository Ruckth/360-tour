import { ConvexError, v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { marketingMutation, requireMarketingPermission } from '../../auth/model';
import { isMarketingLocale } from '../../shared/marketingSlugs';
import { requireEditableDraft } from '../accessPolicy';
import { auditFields, destination, getOrThrow, recordChanges, slugCheck, validateLinkDestination } from '../catalogModel';
import { refuse } from '../../shared/refuse';

export const saveLink = marketingMutation({
  permission: 'draft',
	args: {
		linkId: v.optional(v.id('marketingLinks')),
		slug: v.string(),
		name: v.string(),
		campaignId: v.id('marketingCampaigns'),
		placement: v.optional(v.string()),
		destination,
		locale: v.optional(v.string()),
		couponId: v.optional(v.id('coupons')),
		affiliateId: v.optional(v.id('marketingAffiliates')),
		entry: v.union(v.literal('link'), v.literal('qr')),
		/** "Create & copy": save and publish in one step. Needs the publish right, like setLinkStatus. */
		publish: v.optional(v.boolean())
	},
	handler: async (ctx, args): Promise<Id<'marketingLinks'>> => {
		const admin = ctx.marketing;
		const { linkId, publish, ...fields } = args;
		const live = publish === true;
		if (live) await requireMarketingPermission(ctx, 'publish');
		if (fields.affiliateId) { await requireMarketingPermission(ctx, 'partners'); const affiliate = await ctx.db.get(fields.affiliateId); if (!affiliate || affiliate.status === 'archived') refuse('refused', 'Partner unavailable'); if (live && affiliate.status !== 'active') refuse('refused', 'Activate the partner first'); }
		const checked = await slugCheck(ctx, args.slug, linkId);
		if (!checked.ok) throw new ConvexError({ code: `slug_${checked.reason}`, message: `Slug ${checked.reason}. Choose a different short URL.` });
		await getOrThrow(ctx, 'marketingCampaigns', fields.campaignId);
		if (fields.couponId) await getOrThrow(ctx, 'coupons', fields.couponId);
		if (fields.locale !== undefined && !isMarketingLocale(fields.locale)) throw new ConvexError({ code: 'invalid_locale', message: 'Invalid locale. Choose a supported language.' });
		const existing = linkId ? await getOrThrow(ctx, 'marketingLinks', linkId) : null;
		requireEditableDraft(admin, existing);
		if (existing?.affiliateId && existing.slug.startsWith('r/')) refuse('refused', 'Edit canonical partner aliases from Partners');
		if (existing?.affiliateId && existing.affiliateId !== fields.affiliateId) await requireMarketingPermission(ctx, 'partners');
		// Canonical partner aliases go live from Partners, as in setLinkStatus.
		if (live && fields.affiliateId && checked.slug.startsWith('r/')) refuse('refused', 'Change canonical link status from Partners');
		if (live && existing && existing.status !== 'draft') throw new ConvexError({ code: 'invalid_transition', message: 'Only a draft can be published while saving. Use Resume for a paused link.' });
		await validateLinkDestination(ctx, fields.destination, existing?.status === 'active' || live);
		const values = { ...fields, placement: fields.placement, locale: fields.locale, couponId: fields.couponId, affiliateId: fields.affiliateId, slug: checked.slug, ...auditFields(admin) };
		const status = live ? { status: 'active' as const } : {};
		if (linkId && existing) {
			// Printed QR codes and shared posts point at the slug, so it is fixed once the link has been live.
			if (existing.status !== 'draft' && existing.slug !== checked.slug) throw new ConvexError({ code: 'slug_locked', message: 'Slug is locked after publishing. Create a new link to use a different slug.' });
			await recordChanges(ctx, 'marketingLink', linkId, admin.email, existing, { ...fields, slug: checked.slug, placement: fields.placement, locale: fields.locale, couponId: fields.couponId, ...status });
			await ctx.db.patch(linkId, { ...values, ...status });
			return linkId;
		}
		const id = await ctx.db.insert('marketingLinks', { ...values, createdAt: values.updatedAt, opens: 0, status: 'draft', ...status });
		// One history entry either way; a link created live records its status with it.
		await recordChanges(ctx, 'marketingLink', id, admin.email, null, { ...fields, slug: checked.slug, ...status });
		return id;
	}
});
