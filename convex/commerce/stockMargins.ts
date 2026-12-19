import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffQuery } from '../auth/model';
import { readBudget } from '../lib/readBudget';
import { isMonth, MARGIN_MONTHS_MAX, marginOf, monthsThrough, movementCost, resortMonthWindow } from '../shared/commerce/stockMargins';
import { methodAt, type CostQuality } from '../shared/commerce/stockCost';
import { readCommerceSettings } from './private/readSettings';
import { requireCostReader } from './private/stockAccess';
import { stockItemReader } from './private/stockAvailability';
import { stockError, stockRead } from './private/stockLedger';
import {
  backfillMarginPage, marginBackfillRunning, MOVEMENT_ROWS_MAX, movementRows, refreshOrdersWithin, refreshSaleMargins, startMarginBackfill,
} from './private/stockMargins';
import { readValuationBackfill } from './private/stockValuation';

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

/** Whether this many more ranges and documents fit in the invocation's read budget. */
function roomFor(ctx: QueryCtx, ranges: number, documents: number) {
  const budget = readBudget(ctx);
  return budget.ranges + ranges <= budget.maxRanges && budget.documents + documents <= budget.maxDocuments;
}

const counted = (cost: CostQuality | undefined) => ({ estimated: cost === 'estimated' ? 1 : 0, missing: cost === 'missing' ? 1 : 0 });

/**
 * Retail margin by item over whole Bangkok months (`from` through `to`, at most 12): units sold net of returns, revenue
 * excluding VAT, cost and margin, and how many of the item's entries rest on an estimated or missing cost (an
 * incomplete margin, never shown as actual). All branches: each item's branches added together.
 */
export const margins = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, from: v.string(), to: v.string() },
  handler: async (ctx, { branchId, allBranches, from, to }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(from) || !isMonth(to) || to < from) stockError('INVALID_PERIOD', 'Choose a start month on or before the end month.');
    if (monthsThrough(from, to).length > MARGIN_MONTHS_MAX) stockError('INVALID_PERIOD', `Choose at most ${MARGIN_MONTHS_MAX} months.`);
    const valuation = await valuationState(ctx);
    if (!valuation) return { started: false as const };
    const items = new Map<Id<'productVariants'>, { units: number; revenue: number; cost: number; estimated: number; missing: number }>();
    let read = 0;
    let partial = false;
    for (const id of branchNames.keys()) {
      const rows = await stockRead(ctx, () => ctx.db.query('stockMarginMonths').withIndex('by_branchId_and_month_and_variantId', q =>
        q.eq('branchId', id).gte('month', from).lte('month', to)).take(MARGIN_READ_LIMIT - read + 1));
      if (read + rows.length > MARGIN_READ_LIMIT) partial = true;
      for (const row of rows.slice(0, MARGIN_READ_LIMIT - read)) {
        const sum = items.get(row.variantId) ?? { units: 0, revenue: 0, cost: 0, estimated: 0, missing: 0 };
        items.set(row.variantId, {
          units: sum.units + row.units, revenue: sum.revenue + row.revenue, cost: sum.cost + row.cost,
          estimated: sum.estimated + row.estimated, missing: sum.missing + row.missing,
        });
      }
      read += Math.min(rows.length, MARGIN_READ_LIMIT - read);
      if (partial) break;
    }
    const all = [...items].sort(([, a], [, b]) => b.revenue - a.revenue || b.units - a.units);
    const totals = all.reduce((sum, [, item]) => ({
      revenue: sum.revenue + item.revenue, cost: sum.cost + item.cost,
      estimated: sum.estimated + item.estimated, missing: sum.missing + item.missing,
    }), { revenue: 0, cost: 0, estimated: 0, missing: 0 });
    const itemOf = stockItemReader(ctx);
    const rows = await Promise.all(all.slice(0, MARGIN_ITEMS_SHOWN).map(async ([variantId, item]) => {
      const { variant, label } = await itemOf(variantId);
      return {
        variantId, itemLabel: label, sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack, ...item, ...marginOf(item.revenue, item.cost),
        incomplete: item.estimated > 0 || item.missing > 0,
      };
    }));
    return {
      started: true as const, method: valuation.method, valuing: valuation.valuing, filling: await marginBackfillRunning(ctx),
      rows, items: all.length, hidden: Math.max(0, all.length - MARGIN_ITEMS_SHOWN),
      totals: {
        ...totals, ...marginOf(totals.revenue, totals.cost), incomplete: totals.estimated > 0 || totals.missing > 0,
        incompleteItems: all.filter(([, item]) => item.estimated > 0 || item.missing > 0).length,
      },
      partial,
    };
  },
});

