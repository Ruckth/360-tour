import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';

/** An order holds at most this many rows (convex/pos/private/orderModel.ts refuses more), so one bounded read gets them all. */
export const MAX_LINES = 100;

/** An order's rows, oldest first, each visit's add-ons right under it. */
export async function orderLines(ctx: QueryCtx | MutationCtx, orderId: Id<'orders'>) {
	return addOnsUnderVisits(await ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).take(MAX_LINES));
}

/** An add-on brought onto the bill later still stands under its massage. */
export function addOnsUnderVisits(lines: Doc<'orderLines'>[]) {
	if (!lines.some((line) => line.addOnAppointmentId)) return lines;
	const visits = new Set(lines.map((line) => line.appointmentId));
	const under = (line: Doc<'orderLines'>) => line.addOnAppointmentId && visits.has(line.addOnAppointmentId);
	return lines.filter((line) => !under(line)).flatMap((line) => line.appointmentId ? [line, ...lines.filter((row) => row.addOnAppointmentId === line.appointmentId)] : [line]);
}

/** An order's stay and appointment rows, without reading its other rows. */
export async function sourceRows(ctx: QueryCtx | MutationCtx, orderId: Id<'orders'>) {
	const [stays, appointments] = await Promise.all([
		ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', orderId).eq('kind', 'booking')).take(MAX_LINES),
		ctx.db.query('orderLines').withIndex('by_orderId_and_kind', (q) => q.eq('orderId', orderId).eq('kind', 'appointment')).take(MAX_LINES)
	]);
	return [...stays, ...appointments].sort((a, b) => a._creationTime - b._creationTime);
}

/** Deletes a row, and with a visit's row the rows of its add-ons: they are never on a bill without it. */
export async function deleteVisitRow(ctx: MutationCtx, line: Doc<'orderLines'>) {
	const addOns = line.appointmentId ? (await orderLines(ctx, line.orderId)).filter((row) => row.addOnAppointmentId === line.appointmentId) : [];
	for (const row of [line, ...addOns]) await ctx.db.delete(row._id);
	return addOns;
}
