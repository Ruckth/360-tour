// invariant-only: plain Errors here are broken valuation invariants, which must fail loudly; refusals use ConvexError.
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { purchaseValue, type PurchasePack } from '../../shared/commerce/stock';
import {
  averageIssue, averageQuality, drainPlan, fillDeficits, ledgerValue, methodAt, originalCostShare, proportionalValue,
  valueAt, worstQuality, type CostMethod, type CostQuality, type UnitCost,
} from '../../shared/commerce/stockCost';
import type { CommerceSettings } from '../validators';
import { settingsDocument } from './readSettings';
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
  lastCost?: UnitCost; method: CostMethod; averageLog?: number; pending?: { quantity: number; value: number }; revision: number;
};
type Pricing = { value: number; cost: CostQuality; source: Source; linkedLayerId?: Id<'stockValuationLayers'> };
type Part = { quantity: number; value: number; cost: CostQuality };
/** Whose value effect a row records: a movement, or the item's balance itself (a seed or a method merge). */
type Origin = { movement: ValuedMovement } | { at: number };

const RECEIPT_KINDS = new Set<Kind>(['purchase_receipt', 'direct_receipt']);
/** Units that turn up (a count or lot surplus, found units) come in at the current cost, Odoo's standard_price. */
const FOUND_KINDS = new Set<Kind>(['adjust', 'count', 'lot_adjustment']);
/** Inbound movements that undo an outbound one: they come back at the original's own cost. */
const REVERSAL_IN_KINDS = new Set<Kind>(['return', 'taken_back', 'correction']);
/** Outbound movements that undo an inbound one: they leave from the original's row first. */
const REVERSAL_OUT_KINDS = new Set<Kind>(['correction', 'supplier_return']);
/** Rows one invocation fills (deficits) or unlists; the rest go to a scheduled run, so no call writes too much. */
const FILLS_PER_CALL = 500;
/** An item that runs out under moving average: every earlier unit's share is gone (e^−1000 is 0). */
const EMPTIED = 1000;

/** `-value` without a negative zero: a row worth nothing is stored as 0. */
const negative = (value: number) => 0 - value;

/** A row's units still blended into its item's moving-average value (see `averageUnits` in the schema). */
function blendedUnits(row: Pick<LayerFields, 'averageUnits' | 'averageAt'>, values: ValuesState) {
  if (row.averageUnits === undefined) return undefined;
  return row.averageUnits * Math.exp((row.averageAt ?? 0) - (values.averageLog ?? 0));
}

const averageShare = (values: ValuesState, method: CostMethod, units: number) =>
  method === 'average' && units > 0 ? { averageUnits: units, averageAt: values.averageLog ?? 0 } : {};

/**
 * Whether a row belongs on Needs a cost: a branch stock row whose cost isn't actual while its estimate still counts in
 * the value. FIFO: while it holds units (issued units take their estimate with them). Moving average: also after its
 * units are issued, while its share of the blended value lasts, which is until the item runs out.
 */
