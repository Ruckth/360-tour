import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { budgetPage, readBudget, reserveWrites } from '../../lib/readBudget';
import {
  entryChanges, movementCost, retailLineEntries, shareOfCost, type MarginEntry, type RetailLineFacts,
} from '../../shared/commerce/stockMargins';
import { lineVatBase } from '../../shared/orderMath';
import { serviceReceiptShares } from '../../shared/serviceVat';
import { stockRead } from './stockReads';

/**
 * Retail margins (B2): each retail line's entries, recomputed from what the receipt and the stock valuation layers
 * record, and the monthly totals per branch and item kept as their sum.
 *
 * A retail line is a product row on a paid receipt whose goods left through a sale movement. Package contents share
 * that movement but are not retail, so a line takes the movement's cost for its own units (by quantity, the last unit
 * exact). Room bills leave through their own movement kind and stay out.
 *
 * When: every payment, return, void and adjustment already calls `bumpOrderCommerceRevision` in its own transaction,
 * which schedules a refresh of those receipts; a later cost correction on a sale (a deficit filled) schedules a
 * refresh of its receipt from the valuation engine. Both are queued atomically with the change. The refresh runs just
 * after it, when the line's frozen sale amounts (written after the stock movement in the payment) are there to read.
 * A refresh is idempotent: it recomputes the line and moves the monthly totals by the difference.
 */

type Movement = Doc<'stockMovements'>;
type Line = Doc<'orderLines'>;
type MarginLine = Doc<'stockMarginLines'>;
type LinePart = Extract<Doc<'orderReturns'>['parts'][number], { kind: 'line' }>;

/** A sale has at most 100 rows; completed returns read per receipt; cost rows one movement can have. */
const ORDER_LINES_MAX = 200;
const ORDER_RETURNS_MAX = 100;
export const MOVEMENT_ROWS_MAX = 100;
/** Room a refresh of one receipt needs before it starts (a full 100-row receipt reads about this much). */
const ORDER_RANGES = 600;
const ORDER_DOCUMENTS = 3000;
/** Receipts one backfill run reads per page. */
const BACKFILL_ORDERS = 25;

/** A movement's cost rows: at its branch, or in transit for a shortage (what was lost on the way). */
export async function movementRows(ctx: QueryCtx, movement: Pick<Movement, '_id' | 'kind' | 'branchId'>) {
  const rows = await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q =>
    q.eq('movementId', movement._id)).take(MOVEMENT_ROWS_MAX));
  return rows.filter(row => movement.kind === 'transfer_short' ? row.scope === 'transit' : row.scope === 'branch' && row.branchId === movement.branchId);
}

/** The retail line's one product content and its sale movement, if the row is a product sold on this receipt. */
function retailContent(line: Line) {
  if (line.kind !== 'product' || !line.saleSnapshot) return null;
  const [content, ...rest] = line.saleSnapshot.contents;
  return content && !rest.length && content.units > 0 && content.stockMovementId ? { ...content, stockMovementId: content.stockMovementId } : null;
}

/** Whether one more receipt's refresh fits in this transaction's reads. */
function roomForOrder(ctx: QueryCtx) {
  const budget = readBudget(ctx);
  return budget.ranges + ORDER_RANGES <= budget.maxRanges && budget.documents + ORDER_DOCUMENTS <= budget.maxDocuments;
}

/** Movements and their cost rows read once per invocation. */
function movementReader(ctx: QueryCtx) {
  const movements = new Map<Id<'stockMovements'>, Promise<Movement | null>>();
  const rows = new Map<Id<'stockMovements'>, ReturnType<typeof movementRows>>();
  return {
    movement(id: Id<'stockMovements'>) {
      if (!movements.has(id)) movements.set(id, stockRead(ctx, () => ctx.db.get('stockMovements', id)));
      return movements.get(id)!;
    },
    rows(movement: Movement) {
      if (!rows.has(movement._id)) rows.set(movement._id, movementRows(ctx, movement));
      return rows.get(movement._id)!;
    },
  };
}

