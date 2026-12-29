// invariant-only: plain Errors here are broken valuation invariants, which must fail loudly; refusals use ConvexError.
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, readRangeWithinBudget, reserveWrites } from '../../lib/readBudget';
import { purchaseValue, type PurchasePack } from '../../shared/commerce/stock';
import {
  averageIssue, averageQuality, drainPlan, fillDeficits, ledgerValue, methodAt, originalCostShare, proportionalValue, takeFrom,
  STOCK_FILLS_PER_CALL, valueAt, worstQuality, type CostMethod, type CostQuality, type UnitCost,
} from '../../shared/commerce/stockCost';
import type { CommerceSettings } from '../validators';
import { settingsDocument } from './readSettings';
import { queueSaleMargins } from './stockMargins';
import { stockError, stockRead } from './stockReads';

/**
 * Stock valuation (B1): one engine of valuation layers for FIFO and moving weighted average (the Odoo / ERPNext
 * pattern). `applyStockMovement` calls `valueStockMovement` for every movement, in the same transaction, after the
 * movement insert. Until the owner starts valuation that is one indexed settings read per invocation. The one-time
 * backfill (stockValuationBackfill.ts) replays each item's history through the same `valueMovement`, in memory.
 *
 * Cost is kept per branch and item (ERPNext's per item-warehouse queue). A transfer moves value through transit rows
 * and never creates or destroys it. Every row write goes through `addRow` / `setRow`, which keep the row's `listed`
 * flag (Needs a cost) and the item's counts of listed rows in step.
 */

type Layer = Doc<'stockValuationLayers'>;
type LayerFields = Omit<Layer, '_id' | '_creationTime'>;
type NewRow = Omit<LayerFields, 'listed'>;
export type Row = LayerFields & { _id: Id<'stockValuationLayers'> };
type Movement = Doc<'stockMovements'>;
type Costing = NonNullable<CommerceSettings['stockCosting']>;
type Source = Layer['source'];
type Kind = Movement['kind'];

/** What the engine needs of a movement. */
type ValuedMovement = Pick<Movement, '_id' | 'branchId' | 'variantId' | 'delta' | 'kind' | 'createdAt' | 'sourceKey' | 'originalMovementId'>;
/** What the ledger row doesn't say: an inbound value its caller knows, and the transfer line of a transfer leg. */
export type ValuationHint = { cost?: { value: number }; transferLineId?: Id<'stockTransferLines'> };

type ValuesState = {
  _id?: Id<'stockValues'>;
  branchId: Id<'branches'>; variantId: Id<'productVariants'>;
  quantity: number; value: number; estimatedQty: number; missingQty: number; estimatedRows: number; missingRows: number;
  lastCost?: UnitCost; method: CostMethod; averageLog?: number; averagePool?: AveragePool; pending?: Pending; revision: number;
};
/**
 * Moving average: the stock from before the last supplier return, worth `lin` with the return uncapped (below zero
 * when the stock's value capped it), as of `averageLog` value `at`. See `averagePool` in the schema.
 */
type AveragePool = { lin: number; at: number; movementId: Id<'stockMovements'> };
/**
 * Inbound stock set aside for deficits waiting for the scheduled fill, oldest first: its units, value, cost, time and
 * the rows that hold it (the fill drains those first, as the uncapped inbound would have).
 */
type Reserved = { quantity: number; value: number; cost: CostQuality; at: number; layerIds: Id<'stockValuationLayers'>[] };
/** Deficits a capped inbound left for the scheduled fill (units negative), and the stock set aside to fill them. */
type Pending = { quantity: number; value: number; reserved: Reserved[] };
type Pricing = { value: number; cost: CostQuality; source: Source; linkedLayerId?: Id<'stockValuationLayers'> };
type Part = { quantity: number; value: number; cost: CostQuality };
/** Whose value effect a row records: a movement, or the item's balance itself (a seed or a method merge). */
type Origin = { movement: ValuedMovement } | { at: number };

const RECEIPT_KINDS = new Set<Kind>(['purchase_receipt', 'direct_receipt']);
/** Units that turn up (a count or lot surplus, found units) come in at the current cost, Odoo's standard_price. */
const FOUND_KINDS = new Set<Kind>(['adjust', 'count', 'lot_adjustment']);
/** Inbound movements that undo an outbound one: they come back at the original's own cost (`reverseOutbound`). */
const REVERSAL_IN_KINDS = new Set<Kind>(['return', 'taken_back', 'correction']);
/** Outbound movements that undo an inbound one: they leave from the original's row first. */
const REVERSAL_OUT_KINDS = new Set<Kind>(['correction', 'supplier_return']);
/** Rows a reversal of an outbound movement writes at its cost: units that cancelled its deficit, and the rest. */
const BACK_SOURCES = new Set<Source>(['cancel', 'original']);
/**
 * Past this many set-aside parts (receipts while one fill waits), a new part folds into the last one, which then
 * names at most `RESERVED_ROWS_MAX` rows: the running total stays a bounded document.
 */
const RESERVED_PARTS_MAX = 1000;
const RESERVED_ROWS_MAX = 100;
/** An item that runs out under moving average: every earlier unit's share is gone (e^−1000 is 0). */
const EMPTIED = 1000;
/** A share smaller than this (a millionth of a unit) moves no satang: the row's estimate no longer counts. */
const SHARE_EPSILON = 1e-6;

/** `-value` without a negative zero: a row worth nothing is stored as 0. */
const negative = (value: number) => 0 - value;

/** A row's units still blended into its item's moving-average value (see `averageUnits` in the schema). */
function blendedUnits(row: Pick<LayerFields, 'averageUnits' | 'averageAt'>, values: Pick<ValuesState, 'averageLog'>) {
  if (row.averageUnits === undefined) return undefined;
  return row.averageUnits * Math.exp((row.averageAt ?? 0) - (values.averageLog ?? 0));
}

/** A new row's share of a moving average, and the supplier return it came in after (its cost then moves linearly). */
const averageShare = (values: ValuesState, method: CostMethod, units: number) => method === 'average' && units > 0
  ? { averageUnits: units, averageAt: values.averageLog ?? 0, ...(values.averagePool ? { afterReturn: values.averagePool.movementId } : {}) }
  : {};

/**
 * Whether a row belongs on Needs a cost: a branch stock row whose cost isn't actual while its estimate still counts in
 * the value. FIFO: while it holds units (issued units take their estimate with them). Moving average: while it has a
 * share of the blended value, which outlives its own units until the item runs out; the units a row still holds are
 * only where issues drained from, so they don't count. The share is below zero when more of its units went back (to
 * the supplier, at its own cost) than the average still held of it, and zero when a return took exactly its share.
 */
function listedNow(row: Pick<LayerFields, 'scope' | 'cost' | 'remainingQty' | 'averageUnits' | 'averageAt'>, values: Pick<ValuesState, 'method' | 'averageLog'>) {
  if (row.scope !== 'branch' || row.cost === 'actual' || row.remainingQty < 0) return false;
  return values.method === 'average' ? Math.abs(blendedUnits(row, values) ?? 0) > SHARE_EPSILON : row.remainingQty > 0;
}

/**
 * Whether a listed row's estimate still counts now. A moving-average share fades with every issue, but the `listed`
 * flag only changes when the row is written: Needs a cost skips a share too small to move a satang.
 */
export function stillListed(row: Row, values: Pick<Doc<'stockValues'>, 'method' | 'averageLog'> | null) {
  return !values || listedNow(row, values);
}

/** Adds (1) or removes (−1) a listed row's part of its item's counts. */
function tally(values: ValuesState, row: Pick<LayerFields, 'listed' | 'branchId' | 'cost' | 'remainingQty'>, sign: 1 | -1) {
  if (!row.listed || row.branchId !== values.branchId) return;
  if (row.cost === 'estimated') {
    values.estimatedRows += sign;
    values.estimatedQty += sign * row.remainingQty;
  } else if (row.cost === 'missing') {
    values.missingRows += sign;
    values.missingQty += sign * row.remainingQty;
  }
}

/** The quality of what the item's value holds: the worst cost among its listed rows. */
const listedQuality = (values: ValuesState) => averageQuality({ estimated: values.estimatedRows, missing: values.missingRows });

/** The stock the item's rows hold: its total without the deficits still waiting for the scheduled fill. */
function heldStock(values: ValuesState) {
  return values.pending
    ? { quantity: values.quantity - values.pending.quantity, value: values.value - values.pending.value }
    : { quantity: values.quantity, value: values.value };
}

const reservedTotal = (values: ValuesState) => (values.pending?.reserved ?? []).reduce(
  (sum, part) => ({ quantity: sum.quantity + part.quantity, value: sum.value + part.value }), { quantity: 0, value: 0 });

/**
 * What an average issue takes from: the stock without what is set aside for waiting deficits, which is what an
 * uncapped fill would have left on hand.
 */
function averageBasis(values: ValuesState) {
  const held = heldStock(values);
  const reserved = reservedTotal(values);
  return { quantity: held.quantity - reserved.quantity, value: held.value - reserved.value };
}

/**
 * FIFO, while deficits wait for the scheduled fill: `rows` as an issue may take from them, without the units set aside
 * for those deficits (an uncapped inbound would have filled them already, so an issue never sees them). Each part sits
 * in the rows that set it aside, in turn up to what each holds (a part folded past `RESERVED_PARTS_MAX` names several).
 * A row's units and value shrink together: taking all an issue may leaves the set-aside units' share of its value.
 * `turns` takes only so many set-aside units, oldest first, one waiting deficit's units at a time: each takes its share
 * of what the ones before it left, as an uncapped inbound fills them (those ahead of a part a fill takes out of turn).
 */
