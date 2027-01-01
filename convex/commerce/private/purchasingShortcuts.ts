/**
 * Shorter ways into purchasing: who supplied an item last and at what price, and accepting held goods beyond their
 * order in one step. Every write goes through the existing order, amendment and receipt commands.
 */
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import type { PurchasePack } from '../../shared/commerce/stock';
import { PURCHASING_MAX_LINES, PURCHASING_TEXT_LIMITS, type PurchasingResult, type ReceiptLotEvidence } from '../purchasingTables';
import {
  actorOf, availableApproval, expectRevision, fail, ISSUED_OPEN, otherHoldReplacement, purchasingAccess, quantity, readOrderLines, readRequestLines, runOnce,
  type StockAccess,
} from './purchasingCore';
import { amendOrder, directCommitment, issueOrder, saveOrderDraft, type SaveOrderArgs } from './purchasingOrders';
import { acceptHoldOnOrder, openLineForHold, receiveOrder } from './purchasingReceipts';
import { readIncomingUnits, readReorderPoint, readStockLevel, stockRead } from './stockLedger';

// ---------- Last supplier and price ----------

/** The newest order and receipt lines looked at per item, past drafts and cancelled orders. */
const RECENT_LINES = 3;

/**
 * The item's last purchase at the branch: the newest issued order line or receipt line, by when it was written. A
 * supplier that is no longer active is not suggested, and neither is an older one in its place. The price is the last
 * one recorded, with the pack it priced.
 * Bounded: 3 ranges of 3 lines, and one order or receipt with its supplier per line until both are found.
 */
async function lastPurchase(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  const orderLines = (open: boolean) => stockRead(ctx, () => ctx.db.query('purchaseOrderLines').withIndex('by_branchId_and_variantId_and_open', q =>
    q.eq('branchId', branchId).eq('variantId', variantId).eq('open', open)).order('desc').take(RECENT_LINES));
  const [open, closed, received] = await Promise.all([
    orderLines(true), orderLines(false),
    stockRead(ctx, () => ctx.db.query('supplierReceiptLines').withIndex('by_branchId_and_variantId', q =>
      q.eq('branchId', branchId).eq('variantId', variantId)).order('desc').take(RECENT_LINES)),
  ]);
  let supplier: Doc<'suppliers'> | null | undefined;
  let price: { unitCost: number; pack?: PurchasePack; supplierName?: string } | undefined;
  for (const line of [...open, ...closed, ...received].sort((a, b) => b._creationTime - a._creationTime)) {
    if (supplier !== undefined && price) break;
    const source = 'receiptId' in line
      // A receipt corrected away in full brought nothing in, so it names no supplier and no price.
      ? line.accepted - line.corrected > 0 ? await stockRead(ctx, () => ctx.db.get(line.receiptId)) : null
      : await stockRead(ctx, () => ctx.db.get(line.orderId));
    // Drafts and orders waiting for approval were never placed; a cancelled order brought nothing.
    if (!source || ('status' in source && (source.issuedRevision === 0 || source.status === 'cancelled'))) continue;
    if (supplier === undefined && source.supplierId) {
      const { supplierId } = source;
      const last = await stockRead(ctx, () => ctx.db.get(supplierId));
      supplier = last?.status === 'active' ? last : null;
    }
    if (!price && line.unitCost !== undefined) {
      price = { unitCost: line.unitCost, ...(line.pack ? { pack: line.pack } : {}), ...(source.supplier ? { supplierName: source.supplier.name } : {}) };
    }
  }
  return {
    supplier: supplier ? { id: supplier._id, name: supplier.name, ...(supplier.leadTimeDays !== undefined ? { leadTimeDays: supplier.leadTimeDays } : {}) } : null,
    price: price ?? null,
  };
}

