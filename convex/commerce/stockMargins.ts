import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery } from '../auth/model';
import { inGroups, readBudget, readOnce } from '../lib/readBudget';
import { isMonth, MARGIN_MONTHS_MAX, marginOf, monthsThrough, resortMonthWindow } from '../shared/commerce/stockMargins';
import { methodAt, movementValue, type CostQuality } from '../shared/commerce/stockCost';
import { readCommerceSettings } from './private/readSettings';
import { requireCostReader } from './private/stockAccess';
import { stockItemReader } from './private/stockAvailability';
import { stockError, stockRead } from './private/stockLedger';
import {
  backfillMarginPage, marginBackfillState, MOVEMENT_ROWS_USUAL, readMovementRows, refreshOrdersWithin, refreshSalesMargins,
  resumeMarginBackfill, startMarginBackfill,
} from './private/stockMargins';
import { readValuationBackfill, transferLineOf } from './private/stockValuation';

/**
 * Stock › Valuation › Margins and Losses (B2). Costs are for the owner and the branch's buyers and stock leads; only
 * the owner reads all branches together (the Valuation rule). Until the owner starts valuation there is no cost to
 * report, and both say so.
 */

const selected = 'selectedBranch' as const;
const scopeArgs = { branchId: v.id('branches'), allBranches: v.optional(v.boolean()) };
/** Monthly rows one margin report reads (an item a branch sold in a month); past this it reports a partial total. */
const MARGIN_READ_LIMIT = 8000;
/** Items one margin report lists, by revenue; the totals still count every item read. */
const MARGIN_ITEMS_SHOWN = 200;
/** Movements of one kind one loss report reads per branch; past this, or past the read budget, it reports a partial total. */
const LOSS_READ_LIMIT = 1500;
/** Read bytes kept per document, generously (a movement is about 600, a cost row less). */
const BYTES_PER_READ = 1500;

/** Kinds that lose or find stock: write-offs, adjustments, stocktake and lot differences, and transfer shortfalls. */
const LOSS_KINDS = ['write_off', 'adjust', 'count', 'lot_adjustment', 'transfer_short'] as const;
type LossKind = typeof LOSS_KINDS[number] | 'correction';
const isLossKind = (kind: Doc<'stockMovements'>['kind']) => (LOSS_KINDS as readonly string[]).includes(kind);

/** Valuation's state for a report: not started, or its method and whether costs are still being filled in. */
async function valuationState(ctx: QueryCtx) {
  const costing = (await readCommerceSettings(ctx)).stockCosting;
  if (costing?.startedAt === undefined) return null;
  const progress = await readValuationBackfill(ctx);
  return { method: methodAt(costing, Date.now()), valuing: progress?.state !== 'done' };
}

/** Whether this many more ranges and documents (and their bytes) fit in the invocation's read budget. */
function roomFor(ctx: QueryCtx, ranges: number, documents: number) {
  const budget = readBudget(ctx);
  return budget.ranges + ranges <= budget.maxRanges && budget.documents + documents <= budget.maxDocuments
    && budget.bytes + documents * BYTES_PER_READ <= budget.maxBytes;
}

/** A shortfall with nothing in transit to value: the units its transfer line never received. */
async function shortUnits(ctx: QueryCtx, movement: Doc<'stockMovements'>) {
  const lineId = transferLineOf(ctx, movement);
  const line = lineId ? await stockRead(ctx, () => ctx.db.get('stockTransferLines', lineId)) : null;
  return line ? Math.max(0, line.quantity - line.received) : 0;
}

const qualityCount = (cost: CostQuality) => ({ estimated: cost === 'estimated' ? 1 : 0, missing: cost === 'missing' ? 1 : 0 });

type Sum = { units: number; revenue: number; cost: number; estimated: number; missing: number };
const addSum = (sum: Sum | undefined, row: Sum): Sum => ({
  units: (sum?.units ?? 0) + row.units, revenue: (sum?.revenue ?? 0) + row.revenue, cost: (sum?.cost ?? 0) + row.cost,
  estimated: (sum?.estimated ?? 0) + row.estimated, missing: (sum?.missing ?? 0) + row.missing,
});

/**
 * Retail margin by item over whole Bangkok months (`from` through `to`, at most 12): units sold net of returns, revenue
 * excluding VAT, cost and margin, and how many of the item's entries rest on an estimated or missing cost (an
 * incomplete margin, never shown as actual). All branches: each item's branches added together. It reads month by
 * month, so a period with more item-months than one report reads still totals whole months (`covered`), or part of
 * its first month when even that is too many. Range-priced pickups are not in it (see `retailContent`).
 */
