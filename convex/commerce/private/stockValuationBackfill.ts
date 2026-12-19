import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, ReadBudgetExceeded, reserveWrites, WRITE_BUDGET_DOCUMENTS, writesReserved } from '../../lib/readBudget';
import { costInput, enteredValue, methodAt, receiptValue, type CostMethod, type CostQuality } from '../../shared/commerce/stockCost';
import { settingsDocument } from './readSettings';
import { startMarginBackfill } from './stockMargins';
import { stockError, stockRead } from './stockReads';
import {
  memoryStore, readValuationBackfill, receiptLineOf, seedBalance, stillListed, transferLineOf, valueMovement,
  type MemoryStore, type Row, type ValuationHint,
} from './stockValuation';

/**
 * The one-time backfill (B1): when the owner starts valuation, every item's existing stock is valued in
 * productVariants creation order. An item's whole history replays in memory through the live engine and is checked
 * against the ledger before anything is written. An item it can't replay (too long for one transaction, or history
 * that doesn't add up) starts from its on-hand at no cost and is listed in stockValuationOversized.
 *
 * A page takes items while the transaction has room for them: reads (ranges, documents, bytes) before each item, and
 * its exact writes before they are made; an item after the first that still reads past the budget waits for the next
 * run. A run that fails anyway leaves its job failed, which the Valuation view shows as stopped; the owner's Resume
 * goes on one item per run for a page's worth, and an item whose one-item run fails too is set aside like an
 * oversized one (the pattern of a count's restartPosting).
 */

type Movement = Doc<'stockMovements'>;
type Progress = Doc<'stockValuationBackfill'>;
type SetAsideReason = Doc<'stockValuationOversized'>['reason'];

/** The movements one transaction replays per item; a longer history starts from its on-hand at no cost. */
const BACKFILL_MAX_MOVEMENTS = 1500;
/** Items per page at most; a page also stops early when the transaction has no room for the next item. */
const BACKFILL_ITEMS = 50;
/** Read bytes kept per movement and per receipt or operation line, generously (a movement is about 600). */
const BYTES_PER_READ = 1500;
/** Stock levels read per item (one per branch). */
const LEVELS_PER_ITEM = 200;
/** In-transit transfers read per branch, and lines per transfer, when an item is seeded. */
const TRANSIT_TRANSFERS = 20;
const TRANSIT_LINES = 50;
/** Writes kept back for the page's own progress row, set-aside rows and the next run. */
const PAGE_WRITES = 60;

/**
 * Whether the transaction can still read an item's longest history: its movements and levels, its transfers, and one
 * branch's lines in transit should it be seeded (each branch's are read once per page).
 */
function roomToReadItem(ctx: QueryCtx, maxMovements: number) {
  const budget = readBudget(ctx);
  const documents = maxMovements + 1 + LEVELS_PER_ITEM + TRANSIT_TRANSFERS * (1 + TRANSIT_LINES);
  return budget.ranges + 20 + 1 + TRANSIT_TRANSFERS <= budget.maxRanges
    && budget.documents + documents <= budget.maxDocuments
    && budget.bytes + documents * BYTES_PER_READ <= budget.maxBytes;
}

/** After reading an item's movements: room to read one receipt or operation line per movement. */
function roomForLines(ctx: QueryCtx, movements: number) {
  const budget = readBudget(ctx);
  return budget.ranges + movements + 20 <= budget.maxRanges
    && budget.documents + movements + 20 <= budget.maxDocuments
    && budget.bytes + movements * BYTES_PER_READ <= budget.maxBytes;
}

const roomToWrite = (ctx: object, writes: number) => writesReserved(ctx) + writes + PAGE_WRITES <= WRITE_BUDGET_DOCUMENTS;

/** What the live callers passed, rebuilt from the records: receipt lines, operation lines and transfer lines. */
async function backfillHint(ctx: MutationCtx, movement: Movement, operations: Map<Id<'stockOperations'>, Doc<'stockOperations'> | null>): Promise<ValuationHint> {
  const transferLineId = transferLineOf(ctx, movement);
  if (transferLineId) return { transferLineId };
  if (movement.delta <= 0) return {};
  const receiptLineId = receiptLineOf(ctx, movement);
  if (receiptLineId) {
    const line = await stockRead(ctx, () => ctx.db.get('supplierReceiptLines', receiptLineId));
    return costInput(line ? receiptValue(movement.delta, line) : undefined);
  }
  const operationId = /^stock:([^:]+):/.exec(movement.sourceKey)?.[1];
  const id = operationId && ctx.db.normalizeId('stockOperations', operationId);
  if (!id) return {};
  if (!operations.has(id)) operations.set(id, await stockRead(ctx, () => ctx.db.get('stockOperations', id)));
  const line = operations.get(id)?.lines.find(row => row.movementId === movement._id);
  return costInput(enteredValue(line?.unitCost, movement.delta));
}

