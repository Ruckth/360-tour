import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { validateSpend, type SpendDraft } from '../shared/marketingReport';
import type { RecordOrigin } from '../shared/staffTasks';
import type { MarketingActor } from './accessPolicy';

/*
 * The spend writes behind report.ts saveSpend and deleteSpend (the spend dialog), for a caller that holds the spend
 * right: the endpoints, or an Ask AI card through marketing/model. `origin` marks history written for an Ask AI card.
 */

const snapshot = (row: Pick<Doc<'marketingSpend'>, 'amount' | 'from' | 'to' | 'note'>, campaign: Doc<'marketingCampaigns'> | null) => ({ campaign: campaign?.name ?? 'Removed campaign', amount: row.amount, from: row.from, to: row.to, note: row.note ?? null });

export async function saveSpendEntry(ctx: MutationCtx, admin: Pick<MarketingActor, 'email'>, args: SpendDraft & { id?: Id<'marketingSpend'> }, origin?: RecordOrigin): Promise<Id<'marketingSpend'>> {
	const problem = validateSpend(args);
	if (problem) throw new ConvexError(problem);
	const campaign = await ctx.db.get(args.campaignId);
	if (!campaign) throw new ConvexError('Campaign not found.');
	const before = args.id ? await ctx.db.get(args.id) : null;
	if (args.id && (!before || before.deletedAt !== undefined)) throw new ConvexError('Spend entry not found.');
	// The history names the campaign, so moving an entry to another campaign leaves a trace.
	const campaignBefore = before && before.campaignId !== args.campaignId ? await ctx.db.get(before.campaignId) : campaign;
	const now = Date.now();
	const fields = { campaignId: args.campaignId, amount: args.amount, from: args.from, to: args.to, note: args.note?.trim() || undefined, updatedAt: now, updatedByEmail: admin.email };
	const id = args.id ?? await ctx.db.insert('marketingSpend', { ...fields, createdAt: now, createdByEmail: admin.email });
	if (args.id) await ctx.db.patch(id, fields);
	await appendRecordHistory(ctx, { entityType: 'marketingSpend', entityId: id, actor: admin.email, kind: before ? 'updated' : 'created', before: before ? snapshot(before, campaignBefore) : null, after: snapshot(fields, campaign), ...(origin ? { origin } : {}) });
	return id;
}

export async function deleteSpendEntry(ctx: MutationCtx, admin: Pick<MarketingActor, 'email'>, id: Id<'marketingSpend'>, origin?: RecordOrigin): Promise<null> {
	const row = await ctx.db.get(id);
	if (!row) throw new ConvexError('Spend entry not found.');
	if (row.deletedAt !== undefined) return null;
	await ctx.db.patch(row._id, { deletedAt: Date.now(), deletedByEmail: admin.email, updatedAt: Date.now(), updatedByEmail: admin.email });
	await appendRecordHistory(ctx, { entityType: 'marketingSpend', entityId: row._id, actor: admin.email, kind: 'deleted', before: snapshot(row, await ctx.db.get(row.campaignId)), after: null, ...(origin ? { origin } : {}) });
	return null;
}