function freeRows(values: ValuesState, rows: Row[], turns: readonly number[] = [Number.POSITIVE_INFINITY]): Row[] {
  const reserved = values.pending?.reserved ?? [];
  if (!reserved.length || !turns.length) return rows;
  const byId = new Map(rows.map(row => [row._id, row]));
  let index = 0;
  /** Units of `reserved[index]` that earlier turns took. */
  let used = 0;
  for (const turn of turns) {
    const aside = new Map<Id<'stockValuationLayers'>, number>();
    for (let room = turn; room > 0 && index < reserved.length;) {
      const part = reserved[index];
      const taken = Math.min(part.quantity - used, room);
      let left = taken;
      for (const id of part.layerIds) {
        const row = byId.get(id);
        if (left <= 0) break;
        const units = row ? Math.min(left, row.remainingQty - (aside.get(id) ?? 0)) : 0;
        if (units <= 0) continue;
        aside.set(id, (aside.get(id) ?? 0) + units);
        left -= units;
      }
      room -= taken;
      used += taken;
      if (used === part.quantity) [index, used] = [index + 1, 0];
    }
    for (const [id, units] of aside) {
      const row = byId.get(id)!;
      byId.set(id, { ...row, remainingQty: row.remainingQty - units, remainingValue: row.remainingValue - takeFrom(row, units) });
    }
  }
  return rows.map(row => byId.get(row._id)!);
}

/** A row's whole cost: its entered or balance cost, else what it came in at (never a rounded remainder of a few units). */
function receiptCost(row: Row): UnitCost | null {
  if (row.costNow && row.costNow.quantity > 0) return row.costNow;
  return row.quantity > 0 ? { value: row.value, quantity: row.quantity } : null;
}

/** A row's own unit cost: what it holds, else its entered or balance cost, else what it came in at. */
export function rowCost(row: Row): UnitCost | null {
  if (row.remainingQty > 0) return { value: row.remainingValue, quantity: row.remainingQty };
  return row.costNow ?? (row.quantity > 0 ? { value: row.value, quantity: row.quantity } : null);
}

export function readValuationBackfill(ctx: QueryCtx) {
  return stockRead(ctx, () => ctx.db.query('stockValuationBackfill').first());
}

export function readStockValues(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  return stockRead(ctx, () => ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q =>
    q.eq('branchId', branchId).eq('variantId', variantId)).unique());
}

/** Cost rows of an item written since a date that are read before giving up; and open rows looked at for the oldest stock. */
const SINCE_ROWS = 100;
const OLDEST_ROWS = 20;

/**
 * Whether a movement posted now but dated `at` would still take its cost from `at` or before: units found (`delta`
 * above 0) or short (below 0). It is valued from the cost rows as they are now, so when those have changed since, the
 * earlier month would show the later price. `own` are the movements of the same job, which don't count.
 */
export async function costsFromBefore(
  ctx: QueryCtx, { branchId, variantId }: { branchId: Id<'branches'>; variantId: Id<'productVariants'> }, delta: number, at: number,
  own: ReadonlySet<Id<'stockMovements'>>,
) {
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) return true;
  const since = (await Promise.all([true, false].map(open => stockRead(ctx, () => ctx.db.query('stockValuationLayers')
    .withIndex('by_scope_and_branchId_and_variantId_and_open', q =>
      q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', open).gt('_creationTime', at))
    .take(SINCE_ROWS + 1))))).flat();
  if (since.length > SINCE_ROWS) return false;
  const later = since.filter(row => row.createdAt > at && !(row.movementId && own.has(row.movementId)));
  // A cost entered or corrected since, or a method change, reprices stock from before and counts from when it was made.
  if (later.some(row => row.source === 'revaluation' || row.source === 'correction' || row.source === 'merge')) return false;
  const cameIn = later.some(row => row.quantity > 0);
  // Anything that came in, and anything sent back to a supplier at its own cost, changes the average.
  if (methodAt(costing, Date.now()) === 'average') return !cameIn && !later.some(row => row.kind === 'supplier_return');
  // FIFO takes a shortage from the oldest rows, which the caller knows were there on the date.
  if (delta < 0) return true;
  const values = await readStockValues(ctx, branchId, variantId);
  if (values?.pending) return false;
  // Found units take the cost of the oldest open row, or with none left the last price paid.
  const open = await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_open', q =>
    q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true)).take(OLDEST_ROWS));
  const oldest = open.find(row => row.remainingQty > 0);
  return oldest ? oldest.createdAt <= at : !cameIn;
}

type OpenRowsOptions = {
  /** At most this many rows. */
  limit?: number;
  /** By cost: actual rows, then estimated, then missing (each oldest first). Moving average keeps estimates in stock longest. */
  actualFirst?: boolean;
  /** At most this many open rows read, of either sign: the rows picked may then cover less than the need. */
  scan?: number;
};

/** Where the engine reads and writes one item's rows: the database (live), or memory (the backfill). */
type Store = {
  values(branchId: Id<'branches'>): Promise<ValuesState>;
  saveValues(values: ValuesState): Promise<void>;
  /** Branch rows of the item that are still open, oldest first: stock (> 0) or deficit (< 0) rows covering `need` units. */
  openRows(branchId: Id<'branches'>, sign: 'stock' | 'deficit', need: number, options?: OpenRowsOptions): Promise<Row[]>;
  /** Branch rows of the item on Needs a cost, oldest first, at most `limit`. */
  listedRows(branchId: Id<'branches'>, limit: number): Promise<Row[]>;
  /** A transfer line's open transit rows, oldest first. */
  transitRows(lineId: Id<'stockTransferLines'>): Promise<Row[]>;
  movement(id: Id<'stockMovements'>): Promise<Movement | null>;
  row(id: Id<'stockValuationLayers'>): Promise<Row | null>;
  /** Every row of a movement, within the call's read budget. */
  movementRows(id: Id<'stockMovements'>): Promise<Row[]>;
  /** Inbound rows already brought back at an outbound movement's own cost. */
  reversalRows(originalId: Id<'stockMovements'>): Promise<Row[]>;
  /** Units earlier outbound reversals of an inbound movement took back, without `exceptId`'s. */
  undone(originalId: Id<'stockMovements'>, exceptId: Id<'stockMovements'>): Promise<number>;
  /** How many more rows, up to `rows`, this call can read and still leave room for the rest of its work. */
  readRoom(rows: number): number;
  insert(fields: LayerFields): Promise<Row>;
  patch(row: Row, fields: Partial<LayerFields>): Promise<void>;
  /** Rows this call may still fill or unlist, and the hand-off of the rest to a scheduled run dated `at`. */
  fillsLeft(): number;
  useFills(count: number): void;
  deferFill(branchId: Id<'branches'>, at: number): Promise<void>;
};

/** Writes a new row with its `listed` flag, and counts it. */
async function addRow(store: Store, values: ValuesState, fields: NewRow) {
  const row = await store.insert({ ...fields, listed: listedNow(fields, values) });
  tally(values, row, 1);
  return row;
}

/** Changes a row, keeping its `listed` flag and its item's counts in step. */
async function setRow(store: Store, values: ValuesState, row: Row, fields: Partial<NewRow>) {
  tally(values, row, -1);
  const listed = listedNow({ ...row, ...fields }, values);
  await store.patch(row, listed === row.listed ? fields : { ...fields, listed });
  tally(values, row, 1);
}

function freshValues(branchId: Id<'branches'>, variantId: Id<'productVariants'>, method: CostMethod): ValuesState {
  return { branchId, variantId, quantity: 0, value: 0, estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0, method, revision: 0 };
}

function valuesOf(row: Doc<'stockValues'>): ValuesState {
  const { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, estimatedRows, missingRows, lastCost, method, averageLog, averagePool, pending, revision } = row;
  return { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, estimatedRows, missingRows, lastCost, method, averageLog, averagePool, pending, revision };
}

async function writeValues(ctx: MutationCtx, values: ValuesState) {
  const { _id, ...fields } = values;
  const row = { ...fields, needsCost: fields.estimatedRows > 0 || fields.missingRows > 0, revision: fields.revision + 1 };
  reserveWrites(ctx, 1);
  if (_id) await ctx.db.patch('stockValues', _id, row);
  else values._id = await ctx.db.insert('stockValues', row);
  values.revision = row.revision;
}

const byOpenSign = (sign: 'stock' | 'deficit') => (row: Row) => sign === 'stock' ? row.remainingQty > 0 : row.remainingQty < 0;

const COST_ORDER: CostQuality[] = ['actual', 'estimated', 'missing'];

/**
 * Picks open rows of a sign until they cover `need`, at most `limit`: oldest first, or with `actualFirst` actual rows,
 * then estimated, then missing (each oldest first). `add` says when what it has seen covers the need: the live store
 * reads each cost in turn and stops there; the backfill's store offers every open row, oldest first, and by cost it
 * ignores the answer. Either way `rows` picks the same rows.
 */
function pickRows(sign: 'stock' | 'deficit', need: number, { limit = Number.POSITIVE_INFINITY, actualFirst = false, scan = Number.POSITIVE_INFINITY }: OpenRowsOptions) {
  const seen: Row[] = [];
  let covered = 0;
  let scanned = 0;
  return {
    add(row: Row) {
      scanned++;
      if (!byOpenSign(sign)(row)) return scanned >= scan;
      seen.push(row);
      covered += Math.abs(row.remainingQty);
      return covered >= need || seen.length >= limit || scanned >= scan;
    },
    rows() {
      const ordered = actualFirst ? COST_ORDER.flatMap(cost => seen.filter(row => row.cost === cost)) : seen;
      const picked: Row[] = [];
      let taken = 0;
      for (const row of ordered) {
        if (taken >= need || picked.length >= limit) break;
        picked.push(row);
        taken += Math.abs(row.remainingQty);
      }
      return picked;
    },
  };
}