export const margins = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, from: v.string(), to: v.string() },
  handler: async (ctx, { branchId, allBranches, from, to }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(from) || !isMonth(to) || to < from) stockError('INVALID_PERIOD', 'Choose a start month on or before the end month.');
    const months = monthsThrough(from, to);
    if (months.length > MARGIN_MONTHS_MAX) stockError('INVALID_PERIOD', `Choose at most ${MARGIN_MONTHS_MAX} months.`);
    const valuation = await valuationState(ctx);
    if (!valuation) return { started: false as const };
    const items = new Map<Id<'productVariants'>, Sum>();
    let read = 0;
    let through: string | null = null;
    let partial = false;
    scan: for (const month of months) {
      const monthRows: Doc<'stockMarginMonths'>[] = [];
      for (const id of branchNames.keys()) {
        const rows = await stockRead(ctx, () => ctx.db.query('stockMarginMonths').withIndex('by_branchId_and_month_and_variantId', q =>
          q.eq('branchId', id).eq('month', month)).take(MARGIN_READ_LIMIT - read + 1));
        if (read + rows.length > MARGIN_READ_LIMIT) {
          partial = true;
          // Whole months only, unless not even the first fits: then the part of it that does.
          if (through === null) for (const row of [...monthRows, ...rows.slice(0, MARGIN_READ_LIMIT - read)]) items.set(row.variantId, addSum(items.get(row.variantId), row));
          break scan;
        }
        read += rows.length;
        monthRows.push(...rows);
      }
      for (const row of monthRows) items.set(row.variantId, addSum(items.get(row.variantId), row));
      through = month;
    }
    // An item whose sales and returns net to nothing has nothing to show, unless a cost it rests on isn't known.
    const all = [...items].filter(([, item]) => item.units || item.revenue || item.cost || item.estimated || item.missing)
      .sort(([, a], [, b]) => b.revenue - a.revenue || b.units - a.units);
    const totals = all.reduce((sum, [, item]) => addSum(sum, item), addSum(undefined, { units: 0, revenue: 0, cost: 0, estimated: 0, missing: 0 }));
    const itemOf = stockItemReader(ctx);
    const rows = await Promise.all(all.slice(0, MARGIN_ITEMS_SHOWN).map(async ([variantId, item]) => {
      const { variant, label } = await itemOf(variantId);
      return {
        variantId, itemLabel: label, sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack, ...item, ...marginOf(item.revenue, item.cost),
        incomplete: item.estimated > 0 || item.missing > 0,
      };
    }));
    // Past sales are added once existing stock is valued; until the backfill is done, earlier months are filling in.
    const backfill = valuation.valuing ? 'filling' : await marginBackfillState(ctx);
    return {
      started: true as const, method: valuation.method, valuing: valuation.valuing,
      filling: backfill !== 'done', stalled: backfill === 'stalled',
      rows, items: all.length, hidden: Math.max(0, all.length - MARGIN_ITEMS_SHOWN),
      totals: {
        revenue: totals.revenue, cost: totals.cost, estimated: totals.estimated, missing: totals.missing,
        ...marginOf(totals.revenue, totals.cost), incomplete: totals.estimated > 0 || totals.missing > 0,
        incompleteItems: all.filter(([, item]) => item.estimated > 0 || item.missing > 0).length,
      },
      partial, covered: partial && through !== null ? { from, to: through } : null, limit: MARGIN_READ_LIMIT,
    };
  },
});

/** The owner resumes adding past sales to margins after a run failed, or starts it where it never started. */
export const resume = staffMutation({
  capability: 'settings',
  args: {},
  returns: v.null(),
  handler: async ctx => {
    await resumeMarginBackfill(ctx);
    return null;
  },
});

/** Movements a loss report reads side by side. */
const LOSSES_AT_ONCE = 20;
/** As many as have room for what they usually read: their cost rows, and a correction's original or a shortfall's transfer line. None: the report stops. */
function lossesAtOnce(ctx: QueryCtx) {
  let size = LOSSES_AT_ONCE;
  while (size > 0 && !roomFor(ctx, 2 * size, (MOVEMENT_ROWS_USUAL + 2) * size)) size--;
  return size;
}

type Kind = Doc<'stockMovements'>['kind'];
/** What one movement took off or put back; null when it did neither, `noRoom` when its cost rows don't fit in what the report may still read. */
async function movedBy(ctx: QueryCtx, movement: Doc<'stockMovements'>, undoes: (kind: Kind) => boolean, original: (id: Id<'stockMovements'>) => Promise<Doc<'stockMovements'> | null>) {
  if (movement.kind === 'correction') {
    // A correction counts when it undoes (part of) what the report is about.
    const undone = movement.originalMovementId ? await original(movement.originalMovementId) : null;
    if (!undone || !undoes(undone.kind)) return null;
  }
  const short = movement.kind === 'transfer_short';
  if (movement.delta === 0 && !short) return null;
  const { rows, more, outOfRoom } = await readMovementRows(ctx, movement._id);
  if (outOfRoom) return 'noRoom';
  const moved = movementValue(rows, movement.branchId);
  return {
    movement, value: moved?.value ?? 0, lost: short || movement.delta < 0,
    units: !short ? Math.abs(movement.delta) : moved ? 0 - moved.quantity : await shortUnits(ctx, movement),
    // A movement with more cost rows than one read takes can't be valued whole.
    flags: qualityCount(more ? 'missing' : moved?.cost ?? 'missing'),
  };
}