type Computed = { branchId: Id<'branches'>; variantId: Id<'productVariants'>; entries: MarginEntry[] };

/** What each retail line of a receipt adds up to now: its sale, completed returns and void, priced by the layers. */
async function computeOrder(ctx: QueryCtx, order: Doc<'orders'> | null, read: ReturnType<typeof movementReader>) {
  const computed = new Map<Id<'orderLines'>, Computed>();
  // A void that says no money was ever received undoes the sale itself: nothing was sold.
  const sold = order?.paidAt !== undefined && (order.status === 'paid' || (order.status === 'void' && !order.voidUnreceived));
  if (!order || !sold) return computed;
  const lines = await stockRead(ctx, () => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(ORDER_LINES_MAX));
  if (!lines.some(line => retailContent(line))) return computed;
  // The receipt's VAT split over its frozen bases, as service profitability and the payment split it.
  const vatShares = serviceReceiptShares(lines.map(line => line.saleSnapshot?.vatBase ?? lineVatBase(line)));
  const returns = (await stockRead(ctx, () => ctx.db.query('orderReturns').withIndex('by_orderId_and_status', q =>
    q.eq('orderId', order._id).eq('status', 'completed')).take(ORDER_RETURNS_MAX)))
    .filter(row => row.completedAt !== undefined).sort((a, b) => a.completedAt! - b.completedAt!);
  for (const [index, line] of lines.entries()) {
    const content = retailContent(line);
    const movement = content && await read.movement(content.stockMovementId);
    if (!content || !movement || movement.kind !== 'sale' || movement.delta >= 0) continue;
    const saleCost = shareOfCost(movementCost(await read.rows(movement), -1), content.units, -movement.delta);
    const lineReturns: RetailLineFacts['returns'] = [];
    for (const row of returns) {
      const parts = row.parts.filter((part): part is LinePart => part.kind === 'line' && part.lineId === line._id);
      if (!parts.length) continue;
      const units = parts.reduce((sum, part) => sum + part.units, 0);
      const sellable = parts.reduce((sum, part) => sum + (part.disposition === 'sellable' ? part.units : 0), 0);
      let cost = null;
      if (sellable > 0) {
        // The return put the units back through one movement per item and original sale: this line's share of it.
        for (const effect of row.effectsApplied) {
          const back = effect.kind === 'stock' ? await read.movement(effect.movementId) : null;
          if (back?.kind === 'return' && back.originalMovementId === movement._id && back.variantId === movement.variantId && back.delta > 0) {
            cost = shareOfCost(movementCost(await read.rows(back), 1), sellable, back.delta);
            break;
          }
        }
      }
      lineReturns.push({ at: row.completedAt!, units, sellable, cost });
    }
    const entries = retailLineEntries({
      sale: {
        at: order.paymentEffectiveAt ?? order.paidAt!, units: content.units, paidShare: content.paidShare,
        vatShare: vatShares[index] ?? 0, returnedAmount: content.returnedAmount,
      },
      saleCost, returns: lineReturns, ...(order.status === 'void' && order.voidedAt !== undefined ? { voidedAt: order.voidedAt } : {}),
    });
    // A line that nets to nothing in every month (returned or voided within its month) keeps no row.
    if (entries.length) computed.set(line._id, { branchId: movement.branchId, variantId: movement.variantId, entries });
  }
  return computed;
}

async function applyMonth(ctx: MutationCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, change: MarginEntry) {
  const row = await stockRead(ctx, () => ctx.db.query('stockMarginMonths').withIndex('by_branchId_and_month_and_variantId', q =>
    q.eq('branchId', branchId).eq('month', change.month).eq('variantId', variantId)).unique());
  const next = {
    units: (row?.units ?? 0) + change.units, revenue: (row?.revenue ?? 0) + change.revenue, cost: (row?.cost ?? 0) + change.cost,
    estimated: (row?.estimated ?? 0) + change.estimated, missing: (row?.missing ?? 0) + change.missing,
  };
  reserveWrites(ctx, 1);
  const empty = !next.units && !next.revenue && !next.cost && !next.estimated && !next.missing;
  if (row && empty) await ctx.db.delete('stockMarginMonths', row._id);
  else if (row) await ctx.db.patch('stockMarginMonths', row._id, next);
  else if (!empty) await ctx.db.insert('stockMarginMonths', { branchId, month: change.month, variantId, ...next });
}