/** Last supplier and price of up to 50 items at a branch, for a buyer filling in an order. Prices are buyer-only. */
export async function readLastPurchases(ctx: QueryCtx, staff: StaffActor, args: { branchId: Id<'branches'>; variantIds: Id<'productVariants'>[] }) {
  await purchasingAccess(ctx, staff, args.branchId, 'buyer');
  if (args.variantIds.length > PURCHASING_MAX_LINES) fail('TOO_MANY_LINES', `Ask for at most ${PURCHASING_MAX_LINES} items at a time.`);
  return Promise.all(args.variantIds.map(async variantId => ({ variantId, ...await lastPurchase(ctx, args.branchId, variantId) })));
}

// ---------- Items something is already coming for ----------

/** The draft orders and open requests of each kind looked at, newest first: more than a branch keeps unsettled. */
const WAITING_CHECKED = 40;

type Waiting = { variantId: Id<'productVariants'>; reference: string; orderId?: Id<'purchaseOrders'>; requestId?: Id<'purchaseRequests'> };

/**
 * Items on an order that is still a draft or waiting for approval, or on a sent request still to be approved or
 * ordered. Neither counts as On order, so ordering low items again would buy them twice.
 */
async function waitingItems(ctx: QueryCtx, branchId: Id<'branches'>) {
  const drafts = await stockRead(ctx, () => ctx.db.query('purchaseOrders').withIndex('by_branchId_and_phase_and_updatedAt', q =>
    q.eq('branchId', branchId).eq('phase', 'draft')).order('desc').take(WAITING_CHECKED));
  const items = new Map<Id<'productVariants'>, Waiting>();
  for (const order of drafts) {
    for (const line of await readOrderLines(ctx, order._id)) {
      if (!items.has(line.variantId)) items.set(line.variantId, { variantId: line.variantId, orderId: order._id, reference: order.reference });
    }
  }
  const sent = (status: 'awaiting_approval' | 'needs_changes') => stockRead(ctx, () => ctx.db.query('purchaseRequests')
    .withIndex('by_branchId_and_status_and_updatedAt', q => q.eq('branchId', branchId).eq('status', status)).order('desc').take(WAITING_CHECKED));
  const approved = stockRead(ctx, () => ctx.db.query('purchaseRequests').withIndex('by_branchId_and_status_and_fullyOrdered_and_updatedAt', q =>
    q.eq('branchId', branchId).eq('status', 'approved').lt('fullyOrdered', true)).order('desc').take(WAITING_CHECKED));
  for (const request of (await Promise.all([sent('awaiting_approval'), sent('needs_changes'), approved])).flat()) {
    for (const line of await readRequestLines(ctx, request._id)) {
      // An approved line with nothing left to order is on an order, or was not wanted.
      if (items.has(line.variantId) || (line.requestStatus === 'approved' && availableApproval(line) === 0)) continue;
      items.set(line.variantId, { variantId: line.variantId, requestId: request._id, reference: request.reference });
    }
  }
  return items;
}

export async function readWaitingItems(ctx: QueryCtx, staff: StaffActor, { branchId }: { branchId: Id<'branches'> }) {
  await purchasingAccess(ctx, staff, branchId, 'buyer');
  return [...(await waitingItems(ctx, branchId)).values()];
}

async function itemLevel(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  const [level, onOrder, point] = await Promise.all([
    readStockLevel(ctx, branchId, variantId), readIncomingUnits(ctx, branchId, variantId), readReorderPoint(ctx, branchId, variantId),
  ]);
  return { variantId, onHand: level?.onHand ?? 0, onOrder, ...(point?.quantity !== undefined ? { reorderPoint: point.quantity } : {}) };
}

/** What is on hand and on order now, for up to 50 items a buyer is about to order. */
export async function readItemLevels(ctx: QueryCtx, staff: StaffActor, args: { branchId: Id<'branches'>; variantIds: Id<'productVariants'>[] }) {
  await purchasingAccess(ctx, staff, args.branchId, 'buyer');
  if (args.variantIds.length > PURCHASING_MAX_LINES) fail('TOO_MANY_LINES', `Ask for at most ${PURCHASING_MAX_LINES} items at a time.`);
  return Promise.all(args.variantIds.map(variantId => itemLevel(ctx, args.branchId, variantId)));
}