const fillsUsed = new WeakMap<object, number>();
const fillsDeferred = new WeakMap<object, Set<string>>();
/** Sales a fill corrected in this transaction and not yet queued for a margin refresh (`queueFilledSales`). */
const filledSales = new WeakMap<object, Set<Id<'stockMovements'>>>();

/**
 * A sale's cost that becomes known later (a deficit filled) changes its margin. The fill only notes the sale, in memory
 * (no read, no write, so the fill budget is untouched); the call that filled queues one refresh for all of them when it
 * ends, which resolves the sales to their receipts in its own transaction.
 */
async function queueFilledSales(ctx: MutationCtx) {
  const sales = filledSales.get(ctx);
  if (!sales?.size) return;
  filledSales.delete(ctx);
  await queueSaleMargins(ctx, sales);
}

/** The live store: indexed reads per movement, writes as they happen. */
function liveStore(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod): Store {
  // Every reversal of a movement (each a return or a correction a person posted): past the read budget this throws, as
  // a share of what is left can't be priced from part of them.
  const reversalsOf = (originalId: Id<'stockMovements'>) => readRangeWithinBudget(ctx, ctx.db.query('stockMovements').withIndex('by_originalMovementId', q =>
    q.eq('originalMovementId', originalId)));
  const store: Store = {
    async values(branchId) {
      const row = await readStockValues(ctx, branchId, variantId);
      return row ? valuesOf(row) : freshValues(branchId, variantId, method);
    },
    saveValues: values => writeValues(ctx, values),
    async openRows(branchId, sign, need, options = {}) {
      const budget = readBudget(ctx);
      const pick = pickRows(sign, need, options);
      // By cost, one range per cost: actual rows are read first, however many older estimates are open.
      const ranges = options.actualFirst
        ? COST_ORDER.map(cost => ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_open_and_cost', q =>
          q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true).eq('cost', cost)))
        : [ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_open', q =>
          q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true))];
      ranges: for (const range of ranges) {
        budget.range();
        for await (const row of range) {
          budget.document(row);
          budget.assert();
          if (pick.add(row)) break ranges;
        }
      }
      return pick.rows();
    },
    listedRows: (branchId, limit) => stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_listed', q =>
      q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('listed', true)).take(limit)),
    async transitRows(lineId) {
      const rows = await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_transferLineId', q =>
        q.eq('transferLineId', lineId)).take(50));
      return rows.filter(row => row.scope === 'transit' && row.open && row.remainingQty > 0);
    },
    movement: id => stockRead(ctx, () => ctx.db.get('stockMovements', id)),
    row: id => stockRead(ctx, () => ctx.db.get('stockValuationLayers', id)),
    // Every row: a sale filled over many deliveries has a correction for each, and its cost is all of them. Past the
    // read budget this throws rather than price from part of a movement, as a whole sale or return can't be posted then.
    movementRows: id => readRangeWithinBudget(ctx, ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', id))),
    async reversalRows(originalId) {
      const reversals = await reversalsOf(originalId);
      const rows = await Promise.all(reversals.filter(row => row.delta > 0).map(row => store.movementRows(row._id)));
      return rows.flat().filter(row => BACK_SOURCES.has(row.source) && row.quantity > 0);
    },
    async undone(originalId, exceptId) {
      const reversals = await reversalsOf(originalId);
      return reversals.reduce((sum, row) => row.delta < 0 && row._id !== exceptId ? sum - row.delta : sum, 0);
    },
    readRoom(rows) {
      // A quarter of what is left (a layer row reads well under 1 KiB), so a return's other lines still have room. A
      // command's lines post together, so two may both see the same room: each still leaves three quarters, and the
      // budget's own check stays the hard stop.
      const budget = readBudget(ctx);
      const room = Math.min(budget.maxDocuments - budget.documents, (budget.maxBytes - budget.bytes) / 1_024, budget.maxRanges - budget.ranges > 10 ? Number.POSITIVE_INFINITY : 0);
      return Math.max(0, Math.min(rows, Math.floor(room / 4)));
    },
    async insert(fields) {
      reserveWrites(ctx, 1);
      const row = { ...fields, _id: await ctx.db.insert('stockValuationLayers', fields) };
      if (fields.source === 'correction' && fields.kind === 'sale' && fields.movementId) {
        const sales = filledSales.get(ctx) ?? new Set();
        filledSales.set(ctx, sales.add(fields.movementId));
      }
      return row;
    },
    async patch(row, fields) {
      Object.assign(row, fields);
      reserveWrites(ctx, 1);
      await ctx.db.patch('stockValuationLayers', row._id, fields);
    },
    fillsLeft: () => STOCK_FILLS_PER_CALL - (fillsUsed.get(ctx) ?? 0),
    useFills: count => { fillsUsed.set(ctx, (fillsUsed.get(ctx) ?? 0) + count); },
    async deferFill(branchId, at) {
      const deferred = fillsDeferred.get(ctx) ?? new Set<string>();
      fillsDeferred.set(ctx, deferred);
      if (deferred.has(`${branchId}:${variantId}`)) return;
      deferred.add(`${branchId}:${variantId}`);
      reserveWrites(ctx, 1);
      await ctx.scheduler.runAfter(0, internal.commerce.stockValuation.fillDeficits, { branchId, variantId, at });
    },
  };
  return store;
}

export type MemoryStore = Store & {
  /** Inserts every row in creation order (so FIFO order and links hold) and the running totals: one write each. */
  flush(): Promise<void>;
  /** The writes `flush` will make. */
  writes(): number;
  allValues(): ValuesState[];
  /** Every branch row the item has written at a branch, open or not. */
  allRows(branchId: Id<'branches'>): Row[];
  allOpen(branchId: Id<'branches'>): Row[];
  allListed(branchId: Id<'branches'>): Row[];
};

/**
 * The backfill's store for one item: nothing exists for it yet (live valuation skipped it), so rows live in memory
 * under temporary ids until `flush` writes each once in its final state. A replay that fails its check writes nothing.
 */
export function memoryStore(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod, movements: Movement[]): MemoryStore {
  const values = new Map<Id<'branches'>, ValuesState>();
  const rows: Row[] = [];
  const byId = new Map<Id<'stockValuationLayers'>, Row>();
  const open = new Map<Id<'branches'>, Row[]>();
  const listed = new Set<Row>();
  const transit = new Map<Id<'stockTransferLines'>, Row[]>();
  const byMovement = new Map<Id<'stockMovements'>, Row[]>();
  const reversals = new Map<Id<'stockMovements'>, Row[]>();
  const movementById = new Map(movements.map(movement => [movement._id, movement]));
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => map.set(key, [...map.get(key) ?? [], value]);
  // Creation order, as the live index reads listed rows (a row listed again after a return keeps its place).
  const listedAt = (branchId: Id<'branches'>) => rows.filter(row => listed.has(row) && row.branchId === branchId);
  return {
    async values(branchId) {
      if (!values.has(branchId)) values.set(branchId, freshValues(branchId, variantId, method));
      return values.get(branchId)!;
    },
    async saveValues() {},
    async openRows(branchId, sign, need, options = {}) {
      const pick = pickRows(sign, need, options);
      for (const row of open.get(branchId) ?? []) {
        if (row.open && pick.add(row) && !options.actualFirst) break;
      }
      return pick.rows();
    },
    listedRows: async (branchId, limit) => listedAt(branchId).slice(0, limit),
    transitRows: async lineId => (transit.get(lineId) ?? []).filter(row => row.open && row.remainingQty > 0),
    movement: async id => movementById.get(id) ?? null,
    row: async id => byId.get(id) ?? null,
    movementRows: async id => byMovement.get(id) ?? [],
    reversalRows: async originalId => reversals.get(originalId) ?? [],
    // Movements replay in creation order: an earlier reversal has its rows already.
    undone: async (originalId, exceptId) => movements.reduce((sum, row) =>
      row.originalMovementId === originalId && row.delta < 0 && row._id !== exceptId && byMovement.has(row._id) ? sum - row.delta : sum, 0),
    readRoom: rows => rows,
    async insert(fields) {
      const row = { ...fields, _id: `valuation-row-${rows.length}` as Id<'stockValuationLayers'> };
      rows.push(row);
      byId.set(row._id, row);
      if (row.movementId) push(byMovement, row.movementId, row);
      if (row.scope === 'branch' && row.open) push(open, row.branchId, row);
      if (row.listed) listed.add(row);
      if (row.scope === 'transit' && row.quantity >= 0 && row.transferLineId) push(transit, row.transferLineId, row);
      // As live reads them: the rows a reversal of an outbound movement brought back at its cost.
      const reversal = BACK_SOURCES.has(row.source) && row.quantity > 0 && row.movementId ? movementById.get(row.movementId) : undefined;
      if (reversal?.originalMovementId && reversal.delta > 0) push(reversals, reversal.originalMovementId, row);
      return row;
    },
    async patch(row, fields) {
      Object.assign(row, fields);
      if (row.scope === 'branch' && !row.open) open.set(row.branchId, (open.get(row.branchId) ?? []).filter(item => item !== row));
      if (row.listed) listed.add(row);
      else listed.delete(row);
    },
    fillsLeft: () => Number.POSITIVE_INFINITY,
    useFills() {},
    async deferFill() {},
    async flush() {
      reserveWrites(ctx, rows.length + values.size);
      const ids = new Map<Id<'stockValuationLayers'>, Id<'stockValuationLayers'>>();
      for (const { _id, linkedLayerId, ...fields } of rows) {
        const linked = linkedLayerId && ids.get(linkedLayerId);
        ids.set(_id, await ctx.db.insert('stockValuationLayers', { ...fields, ...(linked ? { linkedLayerId: linked } : {}) }));
      }
      for (const state of values.values()) await writeValues(ctx, state);
    },
    writes: () => rows.length + values.size,
    allValues: () => [...values.values()],
    allRows: branchId => rows.filter(row => row.scope === 'branch' && row.branchId === branchId),
    allOpen: branchId => (open.get(branchId) ?? []).filter(row => row.open),
    allListed: listedAt,
  };
}

