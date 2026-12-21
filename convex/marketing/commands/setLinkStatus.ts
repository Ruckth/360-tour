import { ConvexError, v } from 'convex/values';
import { marketingMutation } from '../../auth/model';
import { auditFields, getOrThrow, publishStatus, recordChanges, validateLinkDestination } from '../catalogModel';
import { refuse } from '../../shared/refuse';
import { wentLive } from '../undoToDraft';

export const setLinkStatus = marketingMutation({
  permission: 'publish',
	args: {
		linkId: v.id('marketingLinks'),
		status: publishStatus,
		/** The status the caller saw. Undo passes it, so it never overrides a change made since (say, an archive). */
		expectedStatus: v.optional(publishStatus)
	},
	handler: async (ctx, args): Promise<null> => {
		const admin = ctx.marketing;
		const link = await getOrThrow(ctx, 'marketingLinks', args.linkId);
		if (args.expectedStatus !== undefined && link.status !== args.expectedStatus) {
			throw new ConvexError({ code: 'stale_link', message: 'This link changed. Review its latest status before trying again.' });
		}
		if (link.affiliateId) { const partner = await ctx.db.get(link.affiliateId); if (link.slug.startsWith('r/')) refuse('refused', 'Change canonical link status from Partners'); if (args.status === 'active' && partner?.status !== 'active') refuse('refused', 'Activate the partner first'); }
		if (args.status === 'draft' && link.status !== 'draft') {
			// The one way back: Undo straight after "Create & copy", before anyone opened the link.
			// A link published from its menu keeps its slug locked for good.
			const now = Date.now();
			const live = link.opens === 0 ? await wentLive(ctx, 'marketingLink', link, now) : null;
			if (live?.how !== 'created') throw new ConvexError({ code: 'invalid_transition', message: 'A link cannot return to draft. Pause or archive it to remove its offer.' });
			// The campaign "Create & copy" started in the same step (same entry time, same person) goes back too.
			const campaign = await ctx.db.get(link.campaignId);
			const started = campaign ? await wentLive(ctx, 'marketingCampaign', campaign, now) : null;
			if (campaign && started?.how === 'started' && started.recordedAt === live.recordedAt && started.actor === live.actor) {
				const audit = auditFields(admin);
				const updatedAt = Math.max(audit.updatedAt, campaign.updatedAt + 1);
				await recordChanges(ctx, 'marketingCampaign', campaign._id, admin.email, campaign, { status: 'draft' }, 'status_changed');
				await ctx.db.patch(campaign._id, { status: 'draft', ...audit, updatedAt });
			}
		}
		if (args.status === 'active') await validateLinkDestination(ctx, link.destination, true);
		await recordChanges(ctx, 'marketingLink', args.linkId, admin.email, link, { status: args.status }, 'status_changed');
		await ctx.db.patch(args.linkId, { status: args.status, ...auditFields(admin) });
		return null;
	}
});