type Moved = Exclude<Awaited<ReturnType<typeof movedBy>>, null | 'noRoom'>;

/**
 * Adds up one Bangkok month's movements of these kinds, branch by branch in the order of the log, with their
 * corrections (of any kind `undoes` names). `partial`: one report can't read them all; `counted` are the branches read in full.
 */
async function scanMonth<K extends Kind>(ctx: QueryCtx, branchNames: Map<Id<'branches'>, string>, month: string, kinds: readonly K[], undoes: (kind: Kind) => boolean, add: (moved: Moved, kind: K | 'correction') => void) {
  const window = resortMonthWindow(month);
  const original = readOnce((id: Id<'stockMovements'>) => stockRead(ctx, () => ctx.db.get('stockMovements', id)));
  const counted: string[] = [];
  let partial = false;
  for (const [id, name] of branchNames) {
    let whole = true;
    for (const kind of [...kinds, 'correction' as const]) {
      if (!roomFor(ctx, 1, LOSS_READ_LIMIT + 1)) return { partial: true, counted };
      const movements = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q =>
        q.eq('branchId', id).eq('kind', kind).gte('createdAt', window.from).lt('createdAt', window.to)).take(LOSS_READ_LIMIT + 1));
      if (movements.length > LOSS_READ_LIMIT) whole = false;
      const listed = movements.slice(0, LOSS_READ_LIMIT);
      for (let from = 0, size = 0; from < listed.length; from += size) {
        size = lossesAtOnce(ctx);
        // Answered in the order of the log, so a report that runs out of room stops where it would have one by one.
        const read = size > 0 ? await inGroups(listed.slice(from, from + size).map(movement => () => movedBy(ctx, movement, undoes, original)), size) : null;
        for (const moved of read ?? ['noRoom' as const]) {
          if (moved === 'noRoom') return { partial: true, counted };
          if (moved) add(moved, kind);
        }
      }
    }
    if (whole) counted.push(name);
    else partial = true;
  }
  return { partial, counted };
}

type LossRow = {
  branchId: Id<'branches'>; kind: LossKind; reasonCode: string | null;
  lostUnits: number; lostValue: number; foundUnits: number; foundValue: number; movements: number; estimated: number; missing: number;
};

/**
 * Stock lost and found in one Bangkok month (`YYYY-MM`), by branch, movement kind and reason code: the movements the
 * log lists for the same filters (write-offs, adjustments, stocktake and lot differences, transfer shortfalls, and
 * corrections of those and of returns), with units from the log and the value its inspect sheet shows
 * (`movementValue`: every cost row, entered costs included, at its stored quality). Lost is what left stock, found
 * what turned up; net = lost − found. A transfer shortfall moves no units at the branch (the log shows 0): its units
 * and value are what was left in transit (with nothing in transit to value, its units are what the transfer line never
 * received, at no known cost). Correcting a return takes back units that never came back to the shelf, so
 * it counts as lost. Sales, service use and supplier returns are not losses. When one report can't read everything,
 * `counted` names the branches it totalled in full.
 */
export const losses = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, month: v.string() },
  handler: async (ctx, { branchId, allBranches, month }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(month)) stockError('INVALID_PERIOD', 'Choose a month.');
    const valuation = await valuationState(ctx);
    if (!valuation) return { started: false as const };
    const groups = new Map<string, LossRow>();
    // Corrections of a loss, a find or a return.
    const { partial, counted } = await scanMonth(ctx, branchNames, month, LOSS_KINDS, kind => isLossKind(kind) || kind === 'return', ({ movement, units, value, lost, flags }, kind) => {
      const key = `${movement.branchId}:${kind}:${movement.reasonCode ?? ''}`;
      const row = groups.get(key) ?? {
        branchId: movement.branchId, kind, reasonCode: movement.reasonCode ?? null,
        lostUnits: 0, lostValue: 0, foundUnits: 0, foundValue: 0, movements: 0, estimated: 0, missing: 0,
      };
      groups.set(key, {
        ...row,
        lostUnits: row.lostUnits + (lost ? units : 0), lostValue: row.lostValue + (lost ? 0 - value : 0),
        foundUnits: row.foundUnits + (lost ? 0 : units), foundValue: row.foundValue + (lost ? 0 : value),
        movements: row.movements + 1, estimated: row.estimated + flags.estimated, missing: row.missing + flags.missing,
      });
    });
    const rows = [...groups.values()]
      .map(row => ({ ...row, branchName: branchNames.get(row.branchId) ?? '', net: row.lostValue - row.foundValue, incomplete: row.estimated > 0 || row.missing > 0 }))
      .sort((a, b) => b.net - a.net || a.kind.localeCompare(b.kind) || (a.reasonCode ?? '').localeCompare(b.reasonCode ?? ''));
    const totals = rows.reduce((sum, row) => ({
      lostUnits: sum.lostUnits + row.lostUnits, lostValue: sum.lostValue + row.lostValue, foundUnits: sum.foundUnits + row.foundUnits,
      foundValue: sum.foundValue + row.foundValue, movements: sum.movements + row.movements,
      estimated: sum.estimated + row.estimated, missing: sum.missing + row.missing,
    }), { lostUnits: 0, lostValue: 0, foundUnits: 0, foundValue: 0, movements: 0, estimated: 0, missing: 0 });
    return {
      started: true as const, method: valuation.method, valuing: valuation.valuing, rows,
      totals: { ...totals, net: totals.lostValue - totals.foundValue, incomplete: totals.estimated > 0 || totals.missing > 0 },
      partial, counted: partial ? counted : [],
    };
  },
});

