import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { orderLines } from './orderLines';

/**
 * Queueing To chase recomputes (customerChase.ts computes them), as 3a queues value rows: a change
 * marks the customer's row stale (adding one if there is none) and schedules one recompute. Kept apart
 * from the computation, which reads Checkout's pricing, so every hook can import this without a cycle.
 */

/** How long after a change its recompute runs; changes to the same customer in the meantime share it. */
export const CHASE_RECOMPUTE_DELAY_MS = 5_000;
/**
 * The refresh chain claims a stale row only once it has been stale this long, so a recompute a hook
 * just scheduled runs on its own instead of twice (or racing the chain's claim).
 */
export const CHASE_CLAIM_AFTER_MS = 10_000;

export function chaseRow(ctx: QueryCtx, customerId: Id<'customers'>) {
	return ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
}

/** A row for a customer nothing has been worked out for yet (`computedAt` 0), queued for its first recompute. */
export function chasePlaceholder(customerId: Id<'customers'>, customer: Doc<'customers'> | null, staleAt = 0): Omit<Doc<'customerChase'>, '_id' | '_creationTime'> {
	return { customerId, active: Boolean(customer && !customer.archivedAt && !customer.mergedInto), stale: true, staleAt, computedAt: 0, partial: false, balance: 0, bills: 0, expiring: 0, followUps: 0 };
}

/**
 * Queues these customers' To chase rows: marks them stale (adding a row if there is none) and
 * schedules one recompute each, 5 s later; a row already stale has one queued. Merged customers have no row.
 * `schedule: false` leaves the rows to the refresh chain (the operator job).
 */
export async function markChaseStale(ctx: MutationCtx, ids: readonly (Id<'customers'> | null | undefined)[], schedule = true) {
	// A scheduled recompute is left to run for 10 s before the chain may claim the row; an unscheduled mark is the chain's at once.
	const staleAt = schedule ? Date.now() : 0;
	for (const customerId of new Set(ids.filter((id): id is Id<'customers'> => Boolean(id)))) {
		const row = await chaseRow(ctx, customerId);
		if (row?.stale) continue;
		if (row) await ctx.db.patch(row._id, { stale: true, staleAt });
		else {
			const customer = await ctx.db.get(customerId);
			if (!customer || customer.mergedInto) continue;
			await ctx.db.insert('customerChase', chasePlaceholder(customerId, customer, staleAt));
		}
		// Delayed, so a burst of edits on one customer (a bill being built, a merge) is one recompute: the row
		// stays stale until it runs, so the marks in between skip scheduling.
		if (schedule) await ctx.scheduler.runAfter(CHASE_RECOMPUTE_DELAY_MS, internal.pos.customerFollowUps.refreshChaseOne, { customerId });
	}
}

/** An open bill changed (rows, payer, payment or its status, approval): its payer's balance may have. Takes the order the caller already read. */
export async function markOrderChaseStale(ctx: MutationCtx, order: Pick<Doc<'orders'>, 'customerId'> | null) {
	if (order?.customerId) await markChaseStale(ctx, [order.customerId]);
}

/**
 * The bill's rows, its payer or whether it is open change: besides the payer, everyone whose stay or visit is on it.
 * What a friend's bill takes over isn't theirs to pay; once it goes, it is again. Call it while the rows are still there.
 */
export async function markBillChaseStale(ctx: MutationCtx, order: Pick<Doc<'orders'>, '_id' | 'customerId'>) {
	const guests = await Promise.all((await orderLines(ctx, order._id)).map(line => line.bookingId || line.appointmentId ? sourceGuest(ctx, line) : undefined));
	await markChaseStale(ctx, [order.customerId, ...guests]);
}

/** Whose a row's stay or visit is. */
export async function sourceGuest(ctx: QueryCtx, { bookingId, appointmentId }: Pick<Doc<'orderLines'>, 'bookingId' | 'appointmentId'>) {
	if (bookingId) return (await ctx.db.get(bookingId))?.customerId;
	const visit = appointmentId && await ctx.db.get(appointmentId);
	return visit ? visit.attendeeId ?? visit.reportCustomerId : undefined;
}
