// invariant-only: plain Errors here are broken valuation invariants, which must fail loudly; refusals use ConvexError.
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import { purchaseValue, type PurchasePack } from '../../shared/commerce/stock';
import {
  averageIssue, drainPlan, fillDeficits, originalCostShare, takeFrom, valueAt, worstQuality,
  type CostMethod, type CostQuality, type UnitCost,
} from '../../shared/commerce/stockCost';
import type { CommerceSettings } from '../validators';
import { settingsDocument } from './readSettings';

/**
 * Stock valuation (B1): one engine of valuation layers for FIFO and moving weighted average (the Odoo / ERPNext
 * pattern). `applyStockMovement` calls `valueStockMovement` for every movement, in the same transaction, after the
 * movement insert. Until the owner starts valuation that is one indexed settings read. The one-time backfill replays
 * each item's history through the same `valueMovement`, with an in-memory store instead of per-row reads.
 *
 * Cost is kept per branch and item (ERPNext's per item-warehouse queue). A transfer moves value through a transit row
 * and never creates or destroys it.
 */

type Layer = Doc<'stockValuationLayers'>;
type LayerFields = Omit<Layer, '_id' | '_creationTime'>;
type Row = LayerFields & { _id: Id<'stockValuationLayers'> };
type Movement = Doc<'stockMovements'>;
type Costing = NonNullable<CommerceSettings['stockCosting']>;
type Source = Layer['source'];
type Kind = Movement['kind'];

/** What the engine needs of a movement. */
export type ValuedMovement = Pick<Movement, '_id' | 'branchId' | 'variantId' | 'delta' | 'kind' | 'createdAt' | 'originalMovementId'>;
/** What the caller knows that the ledger row doesn't: an inbound value, and the transfer line of a transfer leg. */
export type ValuationHint = { cost?: { value: number }; transferLineId?: Id<'stockTransferLines'> };

type ValuesState = {
  _id?: Id<'stockValues'>;
  branchId: Id<'branches'>; variantId: Id<'productVariants'>;
  quantity: number; value: number; estimatedQty: number; missingQty: number;
  lastCost?: UnitCost; method: CostMethod; revision: number;
};
type Pricing = { value: number; cost: CostQuality; source: Source; linkedLayerId?: Id<'stockValuationLayers'> };

const RECEIPT_KINDS = new Set<Kind>(['purchase_receipt', 'direct_receipt']);
/** Units that turn up (a count or lot surplus, found units) come in at the current cost, Odoo's standard_price. */
const FOUND_KINDS = new Set<Kind>(['adjust', 'count', 'lot_adjustment']);
/** Inbound movements that undo an outbound one: they come back at the original's own cost. */
const REVERSAL_IN_KINDS = new Set<Kind>(['return', 'taken_back', 'correction']);
/** Outbound movements that undo an inbound one: they leave from the original's row first. */
const REVERSAL_OUT_KINDS = new Set<Kind>(['correction', 'supplier_return']);

export function valuationError(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

/** The method in effect at `at`: the started method, then each approved change from its effective date. */
export function methodAt(costing: Costing, at: number): CostMethod {
  let method = costing.method;
  for (const change of [...costing.changes ?? []].sort((a, b) => a.effectiveAt - b.effectiveAt)) {
    if (change.effectiveAt <= at) method = change.to;
  }
  return method;
}

/** The quality of an average: missing if any open units lack a cost, estimated if any are estimated. */
function averageQuality(values: Pick<ValuesState, 'estimatedQty' | 'missingQty'>): CostQuality {
  return values.missingQty > 0 ? 'missing' : values.estimatedQty > 0 ? 'estimated' : 'actual';
}

/** `-value` without a negative zero: a row worth nothing is stored as 0. */
const negative = (value: number) => 0 - value;

function countOpen(values: ValuesState, cost: CostQuality, quantity: number) {
  if (cost === 'estimated') values.estimatedQty += quantity;
  else if (cost === 'missing') values.missingQty += quantity;
}

async function measured<T>(ctx: QueryCtx, read: () => Promise<T>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const result = await read();
  for (const row of Array.isArray(result) ? result : result === null || result === undefined ? [] : [result]) budget.document(row);
  budget.assert();
  return result;
}

export function readValuationBackfill(ctx: QueryCtx) {
  return measured(ctx, () => ctx.db.query('stockValuationBackfill').first());
}

export function readStockValues(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  return measured(ctx, () => ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q =>
    q.eq('branchId', branchId).eq('variantId', variantId)).unique());
}

