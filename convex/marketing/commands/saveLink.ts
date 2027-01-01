import { ConvexError, v, type ObjectType } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import { marketingMutation, type MutationCtx } from '../../auth/model';
import { isMarketingLocale } from '../../shared/marketingSlugs';
import type { RecordOrigin } from '../../shared/staffTasks';
import { requireActorPermission, requireEditableDraft, type MarketingActor } from '../accessPolicy';
import { auditFields, destination, getOrThrow, recordChanges, slugCheck, validateLinkDestination } from '../catalogModel';
import { refuse, refuseOlderSave } from '../../shared/refuse';

const saveLinkArgs = {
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
	publish: v.optional(v.boolean()),
	/**
	 * With `publish`: also start the link's campaign while it is still a draft (one made in the same
	 * form), in the same step. Undo of the link (setLinkStatus → draft) puts both back.
	 */
	startCampaign: v.optional(v.boolean()),
	/** The `updatedAt` the form was opened with; a save over a newer one is refused. */
	expectedUpdatedAt: v.optional(v.number())
};
export type SaveLinkArgs = ObjectType<typeof saveLinkArgs>;

/**
 * The write behind saveLink, for a caller that holds the draft right (the endpoint, or an Ask AI card through
 * marketing/model). Publishing and partners need their own rights, checked on `admin` here. `origin` marks history
 * written for an Ask AI card.
 */
export async function saveLinkFor(ctx: MutationCtx, admin: MarketingActor, args: SaveLinkArgs, origin?: RecordOrigin): Promise<Id<'marketingLinks'>> {
	const { linkId, publish, startCampaign, expectedUpdatedAt, ...fields } = args;
	const live = publish === true;
	if (live) requireActorPermission(admin, 'publish');
	if (fields.affiliateId) { requireActorPermission(admin, 'partners'); const affiliate = await ctx.db.get(fields.affiliateId); if (!affiliate || affiliate.status === 'archived') refuse('refused', 'Partner unavailable'); if (live && affiliate.status !== 'active') refuse('refused', 'Activate the partner first'); }
	const checked = await slugCheck(ctx, args.slug, linkId);
	if (!checked.ok) throw new ConvexError({ code: `slug_${checked.reason}`, message: `Slug ${checked.reason}. Choose a different short URL.` });
	const campaign = await getOrThrow(ctx, 'marketingCampaigns', fields.campaignId);
	if (fields.couponId) await getOrThrow(ctx, 'coupons', fields.couponId);
	if (fields.locale !== undefined && !isMarketingLocale(fields.locale)) throw new ConvexError({ code: 'invalid_locale', message: 'Invalid locale. Choose a supported language.' });
	const existing = linkId ? await getOrThrow(ctx, 'marketingLinks', linkId) : null;
	requireEditableDraft(admin, existing);
	if (existing?.affiliateId && existing.slug.startsWith('r/')) refuse('refused', 'Edit canonical partner aliases from Partners');
	if (existing?.affiliateId && existing.affiliateId !== fields.affiliateId) requireActorPermission(admin, 'partners');
	// Canonical partner aliases go live from Partners, as in setLinkStatus.
	if (live && fields.affiliateId && checked.slug.startsWith('r/')) refuse('refused', 'Change canonical link status from Partners');
	if (live && existing && existing.status !== 'draft') throw new ConvexError({ code: 'invalid_transition', message: 'Only a draft can be published while saving. Use Resume for a paused link.' });
	await validateLinkDestination(ctx, fields.destination, existing?.status === 'active' || live);
	const values = { ...fields, placement: fields.placement, locale: fields.locale, couponId: fields.couponId, affiliateId: fields.affiliateId, slug: checked.slug, ...auditFields(admin) };
	const status = live ? { status: 'active' as const } : {};
	if (linkId && existing) {
		// Printed QR codes and shared posts point at the slug, so it is fixed once the link has been live.
		if (existing.status !== 'draft' && existing.slug !== checked.slug) throw new ConvexError({ code: 'slug_locked', message: 'Slug is locked after publishing. Create a new link to use a different slug.' });
		const changed = await recordChanges(ctx, 'marketingLink', linkId, admin.email, existing, { ...fields, slug: checked.slug, placement: fields.placement, locale: fields.locale, couponId: fields.couponId, ...status }, undefined, origin);
		// A Save that changes nothing writes nothing: no new version, and no way to move Undo's window.
		if (changed) {
			// After the comparison, so a lost answer sent again finds nothing to change. A refusal takes the history entry back with it.
			refuseOlderSave(existing.updatedAt, expectedUpdatedAt);
			await ctx.db.patch(linkId, { ...values, ...status });
		}
		if (live && startCampaign) await startDraftCampaign(ctx, admin.email, campaign, origin);
		return linkId;
	}
	const id = await ctx.db.insert('marketingLinks', { ...values, createdAt: values.updatedAt, opens: 0, status: 'draft', ...status });
	// One history entry either way; a link created live records its status with it.
	await recordChanges(ctx, 'marketingLink', id, admin.email, null, { ...fields, slug: checked.slug, ...status }, undefined, origin);
	if (live && startCampaign) await startDraftCampaign(ctx, admin.email, campaign, origin);
	return id;
}

export const saveLink = marketingMutation({
  permission: 'draft',
	args: saveLinkArgs,
	handler: async (ctx, args): Promise<Id<'marketingLinks'>> => await saveLinkFor(ctx, ctx.marketing, args)
});

/**
 * Starts a draft campaign as Start would (draft → active, one history entry), in the link's step: its
 * entry shares the link's timestamp, which is how Undo of the link knows to put it back. Any other
 * status is left alone.
 */
async function startDraftCampaign(ctx: MutationCtx, actor: string, campaign: Doc<'marketingCampaigns'>, origin?: RecordOrigin) {
	if (campaign.status !== 'draft') return;
	const audit = auditFields({ email: actor });
	const updatedAt = Math.max(audit.updatedAt, campaign.updatedAt + 1);
	await recordChanges(ctx, 'marketingCampaign', campaign._id, actor, campaign, { status: 'active' }, 'status_changed', origin);
	await ctx.db.patch(campaign._id, { status: 'active', ...audit, updatedAt });
}