function readLevels(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  return stockRead(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).take(LEVELS_PER_ITEM));
}

/** Whether an item's movements add up to its on-hand at every branch (older data may have set a balance directly). */
function historyMatchesOnHand(levels: Doc<'stockLevels'>[], movements: Movement[]) {
  const sums = new Map<Id<'branches'>, number>();
  for (const movement of movements) sums.set(movement.branchId, (sums.get(movement.branchId) ?? 0) + movement.delta);
  return levels.every(level => (sums.get(level.branchId) ?? 0) === level.onHand) &&
    [...sums].every(([branchId, sum]) => sum === (levels.find(level => level.branchId === branchId)?.onHand ?? 0));
}

const total = (rows: Row[], pick: (row: Row) => number) => rows.reduce((sum, row) => sum + pick(row), 0);

/**
 * A replay agrees with the ledger when, per branch:
 * - the open rows' units are the running total's units and the on-hand;
 * - every row the branch has written adds up to the running total, in units and in value: each change to the total
 *   is a row of its own (an inbound, an issue, a deficit, a fill's correction), and a replay writes no balance rows;
 * - zero units are worth zero, and units on hand are worth zero or more;
 * - the estimated and missing counts (rows and units) are the listed rows of that cost;
 * - every row without an actual cost whose estimate still counts is listed, open or not (under FIFO, every such stock
 *   row; under moving average a row is listed by its share of the value, so an estimate can hold units off the list,
 *   and be listed with none, its units used up or returned to the supplier past its share);
 * - no open stock row is worth less than zero. A customer return takes what is left of its sale's cost, which a
 *   deficit fill can lower after an earlier return of that sale took the estimate, so it can come in below zero (#300);
 *   such an item starts from its on-hand rather than carry that row;
 * - under FIFO the open rows are the value.
 */
export function replayMatches(store: MemoryStore, levels: Doc<'stockLevels'>[], method: CostMethod) {
  const onHand = new Map(levels.map(level => [level.branchId, level.onHand]));
  const totals = new Map(store.allValues().map(values => [values.branchId, values]));
  for (const branchId of new Set([...onHand.keys(), ...totals.keys()])) {
    const values = totals.get(branchId);
    const quantity = values?.quantity ?? 0;
    const value = values?.value ?? 0;
    const written = store.allRows(branchId);
    const open = store.allOpen(branchId);
    const stock = open.filter(row => row.remainingQty > 0);
    const listed = store.allListed(branchId);
    const listedOf = (cost: CostQuality) => listed.filter(row => row.cost === cost);
    const ok = total(open, row => row.remainingQty) === quantity && (onHand.get(branchId) ?? 0) === quantity
      && total(written, row => row.quantity) === quantity && total(written, row => row.value) === value
      && (quantity !== 0 || value === 0) && (quantity <= 0 || value >= 0)
      && total(listedOf('estimated'), row => row.remainingQty) === (values?.estimatedQty ?? 0)
      && total(listedOf('missing'), row => row.remainingQty) === (values?.missingQty ?? 0)
      && listedOf('estimated').length === (values?.estimatedRows ?? 0)
      && listedOf('missing').length === (values?.missingRows ?? 0)
      && written.every(row => row.cost === 'actual' || row.listed || !stillListed(row, values ?? null))
      && stock.every(row => row.remainingValue >= 0)
      && (method !== 'fifo' || total(open, row => row.remainingValue) === value);
    if (!ok) return false;
  }
  return true;
}

/** Lines in transit from each branch, read once per page (one invocation) however many items it seeds. */
const transitByPage = new WeakMap<object, Map<Id<'branches'>, Promise<Doc<'stockTransferLines'>[]>>>();