async function moveTotals(ctx: MutationCtx, before: MarginLine | undefined, after: Computed | undefined) {
  if (before && after && (before.branchId !== after.branchId || before.variantId !== after.variantId)) {
    await moveTotals(ctx, before, undefined);
    return moveTotals(ctx, undefined, after);
  }
  const where = after ?? before;
  if (!where) return;
  for (const change of entryChanges(before?.entries ?? [], after?.entries ?? [])) await applyMonth(ctx, where.branchId, where.variantId, change);
}

/** Recomputes a receipt's retail lines and moves the monthly totals by what changed. */
export async function refreshOrderMargins(ctx: MutationCtx, orderId: Id<'orders'>, read = movementReader(ctx)) {
  const [order, saved] = await Promise.all([
    stockRead(ctx, () => ctx.db.get('orders', orderId)),
    stockRead(ctx, () => ctx.db.query('stockMarginLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(ORDER_LINES_MAX)),
  ]);
  const computed = await computeOrder(ctx, order, read);
  const byLine = new Map(saved.map(row => [row.lineId, row]));
  for (const row of saved) {
    if (computed.has(row.lineId)) continue;
    await moveTotals(ctx, row, undefined);
    reserveWrites(ctx, 1);
    await ctx.db.delete('stockMarginLines', row._id);
  }
  for (const [lineId, line] of computed) {
    const before = byLine.get(lineId);
    if (before && JSON.stringify([before.branchId, before.variantId, before.entries]) === JSON.stringify([line.branchId, line.variantId, line.entries])) continue;
    await moveTotals(ctx, before, line);
    reserveWrites(ctx, 1);
    if (before) await ctx.db.patch('stockMarginLines', before._id, line);
    else await ctx.db.insert('stockMarginLines', { orderId, lineId, ...line });
  }
}

/** Refreshes receipts while the transaction has room, and hands the rest to another run. */
export async function refreshOrdersWithin(ctx: MutationCtx, orderIds: Id<'orders'>[]) {
  await startMissingBackfill(ctx);
  const read = movementReader(ctx);
  let done = 0;
  for (const orderId of orderIds) {
    if (done > 0 && !roomForOrder(ctx)) break;
    await refreshOrderMargins(ctx, orderId, read);
    done++;
  }
  const rest = orderIds.slice(done);
  if (rest.length) {
    reserveWrites(ctx, 1);
    await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.refreshOrders, { orderIds: rest });
  }
}

/**
 * The receipts whose margins rest on a sale movement: its own (`sale:<orderId>:<item>`, or a pickup's
 * `stock-reservation:<lineId>`) and any receipt that collected its goods after a void (a recollected handover).
 */
async function receiptsOfSale(ctx: QueryCtx, movement: Movement) {
  let orderId: Id<'orders'> | null = null;
  if (movement.sourceKey.startsWith('sale:')) orderId = ctx.db.normalizeId('orders', movement.sourceId ?? movement.sourceKey.split(':')[1] ?? '');
  else if (movement.sourceKey.startsWith('stock-reservation:')) {
    const lineId = ctx.db.normalizeId('orderLines', movement.sourceKey.slice('stock-reservation:'.length));
    orderId = lineId ? (await stockRead(ctx, () => ctx.db.get('orderLines', lineId)))?.orderId ?? null : null;
  }
  if (!orderId) return [];
  const handovers = await stockRead(ctx, () => ctx.db.query('handovers').withIndex('by_orderId_and_status', q => q.eq('orderId', orderId)).take(50));
  return [...new Set([orderId, ...handovers.flatMap(row => row.successorOrderId ? [row.successorOrderId] : [])])];
}

export async function refreshSaleMargins(ctx: MutationCtx, movementId: Id<'stockMovements'>) {
  const movement = await stockRead(ctx, () => ctx.db.get('stockMovements', movementId));
  if (movement?.kind !== 'sale') return;
  await refreshOrdersWithin(ctx, await receiptsOfSale(ctx, movement));
}

const queued = new WeakMap<object, Set<string>>();

/** Queues a refresh of these receipts once per transaction, with the change that calls it. */
export async function queueOrderMargins(ctx: MutationCtx, orderIds: Iterable<Id<'orders'>>) {
  const seen = queued.get(ctx) ?? new Set<string>();
  queued.set(ctx, seen);
  const fresh = [...new Set(orderIds)].filter(id => !seen.has(id));
  if (!fresh.length) return;
  for (const id of fresh) seen.add(id);
  reserveWrites(ctx, 1);
  await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.refreshOrders, { orderIds: fresh });
}

