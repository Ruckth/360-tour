import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { orderTitle } from '../../shared/orderMath';
import { RESORT_BRANCH_KEY } from '../../shared/resortBranch';

import { sourceLineLinks } from './lineLinks';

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

/**
 * Running numbers in orderCounters, one run per branch so branches selling at once share no write (D8).
 * The default branch, and orders without a branch, keep the original deployment-wide keys "order" and "receipt",
 * so every existing number and its sequence stay as they are. Another branch counts under "order:<branchKey>" and
 * "receipt:<branchKey>"; its orders record that branch in `orderNumberBranchId` / `receiptNumberBranchId`.
 */
export const ORDER_COUNTER = 'order';

export const RECEIPT_COUNTER = 'receipt';

type CounterKind = typeof ORDER_COUNTER | typeof RECEIPT_COUNTER;

/** The branch whose run a number comes from; undefined for the default branch's original run. */
export async function counterBranch(ctx: ReadCtx, branchId: Id<'branches'> | undefined) {
	if (!branchId) return undefined;
	const branch = await ctx.db.get(branchId);
	if (!branch) throw new ConvexError('This branch no longer exists.');
	return branch.key === RESORT_BRANCH_KEY ? undefined : branch;
}

function counterKey(kind: CounterKind, branch: Pick<Doc<'branches'>, 'key'> | undefined) {
	return branch ? `${kind}:${branch.key}` : kind;
}

/** Next number in the branch's run, written in the caller's transaction so two orders can't share one. */
export async function nextCounter(ctx: MutationCtx, kind: CounterKind, branchId?: Id<'branches'>) {
	const branch = await counterBranch(ctx, branchId);
	const key = counterKey(kind, branch);
	const row = await ctx.db.query('orderCounters').withIndex('by_key', (q) => q.eq('key', key)).unique();
	const value = (row?.value ?? 0) + 1;
	if (row) await ctx.db.patch(row._id, { value });
	else await ctx.db.insert('orderCounters', { key, value });
	return { value, branchId: branch?._id };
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

export async function openOrderCharging(ctx: ReadCtx, source: OrderSource, exceptOrderId?: Id<'orders'>) {
	const seen = new Set<Id<'orders'>>();
	let count = 0;
	for await (const line of sourceLines(ctx, source)) {
		if (++count > MAX_SOURCE_LINES) throw new ConvexError('This booking has too much order history to check. Contact support.');
		if (line.orderId === exceptOrderId || seen.has(line.orderId)) continue;
		seen.add(line.orderId);
		const order = await ctx.db.get(line.orderId);
		if (order && isOpenOrder(order)) return order;
	}
	return null;
}

/** The open order linked to this booking or standalone appointment, if any. */
export async function linkedOpenOrder(ctx: ReadCtx, source: OrderSource) {
	return await linkedWithStatus(ctx, source, 'draft').first();
}

/** Where checkout continues for this source: the open order charging it, else its linked open order. */
export async function activeOrderFor(ctx: ReadCtx, source: OrderSource) {
	return (await openOrderCharging(ctx, source)) ?? (await linkedOpenOrder(ctx, source));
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

/** A new unpaid order with its permanent number, from its branch's run (`numberBranchId` names it before the order has products). */
export async function insertOrder(ctx: MutationCtx, actor: string, links: OrderLinks = {}, numberBranchId?: Id<'branches'>): Promise<Doc<'orders'>> {
	const now = Date.now();
	const number = await nextCounter(ctx, ORDER_COUNTER, links.stockBranchId ?? numberBranchId);
	const set = Object.fromEntries(Object.entries(links).filter(([, value]) => value !== undefined)) as OrderLinks;
	const id = await ctx.db.insert('orders', {
		status: 'draft', orderNumber: number.value, ...(number.branchId ? { orderNumberBranchId: number.branchId } : {}), currency: 'THB', itemCount: 0, total: 0, due: 0, hasItems: false, revision: 0,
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
	if (order.status !== 'draft' || order.activeAttemptId || order.hasItems || order.customerId || order.receiptNumber !== undefined) return false;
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

/**
 * Paid or void: an order that was settled and is history. Use this, not `!isOpenOrder`, wherever
 * "an order that took money" is meant: a discarded order is neither open nor settled.
 */
export const isSettledOrder = (order: Pick<Doc<'orders'>, 'status'>) => order.status === 'paid' || order.status === 'void';