function listedNow(row: Pick<LayerFields, 'scope' | 'cost' | 'remainingQty' | 'averageUnits' | 'averageAt'>, values: ValuesState) {
  if (row.scope !== 'branch' || row.cost === 'actual' || row.remainingQty < 0) return false;
  return row.remainingQty > 0 || (values.method === 'average' && (blendedUnits(row, values) ?? 0) > 0);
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

/** What an average issue takes from: the item's stock, without deficits still waiting for the scheduled fill. */
function averageBasis(values: ValuesState) {
  return values.pending
    ? { quantity: values.quantity - values.pending.quantity, value: values.value - values.pending.value }
    : { quantity: values.quantity, value: values.value };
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

type OpenRowsOptions = {
  /** At most this many rows. */
  limit?: number;
  /** Actual rows first, then the rest (each oldest first): moving average keeps estimates in stock longest. */
  actualFirst?: boolean;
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
  movementRows(id: Id<'stockMovements'>): Promise<Row[]>;
  /** Inbound rows already brought back at an outbound movement's own cost. */
  reversalRows(originalId: Id<'stockMovements'>): Promise<Row[]>;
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
  const { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, estimatedRows, missingRows, lastCost, method, averageLog, pending, revision } = row;
  return { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, estimatedRows, missingRows, lastCost, method, averageLog, pending, revision };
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

/** Picks open rows of a sign until they cover `need` (actual ones first when asked), at most `limit`. */
function pickRows(sign: 'stock' | 'deficit', need: number, { limit = Number.POSITIVE_INFINITY, actualFirst = false }: OpenRowsOptions) {
  const rows: Row[] = [];
  const later: Row[] = [];
  let covered = 0;
  return {
    /** Takes a row; returns true once enough are taken. */
    add(row: Row) {
      if (!byOpenSign(sign)(row)) return false;
      if (actualFirst && row.cost !== 'actual') {
        later.push(row);
        return false;
      }
      rows.push(row);
      covered += Math.abs(row.remainingQty);
      return covered >= need || rows.length >= limit;
    },
    rows: () => [...rows, ...later].slice(0, limit),
  };
}

const fillsUsed = new WeakMap<object, number>();
const fillsDeferred = new WeakMap<object, Set<string>>();

/** The live store: indexed reads per movement, writes as they happen. */
function liveStore(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod): Store {
  const store: Store = {
    async values(branchId) {
      const row = await readStockValues(ctx, branchId, variantId);
      return row ? valuesOf(row) : freshValues(branchId, variantId, method);
    },
    saveValues: values => writeValues(ctx, values),
    async openRows(branchId, sign, need, options = {}) {
      const budget = readBudget(ctx);
      budget.range();
      const pick = pickRows(sign, need, options);
      for await (const row of ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_open', q =>
        q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true))) {
        budget.document(row);
        budget.assert();
        if (pick.add(row)) break;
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
    movementRows: id => stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', id)).take(100)),
    async reversalRows(originalId) {
      const reversals = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_originalMovementId', q =>
        q.eq('originalMovementId', originalId)).take(100));
      const rows = await Promise.all(reversals.filter(row => row.delta > 0).map(row => store.movementRows(row._id)));
      return rows.flat().filter(row => row.source === 'original' && row.quantity > 0);
    },
    async insert(fields) {
      reserveWrites(ctx, 1);
      return { ...fields, _id: await ctx.db.insert('stockValuationLayers', fields) };
    },
    async patch(row, fields) {
      Object.assign(row, fields);
      reserveWrites(ctx, 1);
      await ctx.db.patch('stockValuationLayers', row._id, fields);
    },
    fillsLeft: () => FILLS_PER_CALL - (fillsUsed.get(ctx) ?? 0),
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
  const listedAt = (branchId: Id<'branches'>) => [...listed].filter(row => row.branchId === branchId);
  return {
    async values(branchId) {
      if (!values.has(branchId)) values.set(branchId, freshValues(branchId, variantId, method));
      return values.get(branchId)!;
    },
    async saveValues() {},
    async openRows(branchId, sign, need, options = {}) {
      const pick = pickRows(sign, need, options);
      for (const row of open.get(branchId) ?? []) {
        if (row.open && pick.add(row)) break;
      }
      return pick.rows();
    },
    listedRows: async (branchId, limit) => listedAt(branchId).slice(0, limit),
    transitRows: async lineId => (transit.get(lineId) ?? []).filter(row => row.open && row.remainingQty > 0),
    movement: async id => movementById.get(id) ?? null,
    movementRows: async id => byMovement.get(id) ?? [],
    reversalRows: async originalId => reversals.get(originalId) ?? [],
    async insert(fields) {
      const row = { ...fields, _id: `valuation-row-${rows.length}` as Id<'stockValuationLayers'> };
      rows.push(row);
      byId.set(row._id, row);
      if (row.movementId) push(byMovement, row.movementId, row);
      if (row.scope === 'branch' && row.open) push(open, row.branchId, row);
      if (row.listed) listed.add(row);
      if (row.scope === 'transit' && row.quantity >= 0 && row.transferLineId) push(transit, row.transferLineId, row);
      const linked = row.linkedLayerId && byId.get(row.linkedLayerId);
      if (row.source === 'original' && row.quantity > 0 && linked && linked.movementId) push(reversals, linked.movementId, row);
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
    allOpen: branchId => (open.get(branchId) ?? []).filter(row => row.open),
    allListed: listedAt,
  };
}

/**
 * Unlists rows whose estimate no longer counts (under moving average: every share, once the item runs out; after a
 * merge to FIFO: rows holding no units), within the call's budget; a scheduled run unlists the rest.
 */
async function unlistGone(store: Store, values: ValuesState, at: number) {
  const budget = store.fillsLeft();
  const rows = await store.listedRows(values.branchId, Number.isFinite(budget) ? Math.max(0, budget) + 1 : Number.POSITIVE_INFINITY);
  let done = 0;
  for (const row of rows) {
    if (listedNow(row, values)) continue;
    if (done >= budget) {
      await store.deferFill(values.branchId, at);
      break;
    }
    await setRow(store, values, row, {});
    done++;
  }
  store.useFills(done);
  return done;
}

/** Moving average: `quantity` units of the stock's `units` leave, and every unit's share shrinks with them. */
function shrinkShares(values: ValuesState, quantity: number, units: number) {
  const log = values.averageLog ?? 0;
  values.averageLog = quantity >= units ? log + EMPTIED : log - Math.log1p(-quantity / units);
  return quantity >= units;
}

/** The cost the next issued unit would get (FIFO: the oldest open row; average: the average), else the last known cost. */
async function currentCost(store: Store, values: ValuesState, method: CostMethod): Promise<(UnitCost & { cost: CostQuality }) | null> {
  const basis = averageBasis(values);
  if (basis.quantity > 0) {
    if (method === 'average') return { ...basis, cost: listedQuality(values) };
    const [oldest] = await store.openRows(values.branchId, 'stock', 1);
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

const QUALITY_ORDER: CostQuality[] = ['actual', 'estimated', 'missing'];

/**
 * A changed company method takes effect per item on its next movement (and through the scheduled merge): open stock
 * rows merge into one balance row per cost quality, Odoo's empty-and-replenish without a change in value. The stock's
 * total is authoritative, so it is shared by quantity across the costed groups; units with no cost stay at none
 * unless they are all there is. Estimates still in a moving average after their own units left go into the merged
 * stock's cost, so it stays on Needs a cost until someone enters them.
 */
async function followMethod(store: Store, values: ValuesState, method: CostMethod, at: number) {
  if (values.method === method) return;
  const rows = await store.openRows(values.branchId, 'stock', Number.POSITIVE_INFINITY);
  const held = values.method === 'average' ? (await store.listedRows(values.branchId, FILLS_PER_CALL)).filter(row => row.remainingQty === 0) : [];
  const heldCost = held.reduce<CostQuality>((worst, row) => worstQuality(worst, row.cost), 'actual');
  values.method = method;
  values.averageLog = method === 'average' ? values.averageLog ?? 0 : undefined;
  const groups = new Map<CostQuality, number>();
  let rowsValue = 0;
  for (const row of rows) {
    const cost = worstQuality(row.cost, heldCost);
    groups.set(cost, (groups.get(cost) ?? 0) + row.remainingQty);
    rowsValue += row.remainingValue;
    await setRow(store, values, row, { remainingQty: 0, remainingValue: 0, open: false });
  }
  const merged = QUALITY_ORDER.filter(cost => groups.has(cost)).map(cost => ({ cost, quantity: groups.get(cost)! }));
  const units = merged.reduce((sum, group) => sum + group.quantity, 0);
  // The stock's value without deficits still waiting for the scheduled fill; else what the rows themselves hold.
  const basis = averageBasis(values);
  let left = units === basis.quantity ? basis.value : rowsValue;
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
      costNow: { value, quantity: group.quantity }, ...averageShare(values, method, group.quantity),
    }));
  }
  await unlistGone(store, values, at);
}

/**
 * Inbound: fill deficits first (correcting the issues that made them, Odoo's vacuum), then open a row for the rest. A
 * deficit that a fill closes takes the worst cost its fills came at. Past the call's fill budget the rest of the
 * deficits are left to a scheduled run (`pending`), and the inbound opens a row for what it didn't fill. While a
 * scheduled fill is pending, an inbound fills nothing: the stock before it fills the deficits first.
 */
async function receive(store: Store, values: ValuesState, method: CostMethod, origin: Origin, quantity: number, pricing: Pricing) {
  let rest = { quantity, value: pricing.value };
  let corrections = 0;
  const at = originTime(origin);
  if (values.pending) await store.deferFill(values.branchId, at);
  else if (values.quantity < 0) {
    const allowed = Math.max(0, store.fillsLeft());
    const found = await store.openRows(values.branchId, 'deficit', quantity, { limit: allowed + 1 });
    const deficits = found.slice(0, allowed);
    const plan = fillDeficits(deficits, { quantity, value: pricing.value });
    store.useFills(plan.fills.length);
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
      values.pending = { quantity: values.quantity + filled.quantity, value: values.value - filled.estimate };
      await store.deferFill(values.branchId, at);
    }
  }
  await addRow(store, values, rowFor(origin, values, {
    quantity, value: pricing.value, remainingQty: rest.quantity, remainingValue: rest.value, open: rest.quantity > 0,
    cost: pricing.cost, source: pricing.source, ...(pricing.linkedLayerId ? { linkedLayerId: pricing.linkedLayerId } : {}),
    ...averageShare(values, method, rest.quantity),
  }));
  values.quantity += quantity;
  values.value += pricing.value + corrections;
  if (pricing.cost === 'actual' && pricing.value > 0) values.lastCost = { value: pricing.value, quantity };
}

