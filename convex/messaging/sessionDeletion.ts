import type { MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';

const DELETE_BATCH_SIZE = 200;

/** Deletes up to one batch of a session's child rows. Returns true once nothing is left. */
export async function deleteSessionChildrenBatch(ctx: MutationCtx, sessionId: Id<'conversations'>) {
	let budget = DELETE_BATCH_SIZE;
	const unknowns = await ctx.db.query('chatUnknownQuestions')
		.withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId)).take(budget);
	for (const row of unknowns) {
		await ctx.db.patch(row._id, { sessionId: undefined, userId: undefined, updatedAt: Date.now() });
	}
	budget -= unknowns.length;
	if (budget <= 0) return false;
	// Keep the webhook receipt for deduplication when the provider retries a deleted conversation.
	const receipts = await ctx.db.query('staffChannelInbound')
		.withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).take(budget);
	for (const row of receipts) {
		await ctx.db.patch(row._id, { sessionId: undefined, messageId: undefined, updatedAt: Date.now() });
	}
	budget -= receipts.length;
	if (budget <= 0) return false;
	const batches = [
		(limit: number) =>
			ctx.db.query('staffChannelRefs').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db.query('messages').withIndex('by_session', (q) => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db.query('providerMessages').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db.query('adminReplyAttempts').withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db.query('chatPresence').withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db.query('chatBrowserHandoffs').withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId)).take(limit),
		(limit: number) =>
			ctx.db
				.query('chatStaticSuggestionInteractions')
				.withIndex('by_session', (q) => q.eq('sessionId', sessionId))
				.take(limit)
	];

	for (const takeBatch of batches) {
		const rows = await takeBatch(budget);
		for (const row of rows) await ctx.db.delete(row._id);
		budget -= rows.length;
		if (budget <= 0) return false;
	}
	return true;
}
