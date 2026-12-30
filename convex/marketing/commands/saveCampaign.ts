import { ConvexError, v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import { marketingMutation, requireMarketingPermission } from '../../auth/model';
import { requireEditableDraft } from '../accessPolicy';
import { auditFields, getOrThrow, recordChanges, validateRange } from '../catalogModel';
import { refuse, refuseOlderSave } from '../../shared/refuse';

// ---------- Admin mutations ----------

export const saveCampaign = marketingMutation({
  permission: 'draft',
	args: {
		campaignId: v.optional(v.id('marketingCampaigns')),
		name: v.string(),
		source: v.string(),
		medium: v.string(),
		startsOn: v.optional(v.string()),
		endsOn: v.optional(v.string()),
		budget: v.optional(v.number()),
		notes: v.optional(v.string()),
		/** "Create & start": a new campaign starts active. Needs the same right as Start (setCampaignStatus). */
		start: v.optional(v.boolean()),
		/** The `updatedAt` the form was opened with; a save over a newer one is refused. */
		expectedUpdatedAt: v.optional(v.number())
	},
	handler: async (ctx, args): Promise<Id<'marketingCampaigns'>> => {
		const admin = ctx.marketing;
		const { campaignId, start, expectedUpdatedAt, ...fields } = args;
		if (start) {
			await requireMarketingPermission(ctx, 'publish');
			if (campaignId) throw new ConvexError({ code: 'invalid_transition', message: 'Start a saved campaign from its status actions.' });
		}
		if (admin.role === 'marketer' && fields.budget !== undefined) refuse('refused', 'Marketers cannot set budgets');
		if (!fields.name.trim() || !fields.source.trim() || !fields.medium.trim()) throw new ConvexError({ code: 'missing_campaign_fields', message: 'Name, source and medium are required. Fill in all three fields.' });
		validateRange(fields.startsOn, fields.endsOn);
		if (fields.budget !== undefined && (!Number.isSafeInteger(fields.budget) || fields.budget < 0)) throw new ConvexError({ code: 'invalid_budget', message: 'Invalid budget. Enter a finite, non-negative amount.' });
		const audit = auditFields(admin);
		if (campaignId) {
			const existing = await getOrThrow(ctx, 'marketingCampaigns', campaignId);
			requireEditableDraft(admin, existing);
			if (admin.role === 'marketer') fields.budget = existing.budget;
			const changed = await recordChanges(ctx, 'marketingCampaign', campaignId, admin.email, existing, { ...fields, startsOn: fields.startsOn, endsOn: fields.endsOn, budget: fields.budget, notes: fields.notes });
			// A Save that changes nothing writes nothing: the version stays, and Undo's window can't move.
			if (!changed) return campaignId;
			// After the comparison, so a lost answer sent again finds nothing to change. A refusal takes the history entry back with it.
			refuseOlderSave(existing.updatedAt, expectedUpdatedAt);
			const updatedAt = Math.max(audit.updatedAt, existing.updatedAt + 1);
			await ctx.db.patch(campaignId, { ...fields, startsOn: fields.startsOn, endsOn: fields.endsOn, budget: fields.budget, notes: fields.notes, ...audit, updatedAt });
			return campaignId;
		}
		const status = start ? 'active' as const : 'draft' as const;
		const id = await ctx.db.insert('marketingCampaigns', { ...fields, ...audit, createdAt: audit.updatedAt, status });
		// One history entry either way; a campaign created live records its status with it.
		await recordChanges(ctx, 'marketingCampaign', id, admin.email, null, start ? { ...fields, status } : fields);
		return id;
	}
});