/**
 * A draft for items at or under their reorder point. It is refused when something is already coming for one of them,
 * so two people ordering at once, or a draft issued while the list was open, don't buy it twice.
 */
export function saveLowStockDraft(ctx: MutationCtx, staff: StaffActor, args: Pick<SaveOrderArgs, 'branchId' | 'supplierId' | 'expectedDate' | 'lines' | 'operationKey'>) {
  return saveOrderDraft(ctx, staff, args, async () => {
    const waiting = await waitingItems(ctx, args.branchId);
    for (const { variantId } of args.lines) {
      const { onHand, onOrder, reorderPoint } = await itemLevel(ctx, args.branchId, variantId);
      if (waiting.has(variantId) || (reorderPoint !== undefined && onHand + onOrder > reorderPoint)) {
        fail('ALREADY_ORDERED', 'Some of these were just ordered or requested. Check the list and save again.');
      }
    }
  });
}

// ---------- Held goods beyond the order ----------

/**
 * How held units nobody ordered can be accepted:
 * - `amend`: their own order is still open with none of the item due, so its due quantity goes up (or the item is added).
 * - `new_order`: their order is closed, or can't grow, so a linked replacement order is raised for them.
 * - `blocked`: no way in one step; the reason is the one the longer way would give.
 */
type ExtraPlan =
  | { kind: 'blocked'; code: 'STILL_DUE' | 'SELF_RECEIPT' | 'DIRECT_ORDER_DISABLED' }
  | { kind: 'blocked'; code: 'REPLACEMENT_EXISTS'; order: Doc<'purchaseOrders'> }
  | { kind: 'amend'; order: Doc<'purchaseOrders'>; lines: Doc<'purchaseOrderLines'>[]; line?: Doc<'purchaseOrderLines'>; max: number }
  | { kind: 'new_order'; receipt: Doc<'supplierReceipts'> | null; max: number };

const BLOCKED: Record<Extract<ExtraPlan, { kind: 'blocked' }>['code'], string> = {
  STILL_DUE: 'The order still needs these units. Accept them on the order.',
  SELF_RECEIPT: 'This branch separates ordering and receiving. Amend the order, then ask someone else to accept the units.',
  DIRECT_ORDER_DISABLED: 'Direct orders are off for this branch. Start from an approved request.',
  REPLACEMENT_EXISTS: 'These held goods already have a replacement order. Use or cancel that order first.',
};
/** A new linked order is received like any order, so one step needs the receiver role too. Amending needs only the buyer. */
const RECEIVER_NEEDED = 'A receiver has to accept these units. Create a linked order for them.';

async function planExtra(ctx: QueryCtx, hold: Doc<'purchaseHolds'>, access: StockAccess): Promise<ExtraPlan> {
  const remaining = hold.quantity - hold.acceptedQuantity;
  const target = await openLineForHold(ctx, hold);
  if (target?.line) return { kind: 'blocked', code: 'STILL_DUE' };
  // Whoever adds the units issues the order's current revision, and an issuer may not receive it at this branch.
  if (access.policy.separateReceiving) return { kind: 'blocked', code: 'SELF_RECEIPT' };
  // A live linked order takes these units when it arrives: raising their own order as well would take them twice.
  const other = await otherHoldReplacement(ctx, hold._id);
  if (other) return { kind: 'blocked', code: 'REPLACEMENT_EXISTS', order: other };
  if (target && ISSUED_OPEN.includes(target.order.status) && !target.order.replacesReturnId) {
    const { order } = target;
    const lines = await readOrderLines(ctx, order._id);
    const line = lines.find(row => row.variantId === hold.variantId);
    // A line that took more than it ordered can't be raised by exactly the held units.
    if (!line ? access.directOrder && lines.length < PURCHASING_MAX_LINES : line.accepted <= line.ordered - line.cancelled) {
      const { requestLineId } = line ?? {};
      const source = requestLineId ? await stockRead(ctx, () => ctx.db.get(requestLineId)) : null;
      const max = requestLineId ? Math.min(remaining, source ? availableApproval(source) : 0) : access.directOrder ? remaining : 0;
      if (max > 0) return { kind: 'amend', order, lines, line, max };
    }
  }
  if (!access.directOrder) return { kind: 'blocked', code: 'DIRECT_ORDER_DISABLED' };
  return { kind: 'new_order', receipt: await stockRead(ctx, () => ctx.db.get(hold.receiptId)), max: remaining };
}

