import { ConvexError, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { formatReceiptNumber, orderTitle } from '../../shared/orderMath';
import type { billPlaceValidator } from '../../shared/orderRow';

import { PRIMARY_BRANCH, readBranchByKey } from '../../branches/model';
import { activeSourceLink, sourceLineLinks } from './lineLinks';
import { orderLines } from './orderLines';
import { paymentLocked } from './orderPaymentClaim';

/**
 * How orders relate to bookings and appointments (the "sources" they charge).
 *
 * - An order may be linked to one stay (`orders.bookingId`) or one standalone appointment
 *   (`orders.appointmentId`): opening that booking at checkout reuses its open order.
 * - Each charged stay or appointment is also a line with its own `bookingId`/`appointmentId`,
 *   so an order can carry a stay plus its appointments and extras. A source is charged on at
 *   most one open order at a time.
 * - Paid and void orders are history and never change. A paid service or room row can still be
 *   applied to its appointment or stay later through a orderLineLinks row (convex/pos/private/lineLinks.ts).
 */

type ReadCtx = QueryCtx | MutationCtx;

export type OrderSource = { bookingId: Id<'bookings'> } | { appointmentId: Id<'appointments'> };

export function orderState(order: Pick<Doc<'orders'>, 'status'>): 'unpaid' | 'paid' | 'void' | 'discarded' {
	return isOpenOrder(order) ? 'unpaid' : order.status === 'paid' ? 'paid' : order.status === 'discarded' ? 'discarded' : 'void';
}

const SOURCE_SCAN = 20;

/** Running numbers in orderCounters: "order" and "receipt". */
export const ORDER_COUNTER = 'order';

export const RECEIPT_COUNTER = 'receipt';

/** Next number for the key, written in the caller's transaction so two orders can't share one. */
export async function nextCounter(ctx: MutationCtx, key: string) {
	const row = await ctx.db.query('orderCounters').withIndex('by_key', (q) => q.eq('key', key)).unique();
	const value = (row?.value ?? 0) + 1;
	if (row) await ctx.db.patch(row._id, { value });
	else await ctx.db.insert('orderCounters', { key, value });
	return value;
}

function sourceLines(ctx: ReadCtx, source: OrderSource) {
	return 'bookingId' in source
		? ctx.db.query('orderLines').withIndex('by_bookingId', (q) => q.eq('bookingId', source.bookingId)).order('desc')
		: ctx.db.query('orderLines').withIndex('by_appointmentId', (q) => q.eq('appointmentId', source.appointmentId)).order('desc');
}

function linkedWithStatus(ctx: ReadCtx, source: OrderSource, status: Doc<'orders'>['status']) {
	return 'bookingId' in source
		? ctx.db.query('orders').withIndex('by_bookingId_and_status', (q) => q.eq('bookingId', source.bookingId).eq('status', status)).order('desc')
		: ctx.db.query('orders').withIndex('by_appointmentId_and_status', (q) => q.eq('appointmentId', source.appointmentId).eq('status', status)).order('desc');
}

/** A source charged on more rows than this (paid history included) is refused rather than half-checked. */
const MAX_SOURCE_LINES = 500;

/**
 * The stock branch of the paid order charging an appointment: an active line link first, then charging
 * lines newest first. Else the primary branch. A placeholder, draft, void or undone link never selects one.
 */
export async function appointmentStockBranch(ctx: ReadCtx, appointmentId: Id<'appointments'>) {
	const source = { appointmentId };
	const link = await activeSourceLink(ctx, source);
	const orderIds = new Set(link ? [link.orderId] : []);
	for (const line of await sourceLines(ctx, source).take(MAX_SOURCE_LINES)) orderIds.add(line.orderId);
	for (const orderId of orderIds) {
		const order = await ctx.db.get(orderId);
		if (order?.status === 'paid' && order.stockBranchId) return order.stockBranchId;
	}
	return (await readBranchByKey(ctx, PRIMARY_BRANCH.key))?._id;
}

export async function openOrderCharging(ctx: ReadCtx, source: OrderSource, exceptOrderId?: Id<'orders'>) {
	return (await openLineCharging(ctx, source, exceptOrderId))?.order ?? null;
}

/** The open order charging this source, with the row it is charged on. */
export async function openLineCharging(ctx: ReadCtx, source: OrderSource, exceptOrderId?: Id<'orders'>) {
	const seen = new Set<Id<'orders'>>();
	let count = 0;
	for await (const line of sourceLines(ctx, source)) {
		if (++count > MAX_SOURCE_LINES) throw new ConvexError('This booking has too much order history to check. Contact support.');
		if (line.orderId === exceptOrderId || seen.has(line.orderId)) continue;
		seen.add(line.orderId);
		const order = await ctx.db.get(line.orderId);
		if (order && isOpenOrder(order)) return { order, line };
	}
	return null;
}

/** The rows a bill has for this visit's add-ons; only a visit with add-ons is looked up. */
export async function addOnRows(ctx: ReadCtx, orderId: Id<'orders'>, visit: Pick<Doc<'appointments'>, '_id' | 'addOns'>) {
	if (!visit.addOns?.length) return [];
	const rows = await ctx.db.query('orderLines').withIndex('by_addOnAppointmentId', (q) => q.eq('addOnAppointmentId', visit._id)).order('desc').take(MAX_SOURCE_LINES);
	return rows.filter((row) => row.orderId === orderId);
}

/** The open order charging this visit, with its row and those of its add-ons. */
export async function openVisitCharging(ctx: ReadCtx, visit: Doc<'appointments'>) {
	const open = await openLineCharging(ctx, { appointmentId: visit._id });
	return open && { ...open, addOns: await addOnRows(ctx, open.order._id, visit) };
}

/**
 * Takes a stay or visit that will not happen off the unpaid bill it is on, in the same transaction. A bill somebody is
 * paying keeps its rows; the till then asks for the row to be removed before it takes money (sourceIssue).
 * A nested mutation, because rebuilding a bill reads stays and visits, which call this.
 */
export async function dropSourceRow(ctx: MutationCtx, source: OrderSource, actor: string, why: string): Promise<void> {
	const open = await openLineCharging(ctx, source);
	if (open && !paymentLocked(open.order)) await ctx.runMutation(internal.pos.sourceRows.drop, { lineId: open.line._id, actor, why });
}

export type BillPlace = Infer<typeof billPlaceValidator>;

/**
 * Where these visits stand on unpaid bills, read before they are cancelled together, so that Undo can put them back
 * (`putBackOnBill`). A bill somebody is paying keeps its rows (`dropSourceRow`): nothing to put back.
 */
export async function billPlaces(ctx: ReadCtx, visits: readonly Id<'appointments'>[]): Promise<Map<Id<'appointments'>, BillPlace>> {
	const places = new Map<Id<'appointments'>, BillPlace>(), ours = new Set<string | undefined>(visits);
	for (const visit of visits) {
		const open = await openLineCharging(ctx, { appointmentId: visit });
		if (!open || paymentLocked(open.order)) continue;
		const rows = (await orderLines(ctx, open.order._id)).map((row) => ({ ...row, of: row.appointmentId ?? row.addOnAppointmentId }));
		places.set(visit, {
			orderId: open.order._id, customerId: open.order.customerId, alone: rows.every((row) => ours.has(row.of)),
			rows: rows.filter((row) => row.of === visit).map(({ addOnAppointmentId, serviceAddOnId, discount, priceOverride, coverage }) => ({ addOnId: addOnAppointmentId && serviceAddOnId, discount, priceOverride, coverage })),
		});
	}
	return places;
}

/**
 * Puts a visit whose cancellation is taken back on the bill it was on, as the till had it. `together`: every visit
 * cancelled with it. False, and nothing changed, when that bill is closed, being paid or somebody else's by now.
 */
export async function putBackOnBill(ctx: MutationCtx, visit: { appointmentId: Id<'appointments'>; together: Id<'appointments'>[]; place: BillPlace; actor: string }): Promise<boolean> {
	return Boolean(await openLineCharging(ctx, visit)) || await ctx.runMutation(internal.pos.sourceRows.putBack, visit);
}

/** More late and no-show fee rows than this for one appointment are not all looked at. */
const MAX_FEE_ROWS = 100;

/** Every open order with a late or no-show fee for this appointment: a fee names it apart from the rows charging it. */
export async function openFeeOrders(ctx: ReadCtx, appointmentId: Id<'appointments'>) {
	const rows = await ctx.db.query('orderLines').withIndex('by_feeAppointmentId', (q) => q.eq('feeAppointmentId', appointmentId)).take(MAX_FEE_ROWS + 1);
	const orders: Doc<'orders'>[] = [];
	for (const id of new Set(rows.map((row) => row.orderId))) {
		const order = await ctx.db.get(id);
		if (order && isOpenOrder(order)) orders.push(order);
	}
	return { orders, complete: rows.length <= MAX_FEE_ROWS };
}

/** The open order linked to this booking or standalone appointment, if any. */
export async function linkedOpenOrder(ctx: ReadCtx, source: OrderSource) {
	return await linkedWithStatus(ctx, source, 'draft').first();
}

/** Where checkout continues for this source: the open order charging it, else its linked open order. */
export async function activeOrderFor(ctx: ReadCtx, source: OrderSource) {
	return (await openOrderCharging(ctx, source)) ?? (await linkedOpenOrder(ctx, source));
}

/** The printed receipt number (`R-000123`) of a paid order; null while open, once voided, or with none. */
export async function paidReceiptNumber(ctx: ReadCtx, orderId: Id<'orders'>): Promise<string | null> {
	const order = await ctx.db.get(orderId);
	return order?.status === 'paid' && order.receiptNumber !== undefined ? formatReceiptNumber(order.receiptNumber) : null;
}

/**
 * Recent orders for a source, linked or charging it on a line, newest change first (bounded).
 * Discarded orders are included, so a booking with one is never mistaken for one without orders.
 */
export async function ordersForSource(ctx: ReadCtx, source: OrderSource, limit = 10) {
	const found = new Map<Id<'orders'>, Doc<'orders'>>();
	for (const status of ['draft', 'paid', 'void', 'discarded'] as const) {
		for (const order of await linkedWithStatus(ctx, source, status).take(limit)) found.set(order._id, order);
	}
	for (const line of await sourceLines(ctx, source).take(SOURCE_SCAN)) {
		if (found.has(line.orderId)) continue;
		const order = await ctx.db.get(line.orderId);
		if (order) found.set(order._id, order);
	}
	// A paid row linked to the source later (convex/pos/private/lineLinks.ts), including links since undone.
	for (const link of await sourceLineLinks(ctx, source, undefined, SOURCE_SCAN)) {
		if (found.has(link.orderId)) continue;
		const order = await ctx.db.get(link.orderId);
		if (order) found.set(order._id, order);
	}
	return [...found.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

type OrderLinks = Partial<Pick<Doc<'orders'>, 'bookingId' | 'appointmentId' | 'parentOrderId' | 'customerId' | 'stockBranchId'>>;

/** A new unpaid order with its permanent number. */
export async function insertOrder(ctx: MutationCtx, actor: string, links: OrderLinks = {}): Promise<Doc<'orders'>> {
	const now = Date.now();
	const orderNumber = await nextCounter(ctx, ORDER_COUNTER);
	const set = Object.fromEntries(Object.entries(links).filter(([, value]) => value !== undefined)) as OrderLinks;
	const id = await ctx.db.insert('orders', {
		status: 'draft', orderNumber, currency: 'THB', itemCount: 0, total: 0, due: 0, hasItems: false, revision: 0,
		createdBy: actor, createdAt: now, updatedAt: now, ...set
	});
	return (await ctx.db.get(id))!;
}

/**
 * Gives a new booking (or an appointment that is not part of a stay) its order when it is
 * created, from any channel. The order starts empty: nothing is charged until staff open it at
 * checkout, so a stay paid online never sits as an unpaid charge. An appointment for a stay uses
 * the stay's order.
 */
export async function ensureLinkedOrder(ctx: MutationCtx, source: OrderSource, actor: string) {
	return (await activeOrderFor(ctx, source)) ?? (await insertOrder(ctx, actor, source));
}

/** An order nobody has used: created with its booking, still empty, never paid or audited. */
async function isPlaceholder(ctx: ReadCtx, order: Doc<'orders'>) {
	if (order.status !== 'draft' || paymentLocked(order) || order.hasItems || order.customerId || order.receiptNumber !== undefined) return false;
	const [line, payment, audit] = await Promise.all([
		ctx.db.query('orderLines').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).first(),
		ctx.db.query('orderPayments').withIndex('by_orderId', (q) => q.eq('orderId', order._id)).first(),
		ctx.db.query('orderAudit').withIndex('by_orderId_and_at', (q) => q.eq('orderId', order._id)).first()
	]);
	return !line && !payment && !audit;
}

/** Why a booking can't be deleted because of its orders, or null. Orders keep what they charged. */
export async function orderDeleteBlocker(ctx: ReadCtx, bookingId: Id<'bookings'>) {
	if (await sourceLines(ctx, { bookingId }).first()) return 'This booking has an order that charged it. Cancel it instead of deleting it.';
	for (const order of await ordersForSource(ctx, { bookingId })) {
		if (!(await isPlaceholder(ctx, order))) return 'This booking has an order. Cancel it instead of deleting it.';
	}
	return null;
}

/** Removes the empty order created with a booking that is being deleted (see orderDeleteBlocker). */
export async function deletePlaceholderOrders(ctx: MutationCtx, bookingId: Id<'bookings'>) {
	for (const order of await ordersForSource(ctx, { bookingId })) {
		if (await isPlaceholder(ctx, order)) await ctx.db.delete(order._id);
	}
}

/**
 * Refuses to record a payment for a source outside checkout while an open order is charging it,
 * so the same stay or appointment can't be paid twice.
 */
export async function assertNotOnOpenOrder(ctx: ReadCtx, source: OrderSource, what: string) {
	const order = await openOrderCharging(ctx, source);
	if (order) {
		throw new ConvexError(`${what} is on ${orderTitle(order.orderNumber)}, which is still open. Take the payment on that order, or remove it from the order first.`);
	}
}

export const isOpenOrder = (order: Pick<Doc<'orders'>, 'status'>) => order.status === 'draft';