/** Transfer lines of the item still on the road from `branchId`, with the units not yet received or written off. */
async function linesInTransit(ctx: QueryCtx, variantId: Id<'productVariants'>, branchId: Id<'branches'>) {
  const byBranch = transitByPage.get(ctx) ?? new Map<Id<'branches'>, Promise<Doc<'stockTransferLines'>[]>>();
  transitByPage.set(ctx, byBranch);
  let lines = byBranch.get(branchId);
  if (!lines) {
    lines = (async () => {
      const transfers = await stockRead(ctx, () => ctx.db.query('stockTransfers').withIndex('by_originId_and_state', q =>
        q.eq('originId', branchId).eq('state', 'inTransit')).take(TRANSIT_TRANSFERS));
      const perTransfer = await Promise.all(transfers.map(transfer => stockRead(ctx, () => ctx.db.query('stockTransferLines').withIndex('by_transferId', q =>
        q.eq('transferId', transfer._id)).take(TRANSIT_LINES))));
      return perTransfer.flat().filter(line => line.quantity > line.received);
    })();
    byBranch.set(branchId, lines);
  }
  return (await lines).filter(line => line.variantId === variantId);
}

/**
 * Start an item from its on-hand at no cost: one open seed row per branch balance (stock, or a deficit the next
 * inbound fills) and one per transfer line still in transit, all listed under Needs a cost once they arrive. Returns
 * false, writing nothing, when the transaction has no room for its writes and it isn't the run's first item.
 */
async function seedItem(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod, levels: Doc<'stockLevels'>[], reason: SetAsideReason, first: boolean) {
  const store = memoryStore(ctx, variantId, method, []);
  const at = Date.now();
  for (const level of levels.filter(row => row.onHand !== 0)) {
    await seedBalance(store, await store.values(level.branchId), method, level.onHand, at);
  }
  for (const level of levels) {
    for (const line of await linesInTransit(ctx, variantId, level.branchId)) {
      await store.insert({
        scope: 'transit', branchId: level.branchId, variantId, transferLineId: line._id, kind: 'opening', createdAt: at,
        quantity: 0, value: 0, remainingQty: line.quantity - line.received, remainingValue: 0, open: true, cost: 'missing', source: 'seed', listed: false,
      });
    }
  }
  if (!first && !roomToWrite(ctx, store.writes() + 1)) return false;
  await store.flush();
  reserveWrites(ctx, 1);
  await ctx.db.insert('stockValuationOversized', { variantId, reason, at });
  return true;
}

type ItemResult = 'valued' | 'setAside' | 'noRoom';

/** Value one item from its history, or set it aside; `noRoom` when the page should stop before it. */
async function valueItem(ctx: MutationCtx, variant: Doc<'productVariants'>, method: CostMethod, maxMovements: number, first: boolean): Promise<ItemResult> {
  try {
    return await replayItem(ctx, variant, method, maxMovements, first);
  } catch (error) {
    // Reads are made before any write, so an item that reads past the budget has written nothing: it waits for the
    // next run (with a fresh budget). The run's first item has the whole budget; it fails the run instead.
    if (!first && error instanceof ReadBudgetExceeded) return 'noRoom';
    throw error;
  }
}

async function replayItem(ctx: MutationCtx, variant: Doc<'productVariants'>, method: CostMethod, maxMovements: number, first: boolean): Promise<ItemResult> {
  const movements = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_createdAt', q =>
    q.eq('variantId', variant._id)).take(maxMovements + 1));
  const levels = await readLevels(ctx, variant._id);
  const setAside = async (reason: SetAsideReason) => (await seedItem(ctx, variant._id, method, levels, reason, first)) ? 'setAside' as const : 'noRoom' as const;
  if (movements.length > maxMovements) return setAside('history');
  if (!historyMatchesOnHand(levels, movements)) return setAside('mismatch');
  if (!first && !roomForLines(ctx, movements.length)) return 'noRoom';
  const store = memoryStore(ctx, variant._id, method, movements);
  const operations = new Map<Id<'stockOperations'>, Doc<'stockOperations'> | null>();
  for (const movement of movements) await valueMovement(store, method, movement, await backfillHint(ctx, movement, operations));
  if (!replayMatches(store, levels, method)) {
    // An engine bug: start this item from its on-hand rather than from wrong costs, and say so loudly.
    console.error('Stock valuation replay does not match the ledger; the item starts with no cost', variant._id);
    return setAside('mismatch');
  }
  if (!roomToWrite(ctx, store.writes())) return first ? setAside('history') : 'noRoom';
  await store.flush();
  return 'valued';
}