/**
 * Outbound: the covered units leave by method. FIFO drains open rows oldest first; moving average takes the average
 * of the stock and still drains rows (as Odoo keeps remaining_qty for AVCO), actual rows first so an estimate stays in
 * stock, and correctable, as long as it can. A reversal of an inbound row leaves from that row first, at its current
 * unit cost (under average: never more than the item's value). Units beyond on-hand become a deficit row at the last
 * known cost (missing when none is known). Returns the value taken, by cost quality.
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
    // The original's own cost now: what its open row holds, else its entered cost, else what it came in at.
    const rate = original ? rowCost(original) : null;
    const rest = await store.openRows(values.branchId, 'stock', covered, { actualFirst: method === 'average' });
    const rows = first ? [first, ...rest.filter(row => row._id !== first._id)] : rest;
    const plan = drainPlan(rows, covered);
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
          taken = emptied ? basis.value : Math.min(valueAt(rate, covered), basis.value);
          cost = (first ?? original).cost;
          // Units returned at their own cost take their share of the average with them, nobody else's.
          const units = blendedUnits(original, values);
          if (units !== undefined) await setRow(store, values, original, { averageUnits: Math.max(0, units - covered), averageAt: values.averageLog ?? 0 });
          if (emptied) shrinkShares(values, covered, basis.quantity);
        } else {
          taken = averageIssue(basis, covered);
          cost = quality;
          if (cost === 'actual' && taken > 0) values.lastCost = { value: taken, quantity: covered };
          // Each average issue of q out of Q takes q/Q of every unit's share of the value.
          shrinkShares(values, covered, basis.quantity);
        }
        // Under average every unit carries the blended cost, so the covered units are one part.
        parts.push({ quantity: covered, value: taken, cost });
      }
      // A reversal that found its original row open leaves from it; once that row is drained it goes by method.
      await addRow(store, values, rowFor({ movement }, values, {
        quantity: negative(covered), value: negative(taken), cost, source: first ? 'original' : 'method', ...(first ? { linkedLayerId: first._id } : {}),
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
      values.pending = { quantity: values.pending.quantity - deficit, value: values.pending.value - estimate };
      await store.deferFill(values.branchId, movement.createdAt);
    }
  }
  values.quantity -= quantity;
  values.value -= taken + estimate;
  if (values.quantity === 0 && values.value !== 0 && !values.pending) console.error('Stock valuation left value on zero units', movement.variantId, movement.branchId);
  return { value: taken + estimate, cost: cost ?? 'actual', parts };
}

/** An outbound reversal's original inbound row at the same branch, if the movement undoes one. */
async function reversedInbound(store: Store, movement: ValuedMovement) {
  if (!REVERSAL_OUT_KINDS.has(movement.kind) || !movement.originalMovementId) return null;
  const original = await store.movement(movement.originalMovementId);
  if (!original || original.delta <= 0 || original.variantId !== movement.variantId) return null;
  const rows = await store.movementRows(original._id);
  return rows.find(row => row.scope === 'branch' && row.quantity > 0 && row.branchId === movement.branchId) ?? null;
}

