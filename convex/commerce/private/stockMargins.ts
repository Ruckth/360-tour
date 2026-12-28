import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { budgetPage, readBudget, reserveWrites } from '../../lib/readBudget';
import {
  entryChanges, movedCost, retailLineEntries, splitCost, type LayerCost, type MarginEntry, type RetailLineFacts,
} from '../../shared/commerce/stockMargins';
import { lineVatBase } from '../../shared/orderMath';
import { prepaidVatBase } from '../../shared/tenderProjection';
import { serviceReceiptShares } from '../../shared/serviceVat';
import { stockError, stockRead } from './stockReads';

/**
 * Retail margins (B2): each retail line's entries, recomputed from what the receipt and the stock valuation layers
 * record, and the monthly totals per branch and item kept as their sum.
 *
 * A retail line is a product row on a paid receipt whose goods left through a sale movement. Package contents share
 * that movement but are not retail, so the movement's cost is split over the rows that took its units, by units
 * (`splitCost`). Room bills leave through their own movement kind and stay out, and so do range-priced pickups (see
 * `retailContent`).
 *
 * When: every payment, return, void and adjustment already calls `bumpOrderCommerceRevision` in its own transaction,
 * which schedules a refresh of those receipts once valuation has started; a later cost correction on a sale (a
 * deficit filled) is noted by the valuation engine, which queues one refresh for the sales each fill call corrected
 * (`queueSaleMargins`). Both are queued atomically with the change. The refresh runs just after it, when the line's
 * frozen sale amounts (written after the stock movement in the payment) are there to read, and does nothing until
 * existing stock is valued: the backfill that starts then covers every receipt. A refresh is idempotent: it
 * recomputes the line and moves the monthly totals by the difference.
 */

type Movement = Doc<'stockMovements'>;
type Line = Doc<'orderLines'>;
type MarginLine = Doc<'stockMarginLines'>;
type MarginBackfill = Doc<'stockMarginBackfill'>;
type ItemPart = Extract<Doc<'orderReturns'>['parts'][number], { kind: 'line' | 'content' }>;

/**
 * Lines one receipt reads at most; completed returns read per receipt; the cost rows a movement usually has, which a
 * caller makes room for before reading one (a sale filled over many deliveries has more: `readMovementRows`).
 */
const ORDER_LINES_MAX = 200;
const ORDER_RETURNS_MAX = 100;
export const MOVEMENT_ROWS_USUAL = 100;
/** Cost rows read of one movement at most: one sale would need over a thousand deliveries to fill it to have more. */
export const MOVEMENT_ROWS_MAX = 1000;
/** Documents a movement's read leaves unread in the call's budget, for the reads after it. */
const MOVEMENT_ROWS_RESERVE = 200;
/** Room a refresh of one receipt needs before it starts: a full 100-row receipt (about 3,000) and one movement at its most. */
const ORDER_RANGES = 600;
const ORDER_DOCUMENTS = 3000 + MOVEMENT_ROWS_MAX;
const ORDER_BYTES = 3 * 1024 * 1024;
/** Receipts one backfill run reads per page. */
const BACKFILL_ORDERS = 25;
/** What resolving one sale to its receipts reads at most: the movement, a pickup's line and its handovers. */
const SALE_RANGES = 3;
const SALE_DOCUMENTS = 52;
const SALE_BYTES = 256 * 1024;

/**
 * A movement's cost rows (a sale filled over many deliveries has a correction for each), at most `MOVEMENT_ROWS_MAX`:
 * the same rows whatever the call read before. `more` when some stay unread, so its value can't be read whole (callers
 * then count its cost as missing, or say the value is partial). `outOfRoom` when it stopped sooner, to keep
 * `MOVEMENT_ROWS_RESERVE` documents of the call's budget for the reads after it: another call could read the rest.
 */