/** Where the engine reads and writes one item's rows: the database (live), or memory first (the backfill). */
type Store = {
  values(branchId: Id<'branches'>): Promise<ValuesState>;
  saveValues(values: ValuesState): Promise<void>;
  /** Branch rows of the item that are still open, oldest first: stock (> 0) or deficit (< 0) rows covering `need` units. */
  openRows(branchId: Id<'branches'>, sign: 'stock' | 'deficit', need: number): Promise<Row[]>;
  transitRow(lineId: Id<'stockTransferLines'>): Promise<Row | null>;
  movement(id: Id<'stockMovements'>): Promise<Movement | null>;
  movementRows(id: Id<'stockMovements'>): Promise<Row[]>;
  /** Inbound rows already brought back at an outbound movement's own cost. */
  reversalRows(originalId: Id<'stockMovements'>): Promise<Row[]>;
  insert(fields: LayerFields): Promise<Row>;
  patch(row: Row, fields: Partial<LayerFields>): Promise<void>;
};

function freshValues(branchId: Id<'branches'>, variantId: Id<'productVariants'>, method: CostMethod): ValuesState {
  return { branchId, variantId, quantity: 0, value: 0, estimatedQty: 0, missingQty: 0, method, revision: 0 };
}

function valuesOf(row: Doc<'stockValues'>): ValuesState {
  const { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, lastCost, method, revision } = row;
  return { _id, branchId, variantId, quantity, value, estimatedQty, missingQty, lastCost, method, revision };
}

async function writeValues(ctx: MutationCtx, values: ValuesState) {
  const { _id, ...fields } = values;
  const row = { ...fields, needsCost: fields.estimatedQty > 0 || fields.missingQty > 0, revision: fields.revision + 1 };
  reserveWrites(ctx, 1);
  if (_id) await ctx.db.patch(_id, row);
  else values._id = await ctx.db.insert('stockValues', row);
  values.revision = row.revision;
}

const byOpenSign = (sign: 'stock' | 'deficit') => (row: Row) => sign === 'stock' ? row.remainingQty > 0 : row.remainingQty < 0;

/** The live store: indexed reads per movement, writes as they happen. */
function liveStore(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod): Store {
  return {
    async values(branchId) {
      const row = await readStockValues(ctx, branchId, variantId);
      return row ? valuesOf(row) : freshValues(branchId, variantId, method);
    },
    saveValues: values => writeValues(ctx, values),
    async openRows(branchId, sign, need) {
      const budget = readBudget(ctx);
      budget.range();
      const rows: Row[] = [];
      let covered = 0;
      for await (const row of ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_variantId_and_open', q =>
        q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true))) {
        budget.document(row);
        budget.assert();
        if (!byOpenSign(sign)(row)) continue;
        rows.push(row);
        covered += Math.abs(row.remainingQty);
        if (covered >= need) break;
      }
      return rows;
    },
    async transitRow(lineId) {
      const rows = await measured(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_transferLineId', q =>
        q.eq('transferLineId', lineId)).take(50));
      return rows.find(row => row.scope === 'transit' && row.quantity > 0) ?? null;
    },
    movement: id => measured(ctx, () => ctx.db.get(id)),
    movementRows: id => measured(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', id)).take(100)),
    async reversalRows(originalId) {
      const reversals = await measured(ctx, () => ctx.db.query('stockMovements').withIndex('by_originalMovementId', q =>
        q.eq('originalMovementId', originalId)).take(100));
      const rows = await Promise.all(reversals.filter(row => row.delta > 0).map(row => this.movementRows(row._id)));
      return rows.flat().filter(row => row.source === 'original' && row.quantity > 0);
    },
    async insert(fields) {
      reserveWrites(ctx, 1);
      return { ...fields, _id: await ctx.db.insert('stockValuationLayers', fields) };
    },
    async patch(row, fields) {
      Object.assign(row, fields);
      reserveWrites(ctx, 1);
      await ctx.db.patch(row._id, fields);
    },
  };
}

