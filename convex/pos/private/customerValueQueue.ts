import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { isVip, mergeTiers } from '../../shared/customerValue';

/**
 * Queueing customer value recomputes (customerValue.ts computes them). Kept apart from the
 * computation, which reads services' finance helpers, so every hook can import this without a cycle.
 */

/** Stay payment rows read to find a receipt's stays (one more than orderNetPaid reads). */
const STAY_ROWS = 21;

type Row = Doc<'customerMetrics'>;

export function valueRow(ctx: QueryCtx, customerId: Id<'customers'>) {
	return ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
}

/** A row for a customer nothing has been computed for yet (`computedAt` 0), queued for its first recompute. */
function placeholder(customerId: Id<'customers'>, customer: Doc<'customers'> | null): Omit<Row, '_id' | '_creationTime'> {
	return {
		customerId, active: Boolean(customer && !customer.archivedAt && !customer.mergedInto), stale: true, computedAt: 0,
		spend: 0, basis: 0, partial: false, otherCurrency: false, tier: 'none', vip: false, stays: 0, autoStays: 0, visitDays: 0,
		checkedIn: false, serviceRevenue: 0, coveredRevenue: 0, serviceCost: 0,
	};
}

/**
 * Queues these customers' rows for a recompute: marks them stale (adding a row if there is none)
 * and schedules one recompute each. A row already stale has one queued, so nothing is added; the
 * queued recompute runs after this transaction and reads its writes. `schedule: false` leaves the
 * rows to the refresh chain (the operator job).
 */
export async function markCustomerValueStale(ctx: MutationCtx, ids: readonly (Id<'customers'> | null | undefined)[], schedule = true) {
	for (const customerId of new Set(ids.filter((id): id is Id<'customers'> => Boolean(id)))) {
		const row = await valueRow(ctx, customerId);
		if (row?.stale) continue;
		if (row) await ctx.db.patch(row._id, { stale: true });
		else await ctx.db.insert('customerMetrics', placeholder(customerId, await ctx.db.get(customerId)));
		if (schedule) await ctx.scheduler.runAfter(0, internal.pos.customerValue.refreshOne, { customerId });
	}
}

/**
 * Queues everyone a receipt's money can be credited to: its payer, and the guests of the stays it
 * paid (found through its stay payment rows, not the order header, which can be unset).
 */
export async function markOrderValueStale(ctx: MutationCtx, order: Doc<'orders'> | null) {
	if (!order) return;
	const rows = await ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(STAY_ROWS);
	await markReceiptValueStale(ctx, order.customerId, [...rows.map(row => row.bookingId), ...(order.bookingId ? [order.bookingId] : [])]);
}

/** Queues a receipt's payer and the guests of the stays it pays, when the caller already knows them (settle: the cart's stay lines). */
export async function markReceiptValueStale(ctx: MutationCtx, payerId: Id<'customers'> | undefined, bookingIds: readonly Id<'bookings'>[]) {
	const bookings = await Promise.all([...new Set(bookingIds)].map(id => ctx.db.get(id)));
	await markCustomerValueStale(ctx, [payerId, ...bookings.map(booking => booking?.customerId)]);
}

/** Deletes a merged customer's row, carrying its earned tier to the kept customer and queueing that row. */
export async function removeValueRow(ctx: MutationCtx, row: Row, keptId: Id<'customers'> | undefined) {
	await ctx.db.delete(row._id);
	if (!keptId) return;
	await markCustomerValueStale(ctx, [keptId]);
	const kept = (await valueRow(ctx, keptId))!;
	const best = mergeTiers({ tier: kept.tier, tierAt: kept.tierAt, tierBefore: kept.tierBefore }, { tier: row.tier, tierAt: row.tierAt, tierBefore: row.tierBefore });
	await ctx.db.patch(kept._id, { tier: best.tier, tierAt: best.tierAt, tierBefore: best.tierBefore, vip: isVip(best.tier) });
}

/** At merge start: the merged customer's row goes (its tier passes to the kept customer, which is queued). */
export async function mergeCustomerValue(ctx: MutationCtx, sourceId: Id<'customers'>, destinationId: Id<'customers'>) {
	const row = await valueRow(ctx, sourceId);
	if (row) await removeValueRow(ctx, row, destinationId);
	else await markCustomerValueStale(ctx, [destinationId]);
}

/** Each customer's earned tier (shown to everyone with Customers access; no money, no VIP flag). */
export async function customerTiers(ctx: QueryCtx, ids: readonly Id<'customers'>[]) {
	const unique = [...new Set(ids)];
	const rows = await Promise.all(unique.map(id => valueRow(ctx, id)));
	return new Map(unique.map((id, i) => [id, rows[i]?.tier ?? 'none']));
}