/** What accepting a hold's units beyond its order would do, for the buyer to review first. Null once it is resolved. */
export async function readExtraPlan(ctx: QueryCtx, staff: StaffActor, holdId: Id<'purchaseHolds'>) {
  const hold = await stockRead(ctx, () => ctx.db.get(holdId));
  if (!hold) fail('HOLD_NOT_OPEN', 'These held goods no longer exist.');
  const access = await purchasingAccess(ctx, staff, hold.branchId, 'buyer');
  if (hold.status !== 'open') return null;
  const plan = await planExtra(ctx, hold, access);
  if (plan.kind === 'blocked') {
    return {
      kind: plan.kind, code: plan.code, message: BLOCKED[plan.code],
      ...('order' in plan ? { orderId: plan.order._id, orderReference: plan.order.reference } : {}),
    };
  }
  if (plan.kind === 'new_order' && !access.receiver) return { kind: 'blocked' as const, code: 'RECEIVER_NEEDED' as const, message: RECEIVER_NEEDED };
  const { directOrderLimit } = access.policy;
  const [variant, last] = await Promise.all([
    stockRead(ctx, () => ctx.db.get(hold.variantId)), lastPurchase(ctx, hold.branchId, hold.variantId),
  ]);
  const pack = variant?.purchasePack;
  if (plan.kind === 'amend') {
    const { order, line } = plan;
    const me = actorOf(staff).actorKey;
    // Request-backed units were approved already, and another approver may take an order over the limit.
    const limited = directOrderLimit !== null && !line?.requestLineId
      && !(access.approver && order.createdByKey !== me && order.approvalRequestedByKey !== me);
    const committed = directCommitment(order, plan.lines);
    return {
      kind: plan.kind, max: plan.max, orderId: order._id, orderReference: order.reference, orderRevision: order.revision,
      supplier: { id: order.supplierId, name: order.supplier.name },
      ...(line
        ? { line: { ...(line.unitCost !== undefined ? { unitCost: line.unitCost } : {}), ...(line.pack ? { pack: line.pack } : {}) } }
        : { ...(pack ? { pack } : {}), lastPrice: last.price, priceRequired: !order.forHoldId }),
      limit: limited ? { limit: directOrderLimit, value: committed.value, unpriced: committed.unknown > 0, exempt: !!order.forHoldId } : null,
    };
  }
  const { receipt } = plan;
  return {
    kind: plan.kind, max: plan.max, ...(pack ? { pack } : {}), lastPrice: last.price,
    supplier: receipt?.supplierId && receipt.supplier ? { id: receipt.supplierId, name: receipt.supplier.name } : null,
    limit: directOrderLimit === null ? null : { limit: directOrderLimit, value: 0, unpriced: false, exempt: true },
  };
}

export type AcceptExtraArgs = {
  holdId: Id<'purchaseHolds'>; expectedRevision: number; quantity: number; operationKey: string;
  /** The way the buyer reviewed. When the order has changed so that another way applies, nothing is posted. */
  way: { kind: 'amend'; orderRevision: number } | { kind: 'new_order'; supplierId: Id<'suppliers'> };
  /** For an item the order doesn't have yet, and for a new order. */
  unitCost?: number; priceTbc?: boolean; pack?: PurchasePack;
  lotReceipt?: ReceiptLotEvidence['lotReceipt'];
};