/**
 * The backfill's store for one item: no rows exist for it yet (live valuation skipped it), so every row it reads was
 * written through this store. Rows are inserted at once (later rows link to them) and their final state is patched
 * once in `flush`, so the replay costs about one write per row, whatever its history.
 */
function memoryStore(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod, movements: Movement[]) {
  const values = new Map<Id<'branches'>, ValuesState>();
  const open = new Map<Id<'branches'>, Row[]>();
  const transit = new Map<Id<'stockTransferLines'>, Row>();
  const byMovement = new Map<Id<'stockMovements'>, Row[]>();
  const reversals = new Map<Id<'stockMovements'>, Row[]>();
  const rows = new Map<Id<'stockValuationLayers'>, Row>();
  const dirty = new Set<Row>();
  const movementById = new Map(movements.map(movement => [movement._id, movement]));
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => map.set(key, [...map.get(key) ?? [], value]);
  const store: Store & { flush(): Promise<void>; allValues(): ValuesState[] } = {
    async values(branchId) {
      if (!values.has(branchId)) values.set(branchId, freshValues(branchId, variantId, method));
      return values.get(branchId)!;
    },
    async saveValues() {},
    async openRows(branchId, sign, need) {
      const result: Row[] = [];
      let covered = 0;
      for (const row of open.get(branchId) ?? []) {
        if (!row.open || !byOpenSign(sign)(row)) continue;
        result.push(row);
        covered += Math.abs(row.remainingQty);
        if (covered >= need) break;
      }
      return result;
    },
    transitRow: async lineId => transit.get(lineId) ?? null,
    movement: async id => movementById.get(id) ?? null,
    movementRows: async id => byMovement.get(id) ?? [],
    reversalRows: async originalId => reversals.get(originalId) ?? [],
    async insert(fields) {
      reserveWrites(ctx, 1);
      const row = { ...fields, _id: await ctx.db.insert('stockValuationLayers', fields) };
      rows.set(row._id, row);
      push(byMovement, row.movementId, row);
      if (row.scope === 'branch' && row.open) push(open, row.branchId, row);
      if (row.scope === 'transit' && row.quantity > 0 && row.transferLineId) transit.set(row.transferLineId, row);
      const linked = row.linkedLayerId && rows.get(row.linkedLayerId);
      if (row.source === 'original' && row.quantity > 0 && linked) push(reversals, linked.movementId, row);
      return row;
    },
    async patch(row, fields) {
      Object.assign(row, fields);
      dirty.add(row);
      if (row.scope === 'branch' && !row.open) open.set(row.branchId, (open.get(row.branchId) ?? []).filter(item => item !== row));
    },
    async flush() {
      reserveWrites(ctx, dirty.size);
      for (const row of dirty) {
        await ctx.db.patch(row._id, { remainingQty: row.remainingQty, remainingValue: row.remainingValue, open: row.open, cost: row.cost });
      }
      for (const state of values.values()) await writeValues(ctx, state);
    },
    allValues: () => [...values.values()],
  };
  return store;
}

/** The cost the next issued unit would get (FIFO: the oldest open row; average: the average), else the last known cost. */
async function currentCost(store: Store, values: ValuesState, method: CostMethod): Promise<(UnitCost & { cost: CostQuality }) | null> {
  if (values.quantity > 0) {
    if (method === 'average') return { value: values.value, quantity: values.quantity, cost: averageQuality(values) };
    const [oldest] = await store.openRows(values.branchId, 'stock', 1);
    if (oldest) return { value: oldest.remainingValue, quantity: oldest.remainingQty, cost: oldest.cost };
  }
  return values.lastCost ? { ...values.lastCost, cost: 'actual' } : null;
}

function layer(movement: ValuedMovement, fields: Pick<LayerFields, 'quantity' | 'value' | 'cost' | 'source'> & Partial<LayerFields>): LayerFields {
  return {
    scope: 'branch', branchId: movement.branchId, variantId: movement.variantId, movementId: movement._id,
    kind: movement.kind, createdAt: movement.createdAt, remainingQty: 0, remainingValue: 0, open: false, ...fields,
  };
}

/**
 * A changed company method takes effect per item on its next movement (and through the scheduled merge): open stock
 * rows merge into one row per cost quality with the same total value, Odoo's empty-and-replenish without a change in
 * value. Under average the item's total is authoritative, so any difference lands on the largest row.
 */
