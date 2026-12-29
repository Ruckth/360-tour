import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

/** An order holds at most this many rows (convex/pos/private/orderModel.ts refuses more), so one bounded read gets them all. */
export const MAX_LINES = 100;

/** An order's rows, oldest first. */
export async function orderLines(ctx: QueryCtx | MutationCtx, orderId: Id<'orders'>) {
	return await ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).take(MAX_LINES);
}

/** An order's stay and appointment rows, without reading its other rows. */
export async function sourceRows(ctx: QueryCtx | MutationCtx, orderId: Id<'orders'>) {
	const [stays, appointments] = await Promise.all([
		ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', orderId).eq('kind', 'booking')).take(MAX_LINES),
		ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', orderId).eq('kind', 'appointment')).take(MAX_LINES)
	]);
	return [...stays, ...appointments].sort((a, b) => a._creationTime - b._creationTime);
}
