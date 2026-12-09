import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { canReadCheckoutOrder, type StaffActor } from '../../auth/model';
import { appendRecordHistory } from '../../settings/model';
import { COMMERCE_LIMITS } from '../../shared/commerce';
import { MAX_ORDER, orderTotals } from '../../shared/orderMath';
import { reserveWrites } from '../../lib/readBudget';
import { paymentError, paymentGet, paymentRange, type PaymentCtx } from './paymentAttempt';
import { insertOrder } from './orderLinks';
import { assertStayRowsRemovable } from './directPanels';
import { refreshOrder } from './orderModel';
import { orderSellingBranch } from '../../shared/branchTypes';
import { pendingApproval } from './staffApprovalState';
import { paymentLocked } from './orderPaymentClaim';

const ROUTING = 'checkoutRoomRouting';
const SPLIT_REQUEST = 'checkoutRoomSplitRequest';

export type RoomRoute = { roomOrderId: Id<'orders'>; shopOrderId: Id<'orders'> };

export function isRoomPaymentLine(line: Doc<'orderLines'>) {
  return line.kind === 'room' || line.kind === 'booking';
}

export async function readRoomRoute(ctx: PaymentCtx, bookingId: Id<'bookings'>): Promise<RoomRoute | null> {
  const [row] = await paymentRange(ctx, () => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', ROUTING).eq('entityId', bookingId))
    .order('desc').take(1));
  if (row?.kind !== 'split') return null;
  return row.after as RoomRoute;
}

export async function updateRoomRoute(ctx: MutationCtx, bookingId: Id<'bookings'>, actor: string, result: RoomRoute, joined: boolean) {
  reserveWrites(ctx, 1);
  await appendRecordHistory(ctx, { entityType: ROUTING, entityId: bookingId, actor, kind: joined ? 'joined' : 'split', after: result });
}

export async function replayRoomRoutingRequest(ctx: PaymentCtx, key: string, fingerprint: string) {
  const [row] = await paymentRange(ctx, () => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', SPLIT_REQUEST).eq('entityId', key)).take(1));
  if (!row) return null;
  if (row.reason !== fingerprint) paymentError('payment_key_conflict', 'This routing key was already used.');
  return row.after as RoomRoute;
}

export async function logRoomRoutingRequest(ctx: MutationCtx, key: string, fingerprint: string, actor: string, route: RoomRoute, joined: boolean) {
  reserveWrites(ctx, 1);
  await appendRecordHistory(ctx, { entityType: SPLIT_REQUEST, entityId: key, actor, kind: joined ? 'joined' : 'split', reason: fingerprint, after: route });
}

export async function openShopOrder(
  ctx: MutationCtx, bookingId: Id<'bookings'>, route: RoomRoute, actor: string, create: boolean,
) {
  const order = await paymentGet(ctx, route.shopOrderId);
  if (order?.status === 'draft') return order;
  if (!create) return null;
  const room = await paymentGet(ctx, route.roomOrderId);
  const shop = await insertOrder(ctx, actor, { bookingId, customerId: room?.customerId, stockBranchId: room?.stockBranchId, parentOrderId: route.roomOrderId });
  await updateRoomRoute(ctx, bookingId, actor, { roomOrderId: route.roomOrderId, shopOrderId: shop._id }, false);
  return shop;
}

export async function readRoomHandovers(ctx: PaymentCtx, from: Id<'orders'>, lineIds: ReadonlySet<Id<'orderLines'>>) {
  const handovers = await paymentRange(ctx, () => ctx.db.query('handovers')
    .withIndex('by_orderId_and_status', q => q.eq('orderId', from).eq('status', 'open')).take(COMMERCE_LIMITS.sale.rows + 1));
  if (handovers.length > COMMERCE_LIMITS.sale.rows || handovers.some(handover => handover.pendingReturnId || !lineIds.has(handover.lineId))) {
    paymentError('handover_changed', 'Review the room charges before changing how they are paid.');
  }
  return handovers;
}

export async function moveRoomHandovers(ctx: MutationCtx, handovers: Doc<'handovers'>[], from: Id<'orders'>, to: Id<'orders'>) {
  for (const handover of handovers) {
    reserveWrites(ctx, 1);
    await ctx.db.patch(handover._id, {
      orderId: to, revision: handover.revision + 1,
      ...(handover.successorOrderId === from ? { successorOrderId: to } : {}),
    });
  }
}

/**
 * The stay's Shop & spa bill from an earlier split, when these rows can join it unchanged: still an
 * unpaid draft the staff member can read, with no payment in progress or manager request, the same
 * guest and branch, no coupon on the room bill to carry over, and room for the rows within both row
 * and order-size limits. Otherwise null, and a new bill is made.
 */
async function joinableShopOrder(ctx: MutationCtx, order: Doc<'orders'>, moved: Doc<'orderLines'>[], bookingId: Id<'bookings'>, actor: StaffActor) {
  const route = await readRoomRoute(ctx, bookingId);
  const shop = route && route.shopOrderId !== order._id ? await paymentGet(ctx, route.shopOrderId) : null;
  if (!shop || !canReadCheckoutOrder(actor, shop) || shop.status !== 'draft' || paymentLocked(shop) || order.promotion || shop.customerId !== order.customerId) return null;
  const roomBranch = orderSellingBranch(order);
  const shopBranch = orderSellingBranch(shop);
  if (roomBranch && shopBranch && roomBranch !== shopBranch) return null;
  if (await pendingApproval(ctx, shop._id)) return null;
  const rows = await paymentRange(ctx, () => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', shop._id)).take(101));
  if (rows.length + moved.length > COMMERCE_LIMITS.sale.rows) return null;
  return orderTotals([...rows, ...moved]).subtotal <= MAX_ORDER ? shop : null;
}

/**
 * Splits a stay's mixed bill: the non-room rows move to the stay's Shop & spa bill (the one an
 * earlier split made, when they can join it, else a new one linked to the stay), the room charge
 * stays on this order, and the stay's room route records both. The caller checks the order (draft,
 * no attempt, approvals) and that `moved` are exactly its non-room rows.
 */
export async function splitRoomCharge(ctx: MutationCtx, order: Doc<'orders'>, moved: Doc<'orderLines'>[], bookingId: Id<'bookings'>, actor: StaffActor) {
  const handovers = await readRoomHandovers(ctx, order._id, new Set(moved.map(line => line._id)));
  await assertStayRowsRemovable(ctx, order._id, moved);
  const joined = await joinableShopOrder(ctx, order, moved, bookingId, actor);
  const shop = joined ?? await insertOrder(ctx, actor.email, { parentOrderId: order._id, bookingId, customerId: order.customerId });
  await moveRoomHandovers(ctx, handovers, order._id, shop._id);
  for (const line of moved) {
    reserveWrites(ctx, 1);
    await ctx.db.patch(line._id, { orderId: shop._id });
  }
  reserveWrites(ctx, 2);
  await ctx.db.patch(order._id, { promotion: undefined, bookingId, implicitSourceLink: undefined });
  if (!joined) {
    await ctx.db.patch(shop._id, {
      promotion: order.promotion, implicitSourceLink: undefined,
      ...(order.stockBranchId ? { stockBranchId: order.stockBranchId } : {}),
      ...(order.creditBranchId ? { creditBranchId: order.creditBranchId } : {}),
    });
  }
  await refreshOrder(ctx, order._id, bookingId);
  await refreshOrder(ctx, shop._id, bookingId);
  const route = { roomOrderId: order._id, shopOrderId: shop._id };
  await updateRoomRoute(ctx, bookingId, actor.email, route, false);
  return route;
}
