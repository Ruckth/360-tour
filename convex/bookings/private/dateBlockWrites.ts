import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { resortMidnight } from '../../shared/time';
import { releaseDateBlockRows, writeDateBlockRows } from './availabilityWrites';
import { dateBlockSnapshot } from './stays';

/** One host block with its night rows and history. The caller has checked the villa, dates and reason. `beside`: nights it takes though another site's calendar closes them too. */
export async function createDateBlock(
	ctx: MutationCtx,
	adminEmail: string,
	{ propertyId, start, end, reason }: { propertyId: Id<'properties'>; start: string; end: string; reason: string },
	beside?: ReadonlySet<string>
): Promise<Id<'dateBlocks'>> {
	const blockId = await ctx.db.insert('dateBlocks', { propertyId, start, end, reason, createdAt: Date.now() });
	await writeDateBlockRows(ctx, (await ctx.db.get(blockId))!, beside);
	await appendRecordHistory(ctx, { entityType: 'dateBlock', entityId: blockId, actor: adminEmail, kind: 'created', effectiveAt: resortMidnight(start), after: { propertyId, start, end, reason } });
	return blockId;
}

/** Removes a block and frees its nights, keeping history. */
export async function deleteDateBlock(ctx: MutationCtx, adminEmail: string, block: Doc<'dateBlocks'>): Promise<void> {
	await releaseDateBlockRows(ctx, block._id);
	await ctx.db.delete(block._id);
	await appendRecordHistory(ctx, { entityType: 'dateBlock', entityId: block._id, actor: adminEmail, kind: 'removed', effectiveAt: resortMidnight(block.start), before: dateBlockSnapshot(block) });
}