async function followMethod(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement) {
  if (values.method === method) return;
  const rows = values.quantity > 0 ? await store.openRows(values.branchId, 'stock', Number.POSITIVE_INFINITY) : [];
  const groups = new Map<CostQuality, { quantity: number; value: number }>();
  for (const row of rows) {
    const group = groups.get(row.cost) ?? { quantity: 0, value: 0 };
    groups.set(row.cost, { quantity: group.quantity + row.remainingQty, value: group.value + row.remainingValue });
    await store.patch(row, { remainingQty: 0, remainingValue: 0, open: false });
  }
  const merged = [...groups].sort(([, a], [, b]) => b.quantity - a.quantity);
  const drift = values.value - merged.reduce((sum, [, group]) => sum + group.value, 0);
  for (const [index, [cost, group]] of merged.entries()) {
    const remainingValue = group.value + (index === 0 ? drift : 0);
    await store.insert(layer(movement, { quantity: 0, value: 0, remainingQty: group.quantity, remainingValue, open: true, cost, source: 'method' }));
  }
  values.method = method;
}

/** Inbound: fill deficits first (correcting the issues that made them), then open a row for the rest. */
async function receive(store: Store, values: ValuesState, movement: ValuedMovement, quantity: number, pricing: Pricing) {
  let rest = { quantity, value: pricing.value };
  let corrections = 0;
  if (values.quantity < 0) {
    const deficits = await store.openRows(values.branchId, 'deficit', quantity);
    const plan = fillDeficits(deficits, { quantity, value: pricing.value });
    for (const fill of plan.fills) {
      const deficit = deficits[fill.index];
      const remainingQty = deficit.remainingQty + fill.quantity;
      await store.patch(deficit, { remainingQty, remainingValue: deficit.remainingValue - fill.estimate, open: remainingQty !== 0 });
      // Odoo's vacuum: the correction belongs to the original issue (its kind), dated when the cost became known.
      await store.insert({
        ...layer(movement, { quantity: 0, value: fill.correction, cost: pricing.cost, source: 'correction', linkedLayerId: deficit._id }),
        movementId: deficit.movementId, kind: deficit.kind,
      });
      corrections += fill.correction;
    }
    rest = plan.rest;
  }
  await store.insert(layer(movement, {
    quantity, value: pricing.value, remainingQty: rest.quantity, remainingValue: rest.value, open: rest.quantity > 0,
    cost: pricing.cost, source: pricing.source, ...(pricing.linkedLayerId ? { linkedLayerId: pricing.linkedLayerId } : {}),
  }));
  countOpen(values, pricing.cost, rest.quantity);
  values.quantity += quantity;
  values.value += pricing.value + corrections;
  if (pricing.cost === 'actual') values.lastCost = { value: pricing.value, quantity };
}

/**
 * Outbound: the covered units leave by method (FIFO drains open rows oldest first; average takes the average and
 * still drains rows oldest first, as Odoo keeps remaining_qty for AVCO). A reversal of an inbound row leaves from that
 * row first, at its own unit cost (under average: never more than the item's value). Units beyond on-hand become a
 * deficit row at the last known cost (missing when none is known).
 */