export async function readMovementRows(ctx: QueryCtx, movementId: Id<'stockMovements'>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const rows: Doc<'stockValuationLayers'>[] = [];
  for await (const row of ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', movementId))) {
    if (rows.length >= MOVEMENT_ROWS_MAX) return { rows, more: true, outOfRoom: false };
    if (budget.documents + MOVEMENT_ROWS_RESERVE >= budget.maxDocuments || budget.bytes + MOVEMENT_ROWS_RESERVE * 1_024 >= budget.maxBytes) {
      return { rows, more: true, outOfRoom: true };
    }
    budget.document(row);
    rows.push(row);
  }
  return { rows, more: false, outOfRoom: false };
}

/**
 * The retail line's one product content and its sale movement, if the row is a product sold on this receipt.
 * Range-priced pickups stay out (the balance row, and one recollected after a void): their deposit and its VAT were
 * taken on an earlier receipt, and refunds of it follow that receipt, so the balance alone would understate what the
 * goods sold for. The margins page says so.
 */
function retailContent(line: Line) {
  if (line.kind !== 'product' || !line.saleSnapshot || line.retailRange || line.recollectionDepositLineId) return null;
  const [content, ...rest] = line.saleSnapshot.contents;
  return content && !rest.length && content.units > 0 && content.stockMovementId ? { ...content, stockMovementId: content.stockMovementId } : null;
}
type Retail = { line: Line; index: number; content: NonNullable<ReturnType<typeof retailContent>> };

/** Whether one more receipt's refresh (and `extra` reads before it) fits in this transaction's reads. */
function roomForOrder(ctx: QueryCtx, extra = { ranges: 0, documents: 0, bytes: 0 }) {
  const budget = readBudget(ctx);
  return budget.ranges + extra.ranges + ORDER_RANGES <= budget.maxRanges
    && budget.documents + extra.documents + ORDER_DOCUMENTS <= budget.maxDocuments
    && budget.bytes + extra.bytes + ORDER_BYTES <= budget.maxBytes;
}

/** Movements and their margin costs, read once per invocation. */
function movementReader(ctx: QueryCtx) {
  const movements = new Map<Id<'stockMovements'>, Promise<Movement | null>>();
  const costs = new Map<string, Promise<LayerCost | null>>();
  return {
    movement(id: Id<'stockMovements'>) {
      if (!movements.has(id)) movements.set(id, stockRead(ctx, () => ctx.db.get('stockMovements', id)));
      return movements.get(id)!;
    },
    /** What a sale (−1) or return (+1) moved at its branch, by `movedCost`; missing when its rows can't be read whole. */
    cost(movement: Movement, sign: 1 | -1) {
      const key = `${movement._id}:${sign}`;
      if (!costs.has(key)) {
        costs.set(key, readMovementRows(ctx, movement._id).then(({ rows, more }) => {
          const cost = movedCost(rows.filter(row => row.scope === 'branch' && row.branchId === movement.branchId), sign);
          return cost && more ? { ...cost, cost: 'missing' as const } : cost;
        }));
      }
      return costs.get(key)!;
    },
  };
}

/** Items grouped by key, in first-seen order. */
function groupBy<T, K>(items: readonly T[], key: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
}

type Computed = { branchId: Id<'branches'>; variantId: Id<'productVariants'>; entries: MarginEntry[] };