/**
 * Accept held units beyond the order in one transaction: amend their order (or raise a linked one), then receive them
 * on it. Each step is the command the longer way runs, with its own checks: buyer role, receiver role for a new order,
 * direct-order policy, order limit and four eyes, revisions, one replacement per hold, separate receiving and lots. Any
 * refusal undoes both steps.
 * A new order above the direct order limit is sent for approval instead (`awaitingApproval`), and nothing is accepted.
 */
export async function acceptHeldExtra(ctx: MutationCtx, staff: StaffActor, args: AcceptExtraArgs) {
  const hold = await ctx.db.get(args.holdId);
  if (!hold) fail('HOLD_NOT_OPEN', 'These held goods no longer exist.');
  const access = await purchasingAccess(ctx, staff, hold.branchId, 'buyer');
  const { operationKey, ...payload } = args;
  return runOnce(ctx, actorOf(staff), hold.branchId, 'hold.accept_extra', operationKey, payload, async (commandId): Promise<PurchasingResult> => {
    expectRevision(hold.revision, args.expectedRevision, 'held goods record');
    if (hold.status !== 'open') fail('HOLD_NOT_OPEN', 'These held goods were already resolved.');
    const units = quantity(args.quantity, 'Accepted quantity');
    if (units > hold.quantity - hold.acceptedQuantity) fail('HOLD_EXCEEDED', 'Accept at most the held units.');
    const plan = await planExtra(ctx, hold, access);
    if (plan.kind === 'blocked') fail(plan.code, BLOCKED[plan.code], 'order' in plan ? { orderId: plan.order._id, reference: plan.order.reference } : {});
    const { way } = args;
    const otherWay = () => fail('STALE', 'The order changed. Review how these units will be added.');
    const step = (name: string) => `hold-extra-${name}:${commandId}`;
    const why = `Held goods ${hold.receiptReference} accepted beyond the order`.slice(0, PURCHASING_TEXT_LIMITS.reason);
    const price = {
      ...(args.pack ? { pack: args.pack } : {}), ...(args.unitCost !== undefined ? { unitCost: args.unitCost } : {}), ...(args.priceTbc ? { priceTbc: true } : {}),
    };
    if (way.kind === 'amend') {
      if (plan.kind !== 'amend') return otherWay();
      await amendOrder(ctx, staff, {
        orderId: plan.order._id, expectedRevision: way.orderRevision, reason: why, operationKey: step('amend'),
        ...(plan.line
          ? { lines: [{ orderLineId: plan.line._id, due: units }] }
          : { lines: [], addLines: [{ variantId: hold.variantId, quantity: units, ...price }] }),
      });
      return acceptHoldOnOrder(ctx, staff, {
        holdId: hold._id, expectedRevision: hold.revision, quantity: units, operationKey: step('accept'),
        ...(args.lotReceipt ? { lotReceipt: args.lotReceipt } : {}),
      });
    }
    if (plan.kind !== 'new_order') return otherWay();
    // Before anything is written: the new order below is received as any order is, by a receiver.
    await purchasingAccess(ctx, staff, hold.branchId, 'receiver');
    const draft = await saveOrderDraft(ctx, staff, {
      branchId: hold.branchId, supplierId: way.supplierId, forHoldId: hold._id, operationKey: step('order'),
      // No expected date: the goods are here already, so the order must not count as an on-time delivery.
      expectedDate: '', lines: [{ variantId: hold.variantId, quantity: units, ...price }],
    });
    const orderId = draft.id as Id<'purchaseOrders'>;
    const issued = await issueOrder(ctx, staff, { orderId, expectedRevision: draft.revision!, operationKey: step('issue') });
    if (issued.awaitingApproval) return issued;
    const [line] = await readOrderLines(ctx, orderId);
    return receiveOrder(ctx, staff, {
      orderId, expectedIssuedRevision: 1, reason: why, operationKey: step('receive'),
      lines: [{ orderLineId: line._id, accepted: units, holdId: hold._id, ...(args.lotReceipt ? { lotReceipt: args.lotReceipt } : {}) }],
    });
  });
}
