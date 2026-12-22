import type { QueryCtx } from '../_generated/server';
import { recordAt } from '../audit/model';

/** How long the Undo after "Create & copy", "Create & start" or Start can still take a record back to draft. */
export const UNDO_TO_DRAFT_MS = 10 * 60_000;

/** The step that made a record live, still its last change: when, and by whom. */
export type WentLive = { how: 'created' | 'started'; recordedAt: number; actor: string };

/**
 * How a link or campaign went live, while that is still its last change and was recorded in the last
 * ten minutes: `created` (saved live in one step) or `started` (draft → active). Anything since gives
 * null, so Undo never reverses more than that one step: a recorded change (an edit, a pause) or any
 * write that moved `updatedAt` without one. The window counts from the history entry, never from
 * `updatedAt`, so no later write can reopen it. A campaign's `updatedAt` may sit 1 ms past its entry
 * (it is `max(now, previous + 1)`).
 */
export async function wentLive(
	ctx: Pick<QueryCtx, 'db'>,
	entityType: 'marketingLink' | 'marketingCampaign',
	record: { _id: string; status: string; updatedAt: number },
	now: number,
): Promise<WentLive | null> {
	if (record.status !== 'active') return null;
	const last = await recordAt(ctx, entityType, record._id, now);
	if (!last || now - last.recordedAt > UNDO_TO_DRAFT_MS || record.updatedAt - last.recordedAt > 1) return null;
	const before = last.before as { status?: unknown } | undefined;
	const after = last.after as { status?: unknown } | undefined;
	const at = { recordedAt: last.recordedAt, actor: last.actor };
	if (last.kind === 'created' && after?.status === 'active') return { how: 'created', ...at };
	if (last.kind === 'status_changed' && before?.status === 'draft' && after?.status === 'active') return { how: 'started', ...at };
	return null;
}

/** `wentLive`, as just how it went live. */
export async function justWentLive(
	ctx: Pick<QueryCtx, 'db'>,
	entityType: 'marketingLink' | 'marketingCampaign',
	record: { _id: string; status: string; updatedAt: number },
	now: number,
): Promise<'created' | 'started' | null> {
	return (await wentLive(ctx, entityType, record, now))?.how ?? null;
}