/** Queues a refresh of a sale's receipts once per transaction, after a cost correction on that sale. */
export async function queueSaleMargins(ctx: MutationCtx, movementId: Id<'stockMovements'>) {
  const seen = queued.get(ctx) ?? new Set<string>();
  queued.set(ctx, seen);
  if (seen.has(movementId)) return;
  seen.add(movementId);
  reserveWrites(ctx, 1);
  await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.refreshSale, { movementId });
}

/**
 * The one-time backfill: every paid (then voided) receipt, a page per run, refreshed through the same function. It
 * starts when valuing existing stock finishes (sales from before have their cost only then), and an operator can
 * restart it; running it again changes nothing that is already right.
 */
export async function startMarginBackfill(ctx: MutationCtx) {
  const progress = await stockRead(ctx, () => ctx.db.query('stockMarginBackfill').first());
  const fields = { state: 'running' as const, status: 'paid' as const, cursor: null, ordersDone: 0, startedAt: Date.now() };
  reserveWrites(ctx, 2);
  if (progress) await ctx.db.replace('stockMarginBackfill', progress._id, fields);
  else await ctx.db.insert('stockMarginBackfill', fields);
  await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.backfill, {});
}

export async function backfillMarginPage(ctx: MutationCtx) {
  const progress = await stockRead(ctx, () => ctx.db.query('stockMarginBackfill').first());
  if (progress?.state !== 'running') return;
  const status = progress.status;
  const page = budgetPage(ctx, await ctx.db.query('orders').withIndex('by_status_and_paidAt', q => q.eq('status', status))
    .paginate({ numItems: BACKFILL_ORDERS, cursor: progress.cursor }));
  // Receipts this run has no room for go to their own run; the page's cursor moves on either way.
  await refreshOrdersWithin(ctx, page.page.map(order => order._id));
  const next = page.isDone ? (status === 'paid' ? { status: 'void' as const, cursor: null } : null) : { status, cursor: page.continueCursor };
  reserveWrites(ctx, 2);
  await ctx.db.patch('stockMarginBackfill', progress._id, {
    ordersDone: progress.ordersDone + page.page.length, ...(next ?? { state: 'done' as const, doneAt: Date.now() }),
  });
  if (next) await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.backfill, {});
}

/**
 * Where valuation finished before margins existed (valuation started, then this shipped), nothing else starts the
 * backfill: the first refresh does.
 */
async function startMissingBackfill(ctx: MutationCtx) {
  if (await stockRead(ctx, () => ctx.db.query('stockMarginBackfill').first())) return;
  const valuation = await stockRead(ctx, () => ctx.db.query('stockValuationBackfill').first());
  if (valuation?.state === 'done') await startMarginBackfill(ctx);
}

/** Whether the margins backfill is still working through past receipts. */
export async function marginBackfillRunning(ctx: QueryCtx) {
  return (await stockRead(ctx, () => ctx.db.query('stockMarginBackfill').first()))?.state === 'running';
}