type LossRow = {
  branchId: Id<'branches'>; kind: LossKind; reasonCode: string | null;
  lostUnits: number; lostValue: number; foundUnits: number; foundValue: number; movements: number; estimated: number; missing: number;
};

/**
 * Stock lost and found in one Bangkok month (`YYYY-MM`), by branch, movement kind and reason code: the movements the
 * log lists for the same filters (write-offs, adjustments, stocktake and lot differences, transfer shortfalls, and
 * corrections of those), with units from the log and value from each movement's cost rows. Lost is what left stock,
 * found what turned up; net = lost − found. A transfer shortfall moves no units at the branch (the log shows 0), so its
 * loss is the value left in transit. Sales, service use and supplier returns are not losses.
 */
export const losses = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, month: v.string() },
  handler: async (ctx, { branchId, allBranches, month }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(month)) stockError('INVALID_PERIOD', 'Choose a month.');
    const valuation = await valuationState(ctx);
    if (!valuation) return { started: false as const };
    const window = resortMonthWindow(month);
    const groups = new Map<string, LossRow>();
    const originals = new Map<Id<'stockMovements'>, Promise<Doc<'stockMovements'> | null>>();
    let partial = false;
    scan: for (const id of branchNames.keys()) {
      for (const kind of [...LOSS_KINDS, 'correction'] as const) {
        if (!roomFor(ctx, 1, LOSS_READ_LIMIT + 1)) {
          partial = true;
          break scan;
        }
        const movements = await stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q =>
          q.eq('branchId', id).eq('kind', kind).gte('createdAt', window.from).lt('createdAt', window.to)).take(LOSS_READ_LIMIT + 1));
        if (movements.length > LOSS_READ_LIMIT) partial = true;
        for (const movement of movements.slice(0, LOSS_READ_LIMIT)) {
          // Each movement reads its cost rows, and a correction its original too.
          if (!roomFor(ctx, 2, MOVEMENT_ROWS_MAX + 1)) {
            partial = true;
            break scan;
          }
          if (kind === 'correction') {
            // A correction counts when it undoes (part of) a loss or a find.
            const originalId = movement.originalMovementId;
            if (!originalId) continue;
            if (!originals.has(originalId)) originals.set(originalId, stockRead(ctx, () => ctx.db.get('stockMovements', originalId)));
            const original = await originals.get(originalId);
            if (!original || !isLossKind(original.kind)) continue;
          }
          const short = movement.kind === 'transfer_short';
          if (movement.delta === 0 && !short) continue;
          const cost = movementCost(await movementRows(ctx, movement), 1);
          const key = `${movement.branchId}:${kind}:${movement.reasonCode ?? ''}`;
          const row = groups.get(key) ?? {
            branchId: movement.branchId, kind, reasonCode: movement.reasonCode ?? null,
            lostUnits: 0, lostValue: 0, foundUnits: 0, foundValue: 0, movements: 0, estimated: 0, missing: 0,
          };
          const value = cost?.value ?? 0;
          const lost = short || movement.delta < 0;
          const flags = counted(cost?.cost ?? 'missing');
          groups.set(key, {
            ...row,
            lostUnits: row.lostUnits + (lost ? -movement.delta : 0), lostValue: row.lostValue + (lost ? -value : 0),
            foundUnits: row.foundUnits + (lost ? 0 : movement.delta), foundValue: row.foundValue + (lost ? 0 : value),
            movements: row.movements + 1, estimated: row.estimated + flags.estimated, missing: row.missing + flags.missing,
          });
        }
        if (partial) break scan;
      }
    }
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
      partial,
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

/** Refreshes the receipts of a sale whose cost changed later (a deficit filled by a delivery). */
export const refreshSale = internalMutation({
  args: { movementId: v.id('stockMovements') },
  returns: v.null(),
  handler: async (ctx, { movementId }) => {
    await refreshSaleMargins(ctx, movementId);
    return null;
  },
});

/**
 * The one-time margins backfill, a page per run. `restart` starts it over from the first receipt (an operator's
 * command where valuation finished before margins existed; running it again is harmless).
 */
export const backfill = internalMutation({
  args: { restart: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { restart }) => {
    if (restart) await startMarginBackfill(ctx);
    else await backfillMarginPage(ctx);
    return null;
  },
});