/** What each retail line of a receipt adds up to now: its sale, completed returns and void, priced by the layers. */
async function computeOrder(ctx: QueryCtx, order: Doc<'orders'> | null, read: ReturnType<typeof movementReader>) {
  const computed = new Map<Id<'orderLines'>, Computed>();
  // A void that says no money was ever received undoes the sale itself: nothing was sold.
  const sold = order?.paidAt !== undefined && (order.status === 'paid' || (order.status === 'void' && !order.voidUnreceived));
  if (!order || !sold) return computed;
  const lines = await stockRead(ctx, () => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', order._id)).take(ORDER_LINES_MAX));
  const retail = lines.flatMap((line, index): Retail[] => {
    const content = retailContent(line);
    return content ? [{ line, index, content }] : [];
  });
  if (!retail.length) return computed;
  const retailIds = new Set(retail.map(item => item.line._id));
  // The receipt's VAT split over its frozen bases, as service profitability and the payment split it.
  const vatShares = serviceReceiptShares(lines.map(line => prepaidVatBase(line) ? 0 : line.saleSnapshot?.vatBase ?? lineVatBase(line)));
  const returns = (await stockRead(ctx, () => ctx.db.query('orderReturns').withIndex('by_orderId_and_status', q =>
    q.eq('orderId', order._id).eq('status', 'completed')).take(ORDER_RETURNS_MAX)))
    .filter(row => row.completedAt !== undefined).sort((a, b) => a.completedAt! - b.completedAt!);

  // The receipt's other rows that took units from the same movements (package contents) keep their share of its cost.
  const otherUnits = new Map<Id<'stockMovements'>, number>();
  for (const line of lines) {
    if (retailIds.has(line._id)) continue;
    for (const part of line.saleSnapshot?.contents ?? []) {
      if (part.stockMovementId) otherUnits.set(part.stockMovementId, (otherUnits.get(part.stockMovementId) ?? 0) + part.units);
    }
  }
  const sales = new Map<Id<'orderLines'>, { movement: Movement; cost: LayerCost | null }>();
  for (const [movementId, group] of groupBy(retail, item => item.content.stockMovementId)) {
    const movement = await read.movement(movementId);
    if (!movement || movement.kind !== 'sale' || movement.delta >= 0) continue;
    const units = [...group.map(item => item.content.units), otherUnits.get(movementId) ?? 0];
    const costs = splitCost(await read.cost(movement, -1), units, -movement.delta);
    group.forEach((item, index) => sales.set(item.line._id, { movement, cost: costs[index] ?? null }));
  }

  const lineReturns = new Map<Id<'orderLines'>, RetailLineFacts['returns']>();
  for (const row of returns) {
    const back = retail.flatMap(item => {
      const sale = sales.get(item.line._id);
      const parts = row.parts.filter((part): part is ItemPart => part.lineId === item.line._id
        && (part.kind === 'line' || (part.kind === 'content' && part.contentKey === item.content.contentKey)));
      if (!sale || !parts.length) return [];
      const units = parts.reduce((sum, part) => sum + part.units, 0);
      const sellable = parts.reduce((sum, part) => sum + (part.disposition === 'sellable' ? part.units : 0), 0);
      return [{ lineId: item.line._id, sale: sale.movement, units, sellable }];
    });
    if (!back.length) continue;
    // Units back on the shelf came in through one movement per item and original sale: its cost, split over the lines.
    const stock = await Promise.all(row.effectsApplied.flatMap(effect => effect.kind === 'stock' ? [read.movement(effect.movementId)] : []));
    const costs = new Map<Id<'orderLines'>, LayerCost | null>();
    for (const [saleId, group] of groupBy(back.filter(entry => entry.sellable > 0), entry => entry.sale._id)) {
      const variantId = group[0]!.sale.variantId;
      const returned = stock.find((movement): movement is Movement => movement?.kind === 'return'
        && movement.originalMovementId === saleId && movement.variantId === variantId && movement.delta > 0);
      const split = returned ? splitCost(await read.cost(returned, 1), group.map(entry => entry.sellable), returned.delta) : group.map(() => null);
      group.forEach((entry, index) => costs.set(entry.lineId, split[index] ?? null));
    }
    for (const entry of back) {
      lineReturns.set(entry.lineId, [
        ...(lineReturns.get(entry.lineId) ?? []),
        { at: row.completedAt!, units: entry.units, sellable: entry.sellable, cost: costs.get(entry.lineId) ?? null },
      ]);
    }
  }

  for (const { line, index, content } of retail) {
    const sale = sales.get(line._id);
    if (!sale) continue;
    const entries = retailLineEntries({
      sale: {
        at: order.paymentEffectiveAt ?? order.paidAt!, units: content.units, paidShare: content.paidShare,
        vatShare: vatShares[index] ?? 0, returnedAmount: content.returnedAmount,
      },
      saleCost: sale.cost, returns: lineReturns.get(line._id) ?? [],
      ...(order.status === 'void' && order.voidedAt !== undefined ? { voidedAt: order.voidedAt } : {}),
    });
    // A line that nets to nothing in every month (returned or voided within its month, every cost known) keeps no row.
    if (entries.length) computed.set(line._id, { branchId: sale.movement.branchId, variantId: sale.movement.variantId, entries });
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

/** Whether valuing existing stock has finished. Before that a sale has no settled cost, and the backfill covers it. */
async function valuationReady(ctx: QueryCtx) {
  return (await stockRead(ctx, () => ctx.db.query('stockValuationBackfill').first()))?.state === 'done';
}

/**
 * Refreshes receipts while the transaction has room, and hands the rest to another run (each run refreshes at least
 * one, so the chain always gets through). Nothing to do until existing stock is valued.
 */
export async function refreshOrdersWithin(ctx: MutationCtx, orderIds: Id<'orders'>[]) {
  if (!await valuationReady(ctx)) return;
  // Where valuation finished before margins existed, the first refresh starts the backfill.
  if (!await readMarginBackfill(ctx)) await startMarginBackfill(ctx);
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

/**
 * Refreshes the receipts of sales whose cost changed later. Resolves the sales to their receipts while there is room to
 * refresh one after (the rest go to another run), then refreshes those receipts as `refreshOrdersWithin` does.
 */
export async function refreshSalesMargins(ctx: MutationCtx, movementIds: Id<'stockMovements'>[]) {
  if (!await valuationReady(ctx)) return;
  const orderIds = new Set<Id<'orders'>>();
  let done = 0;
  for (const movementId of movementIds) {
    if (done > 0 && !roomForOrder(ctx, { ranges: SALE_RANGES, documents: SALE_DOCUMENTS, bytes: SALE_BYTES })) break;
    const movement = await stockRead(ctx, () => ctx.db.get('stockMovements', movementId));
    if (movement?.kind === 'sale') for (const orderId of await receiptsOfSale(ctx, movement)) orderIds.add(orderId);
    done++;
  }
  const rest = movementIds.slice(done);
  if (rest.length) {
    reserveWrites(ctx, 1);
    await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.refreshSales, { movementIds: rest });
  }
  await refreshOrdersWithin(ctx, [...orderIds]);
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

/**
 * Queues one refresh of the receipts these sales are on, after cost corrections on them (each sale once per
 * transaction). The valuation engine calls it once a fill call ends, with every sale the call corrected: one job, no reads.
 */
export async function queueSaleMargins(ctx: MutationCtx, movementIds: Iterable<Id<'stockMovements'>>) {
  const seen = queued.get(ctx) ?? new Set<string>();
  queued.set(ctx, seen);
  const fresh = [...new Set(movementIds)].filter(id => !seen.has(id));
  if (!fresh.length) return;
  for (const id of fresh) seen.add(id);
  reserveWrites(ctx, 1);
  await ctx.scheduler.runAfter(0, internal.commerce.stockMargins.refreshSales, { movementIds: fresh });
}

/*
 * The one-time backfill: every paid (then voided) receipt, refreshed through the same function, a page per run. It
 * starts when valuing existing stock finishes (sales from before have their cost only then), and an operator can
 * restart it; running it again changes nothing that is already right.
 */

function readMarginBackfill(ctx: QueryCtx) {
  return stockRead(ctx, () => ctx.db.query('stockMarginBackfill').first());
}

function scheduleBackfillRun(ctx: MutationCtx, run: number) {
  reserveWrites(ctx, 1);
  return ctx.scheduler.runAfter(0, internal.commerce.stockMargins.backfill, { run });
}

/**
 * Starts the backfill from the first receipt, once existing stock is valued. It runs once: where one has started (and
 * is running, stalled or done) this does nothing, unless it restarts it. A restart cancels the old chain's next run and renames the chain,
 * so a run of the old one already under way finds a different name and stops.
 */
export async function startMarginBackfill(ctx: MutationCtx, { restart = false } = {}) {
  if (!await valuationReady(ctx)) return;
  const progress = await readMarginBackfill(ctx);
  if (progress && !restart) return;
  if (progress?.jobId && (await ctx.db.system.get('_scheduled_functions', progress.jobId))?.state.kind === 'pending') {
    reserveWrites(ctx, 1);
    await ctx.scheduler.cancel(progress.jobId);
  }
  // A new name even within the same millisecond.
  const startedAt = Math.max(Date.now(), (progress?.startedAt ?? 0) + 1);
  const jobId = await scheduleBackfillRun(ctx, startedAt);
  const fields = { state: 'running' as const, status: 'paid' as const, cursor: null, ordersDone: 0, startedAt, jobId };
  reserveWrites(ctx, 1);
  if (progress) await ctx.db.replace('stockMarginBackfill', progress._id, fields);
  else await ctx.db.insert('stockMarginBackfill', fields);
}

/**
 * One backfill run of chain `run`: the page's receipts after the last one done, while the transaction has room (the
 * first always goes ahead), then the progress row and the next run. Receipts it has no room for stay on the page for
 * the next run, so a failed run leaves them where the stalled chain resumes. The page is read again from its cursor
 * each run: where the last receipt done has left it since (voided), the run redoes the whole page rather than guess
 * where it was, since a refresh changes nothing that is already right.
 */
export async function backfillMarginPage(ctx: MutationCtx, run: number) {
  const progress = await readMarginBackfill(ctx);
  if (progress?.state !== 'running' || progress.startedAt !== run) return;
  const { status, cursor, lastOrderId } = progress;
  const page = budgetPage(ctx, await ctx.db.query('orders').withIndex('by_status_and_paidAt', q => q.eq('status', status))
    .paginate({ numItems: BACKFILL_ORDERS, cursor }));
  const todo = page.page.slice(page.page.findIndex(order => order._id === lastOrderId) + 1);
  const read = movementReader(ctx);
  let done = 0;
  for (const order of todo) {
    if (done > 0 && !roomForOrder(ctx)) break;
    await refreshOrderMargins(ctx, order._id, read);
    done++;
  }
  const next = done < todo.length ? { status, cursor, lastOrderId: todo[done - 1]!._id }
    : !page.isDone ? { status, cursor: page.continueCursor, lastOrderId: undefined }
    : status === 'paid' ? { status: 'void' as const, cursor: null, lastOrderId: undefined } : null;
  const jobId = next ? await scheduleBackfillRun(ctx, run) : undefined;
  reserveWrites(ctx, 1);
  await ctx.db.patch('stockMarginBackfill', progress._id, {
    ordersDone: progress.ordersDone + done, jobId, ...(next ?? { state: 'done' as const, doneAt: Date.now(), lastOrderId: undefined }),
  });
}

/** Whether a running backfill's next run is pending or under way. */
async function runAlive(ctx: QueryCtx, progress: MarginBackfill) {
  const job = progress.jobId ? await ctx.db.system.get('_scheduled_functions', progress.jobId) : null;
  return job?.state.kind === 'pending' || job?.state.kind === 'inProgress';
}

/**
 * Where the backfill stands once existing stock is valued: `filling` while its chain runs, `stalled` when it should be
 * running but no run is pending or under way (a run failed), or it never started (valuation finished before margins
 * existed and nothing has started it yet), and `done`.
 */
export async function marginBackfillState(ctx: QueryCtx): Promise<'filling' | 'stalled' | 'done'> {
  const progress = await readMarginBackfill(ctx);
  if (progress?.state === 'done') return 'done';
  return progress && await runAlive(ctx, progress) ? 'filling' : 'stalled';
}

/** The owner resumes a stalled backfill where it stopped, or starts one that never started. Once done, nothing to do. */
export async function resumeMarginBackfill(ctx: MutationCtx) {
  if (!await valuationReady(ctx)) stockError('STOCK_VALUATION_RUNNING', 'Valuing existing stock is still running. Margins start when it finishes.');
  const state = await marginBackfillState(ctx);
  if (state === 'done') return;
  if (state === 'filling') stockError('STOCK_MARGINS_RUNNING', 'Adding past sales is still running. Reload in a moment.');
  const progress = await readMarginBackfill(ctx);
  if (!progress) return startMarginBackfill(ctx);
  const jobId = await scheduleBackfillRun(ctx, progress.startedAt);
  reserveWrites(ctx, 1);
  await ctx.db.patch('stockMarginBackfill', progress._id, { jobId });
}