/**
 * Takes up to `want` of the call's fills before any read, and `settle` hands back what went unused. A command posts
 * its lines together (a receipt's lines run under one Promise.all), so their reads interleave: a line that read the
 * budget, awaited, then used it would let every line see the whole budget.
 */
function claimFills(store: Store, want: number) {
  const claimed = Math.max(0, Math.min(want, store.fillsLeft()));
  store.useFills(claimed);
  return { claimed, settle: (used: number) => store.useFills(used - claimed) };
}

/**
 * Unlists rows whose estimate no longer counts (under moving average: every share, once the item runs out; after a
 * merge to FIFO: rows holding no units), within the call's budget; a scheduled run unlists the rest. At most the
 * item's listed rows can need it, so that is all it claims.
 */
async function unlistGone(store: Store, values: ValuesState, at: number) {
  const fills = claimFills(store, values.estimatedRows + values.missingRows);
  const rows = await store.listedRows(values.branchId, fills.claimed + 1);
  let done = 0;
  for (const row of rows) {
    if (listedNow(row, values)) continue;
    if (done >= fills.claimed) {
      await store.deferFill(values.branchId, at);
      break;
    }
    await setRow(store, values, row, {});
    done++;
  }
  fills.settle(done);
}

/** How many of an item's oldest listed rows each moving-average issue rechecks for a faded share. */
const FADED_CHECK_ROWS = 4;

/**
 * Moving average: a share fades with every issue, but a row's `listed` flag only changes when the row is written. So
 * each issue rechecks the item's oldest few listed rows (one bounded read; the oldest shares fade first) and unlists
 * those too small to move a satang, or an item that sells through many times its stock without running out would stay
 * flagged with nothing left to enter on Needs a cost.
 */
async function unlistFaded(store: Store, values: ValuesState) {
  const fills = claimFills(store, Math.min(FADED_CHECK_ROWS, values.estimatedRows + values.missingRows));
  if (fills.claimed === 0) return;
  let done = 0;
  for (const row of await store.listedRows(values.branchId, fills.claimed)) {
    if (listedNow(row, values)) continue;
    await setRow(store, values, row, {});
    done++;
  }
  fills.settle(done);
}

/**
 * Moving average: `quantity` units of the stock's `units` leave, and every unit's share shrinks with them. When the
 * item runs out every share is gone, and with them the last supplier return's pool.
 */
function shrinkShares(values: ValuesState, quantity: number, units: number) {
  const log = values.averageLog ?? 0;
  const emptied = quantity >= units;
  values.averageLog = emptied ? log + EMPTIED : log - Math.log1p(-quantity / units);
  if (emptied) values.averagePool = undefined;
}

/** The cost the next issued unit would get (FIFO: the oldest open row; average: the average), else the last known cost. */
async function currentCost(store: Store, values: ValuesState, method: CostMethod): Promise<(UnitCost & { cost: CostQuality }) | null> {
  const basis = averageBasis(values);
  if (basis.quantity > 0) {
    if (method === 'average') return { ...basis, cost: listedQuality(values) };
    const oldest = freeRows(values, await store.openRows(values.branchId, 'stock', 1 + reservedTotal(values).quantity)).find(row => row.remainingQty > 0);
    if (oldest) return { value: oldest.remainingValue, quantity: oldest.remainingQty, cost: oldest.cost };
  }
  return values.lastCost ? { ...values.lastCost, cost: 'actual' } : null;
}

const originTime = (origin: Origin) => 'movement' in origin ? origin.movement.createdAt : origin.at;

/** A branch row of the item for `origin`: the movement's id, kind and time, or kind `opening` at the balance's time. */
function rowFor(origin: Origin, values: ValuesState, fields: Pick<NewRow, 'quantity' | 'value' | 'cost' | 'source'> & Partial<NewRow>): NewRow {
  const from = 'movement' in origin
    ? { movementId: origin.movement._id, kind: origin.movement.kind, createdAt: origin.movement.createdAt }
    : { kind: 'opening' as const, createdAt: origin.at };
  return { scope: 'branch', branchId: values.branchId, variantId: values.variantId, ...from, remainingQty: 0, remainingValue: 0, open: false, ...fields };
}

/**
 * A changed company method takes effect per item on its next movement (and through the scheduled merge): open stock
 * rows merge into one balance row per cost quality, Odoo's empty-and-replenish without a change in value. The stock's
 * total is authoritative, so it is shared by quantity across the costed groups; units with no cost stay at none
 * unless they are all there is. Estimates still in a moving average after their own units left go into the merged
 * stock's cost, so it stays on Needs a cost until someone enters them. A new moving average starts a new blend: rows
 * from an earlier one have no share in it.
 */
async function followMethod(store: Store, values: ValuesState, method: CostMethod, at: number) {
  if (values.method === method) return;
  const rows = await store.openRows(values.branchId, 'stock', Number.POSITIVE_INFINITY);
  // Listed rows that are not open stock: estimates the average still holds after their own units left.
  const listedHere = (cost: CostQuality) => rows.filter(row => row.listed && row.cost === cost).length;
  const heldCost: CostQuality = values.method !== 'average' ? 'actual'
    : values.missingRows > listedHere('missing') ? 'missing' : values.estimatedRows > listedHere('estimated') ? 'estimated' : 'actual';
  values.method = method;
  values.averagePool = undefined;
  if (method === 'average') values.averageLog = (values.averageLog ?? 0) + EMPTIED;
  const groups = new Map<CostQuality, number>();
  let rowsValue = 0;
  for (const row of rows) {
    const cost = worstQuality(row.cost, heldCost);
    groups.set(cost, (groups.get(cost) ?? 0) + row.remainingQty);
    rowsValue += row.remainingValue;
    await setRow(store, values, row, { remainingQty: 0, remainingValue: 0, open: false });
  }
  const merged = COST_ORDER.filter(cost => groups.has(cost)).map(cost => ({ cost, quantity: groups.get(cost)! }));
  const units = merged.reduce((sum, group) => sum + group.quantity, 0);
  // The stock's value without deficits still waiting for the scheduled fill; else what the rows themselves hold.
  const held = heldStock(values);
  let left = units === held.quantity ? held.value : rowsValue;
  // Stock set aside for those deficits leaves at its own cost, so only the rest shares in a new average.
  const shared = units > 0 ? Math.max(0, averageBasis(values).quantity) / units : 0;
  const costed = merged.some(group => group.cost !== 'missing') ? merged.filter(group => group.cost !== 'missing') : merged;
  let leftUnits = costed.reduce((sum, group) => sum + group.quantity, 0);
  for (const group of merged) {
    let value = 0;
    if (costed.includes(group)) {
      value = proportionalValue(left, group.quantity, leftUnits);
      left -= value;
      leftUnits -= group.quantity;
    }
    await addRow(store, values, rowFor({ at }, values, {
      quantity: 0, value: 0, remainingQty: group.quantity, remainingValue: value, open: true, cost: group.cost, source: 'merge',
      costNow: { value, quantity: group.quantity }, ...averageShare(values, method, group.quantity * Math.min(1, shared)),
    }));
  }
  await unlistGone(store, values, at);
}

/**
 * Inbound: fill deficits first (correcting the issues that made them, Odoo's vacuum), then open a row for the rest. A
 * deficit that a fill closes takes the worst cost its fills came at. Past the call's fill budget the rest of the
 * deficits are left to a scheduled run (`pending`), and the inbound opens a row for what it didn't fill. While a
 * scheduled fill is pending, an inbound fills nothing itself: the stock before it fills the deficits first. Either
 * way, what the waiting deficits will take is set aside (`reserved`) at the inbound's own cost, as an uncapped fill
 * would have taken it, and has no share in a moving average.
 */