async function issue(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, original: Row | null) {
  let covered = Math.min(quantity, Math.max(0, values.quantity));
  let taken = 0;
  let cost: CostQuality | undefined;
  if (covered > 0) {
    const before = { quantity: values.quantity, value: values.value, cost: averageQuality(values) };
    const first = original?.open && original.remainingQty > 0 && original.branchId === values.branchId ? original : null;
    const rest = await store.openRows(values.branchId, 'stock', covered);
    const rows = first ? [first, ...rest.filter(row => row._id !== first._id)] : rest;
    const plan = drainPlan(rows, covered);
    // Never fail a sale over valuation: units the rows don't hold become a deficit. The backfill's check fails loudly.
    if (plan.quantity !== covered) console.error('Stock valuation rows do not cover the units on hand', movement.variantId, movement.branchId);
    covered = plan.quantity;
    let drained: CostQuality = 'actual';
    for (const take of plan.takes) {
      const row = rows[take.index];
      const remainingQty = row.remainingQty - take.quantity;
      countOpen(values, row.cost, -take.quantity);
      drained = worstQuality(drained, row.cost);
      await store.patch(row, { remainingQty, remainingValue: row.remainingValue - take.value, open: remainingQty !== 0 });
    }
    if (method === 'fifo') {
      taken = plan.value;
      cost = drained;
    } else if (original && original.quantity > 0) {
      taken = covered === before.quantity ? before.value : Math.min(valueAt({ value: original.value, quantity: original.quantity }, covered), before.value);
      cost = original.cost;
    } else {
      taken = averageIssue(before, covered);
      cost = before.cost;
    }
    if (covered > 0) {
      await store.insert(layer(movement, {
        quantity: -covered, value: negative(taken), cost, source: original ? 'original' : 'method', ...(original ? { linkedLayerId: original._id } : {}),
      }));
      if (cost === 'actual') values.lastCost = { value: taken, quantity: covered };
    } else {
      cost = undefined;
    }
  }
  const deficit = quantity - covered;
  let estimate = 0;
  if (deficit > 0) {
    const basis = values.lastCost;
    estimate = basis ? valueAt(basis, deficit) : 0;
    const deficitCost: CostQuality = basis ? 'estimated' : 'missing';
    await store.insert(layer(movement, {
      quantity: -deficit, value: negative(estimate), remainingQty: -deficit, remainingValue: negative(estimate), open: true, cost: deficitCost, source: 'deficit',
    }));
    cost = cost ? worstQuality(cost, deficitCost) : deficitCost;
  }
  values.quantity -= quantity;
  values.value -= taken + estimate;
  if (values.quantity === 0 && values.value !== 0) console.error('Stock valuation left value on zero units', movement.variantId, movement.branchId);
  return { value: taken + estimate, cost: cost ?? 'actual' };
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

/** transfer_in: a proportional share of the line's open transit row; the last receipt takes what is left. */
async function fromTransit(store: Store, values: ValuesState, method: CostMethod, movement: ValuedMovement, quantity: number, lineId?: Id<'stockTransferLines'>) {
  const transit = lineId ? await store.transitRow(lineId) : null;
  if (!transit || transit.remainingQty < quantity) return inboundPrice(store, values, method, movement, quantity, {});
  const value = takeFrom(transit, quantity);
  const remainingQty = transit.remainingQty - quantity;
  await store.patch(transit, { remainingQty, remainingValue: transit.remainingValue - value, open: remainingQty > 0 });
  await store.insert(layer(movement, {
    scope: 'transit', branchId: transit.branchId, transferLineId: lineId, quantity: -quantity, value: negative(value),
    cost: transit.cost, source: 'transfer', linkedLayerId: transit._id,
  }));
  return { value, cost: transit.cost, source: 'transfer' as const, linkedLayerId: transit._id };
}

/** transfer_short: the rest of the transit row leaves as the in-transit loss. */
async function closeTransit(store: Store, movement: ValuedMovement, lineId?: Id<'stockTransferLines'>) {
  const transit = lineId ? await store.transitRow(lineId) : null;
  if (!transit?.open || transit.remainingQty <= 0) return;
  await store.insert(layer(movement, {
    scope: 'transit', branchId: transit.branchId, transferLineId: lineId, quantity: -transit.remainingQty, value: negative(transit.remainingValue),
    cost: transit.cost, source: 'transfer', linkedLayerId: transit._id,
  }));
  await store.patch(transit, { remainingQty: 0, remainingValue: 0, open: false });
}

/** Value one movement: the rule table of the B1 spec (section 6.2). Zero-quantity movements write no row. */
async function valueMovement(store: Store, method: CostMethod, movement: ValuedMovement, hint: ValuationHint) {
  const { kind, delta } = movement;
  if (kind === 'transfer_short') return closeTransit(store, movement, hint.transferLineId);
  if (delta === 0) return;
  const values = await store.values(movement.branchId);
  await followMethod(store, values, method, movement);
  if (delta > 0) {
    const pricing = kind === 'transfer_in'
      ? await fromTransit(store, values, method, movement, delta, hint.transferLineId)
      : await inboundPrice(store, values, method, movement, delta, hint);
    await receive(store, values, movement, delta, pricing);
  } else {
    const issued = await issue(store, values, method, movement, -delta, await reversedInbound(store, movement));
    if (kind === 'transfer_out' && hint.transferLineId) {
      await store.insert(layer(movement, {
        scope: 'transit', transferLineId: hint.transferLineId, quantity: -delta, value: issued.value,
        remainingQty: -delta, remainingValue: issued.value, open: true, cost: issued.cost, source: 'transfer',
      }));
    }
  }
  await store.saveValues(values);
}

type ValuationGate = { costing: Costing; progress: Doc<'stockValuationBackfill'> } | null;

/**
 * Whether valuation is on, read once per invocation however many movements it writes (a 50-line receipt reads the
 * settings once, not 50 times). Only start, the method change and the backfill write these rows, and none of them
 * writes a movement afterwards.
 */
const gates = new WeakMap<object, Promise<ValuationGate>>();

function valuationGate(ctx: MutationCtx) {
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

/**
 * The hook in `applyStockMovement`. Valuation off: one settings read per invocation. While the backfill runs, an
 * item it hasn't reached yet is skipped (the backfill replays its whole history), and the progress row it reads
 * makes the two conflict and retry rather than value a movement twice.
 */
export async function valueStockMovement(ctx: MutationCtx, movement: ValuedMovement, variant: Doc<'productVariants'>, hint: ValuationHint) {
  const gate = await valuationGate(ctx);
  if (!gate) return;
  const { costing, progress } = gate;
  if (progress.state !== 'done' && variant._creationTime > progress.throughCreationTime) return;
  const method = methodAt(costing, Date.now());
  await valueMovement(liveStore(ctx, variant._id, method), method, movement, hint);
}

/** The transfer line a transfer leg's source key names (`transfer:<id>:out|in:…|short:<lineId>`). */
function transferLineOf(ctx: QueryCtx, movement: Movement) {
  if (!['transfer_out', 'transfer_in', 'transfer_short'].includes(movement.kind) || !movement.sourceKey.startsWith('transfer:')) return undefined;
  return ctx.db.normalizeId('stockTransferLines', movement.sourceKey.slice(movement.sourceKey.lastIndexOf(':') + 1)) ?? undefined;
}

const ledgerValue = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value >= 0 ? { value } : undefined;

/** An operation line's entered cost for its inbound units (satang per base unit), if the ledger can carry it. */
export function enteredValue(unitCost: number | undefined, quantity: number) {
  return ledgerValue(unitCost === undefined || quantity <= 0 ? undefined : unitCost * quantity);
}

/** A priced receipt line's value for its accepted units: the same satang purchasing records (#296). */
export function receiptValue(units: number, line: { unitCost?: number; pack?: PurchasePack; valueRemainder?: number }) {
  return ledgerValue(line.unitCost === undefined || units <= 0 ? undefined : purchaseValue(units, line).value);
}

/** What the live callers passed, rebuilt from the records: receipt lines, operation lines and transfer lines. */
async function backfillHint(ctx: MutationCtx, movement: Movement, operations: Map<Id<'stockOperations'>, Doc<'stockOperations'> | null>): Promise<ValuationHint> {
  const transferLineId = transferLineOf(ctx, movement);
  if (transferLineId) return { transferLineId };
  if (movement.delta <= 0) return {};
  if (RECEIPT_KINDS.has(movement.kind) && movement.sourceKey.startsWith('purchasing:receipt:')) {
    const lineId = ctx.db.normalizeId('supplierReceiptLines', movement.sourceKey.slice('purchasing:receipt:'.length));
    const line = lineId && await measured(ctx, () => ctx.db.get(lineId));
    const cost = line ? receiptValue(movement.delta, line) : undefined;
    return cost ? { cost } : {};
  }
  const operationId = /^stock:([^:]+):/.exec(movement.sourceKey)?.[1];
  const id = operationId && ctx.db.normalizeId('stockOperations', operationId);
  if (!id) return {};
  if (!operations.has(id)) operations.set(id, await measured(ctx, () => ctx.db.get(id)));
  const line = operations.get(id)?.lines.find(row => row.movementId === movement._id);
  const cost = enteredValue(line?.unitCost, movement.delta);
  return cost ? { cost } : {};
}

/** Per item and branch: open units = on hand = the running total; zero units are worth zero; FIFO rows sum to the value. */
async function checkItem(ctx: MutationCtx, variantId: Id<'productVariants'>, method: CostMethod, totals: ValuesState[], openRows: (branchId: Id<'branches'>) => Promise<Row[]>) {
  const levels = await measured(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).take(200));
  const onHand = new Map(levels.map(level => [level.branchId, level.onHand]));
  for (const branchId of new Set([...onHand.keys(), ...totals.map(total => total.branchId)])) {
    const total = totals.find(row => row.branchId === branchId);
    const rows = await openRows(branchId);
    const open = rows.reduce((sum, row) => sum + row.remainingQty, 0);
    const quantity = total?.quantity ?? 0;
    if (open !== quantity || (onHand.get(branchId) ?? 0) !== quantity || (quantity === 0 && (total?.value ?? 0) !== 0) ||
      (method === 'fifo' && rows.reduce((sum, row) => sum + row.remainingValue, 0) !== (total?.value ?? 0))) {
      throw new Error(`Stock valuation does not match the ledger for item ${variantId} at branch ${branchId}`);
    }
  }
}

/** The movements one backfill transaction replays per item; more goes on the oversized list. */
export const BACKFILL_MAX_MOVEMENTS = 1500;
const BACKFILL_ITEMS = 50;

/**
 * One backfill page: replay items in productVariants creation order, each in full, then advance the progress row.
 * An item it can't replay starts from one missing-cost row at its current on-hand and is listed in `oversized`.
 * Returns whether another page is needed.
 */
export async function backfillValuationPage(ctx: MutationCtx, maxMovements = BACKFILL_MAX_MOVEMENTS) {
  const progress = await readValuationBackfill(ctx);
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!progress || progress.state === 'done' || !costing?.startedAt) return false;
  const method = methodAt(costing, Date.now());
  const budget = readBudget(ctx);
  const variants = await measured(ctx, () => ctx.db.query('productVariants').withIndex('by_creation_time', q =>
    q.gt('_creationTime', progress.throughCreationTime)).take(BACKFILL_ITEMS + 1));
  let { throughCreationTime, variantsDone } = progress;
  const oversized = [...progress.oversized];
  let processed = 0;
  for (const variant of variants.slice(0, BACKFILL_ITEMS)) {
    // Each item may read one row per movement; leave room for a whole item before starting it.
    if (processed > 0 && (budget.ranges + maxMovements + 100 > budget.maxRanges || budget.documents + maxMovements * 2 > budget.maxDocuments)) break;
    const movements = await measured(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_createdAt', q =>
      q.eq('variantId', variant._id)).take(maxMovements + 1));
    const store = memoryStore(ctx, variant._id, method, movements);
    if (movements.length > maxMovements || !await historyMatchesOnHand(ctx, variant._id, movements)) {
      oversized.push(variant._id);
      await seedOversized(ctx, store, variant._id);
      await store.flush();
    } else {
      const operations = new Map<Id<'stockOperations'>, Doc<'stockOperations'> | null>();
      for (const movement of movements) await valueMovement(store, method, movement, await backfillHint(ctx, movement, operations));
      await store.flush();
      // A replay that disagrees with the ledger is an engine bug: fail loudly rather than start from wrong costs.
      await checkItem(ctx, variant._id, method, store.allValues(), branchId => store.openRows(branchId, 'stock', Number.POSITIVE_INFINITY)
        .then(async stock => [...stock, ...await store.openRows(branchId, 'deficit', Number.POSITIVE_INFINITY)]));
    }
    throughCreationTime = variant._creationTime;
    variantsDone++;
    processed++;
  }
  const done = processed === variants.length;
  reserveWrites(ctx, 1);
  await ctx.db.patch(progress._id, {
    throughCreationTime, variantsDone, oversized, ...(done ? { state: 'done' as const, doneAt: Date.now() } : {}),
  });
  return !done;
}

