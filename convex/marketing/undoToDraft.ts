import type { QueryCtx } from '../_generated/server';
import { recordAt } from '../audit/model';

/** How long the Undo after "Create & copy", "Create & start" or Start can still take a record back to draft. */
export const UNDO_TO_DRAFT_MS = 10 * 60_000;

/**
 * How a link or campaign last went live, when that is still its last recorded change and was made in
 * the last ten minutes: `created` (saved live in one step) or `started` (draft → active). Anything
 * recorded since (an edit, a pause) gives null, so Undo never reverses more than that one step.
 */
export async function justWentLive(
	ctx: QueryCtx,
	entityType: 'marketingLink' | 'marketingCampaign',
	record: { _id: string; status: string; updatedAt: number },
	now: number,
): Promise<'created' | 'started' | null> {
	if (record.status !== 'active' || now - record.updatedAt > UNDO_TO_DRAFT_MS) return null;
	const last = await recordAt(ctx, entityType, record._id, now);
	const before = last?.before as { status?: unknown } | undefined;
	const after = last?.after as { status?: unknown } | undefined;
	if (last?.kind === 'created' && after?.status === 'active') return 'created';
	if (last?.kind === 'status_changed' && before?.status === 'draft' && after?.status === 'active') return 'started';
	return null;
}