async function receive(store: Store, values: ValuesState, method: CostMethod, origin: Origin, quantity: number, pricing: Pricing) {
  let rest = { quantity, value: pricing.value };
  let corrections = 0;
  const at = originTime(origin);
  if (values.pending) await store.deferFill(values.branchId, at);
  else if (values.quantity < 0) {
    // Each deficit row holds at least one unit, so this fills at most the receipt's units or the item's shortfall,
    // whichever is less: the rest of the budget stays for other lines.
    const fills = claimFills(store, Math.min(quantity, -values.quantity));
    const found = await store.openRows(values.branchId, 'deficit', quantity, { limit: fills.claimed + 1 });
    const deficits = found.slice(0, fills.claimed);
    const plan = fillDeficits(deficits, { quantity, value: pricing.value });
    fills.settle(plan.fills.length);
    let filled = { quantity: 0, estimate: 0 };
    for (const fill of plan.fills) {
      const deficit = deficits[fill.index];
      const remainingQty = deficit.remainingQty + fill.quantity;
      const filledCost = worstQuality(deficit.filledCost ?? 'actual', pricing.cost);
      await setRow(store, values, deficit, {
        remainingQty, remainingValue: deficit.remainingValue - fill.estimate, open: remainingQty !== 0, filledCost,
        ...(remainingQty === 0 ? { cost: filledCost } : {}),
      });
      // The correction belongs to the original issue (its kind; none for a seeded deficit), dated when the cost became known.
      await addRow(store, values, {
        scope: 'branch', branchId: values.branchId, variantId: values.variantId,
        ...(deficit.movementId ? { movementId: deficit.movementId } : {}), kind: deficit.kind, createdAt: at,
        quantity: 0, value: fill.correction, remainingQty: 0, remainingValue: 0, open: false, cost: pricing.cost, source: 'correction',
        linkedLayerId: deficit._id,
      });
      corrections += fill.correction;
      filled = { quantity: filled.quantity + fill.quantity, estimate: filled.estimate + fill.estimate };
    }
    rest = plan.rest;
    if (found.length > deficits.length && rest.quantity > 0) {
      values.pending = { quantity: values.quantity + filled.quantity, value: values.value - filled.estimate, reserved: [] };
      await store.deferFill(values.branchId, at);
    }
  }
  const reserved = values.pending && rest.quantity > 0
    ? Math.min(rest.quantity, Math.max(0, -values.pending.quantity - reservedTotal(values).quantity)) : 0;
  const row = await addRow(store, values, rowFor(origin, values, {
    quantity, value: pricing.value, remainingQty: rest.quantity, remainingValue: rest.value, open: rest.quantity > 0,
    cost: pricing.cost, source: pricing.source, ...(pricing.linkedLayerId ? { linkedLayerId: pricing.linkedLayerId } : {}),
    ...averageShare(values, method, rest.quantity - reserved),
  }));
  if (values.pending && reserved > 0) {
    reserve(values.pending, { quantity: reserved, value: proportionalValue(rest.value, reserved, rest.quantity), cost: pricing.cost, at, layerIds: [row._id] });
  }
  values.quantity += quantity;
  values.value += pricing.value + corrections;
  if (pricing.cost === 'actual' && pricing.value > 0) values.lastCost = { value: pricing.value, quantity };
}

/**
 * Outbound: the covered units leave by method. FIFO drains open rows oldest first, past the units set aside for
 * deficits waiting for the scheduled fill (`freeRows`); moving average takes the average of the stock without those
 * units and still drains rows (each keeps its remaining units under moving average too), actual rows first so an
 * estimate stays in stock, and correctable, as long as it can. A reversal of an inbound row leaves from that row
 * first, at its current unit cost (under average: never more than the item's value). Units beyond on-hand become a
 * deficit row at the last known cost (missing when none is known). Returns the value taken, by cost quality.
 */
async function issue(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, original: Row | null) {
  const parts: Part[] = [];
  let covered = Math.min(quantity, Math.max(0, values.quantity));
  let taken = 0;
  let cost: CostQuality | undefined;
  if (covered > 0) {
    const basis = averageBasis(values);
    const quality = listedQuality(values);
    const first = original?.open && original.remainingQty > 0 && original.branchId === values.branchId ? original : null;
    // The original's own cost: its entered cost, else what it came in at, over the whole receipt.
    const rate = original ? receiptCost(original) ?? rowCost(original) : null;
    // FIFO leaves the set-aside units for the fill: past them, the rows read still hold the covered units.
    const aside = method === 'fifo' ? reservedTotal(values).quantity : 0;
    const rest = await store.openRows(values.branchId, 'stock', covered + aside, { actualFirst: method === 'average' });
    const rows = first ? [first, ...rest.filter(row => row._id !== first._id)] : rest;
    const plan = drainPlan(aside > 0 ? freeRows(values, rows) : rows, covered);
    // The original's row when the issue took from it (all of it may be set aside).
    const from = first && plan.takes[0]?.index === 0 ? first : null;
    // Never fail a sale over valuation: units the rows don't hold become a deficit. The backfill's check fails loudly.
    if (plan.quantity !== covered) console.error('Stock valuation rows do not cover the units on hand', movement.variantId, movement.branchId);
    covered = plan.quantity;
    const drained = new Map<CostQuality, Part>();
    let lastActual: UnitCost | undefined;
    for (const take of plan.takes) {
      const row = rows[take.index];
      const group = drained.get(row.cost) ?? { quantity: 0, value: 0, cost: row.cost };
      drained.set(row.cost, { ...group, quantity: group.quantity + take.quantity, value: group.value + take.value });
      // The row's own unit cost, not this take's rounded value.
      if (row.cost === 'actual' && row.remainingValue > 0) lastActual = { value: row.remainingValue, quantity: row.remainingQty };
      const remainingQty = row.remainingQty - take.quantity;
      await setRow(store, values, row, { remainingQty, remainingValue: row.remainingValue - take.value, open: remainingQty !== 0 });
    }
    if (covered > 0) {
      let emptied = false;
      if (method === 'fifo') {
        taken = plan.value;
        parts.push(...drained.values());
        cost = parts.reduce<CostQuality>((worst, part) => worstQuality(worst, part.cost), 'actual');
        if (lastActual) values.lastCost = lastActual;
      } else {
        emptied = covered >= basis.quantity;
        if (original && rate) {
          const want = valueAt(rate, covered);
          taken = emptied ? basis.value : Math.min(want, basis.value);
          cost = (first ?? original).cost;
          // Units returned at their own cost take their share of the average with them, nobody else's. More can go back
          // than the average still holds of the row (actual rows leave first): its share then turns negative, and its
          // estimate still counts, the other way.
          const units = blendedUnits(original, values) ?? 0;
          await setRow(store, values, original, { averageUnits: units - covered, averageAt: values.averageLog ?? 0 });
          // The stock left from before this return, uncapped: costs entered later for it re-apply the cap (`revalueLayer`).
          if (emptied) shrinkShares(values, covered, basis.quantity);
          else values.averagePool = { lin: basis.value - want, at: values.averageLog ?? 0, movementId: movement._id };
        } else {
          taken = averageIssue(basis, covered);
          cost = quality;
          if (cost === 'actual' && taken > 0) values.lastCost = { value: taken, quantity: covered };
          // Each average issue of q out of Q takes q/Q of every unit's share of the value.
          shrinkShares(values, covered, basis.quantity);
          if (!emptied) await unlistFaded(store, values);
        }
        // Under average every unit carries the blended cost, so the covered units are one part.
        parts.push({ quantity: covered, value: taken, cost });
      }
      // A reversal that found its original row open leaves from it; once that row is drained it goes by method.
      await addRow(store, values, rowFor({ movement }, values, {
        quantity: negative(covered), value: negative(taken), cost, source: from ? 'original' : 'method', ...(from ? { linkedLayerId: from._id } : {}),
      }));
      if (emptied) await unlistGone(store, values, movement.createdAt);
    }
  }
  const deficit = quantity - covered;
  let estimate = 0;
  if (deficit > 0) {
    const basis = values.lastCost;
    estimate = basis ? valueAt(basis, deficit) : 0;
    const deficitCost: CostQuality = basis ? 'estimated' : 'missing';
    await addRow(store, values, rowFor({ movement }, values, {
      quantity: negative(deficit), value: negative(estimate), remainingQty: negative(deficit), remainingValue: negative(estimate), open: true,
      cost: deficitCost, source: 'deficit',
    }));
    parts.push({ quantity: deficit, value: estimate, cost: deficitCost });
    cost = cost ? worstQuality(cost, deficitCost) : deficitCost;
    // Stock is still waiting to fill earlier deficits: this one joins them for the scheduled fill.
    if (values.pending) {
      values.pending = { ...values.pending, quantity: values.pending.quantity - deficit, value: values.pending.value - estimate };
      await store.deferFill(values.branchId, movement.createdAt);
    }
  }
  values.quantity -= quantity;
  values.value -= taken + estimate;
  if (values.quantity === 0 && values.value !== 0 && !values.pending) console.error('Stock valuation left value on zero units', movement.variantId, movement.branchId);
  return { value: taken + estimate, cost: cost ?? 'actual', parts };
}

/**
 * An outbound movement's parts: its units, and the inbound row they leave from first at that row's own cost (null: by
 * method). A reversal of an inbound movement leaves from its row at the same branch. A reversal of a customer return
 * (or another reversal of an outbound movement) first takes back the units the return put into stock, from the row it
 * made, past those earlier reversals of it took; units that only cancelled the sale's deficit never made stock, so they
 * leave like any issue, as they would have had the return never come. Units beyond on-hand go with the rest, so the
 * movement makes at most one deficit.
 */
async function outboundParts(store: Store, values: ValuesState, movement: ValuedMovement, quantity: number) {
  const byMethod = [{ quantity, original: null as Row | null }];
  if (!REVERSAL_OUT_KINDS.has(movement.kind) || !movement.originalMovementId) return byMethod;
  const original = await store.movement(movement.originalMovementId);
  if (!original || original.delta <= 0 || original.variantId !== movement.variantId) return byMethod;
  const rows = (await store.movementRows(original._id)).filter(row => row.scope === 'branch' && row.quantity > 0 && row.branchId === movement.branchId);
  if (!REVERSAL_IN_KINDS.has(original.kind)) return [{ quantity, original: rows[0] ?? null }];
  // The row that went into stock (`cancel` rows only closed the sale's deficit).
  const made = rows.filter(row => row.source !== 'cancel').pop();
  if (!made) return byMethod;
  const left = made.quantity - await store.undone(original._id, movement._id);
  const fromStock = Math.max(0, Math.min(quantity, left, values.quantity));
  if (fromStock === 0) return byMethod;
  return [{ quantity: fromStock, original: made }, ...(quantity > fromStock ? [{ quantity: quantity - fromStock, original: null }] : [])];
}