/** Whether an item's movements add up to its on-hand at every branch (older data may have set a balance directly). */
async function historyMatchesOnHand(ctx: MutationCtx, variantId: Id<'productVariants'>, movements: Movement[]) {
  const levels = await measured(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).take(200));
  const sums = new Map<Id<'branches'>, number>();
  for (const movement of movements) sums.set(movement.branchId, (sums.get(movement.branchId) ?? 0) + movement.delta);
  return levels.every(level => (sums.get(level.branchId) ?? 0) === level.onHand) &&
    [...sums].every(([branchId, sum]) => sum === (levels.find(level => level.branchId === branchId)?.onHand ?? 0));
}

/**
 * An item the backfill can't replay (more history than one transaction holds, or history that doesn't add up to its
 * on-hand): each branch balance starts as one missing-cost row on its latest movement there.
 */
async function seedOversized(ctx: MutationCtx, store: Store, variantId: Id<'productVariants'>) {
  const levels = await measured(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).take(200));
  for (const level of levels.filter(row => row.onHand !== 0)) {
    const latest = await measured(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
      q.eq('variantId', variantId).eq('branchId', level.branchId)).order('desc').first());
    if (!latest) {
      console.error('Stock valuation found a balance with no movement to attach its cost to', variantId, level.branchId);
      continue;
    }
    const values = await store.values(level.branchId);
    const movement = { ...latest, delta: level.onHand };
    if (level.onHand > 0) await receive(store, values, movement, level.onHand, { value: 0, cost: 'missing', source: 'entered' });
    else await issue(store, values, values.method, movement, -level.onHand, null);
  }
}