/** Items one report of treatment use lists, by value; the totals still count every item read. */
const USED_ITEMS_SHOWN = 100;
/**
 * What treatments used in one Bangkok month, by item: the units taken off when a visit was finished, less what a
 * corrected visit gave back, valued by the same cost rows as Losses. An item with no cost on some of its uses says so
 * and is named, so the total is never taken for all of it (`missing`; its value holds only what is known).
 */
export const used = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, month: v.string() },
  handler: async (ctx, { branchId, allBranches, month }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(month)) stockError('INVALID_PERIOD', 'Choose a month.');
    const valuation = await valuationState(ctx);
    if (!valuation) return { started: false as const };
    const items = new Map<Id<'productVariants'>, { units: number; value: number; estimated: number; missing: number }>();
    const { partial, counted } = await scanMonth(ctx, branchNames, month, ['service_use'], kind => kind === 'service_use', ({ movement, units, value, lost, flags }) => {
      const item = items.get(movement.variantId) ?? { units: 0, value: 0, estimated: 0, missing: 0 };
      items.set(movement.variantId, {
        units: item.units + (lost ? units : 0 - units), value: item.value + (0 - value),
        estimated: item.estimated + flags.estimated, missing: item.missing + flags.missing,
      });
    });
    // A visit finished and corrected again in the same month used nothing.
    const all = [...items].filter(([, item]) => item.units || item.value).sort(([, a], [, b]) => b.value - a.value || b.units - a.units);
    const itemOf = stockItemReader(ctx), named = async ([variantId, item]: typeof all[number]) => {
      const { variant, label } = await itemOf(variantId);
      return { variantId, itemLabel: label, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack, ...item };
    };
    const shown = all.slice(0, USED_ITEMS_SHOWN), noCost = all.filter(([, item]) => item.missing > 0);
    return {
      started: true as const, valuing: valuation.valuing, rows: await Promise.all(shown.map(named)), hidden: all.length - shown.length,
      total: all.reduce((sum, [, item]) => sum + item.value, 0), estimated: all.some(([, item]) => item.estimated > 0),
      noCost: await Promise.all(noCost.slice(0, USED_ITEMS_SHOWN).map(async row => (await named(row)).itemLabel)),
      partial, counted: partial ? counted : [],
    };
  },
});

/** Refreshes receipts' retail margins after a sale, return, void or adjustment (queued with that change). */
export const refreshOrders = internalMutation({
  args: { orderIds: v.array(v.id('orders')) },
  returns: v.null(),
  handler: async (ctx, { orderIds }) => {
    await refreshOrdersWithin(ctx, orderIds);
    return null;
  },
});

/** Refreshes the receipts of sales whose cost changed later (deficits a delivery or a scheduled fill filled). */
export const refreshSales = internalMutation({
  args: { movementIds: v.array(v.id('stockMovements')) },
  returns: v.null(),
  handler: async (ctx, { movementIds }) => {
    await refreshSalesMargins(ctx, movementIds);
    return null;
  },
});

/**
 * The one-time margins backfill. `run` is a chain's next page (it schedules itself). `restart` starts it over from the
 * first receipt: the deploy step where valuation finished before margins existed, and harmless to run again. A
 * stalled chain is resumed by the owner on the Margins page (`resume`).
 */
export const backfill = internalMutation({
  args: { restart: v.optional(v.boolean()), run: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { restart, run }) => {
    if (restart) await startMarginBackfill(ctx, { restart: true });
    else if (run !== undefined) await backfillMarginPage(ctx, run);
    return null;
  },
});