/** An inbound reversal at the original outbound's own cost: its rows' value ÷ its units, the last take exact. */
async function atOriginalCost(store: Store, original: Movement, quantity: number): Promise<Pricing | null> {
  const rows = (await store.movementRows(original._id)).filter(row => row.scope === 'branch');
  if (!rows.length) return null;
  const prior = (await store.reversalRows(original._id)).reduce(
    (sum, row) => ({ quantity: sum.quantity + row.quantity, value: sum.value + row.value }), { quantity: 0, value: 0 });
  const value = originalCostShare({ quantity: -original.delta, value: negative(rows.reduce((sum, row) => sum + row.value, 0)) }, prior, quantity);
  const cost = rows.reduce<CostQuality>((worst, row) => worstQuality(worst, row.cost), 'actual');
  return { value, cost, source: 'original', linkedLayerId: rows[0]._id };
}

async function inboundPrice(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, hint: ValuationHint): Promise<Pricing> {
  const { kind } = movement;
  if (hint.cost) return { value: hint.cost.value, cost: 'actual', source: RECEIPT_KINDS.has(kind) ? 'receipt' : 'entered' };
  // Opening stock without a cost is missing until a person enters one.
  if (kind === 'opening') return { value: 0, cost: 'missing', source: 'entered' };
  if (REVERSAL_IN_KINDS.has(kind) && movement.originalMovementId) {
    const original = await store.movement(movement.originalMovementId);
    if (original && original.delta < 0) {
      const back = await atOriginalCost(store, original, quantity);
      if (back) return back;
    }
  }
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
      : [{ quantity: delta, pricing: await inboundPrice(store, values, method, movement, delta, hint) }];
    for (const part of parts) await receive(store, values, method, { movement }, part.quantity, part.pricing);
  } else {
    const issued = await issue(store, values, method, movement, -delta, await reversedInbound(store, movement));
    // The value sent goes into transit as it left: one row per cost quality, the part beyond on-hand included.
    for (const part of kind === 'transfer_out' && hint.transferLineId ? issued.parts : []) {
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
}

/**
 * Enter a cost for a listed row: revalue it in a linked row (Odoo's Adjust Valuation). FIFO: the row's units change
 * from what they hold to the new price. Moving average: the item's value moves by the change per unit × the row's
 * units still blended into it, which is what re-running the history with the right cost would leave on hand, even
 * when the row's own units are already issued; issued units keep their cost and flag either way.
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
  const units = method === 'average' ? blendedUnits(row, values) : undefined;
  const change = priced.value - was.value;
  const delta = units === undefined || Math.abs(units - was.quantity) < 1e-9 ? change : Math.round((change * units) / was.quantity);
  await addRow(store, values, {
    scope: 'branch', branchId: row.branchId, variantId: row.variantId,
    ...(row.movementId ? { movementId: row.movementId, kind: row.kind } : { kind: 'opening' as const }), createdAt: now,
    quantity: 0, value: delta, remainingQty: 0, remainingValue: 0, open: false, cost: 'actual', source: 'revaluation',
    linkedLayerId: row._id, actor: args.actor, reason: args.reason,
  });
  values.value += delta;
  if (priced.value > 0) values.lastCost = { value: priced.value, quantity: was.quantity };
  await setRow(store, values, row, {
    remainingValue: row.remainingQty > 0 ? priced.value : 0, cost: 'actual', costNow: { value: priced.value, quantity: was.quantity },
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

/**
 * The scheduled run after an inbound or an emptying went past its budget: unlist rows whose estimate is gone, then
 * fill the deficits waiting beside stock from it, oldest first, with a correction on each original issue dated when
 * the cost became known: `at` (the inbound's time), or the stock's or the issue's own time if later. FIFO takes the
 * rows' own costs; moving average takes the stock's average, as an issue would. Returns whether it used its whole
 * budget (so more may remain).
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
  const deficits = await store.openRows(branchId, 'deficit', Number.POSITIVE_INFINITY, { limit: Math.max(0, store.fillsLeft()) });
  const owed = deficits.reduce((sum, row) => sum - row.remainingQty, 0);
  const stock = owed > 0 ? await store.openRows(branchId, 'stock', owed, { actualFirst: method === 'average' }) : [];
  let filledRows = 0;
  for (const deficit of deficits) {
    const plan = drainPlan(stock, -deficit.remainingQty);
    if (plan.quantity === 0) break;
    const basis = averageBasis(values);
    let cost: CostQuality = method === 'average' ? listedQuality(values) : 'actual';
    // The cost became known when the stock that fills the deficit came in (a later inbound's stock, at its own time).
    let known = Math.max(at, deficit.createdAt);
    for (const take of plan.takes) {
      const row = stock[take.index];
      if (method === 'fifo') cost = worstQuality(cost, row.cost);
      known = Math.max(known, row.createdAt);
      const remainingQty = row.remainingQty - take.quantity;
      await setRow(store, values, row, { remainingQty, remainingValue: row.remainingValue - take.value, open: remainingQty !== 0 });
    }
    let value = plan.value;
    let emptied = false;
    if (method === 'average') {
      value = averageIssue(basis, Math.min(plan.quantity, basis.quantity));
      emptied = shrinkShares(values, plan.quantity, basis.quantity);
    }
    const estimate = proportionalValue(deficit.remainingValue, plan.quantity, -deficit.remainingQty);
    const correction = 0 - value - estimate;
    const remainingQty = deficit.remainingQty + plan.quantity;
    const filledCost = worstQuality(deficit.filledCost ?? 'actual', cost);
    await setRow(store, values, deficit, {
      remainingQty, remainingValue: deficit.remainingValue - estimate, open: remainingQty !== 0, filledCost,
      ...(remainingQty === 0 ? { cost: filledCost } : {}),
    });
    await addRow(store, values, {
      scope: 'branch', branchId, variantId, ...(deficit.movementId ? { movementId: deficit.movementId } : {}), kind: deficit.kind,
      createdAt: known, quantity: 0, value: correction, remainingQty: 0, remainingValue: 0, open: false, cost,
      source: 'correction', linkedLayerId: deficit._id,
    });
    values.value += correction;
    if (values.pending) values.pending = { quantity: values.pending.quantity + plan.quantity, value: values.pending.value - estimate };
    filledRows++;
    if (emptied) await unlistGone(store, values, at);
  }
  store.useFills(filledRows);
  const more = store.fillsLeft() <= 0;
  // Nothing more to fill (no deficit left, or no stock to fill one): what is left is an ordinary deficit.
  if (!more) values.pending = undefined;
  if (JSON.stringify(values) !== before) await store.saveValues(values);
  return more;
}