/**
 * An inbound reversal of an outbound movement (a customer return, units taken back, a corrected use) reverses that
 * movement at its own current cost, standard practice. Units still in its deficit never left: they cancel it at the
 * deficit's own estimate, with no correction, and fill no other deficit. While deficits wait for the scheduled fill,
 * the units of it the stock set aside will fill are filled first, as the uncapped inbound would have filled them, as far
 * as the call can read and fill (`fillCovered`). The rest come back at their share of what is left of the movement's
 * cost after its earlier reversals (`rest`, priced to go in like any inbound). Once the movement has no units in
 * deficit its cost stays put, so no share goes below zero. Null when no row values the original.
 */
async function reverseOutbound(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, original: Movement, quantity: number) {
  const prior = (await store.reversalRows(original._id)).reduce(
    (sum, row) => ({ quantity: sum.quantity + row.quantity, value: sum.value + row.value }), { quantity: 0, value: 0 });
  const rowsOf = async () => (await store.movementRows(original._id)).filter(row => row.scope === 'branch');
  let rows = await rowsOf();
  if (!rows.length) return null;
  const deficit = rows.find(row => row.source === 'deficit' && row.open && row.remainingQty < 0 && row.branchId === values.branchId);
  const back = { quantity: 0, value: 0 };
  const filled = Boolean(deficit && values.pending && await fillCovered(store, values, method, deficit));
  if (deficit) back.quantity = Math.min(quantity, Math.max(0, -deficit.remainingQty));
  if (deficit && back.quantity > 0) {
    const estimate = proportionalValue(deficit.remainingValue, back.quantity, -deficit.remainingQty);
    const remainingQty = deficit.remainingQty + back.quantity;
    // Cancelled units settle at their estimate, which stays in the movement's value (this reversal offsets it): the
    // deficit closes at that estimate's quality, as a fill closes at the quality of what filled it.
    const filledCost = worstQuality(deficit.filledCost ?? 'actual', deficit.cost);
    await setRow(store, values, deficit, {
      remainingQty, remainingValue: deficit.remainingValue - estimate, open: remainingQty !== 0, filledCost,
      ...(remainingQty === 0 ? { cost: filledCost } : {}),
    });
    back.value = negative(estimate);
    await addRow(store, values, rowFor({ movement }, values, {
      quantity: back.quantity, value: back.value, cost: deficit.cost, source: 'cancel', linkedLayerId: deficit._id,
    }));
    values.quantity += back.quantity;
    values.value += back.value;
    if (values.pending) {
      values.pending = { ...values.pending, quantity: values.pending.quantity + back.quantity, value: values.pending.value + back.value };
      // Past `fillCovered`'s bound the cancelled units may have had stock set aside for them: it is free again.
      trimReserved(values.pending);
    }
  }
  const rest = quantity - back.quantity;
  if (rest === 0) return { rest: null };
  // The fill wrote a correction on the original: read its rows again, as they are now.
  if (filled) rows = await rowsOf();
  const own = { quantity: -original.delta, value: negative(rows.reduce((sum, row) => sum + row.value, 0)) };
  const value = originalCostShare(own, { quantity: prior.quantity + back.quantity, value: prior.value + back.value }, rest);
  // What is left holds no estimate of a settled deficit (it came back, or its fills' corrections replaced it).
  const cost = rows.filter(row => row.source !== 'deficit' || row.open)
    .reduce<CostQuality>((worst, row) => worstQuality(worst, row.cost), 'actual');
  return { rest: { quantity: rest, pricing: { value, cost, source: 'original' as const, linkedLayerId: rows[0]._id } } };
}

/** At most this many open rows are read to find a reversal's deficit among those the set-aside stock will fill. */
const COVER_ROWS_MAX = 2_000;

/**
 * While deficits wait for the scheduled fill, the stock set aside fills them oldest first. This fills the units of
 * `deficit` that stock will fill (those past the older waiting deficits' units) now, from those same set-aside units,
 * as the uncapped inbound would have before a reversal came. It reads the waiting deficits only as far as the call
 * can, and fills only with a fill of the call's budget left: past either, the reversal just cancels its own deficit
 * (the stock set aside for those units is free again). Returns whether it filled any.
 *
 * The sale filled out of turn costs what an uncapped inbound would have made it, to the satang. Known limit: a deficit
 * still waiting ahead of it takes its share later, of a row those units have left, so it (and, under FIFO, stock left
 * in that row) can round a satang apart from the uncapped run. No value is lost: the shares still add up to the row's.
 */
async function fillCovered(store: Store, values: ValuesState, method: CostMethod, deficit: Row) {
  const reserved = reservedTotal(values).quantity;
  const scan = store.readRoom(COVER_ROWS_MAX);
  if (!values.pending || reserved <= 0 || scan <= 0) return false;
  const older = await store.openRows(values.branchId, 'deficit', reserved, { scan });
  const index = older.findIndex(row => row._id === deficit._id);
  if (index < 0) return false;
  const ahead = older.slice(0, index).map(row => -row.remainingQty);
  // Claimed before the fill, so lines posted together can't both take the call's last fill.
  const fills = claimFills(store, 1);
  if (!fills.claimed) return false;
  const part = takeReserved(values.pending, Math.min(-deficit.remainingQty, reserved - ahead.reduce((sum, units) => sum + units, 0)), ahead);
  fills.settle(part.quantity > 0 ? 1 : 0);
  if (part.quantity === 0) return false;
  await fillFromReserved(store, values, method, deficit, part, stockRows(store, values, method, part.quantity), ahead);
  return true;
}

/** A movement's inbound units and their prices: a reversal of an outbound one first settles that movement's deficit. */
async function inboundParts(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, hint: ValuationHint) {
  if (!hint.cost && REVERSAL_IN_KINDS.has(movement.kind) && movement.originalMovementId) {
    const original = await store.movement(movement.originalMovementId);
    if (original && original.delta < 0 && original.variantId === movement.variantId) {
      const reversed = await reverseOutbound(store, values, method, movement, original, quantity);
      if (reversed) return reversed.rest ? [reversed.rest] : [];
    }
  }
  return [{ quantity, pricing: await inboundPrice(store, values, method, movement, quantity, hint) }];
}

async function inboundPrice(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, hint: ValuationHint): Promise<Pricing> {
  const { kind } = movement;
  if (hint.cost) return { value: hint.cost.value, cost: 'actual', source: RECEIPT_KINDS.has(kind) ? 'receipt' : 'entered' };
  // Opening stock without a cost is missing until a person enters one.
  if (kind === 'opening') return { value: 0, cost: 'missing', source: 'entered' };
  const current = await currentCost(store, values, method);
  if (!current) return { value: 0, cost: 'missing', source: 'current' };
  // A receipt without a price (or anything without its own cost) is an estimate until the cost is entered.
  return { value: valueAt(current, quantity), cost: FOUND_KINDS.has(kind) ? current.cost : worstQuality('estimated', current.cost), source: 'current' };
}

/**
 * transfer_in: shares of the line's open transit rows, oldest first (one per cost quality the send took); the last
 * receipt takes what is left. Units no transit row holds (sent before valuation started) come in like found stock.
 */
async function fromTransit(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, lineId?: Id<'stockTransferLines'>) {
  const rows = lineId ? await store.transitRows(lineId) : [];
  const plan = drainPlan(rows, quantity);
  const parts: { quantity: number; pricing: Pricing }[] = [];
  for (const take of plan.takes) {
    const transit = rows[take.index];
    const remainingQty = transit.remainingQty - take.quantity;
    await setRow(store, values, transit, { remainingQty, remainingValue: transit.remainingValue - take.value, open: remainingQty > 0 });
    await addRow(store, values, rowFor({ movement }, values, {
      scope: 'transit', branchId: transit.branchId, transferLineId: lineId, quantity: negative(take.quantity), value: negative(take.value),
      cost: transit.cost, source: 'transfer', linkedLayerId: transit._id,
    }));
    parts.push({ quantity: take.quantity, pricing: { value: take.value, cost: transit.cost, source: 'transfer', linkedLayerId: transit._id } });
  }
  const unheld = quantity - plan.quantity;
  if (unheld > 0) parts.push({ quantity: unheld, pricing: await inboundPrice(store, values, method, movement, unheld, {}) });
  return parts;
}

/** transfer_short: what is left in the line's transit rows leaves as the in-transit loss. */
async function closeTransit(store: Store, movement: ValuedMovement, lineId?: Id<'stockTransferLines'>) {
  for (const transit of lineId ? await store.transitRows(lineId) : []) {
    await store.insert({
      scope: 'transit', branchId: transit.branchId, variantId: transit.variantId, transferLineId: lineId, movementId: movement._id,
      kind: movement.kind, createdAt: movement.createdAt, quantity: negative(transit.remainingQty), value: negative(transit.remainingValue),
      remainingQty: 0, remainingValue: 0, open: false, cost: transit.cost, source: 'transfer', linkedLayerId: transit._id, listed: false,
    });
    await store.patch(transit, { remainingQty: 0, remainingValue: 0, open: false });
  }
}

/** Value one movement: the rule table of the B1 spec (section 6.2). Zero-quantity movements write no row. */
export async function valueMovement(store: Store, method: CostMethod, movement: ValuedMovement, hint: ValuationHint) {
  const { kind, delta } = movement;
  if (kind === 'transfer_short') return closeTransit(store, movement, hint.transferLineId);
  if (delta === 0) return;
  const values = await store.values(movement.branchId);
  await followMethod(store, values, method, movement.createdAt);
  if (delta > 0) {
    const parts = kind === 'transfer_in'
      ? await fromTransit(store, values, method, movement, delta, hint.transferLineId)
      : await inboundParts(store, values, method, movement, delta, hint);
    for (const part of parts) await receive(store, values, method, { movement }, part.quantity, part.pricing);
  } else {
    const issued: Part[] = [];
    for (const part of await outboundParts(store, values, movement, -delta)) {
      issued.push(...(await issue(store, values, method, movement, part.quantity, part.original)).parts);
    }
    // The value sent goes into transit as it left: one row per cost quality, the part beyond on-hand included.
    for (const part of kind === 'transfer_out' && hint.transferLineId ? issued : []) {
      await addRow(store, values, rowFor({ movement }, values, {
        scope: 'transit', transferLineId: hint.transferLineId, quantity: part.quantity, value: part.value,
        remainingQty: part.quantity, remainingValue: part.value, open: true, cost: part.cost, source: 'transfer',
      }));
    }
  }
  await store.saveValues(values);
}

