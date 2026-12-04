import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

/**
 * Queueing guest points re-checks (loyaltyModel reconciles them). Kept apart from the ledger, which
 * reads commerce settings, so the customer change hooks can import this without a cycle.
 */

export async function readProgram(ctx: QueryCtx) {
	return ctx.db.query('loyaltyProgram').withIndex('by_key', q => q.eq('key', 'default')).unique();
}

/**
 * Queues a re-check of everything these customers hold points from or own, whatever its age. Called
 * only for archive, restore and completed merges. Changes to an individual event use its source key.
 */
export async function scheduleCustomerPoints(ctx: MutationCtx, ids: readonly (Id<'customers'> | null | undefined)[]) {
	const program = await readProgram(ctx);
	if (!program) return;
	for (const customerId of new Set(ids.filter((id): id is Id<'customers'> => Boolean(id)))) {
		await ctx.scheduler.runAfter(0, internal.pos.loyalty.reconcileCustomer, { customerId, phase: 'holdings', cursor: null });
	}
}

/** Queues only the stay or service affected by this transaction. */
export async function schedulePointsSource(ctx: MutationCtx, sourceKey: string) {
	if (!await readProgram(ctx)) return;
	await ctx.scheduler.runAfter(0, internal.pos.loyalty.reconcileChangedSource, { sourceKey });
}