function scheduleBackfill(ctx: MutationCtx, maxMovements?: number) {
  reserveWrites(ctx, 1);
  return ctx.scheduler.runAfter(0, internal.commerce.stockValuation.backfill, maxMovements ? { maxMovements } : {});
}

/** Starts the backfill when valuation starts: its progress row and first run. */
export async function startBackfill(ctx: MutationCtx, startedAt: number) {
  if (await readValuationBackfill(ctx)) return;
  const jobId = await scheduleBackfill(ctx);
  reserveWrites(ctx, 1);
  await ctx.db.insert('stockValuationBackfill', { state: 'running', throughCreationTime: 0, variantsDone: 0, oversizedCount: 0, jobId, startedAt });
}

/**
 * One backfill run: items in productVariants creation order while the transaction has room (one item after a
 * Resume), then the progress row and the next run. The first item of a run always goes ahead.
 */
export async function backfillValuationPage(ctx: MutationCtx, maxMovements = BACKFILL_MAX_MOVEMENTS) {
  const progress = await readValuationBackfill(ctx);
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!progress || progress.state === 'done' || !costing?.startedAt) return;
  const method = methodAt(costing, Date.now());
  const limit = progress.single ? 1 : BACKFILL_ITEMS;
  const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_creation_time', q =>
    q.gt('_creationTime', progress.throughCreationTime)).take(limit + 1));
  let { throughCreationTime, variantsDone, oversizedCount } = progress;
  let processed = 0;
  for (const variant of variants.slice(0, limit)) {
    const first = processed === 0;
    if (!first && (!roomToReadItem(ctx, maxMovements) || !roomToWrite(ctx, 0))) break;
    const result = await valueItem(ctx, variant, method, maxMovements, first);
    if (result === 'noRoom') break;
    if (result === 'setAside') oversizedCount++;
    throughCreationTime = variant._creationTime;
    variantsDone++;
    processed++;
  }
  const done = processed === variants.length;
  const jobId = done ? undefined : await scheduleBackfill(ctx, maxMovements);
  reserveWrites(ctx, 1);
  await ctx.db.patch('stockValuationBackfill', progress._id, {
    throughCreationTime, variantsDone, oversizedCount, jobId,
    single: progress.single ? progress.single - 1 || undefined : undefined,
    ...(done ? { state: 'done' as const, doneAt: Date.now() } : {}),
  });
  // Sales from before valuation have their cost now: work out their margins.
  if (done) await startMarginBackfill(ctx);
}

/** Whether the backfill is meant to be running but its run is no longer pending or running (it failed). */
export async function backfillStopped(ctx: QueryCtx, progress: Progress) {
  if (progress.state !== 'running') return false;
  const job = progress.jobId ? await ctx.db.system.get('_scheduled_functions', progress.jobId) : null;
  return job?.state.kind !== 'pending' && job?.state.kind !== 'inProgress';
}

/**
 * The owner resumes a stopped backfill. After a failed page it goes on one item per run for a page's worth of items;
 * when a one-item run fails too, this sets that item aside (no cost, listed with reason `failed`) and goes back to
 * full pages. A failed run writes nothing, so each item is still valued at most once.
 */
export async function resumeBackfill(ctx: MutationCtx) {
  const progress = await readValuationBackfill(ctx);
  if (!progress || !await backfillStopped(ctx, progress)) stockError('STOCK_VALUATION_RUNNING', 'Valuing existing stock is still running. Reload in a moment.');
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) stockError('STOCK_VALUATION_NOT_STARTED', 'Start valuation first.');
  let { throughCreationTime, variantsDone, oversizedCount } = progress;
  if (progress.single) {
    const [variant] = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_creation_time', q =>
      q.gt('_creationTime', throughCreationTime)).take(1));
    if (variant) {
      await seedItem(ctx, variant._id, methodAt(costing, Date.now()), await readLevels(ctx, variant._id), 'failed', true);
      throughCreationTime = variant._creationTime;
      variantsDone++;
      oversizedCount++;
    }
  }
  const jobId = await scheduleBackfill(ctx);
  reserveWrites(ctx, 1);
  await ctx.db.patch('stockValuationBackfill', progress._id, {
    throughCreationTime, variantsDone, oversizedCount, jobId, single: progress.single ? undefined : BACKFILL_ITEMS,
  });
}