/**
 * An item's balance at a branch as one row at no cost (the backfill's start for an item it can't replay): stock is an
 * open `seed` row listed under Needs a cost; below zero is an open seed deficit the next inbound fills.
 */
export async function seedBalance(store: Store, values: ValuesState, method: CostMethod, onHand: number, at: number) {
  await addRow(store, values, rowFor({ at }, values, {
    quantity: 0, value: 0, remainingQty: onHand, remainingValue: 0, open: true, cost: 'missing', source: 'seed',
    ...(onHand > 0 ? { costNow: { value: 0, quantity: onHand } } : {}), ...averageShare(values, method, onHand),
  }));
  values.quantity += onHand;
}

type ValuationGate = { costing: Costing; progress: Doc<'stockValuationBackfill'> } | null;

/**
 * Whether valuation is on, read once per invocation however many movements it writes (a 50-line receipt reads the
 * settings once, not 50 times). Only start, the method change, the backfill and Resume write these rows, and none of
 * them writes a movement afterwards.
 */
const gates = new WeakMap<object, Promise<ValuationGate>>();

function valuationGate(ctx: QueryCtx) {
  let gate = gates.get(ctx);
  if (!gate) {
    gate = (async () => {
      const costing = (await settingsDocument(ctx))?.stockCosting;
      if (!costing?.startedAt) return null;
      const progress = await readValuationBackfill(ctx);
      return progress ? { costing, progress } : null;
    })();
    gates.set(ctx, gate);
  }
  return gate;
}

/** The transfer line a transfer leg's source key names (`transfer:<id>:out|in:…|short:<lineId>`). */
export function transferLineOf(ctx: QueryCtx, movement: Pick<Movement, 'kind' | 'sourceKey'>) {
  if (!['transfer_out', 'transfer_in', 'transfer_short'].includes(movement.kind) || !movement.sourceKey.startsWith('transfer:')) return undefined;
  return ctx.db.normalizeId('stockTransferLines', movement.sourceKey.slice(movement.sourceKey.lastIndexOf(':') + 1)) ?? undefined;
}

/** The receipt line a purchasing receipt movement's source key names (`purchasing:receipt:<lineId>`). */
export function receiptLineOf(ctx: QueryCtx, movement: Pick<Movement, 'sourceKey'>) {
  if (!movement.sourceKey.startsWith('purchasing:receipt:')) return undefined;
  return ctx.db.normalizeId('supplierReceiptLines', movement.sourceKey.slice('purchasing:receipt:'.length)) ?? undefined;
}

/**
 * The hook in `applyStockMovement`. Valuation off: one settings read per invocation. While the backfill runs, an
 * item it hasn't reached yet is skipped (the backfill replays its whole history), and the progress row it reads
 * makes the two conflict and retry rather than value a movement twice.
 */
export async function valueStockMovement(ctx: MutationCtx, movement: ValuedMovement, variant: Doc<'productVariants'>, cost?: { value: number }) {
  const gate = await valuationGate(ctx);
  if (!gate) return;
  const { costing, progress } = gate;
  if (progress.state !== 'done' && variant._creationTime > progress.throughCreationTime) return;
  const method = methodAt(costing, Date.now());
  await valueMovement(liveStore(ctx, variant._id, method), method, movement, { cost, transferLineId: transferLineOf(ctx, movement) });
  await queueFilledSales(ctx);
}

/**
 * Enter a cost for a listed row: revalue it in a linked row (Odoo's Adjust Valuation). FIFO: the row's units change
 * from what they hold to the new price. Moving average: the item's value moves by the change per unit (over the row's
 * whole cost) × the row's units still blended into it, which is what re-running the history with the right cost would
 * leave on hand, even when the row's own units are already issued, and negative after a return took back more than
 * its share; issued units keep their cost and flag either way. A row from before the last supplier return moves the
 * value through that return's pool, so the return is capped as a re-run would cap it, whatever order costs come in.
 * Two or more returns since the item last ran out are the limit: an earlier return's cap isn't redone, so the value
 * can differ from a re-run by what that return took past the stock's value (then or with the entered costs), shrunk
 * by later sales; it never goes below zero. A receipt correction counts as a return here (both are `REVERSAL_OUT_KINDS`),
 * so "return, then correction" replaces the pool too. Reversing a capped return is also inexact: the units come back at
 * what the return took, and the pool keeps its uncapped loss, so a cost entered later for a row from before the return
 * can leave the value short by what the return took past the stock's value (#300). Both errors last until the item runs out.
 *
 * Kept on purpose (#311): under FIFO, a cost entered for a row while units of it are set aside for waiting deficits
 * reaches those sales when the scheduled fill runs. Filled at once, they would have kept the row's estimate for good. The
 * stock's value is the same either way; only which sale carries the difference changes, and the entered cost is the
 * better one. Moving average fills them at the value set aside when the receipt came in, as an uncapped run would.
 */
export async function revalueLayer(ctx: MutationCtx, args: {
  layerId: Id<'stockValuationLayers'>; branchId: Id<'branches'>; price: { unitCost: number; pack?: PurchasePack }; actor: string; reason: string;
}) {
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) stockError('STOCK_VALUATION_NOT_STARTED', 'Start valuation first.');
  const found = await stockRead(ctx, () => ctx.db.get('stockValuationLayers', args.layerId));
  if (!found || found.scope !== 'branch' || found.branchId !== args.branchId) stockError('STOCK_COST_ROW_NOT_FOUND', 'This cost row was not found in the selected branch.');
  const method = methodAt(costing, Date.now());
  const store = liveStore(ctx, found.variantId, method);
  const values = await store.values(found.branchId);
  const now = Date.now();
  await followMethod(store, values, method, now);
  // A merge may have just closed the row into a new one: read it as it is now.
  const row = await stockRead(ctx, () => ctx.db.get('stockValuationLayers', args.layerId));
  if (!row || row.cost === 'actual') stockError('STOCK_COST_NOT_NEEDED', 'This cost was already entered. Reload the list.');
  if (!row.listed) stockError('STOCK_COST_LIST_CHANGED', 'The list changed. Reload.');
  const was = rowCost(row);
  if (!was || was.quantity <= 0) throw new Error('A listed row has no units to price'); // invariant-only: listed rows hold units or a cost
  // A pack price rounds half up over the pack size, the same rule purchasing values packs by (#296).
  const priced = ledgerValue(purchaseValue(was.quantity, args.price).value);
  if (!priced) stockError('INVALID_STOCK_COST', 'Enter a cost of zero or more.');
  // A row with no share (all its units set aside for deficits, filled at its estimate) moves nothing under average.
  const units = method === 'average' ? blendedUnits(row, values) ?? 0 : undefined;
  // The row's whole cost, so the change per unit doesn't rest on a rounded remainder of a few units.
  const own = receiptCost(row) ?? was;
  const ownPriced = ledgerValue(purchaseValue(own.quantity, args.price).value);
  if (!ownPriced) stockError('INVALID_STOCK_COST', 'Enter a cost of zero or more.');
  let delta = units === undefined ? priced.value - was.value : Math.round(((ownPriced.value - own.value) * units) / own.quantity);
  // A supplier return under average takes its own cost but never more than the stock is worth. A re-run with this
  // cost would cap the last return against the stock it had then: so a row from before that return moves the pool
  // (that stock, uncapped) and the value by what it moves max(0, pool). Rows that came in after it move linearly.
  const pool = units === undefined ? undefined : values.averagePool;
  if (pool && row.afterReturn !== pool.movementId) {
    const log = values.averageLog ?? 0;
    const before = pool.lin * Math.exp(pool.at - log);
    const after = before + delta;
    delta = Math.round(Math.max(0, after)) - Math.round(Math.max(0, before));
    values.averagePool = { ...pool, lin: after, at: log };
  }
  // A safety net for what the pool can't redo (an earlier return's cap, rounding): never below zero.
  if (units !== undefined) {
    const basis = averageBasis(values);
    if (basis.quantity > 0) delta = Math.max(delta, -basis.value);
  }
  await addRow(store, values, {
    scope: 'branch', branchId: row.branchId, variantId: row.variantId,
    ...(row.movementId ? { movementId: row.movementId, kind: row.kind } : { kind: 'opening' as const }), createdAt: now,
    quantity: 0, value: delta, remainingQty: 0, remainingValue: 0, open: false, cost: 'actual', source: 'revaluation',
    linkedLayerId: row._id, actor: args.actor, reason: args.reason,
  });
  values.value += delta;
  if (ownPriced.value > 0) values.lastCost = { value: ownPriced.value, quantity: own.quantity };
  await setRow(store, values, row, {
    remainingValue: row.remainingQty > 0 ? priced.value : 0, cost: 'actual', costNow: { value: ownPriced.value, quantity: own.quantity },
  });
  await store.saveValues(values);
  return { revaluation: delta, units: row.remainingQty };
}