/** Enter a cost for an open estimated or missing row: revalue its remaining units only, in a linked row (Odoo's Adjust Valuation). */
export async function revalueLayer(ctx: MutationCtx, args: {
  layerId: Id<'stockValuationLayers'>; branchId: Id<'branches'>; price: { unitCost: number; pack?: PurchasePack }; actor: string; reason: string;
}) {
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) valuationError('STOCK_VALUATION_NOT_STARTED', 'Start valuation first.');
  const found = await measured(ctx, () => ctx.db.get(args.layerId));
  if (!found || found.scope !== 'branch' || found.branchId !== args.branchId) valuationError('STOCK_COST_ROW_NOT_FOUND', 'This cost row was not found in the selected branch.');
  const method = methodAt(costing, Date.now());
  const store = liveStore(ctx, found.variantId, method);
  const values = await store.values(found.branchId);
  await followMethod(store, values, method, { ...found, _id: found.movementId, delta: 0 });
  const row = (await store.movementRows(found.movementId)).find(item => item._id === found._id) ?? found;
  if (!row.open || row.remainingQty <= 0 || row.cost === 'actual') {
    valuationError('STOCK_COST_NOT_NEEDED', 'This row no longer needs a cost. Reload the list.');
  }
  // A pack price rounds half up over the pack size, the same rule purchasing values packs by (#296).
  const priced = ledgerValue(purchaseValue(row.remainingQty, args.price).value);
  if (!priced) valuationError('INVALID_STOCK_COST', 'Enter a cost of zero or more.');
  const remainingValue = priced.value;
  const delta = remainingValue - row.remainingValue;
  await store.insert({
    scope: 'branch', branchId: row.branchId, variantId: row.variantId, movementId: row.movementId, kind: row.kind, createdAt: Date.now(),
    quantity: 0, value: delta, remainingQty: 0, remainingValue: 0, open: false, cost: 'actual', source: 'revaluation',
    linkedLayerId: row._id, actor: args.actor, reason: args.reason,
  });
  countOpen(values, row.cost, -row.remainingQty);
  values.value += delta;
  values.lastCost = { value: remainingValue, quantity: row.remainingQty };
  await store.patch(row, { remainingValue, cost: 'actual' });
  await store.saveValues(values);
  return { revaluation: delta, units: row.remainingQty };
}

/** The scheduled merge after an approved method change: one item and branch at a time, through the same rule. */
export async function mergeForMethod(ctx: MutationCtx, row: Doc<'stockValues'>) {
  const costing = (await settingsDocument(ctx))?.stockCosting;
  if (!costing?.startedAt) return;
  const method = methodAt(costing, Date.now());
  if (row.method === method) return;
  const latest = await measured(ctx, () => ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q =>
    q.eq('variantId', row.variantId).eq('branchId', row.branchId)).order('desc').first());
  if (!latest) return;
  const store = liveStore(ctx, row.variantId, method);
  const values = valuesOf(row);
  await followMethod(store, values, method, latest);
  await store.saveValues(values);
}