/** The scheduled merge after an approved method change: one item and branch at a time, through the same rule. */
export async function mergeForMethod(ctx: MutationCtx, row: Doc<'stockValues'>) {
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) return;
  const method = methodAt(costing, Date.now());
  if (row.method === method) return;
  const store = liveStore(ctx, row.variantId, method);
  const values = valuesOf(row);
  await followMethod(store, values, method, Date.now());
  await store.saveValues(values);
}

/** Sets stock aside for the waiting deficits; past `RESERVED_PARTS_MAX` parts it folds into the last one. */
function reserve(pending: Pending, part: Reserved) {
  const last = pending.reserved[pending.reserved.length - 1];
  if (pending.reserved.length < RESERVED_PARTS_MAX) {
    pending.reserved.push(part);
    return;
  }
  pending.reserved[pending.reserved.length - 1] = {
    quantity: last.quantity + part.quantity, value: last.value + part.value, cost: worstQuality(last.cost, part.cost),
    at: Math.max(last.at, part.at), layerIds: [...last.layerIds, ...part.layerIds].slice(0, RESERVED_ROWS_MAX),
  };
}

/** Keeps the stock set aside to what the waiting deficits can still take: the newest parts give back the rest. */
function trimReserved(pending: Pending) {
  let extra = pending.reserved.reduce((sum, part) => sum + part.quantity, 0) + pending.quantity;
  while (extra > 0 && pending.reserved.length) {
    const last = pending.reserved[pending.reserved.length - 1];
    const units = Math.min(extra, last.quantity);
    if (units === last.quantity) pending.reserved.pop();
    else pending.reserved[pending.reserved.length - 1] = { ...last, quantity: last.quantity - units, value: last.value - proportionalValue(last.value, units, last.quantity) };
    extra -= units;
  }
}

/** Takes up to `quantity` units off the front of the set-aside stock, part by part (each part's last unit exact). */
function takeParts(pending: Pending, quantity: number) {
  const parts: Reserved[] = [];
  let left = quantity;
  while (left > 0 && pending.reserved.length) {
    const part = pending.reserved[0];
    const units = Math.min(left, part.quantity);
    const value = proportionalValue(part.value, units, part.quantity);
    parts.push({ ...part, quantity: units, value });
    left -= units;
    if (units === part.quantity) pending.reserved.shift();
    else pending.reserved[0] = { ...part, quantity: part.quantity - units, value: part.value - value };
  }
  return parts;
}

/**
 * Takes up to `quantity` units of the set-aside stock, oldest first, past the units of each older deficit in `ahead`
 * (which stay, to fill them): their value (each part's last unit exact), worst cost, latest time and the rows that hold
 * them. The units ahead are counted one deficit at a time, as they would fill, so the shares round as they would in turn.
 */
function takeReserved(pending: Pending, quantity: number, ahead: readonly number[] = []) {
  const kept: Reserved[] = [];
  for (const piece of ahead.flatMap(units => takeParts(pending, units))) {
    const last = kept[kept.length - 1];
    // Pieces of one part stay one part (they share its list of rows): one per deficit would outgrow the running total.
    if (last?.layerIds === piece.layerIds) kept[kept.length - 1] = { ...last, quantity: last.quantity + piece.quantity, value: last.value + piece.value };
    else kept.push(piece);
  }
  const parts = takeParts(pending, quantity);
  pending.reserved.unshift(...kept);
  // A part split around the take is one more part: past the most, the newest folds into the one before.
  if (pending.reserved.length > RESERVED_PARTS_MAX) reserve(pending, pending.reserved.pop()!);
  return {
    quantity: parts.reduce((sum, part) => sum + part.quantity, 0),
    value: parts.reduce((sum, part) => sum + part.value, 0),
    cost: parts.reduce<CostQuality>((worst, part) => worstQuality(worst, part.cost), 'actual'),
    at: parts.reduce((latest, part) => Math.max(latest, part.at), 0),
    layerIds: parts.flatMap(part => part.layerIds),
  };
}

type StockRows = { row(id: Id<'stockValuationLayers'>): Promise<Row | null>; others(): Promise<Row[]> };

/**
 * The stock rows fills from set-aside stock drain, one object per row, so a row drained for one deficit shows what it
 * has left to the next: by id, and other open stock covering `need` (FIFO oldest first, past the units set aside;
 * average actual rows first).
 */
function stockRows(store: Store, values: ValuesState, method: CostMethod, need: number): StockRows {
  const aside = method === 'fifo' ? reservedTotal(values).quantity : 0;
  const byId = new Map<Id<'stockValuationLayers'>, Row>();
  const known = (row: Row) => byId.get(row._id) ?? (byId.set(row._id, row), row);
  let others: Row[] | null = null;
  return {
    async row(id) {
      const found = byId.get(id) ?? await store.row(id);
      return found ? known(found) : null;
    },
    async others() {
      others ??= (await store.openRows(values.branchId, 'stock', need + aside, { actualFirst: method === 'average' })).map(known);
      return others;
    },
  };
}

/**
 * Fills a waiting deficit from stock set aside for it, as the uncapped inbound would have: from the rows that set the
 * units aside first (the inbound filled from its own units), then other stock, when something else took those units
 * meanwhile; at that inbound's own cost under moving average (FIFO takes the rows' own costs, oldest first), with a
 * correction on the original issue dated when the cost became known (the inbound's time, or the issue's own if later).
 * Under FIFO a row's units go to the waiting deficits in turn: `part` (already off the set-aside stock) is the units
 * past those still set aside for the older deficits (`ahead`: each one's units), at the share the uncapped inbound gave
 * them, and the units after it stay for the deficits after it (`freeRows`). Once its rows no longer hold it, it drains
 * other stock past every unit still set aside.
 */
async function fillFromReserved(store: Store, values: ValuesState, method: CostMethod, deficit: Row, part: ReturnType<typeof takeReserved>, rows: StockRows, ahead: readonly number[] = []) {
  const own: Row[] = [];
  for (const id of new Set(part.layerIds)) {
    const row = await rows.row(id);
    if (row && row.scope === 'branch' && row.branchId === values.branchId && row.open && row.remainingQty > 0) own.push(row);
  }
  const free = (list: Row[], turns?: readonly number[]) => method === 'fifo' ? freeRows(values, list, turns) : list;
  let from = own;
  let view = free(own, ahead);
  if (free(own).reduce((sum, row) => sum + row.remainingQty, 0) < part.quantity) {
    from = [...own, ...(await rows.others()).filter(row => !own.includes(row))];
    view = free(from);
  }
  const plan = drainPlan(view, part.quantity);
  if (plan.quantity !== part.quantity) console.error('Stock valuation rows do not hold the stock set aside for deficits', values.variantId, values.branchId);
  let cost: CostQuality = method === 'average' ? part.cost : 'actual';
  for (const take of plan.takes) {
    const row = from[take.index];
    if (method === 'fifo') cost = worstQuality(cost, row.cost);
    const remainingQty = row.remainingQty - take.quantity;
    await setRow(store, values, row, { remainingQty, remainingValue: row.remainingValue - take.value, open: remainingQty !== 0 });
  }
  const value = method === 'average' ? part.value : plan.value;
  const estimate = proportionalValue(deficit.remainingValue, part.quantity, -deficit.remainingQty);
  const correction = 0 - value - estimate;
  const remainingQty = deficit.remainingQty + part.quantity;
  const filledCost = worstQuality(deficit.filledCost ?? 'actual', cost);
  await setRow(store, values, deficit, {
    remainingQty, remainingValue: deficit.remainingValue - estimate, open: remainingQty !== 0, filledCost,
    ...(remainingQty === 0 ? { cost: filledCost } : {}),
  });
  await addRow(store, values, {
    scope: 'branch', branchId: values.branchId, variantId: values.variantId, ...(deficit.movementId ? { movementId: deficit.movementId } : {}),
    kind: deficit.kind, createdAt: Math.max(part.at, deficit.createdAt), quantity: 0, value: correction, remainingQty: 0, remainingValue: 0,
    open: false, cost, source: 'correction', linkedLayerId: deficit._id,
  });
  values.value += correction;
  values.pending!.quantity += part.quantity;
  values.pending!.value -= estimate;
}

/**
 * The scheduled run after an inbound or an emptying went past its budget: unlist rows whose estimate is gone, then
 * fill the waiting deficits, oldest first, from the stock set aside for them (`fillFromReserved`). Returns whether it
 * used its whole budget (so more may remain).
 */
export async function fillPendingDeficits(ctx: MutationCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, at: number) {
  const gate = await valuationGate(ctx);
  if (!gate) return false;
  const method = methodAt(gate.costing, Date.now());
  const store = liveStore(ctx, variantId, method);
  const values = await store.values(branchId);
  const before = JSON.stringify(values);
  await followMethod(store, values, method, at);
  await unlistGone(store, values, at);
  const pending = values.pending;
  const available = pending ? reservedTotal(values).quantity : 0;
  const deficits = available > 0 ? await store.openRows(branchId, 'deficit', available, { limit: Math.max(0, store.fillsLeft()) }) : [];
  const owed = deficits.reduce((sum, row) => sum - row.remainingQty, 0);
  const rows = stockRows(store, values, method, Math.min(owed, available));
  let filledRows = 0;
  for (const deficit of pending ? deficits : []) {
    const part = takeReserved(pending!, -deficit.remainingQty);
    if (part.quantity === 0) break;
    await fillFromReserved(store, values, method, deficit, part, rows);
    filledRows++;
  }
  store.useFills(filledRows);
  const more = store.fillsLeft() <= 0;
  // Nothing more to fill (no deficit left, or no stock set aside for one): what is left is an ordinary deficit.
  if (!more) values.pending = undefined;
  if (JSON.stringify(values) !== before) await store.saveValues(values);
  await queueFilledSales(ctx);
  return more;
}
