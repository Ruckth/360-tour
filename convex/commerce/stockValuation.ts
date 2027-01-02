import { paginationOptsValidator, type PaginationOptions, type PaginationResult } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { findStaffGrantByEmail, internalMutation, staffCapabilities, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { closeUndo } from '../concierge/model';
import { budgetPage } from '../lib/readBudget';
import { type PurchasePack } from '../shared/commerce/stock';
import { isMonth, resortMonthWindow } from '../shared/commerce/stockMargins';
import { methodAt, movementValue, stockCostMethod, type CostMethod } from '../shared/commerce/stockCost';
import { PURCHASING_MAX_UNIT_COST } from './purchasingTables';
import { readCommerceSettings } from './private/readSettings';
import { cancelCostMethodChange, changeCostMethod, stockCostingAudit } from './private/costMethodChange';
import { editCommerceSettings } from './private/settings';
import { canReadStockCost, readStockAccess, requireCostReader } from './private/stockAccess';
import { stockItemReader } from './private/stockAvailability';
import { stockSearchTerm } from './private/stockCatalog';
import { stockError, stockQuantity, stockRead, stockText } from './private/stockLedger';
import { readMovementRows } from './private/stockMargins';
import { stockPage } from './private/stockOperations';
import { readIdle } from './private/stockUse';
import { methodExampleReceipts } from './private/methodExample';
import {
  fillPendingDeficits, mergeForMethod, readStockValues, readValuationBackfill, receiptLineOf, revalueLayer, rowCost, stillListed,
} from './private/stockValuation';
import { backfillStopped, backfillValuationPage, resumeBackfill, startBackfill } from './private/stockValuationBackfill';

/**
 * Stock › Valuation (B1). Costs are for the owner and the branch's buyers and stock leads only, the same rule as an
 * operation's unit costs (getOperation). The owner starts valuation once, choosing the company's one method, which then
 * locks; a later change needs the Revenue Department's approval and goes through the operator-only `changeMethod`.
 */

const selected = 'selectedBranch' as const;
const branchIdArg = { branchId: v.id('branches') };
const scopeArgs = { ...branchIdArg, allBranches: v.optional(v.boolean()) };
/** Rows one page of a sum or of a month-end list reads. The screen asks for every page before it shows a total. */
const SUM_PAGE = 500;
const MONTH_END_PAGE = 200;

/** A page of a whole-table sum: bigger than a list's page, and a page that grew too big splits (`usePaginatedQuery`). */
function sumPage(options: PaginationOptions, max = SUM_PAGE) {
  stockQuantity(options.numItems, 'Page size', 1, max);
  return { numItems: options.numItems, cursor: options.cursor, endCursor: options.endCursor,
    maximumRowsRead: max * 4, maximumBytesRead: 2 * 1024 * 1024 };
}

/** What the Valuation view needs before any cost: who may do what, the method and the backfill's progress. */
export const overview = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    const isOwner = ctx.staff.role === 'owner';
    if (!canReadStockCost(ctx.staff, await readStockAccess(ctx, ctx.staff, branchId))) return { canRead: false as const, isOwner };
    const settings = await readCommerceSettings(ctx);
    const costing = settings.stockCosting;
    const started = costing?.startedAt !== undefined ? costing : undefined;
    const progress = started ? await readValuationBackfill(ctx) : null;
    // eslint-disable-next-line convex-queries/no-clock -- money: the costing method in force now, and the one that starts later
    const now = Date.now();
    const changes = [...started?.changes ?? []].sort((a, b) => a.effectiveAt - b.effectiveAt);
    const pending = changes.find(change => change.effectiveAt > now);
    const applied = changes.filter(change => change.effectiveAt <= now);
    return {
      canRead: true as const, isOwner, settingsRevision: settings.revision,
      method: started ? methodAt(started, now) : null,
      since: applied.length ? applied[applied.length - 1].effectiveAt : started?.startedAt ?? null,
      pendingChange: pending ? { to: pending.to, effectiveAt: pending.effectiveAt } : null,
      backfill: progress ? {
        state: progress.state, variantsDone: progress.variantsDone, oversized: progress.oversizedCount, stopped: await backfillStopped(ctx, progress),
        /** When existing stock was valued: an item that couldn't be rebuilt has no history from before then. */
        doneAt: progress.doneAt ?? null,
      } : null,
    };
  },
});

/**
 * Stock value, items in stock, and how many items need a cost or are below zero: one page of the running totals
 * (one row per item and branch), already added up. The screen loads every page and adds them, so the totals are
 * exact at any size and need nothing stored beside the rows themselves.
 */
export const totalsPage = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, paginationOpts }) => {
    await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = sumPage(paginationOpts);
    const result = budgetPage(ctx, allBranches
      ? await ctx.db.query('stockValues').paginate(options)
      : await ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).paginate(options));
    const sum = { rows: result.page.length, value: 0, items: 0, needsCost: 0, belowZero: 0 };
    for (const row of result.page) {
      sum.value += row.value;
      if (row.quantity > 0) sum.items++;
      if (row.needsCost) sum.needsCost++;
      if (row.quantity < 0) sum.belowZero++;
    }
    return { ...result, page: [sum] };
  },
});

/** Value on the way between branches (the owner's all-branches view): one page of open transit rows, added up. */
export const transitPage = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, paginationOpts }) => {
    await requireCostReader(ctx, ctx.staff, branchId, true);
    const result = budgetPage(ctx, await ctx.db.query('stockValuationLayers').withIndex('by_scope_and_open', q =>
      q.eq('scope', 'transit').eq('open', true)).paginate(sumPage(paginationOpts)));
    return { ...result, page: [{ value: result.page.reduce((sum, row) => sum + row.remainingValue, 0) }] };
  },
});

/** What each item's running total holds now, for the value at the end of a month (`sinceMonthPage` takes off the rest). */
export const monthEndItemsPage = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, paginationOpts }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = sumPage(paginationOpts, MONTH_END_PAGE);
    const result = budgetPage(ctx, allBranches
      ? await ctx.db.query('stockValues').paginate(options)
      : await ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).paginate(options));
    const variantOf = stockItemReader(ctx);
    return { ...result, page: await Promise.all(result.page.map(async row => itemRow(row, await variantOf(row.variantId), branchNames))) };
  },
});

/**
 * One page of the value rows written since a month ended, added up per item and branch: the value at the month's end is
 * what an item holds now less these. `transit` is what moved in goods between branches (the all-branches view only).
 * `later` is the part that restates something from before the month ended: a cost entered or worked out afterwards.
 * `rebuilt` marks an item whose history starts at a balance written after then, so its value at the time isn't known.
 */
export const sinceMonthPage = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, month: v.string(), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, month, paginationOpts }) => {
    await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    if (!isMonth(month)) stockError('INVALID_PERIOD', 'Choose a month.');
    const end = resortMonthWindow(month).to;
    const result = budgetPage(ctx, await ctx.db.query('stockValuationLayers').withIndex('by_createdAt', q => q.gte('createdAt', end))
      .paginate(sumPage(paginationOpts)));
    type Since = {
      branchId: Id<'branches'>; variantId: Id<'productVariants'>;
      quantity: number; value: number; transit: number; later: number; rebuilt: boolean;
      /** Rows since then show that the figure for the month's end rests on a cost nobody had confirmed. */
      unsure: boolean;
    };
    const items = new Map<string, Since>();
    for (const row of result.page) {
      if (!allBranches && (row.branchId !== branchId || row.scope === 'transit')) continue;
      const key = `${row.branchId}:${row.variantId}`;
      const item = items.get(key) ?? { branchId: row.branchId, variantId: row.variantId, quantity: 0, value: 0, transit: 0, later: 0, rebuilt: false, unsure: false };
      items.set(key, item);
      if (row.scope === 'transit') {
        item.transit += row.value;
        continue;
      }
      item.quantity += row.quantity;
      item.value += row.value;
      if (row.source === 'seed') item.rebuilt = true;
      // Units taken at a missing or estimated cost leave no mark on the item today. A sale past the stock is not one:
      // its estimate is for units that weren't there.
      if (row.quantity < 0 && row.cost !== 'actual' && row.source !== 'deficit') item.unsure = true;
      const { linkedLayerId } = row;
      if ((row.source === 'revaluation' || row.source === 'correction') && linkedLayerId) {
        const fixed = await stockRead(ctx, () => ctx.db.get('stockValuationLayers', linkedLayerId));
        if (fixed && fixed.createdAt < end) {
          item.later += row.value;
          item.unsure = true;
        }
      }
    }
    return { ...result, page: [...items.values()] };
  },
});

function itemRow(row: Doc<'stockValues'>, { variant, label }: { variant: Doc<'productVariants'> | null; label: string }, branchNames: Map<Id<'branches'>, string>) {
  return {
    id: row._id, branchId: row.branchId, branchName: branchNames.get(row.branchId) ?? '', variantId: row.variantId,
    itemLabel: label, sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack,
    quantity: row.quantity, value: row.value, estimatedQty: row.estimatedQty, missingQty: row.missingQty,
    estimatedRows: row.estimatedRows, missingRows: row.missingRows,
  };
}

const itemFlag = v.union(v.literal('needsCost'), v.literal('belowZero'), v.literal('idle'));
/** `idle` starts from what is in stock; whether it was used lately is read per row of the page. */
const matchesFlag = (flag: 'needsCost' | 'belowZero' | 'idle' | undefined) => (row: Doc<'stockValues'>) =>
  !flag || (flag === 'needsCost' ? row.needsCost : flag === 'belowZero' ? row.quantity < 0 : row.quantity > 0);

/**
 * The item list, most value first: on hand, value and flags per item at the branch (all branches: one row per item and
 * branch). Below zero starts from the lowest value, where those rows are; a search keeps its own order.
 */
export const listItems = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, search: v.optional(v.string()), flag: v.optional(itemFlag), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, search, flag, paginationOpts }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = stockPage(paginationOpts);
    const term = stockSearchTerm(search);
    const order = flag === 'belowZero' ? 'asc' : 'desc';
    let result: PaginationResult<Doc<'stockValues'>>;
    if (term) {
      // Search names and SKUs (any status: archived stock still has value), a page of matching items at a time.
      const variants = budgetPage(ctx, await ctx.db.query('productVariants')
        .withSearchIndex('search_stock', q => q.search('searchText', term)).paginate(options));
      const branchIds = allBranches ? [...branchNames.keys()] : [branchId];
      const rows = await Promise.all(variants.page.flatMap(variant => branchIds.map(id => readStockValues(ctx, id, variant._id))));
      result = { ...variants, page: rows.filter(row => row !== null) };
    } else if (flag === 'needsCost' && !allBranches) {
      result = budgetPage(ctx, await ctx.db.query('stockValues').withIndex('by_branchId_and_needsCost_and_value', q =>
        q.eq('branchId', branchId).eq('needsCost', true)).order('desc').paginate(options));
    } else {
      result = budgetPage(ctx, allBranches
        ? await ctx.db.query('stockValues').withIndex('by_value').order(order).paginate(options)
        : await ctx.db.query('stockValues').withIndex('by_branchId_and_value', q => q.eq('branchId', branchId)).order(order).paginate(options));
    }
    const variantOf = stockItemReader(ctx);
    // eslint-disable-next-line convex-queries/no-clock -- how many days nothing was sold or used, as of when the list was opened
    const now = Date.now();
    const page = await Promise.all(result.page.filter(matchesFlag(flag)).map(async row => {
      const idle = flag === 'idle' ? await readIdle(ctx, row.branchId, row.variantId, now) : undefined;
      return idle === null ? null : { ...itemRow(row, await variantOf(row.variantId), branchNames), ...idle };
    }));
    return { ...result, page: page.filter(row => row !== null) };
  },
});

/** One of this branch's own items for the picture of the two methods; null when no item has come in at two prices. */
export const methodExample = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    await requireCostReader(ctx, ctx.staff, branchId);
    return await methodExampleReceipts(ctx, branchId);
  },
});

/** The purchase pack a cost row's units came in: the receipt line's (a snapshot), else the item's. */
async function rowPack(ctx: QueryCtx, movement: Doc<'stockMovements'> | null, variant: Doc<'productVariants'> | null): Promise<PurchasePack | undefined> {
  const lineId = movement ? receiptLineOf(ctx, movement) : undefined;
  const line = lineId ? await stockRead(ctx, () => ctx.db.get('supplierReceiptLines', lineId)) : null;
  return line ? line.pack : variant?.purchasePack;
}

function rowMovement(ctx: QueryCtx, row: Doc<'stockValuationLayers'>) {
  const { movementId } = row;
  return movementId ? stockRead(ctx, () => ctx.db.get('stockMovements', movementId)) : Promise.resolve(null);
}

/**
 * Needs a cost: the listed rows, oldest first, with where their units came from: a movement, or a balance (`seed`:
 * stock from before valuation the backfill couldn't replay; `merge`: a method change). Under moving average a row
 * whose units are used up stays listed while the average still carries its estimate (`usedUp`), and one whose units
 * went back to the supplier past its share stays listed while that return still moves the average (`returned`: its
 * share is negative, with or without units left); `unitCost` is the row's own estimate, for `unitCost.quantity` units.
 * A share that has faded below a millionth of a unit since the row was last written is skipped (its cost moves
 * nothing). `averaged`: the item is under moving average, where a cost moves the value by the row's share, not to
 * what its units in stock would be worth.
 */
export const listNeedsCost = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, paginationOpts }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = stockPage(paginationOpts);
    const result = budgetPage(ctx, allBranches
      ? await ctx.db.query('stockValuationLayers').withIndex('by_scope_and_listed', q => q.eq('scope', 'branch').eq('listed', true)).paginate(options)
      : await ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_listed', q =>
        q.eq('scope', 'branch').eq('branchId', branchId).eq('listed', true)).paginate(options));
    const variantOf = stockItemReader(ctx);
    const items = new Map<string, Promise<Doc<'stockValues'> | null>>();
    const itemValues = (row: Doc<'stockValuationLayers'>) => {
      const key = `${row.branchId}:${row.variantId}`;
      if (!items.has(key)) items.set(key, readStockValues(ctx, row.branchId, row.variantId));
      return items.get(key)!;
    };
    const counted = (await Promise.all(result.page.map(async row => ({ row, values: await itemValues(row) }))))
      .filter(({ row, values }) => stillListed(row, values));
    const page = await Promise.all(counted.map(async ({ row, values }) => {
      const [{ variant, label }, movement] = await Promise.all([variantOf(row.variantId), rowMovement(ctx, row)]);
      return {
        layerId: row._id, branchId: row.branchId, branchName: branchNames.get(row.branchId) ?? '', variantId: row.variantId,
        itemLabel: label, sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: await rowPack(ctx, movement, variant),
        balance: row.source === 'seed' || row.source === 'merge' ? row.source : null,
        kind: movement?.kind ?? row.kind, sourceId: movement?.sourceId, sourceRef: movement?.sourceRef, createdAt: row.createdAt,
        remainingQty: row.remainingQty, remainingValue: row.remainingValue, cost: row.cost,
        usedUp: row.remainingQty === 0, returned: (row.averageUnits ?? 0) < 0, averaged: values?.method === 'average',
        unitCost: rowCost(row) ?? { value: 0, quantity: 0 },
      };
    }));
    return { ...result, page };
  },
});

/**
 * The movement's cost for the inspect sheet: the value it moved at the branch (else in transit) and its quality,
 * corrections and entered costs included, over the same rows as Losses (`readMovementRows`); `partial` when it has more
 * than one read takes. Balance rows (seed, merge) belong to no movement and never count here.
 */
export const movementCost = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, movementId: v.id('stockMovements') },
  handler: async (ctx, { branchId, movementId }) => {
    await requireCostReader(ctx, ctx.staff, branchId);
    const movement = await stockRead(ctx, () => ctx.db.get('stockMovements', movementId));
    if (!movement || movement.branchId !== branchId) stockError('STOCK_MOVEMENT_NOT_FOUND', 'This movement was not found in the selected branch.');
    const { rows, more } = await readMovementRows(ctx, movementId);
    const moved = movementValue(rows, branchId);
    return moved && { value: moved.value, cost: moved.cost, inTransit: moved.inTransit, ...(more ? { partial: true as const } : {}) };
  },
});

/** Enter cost for an open estimated or missing row: per base unit, or per pack when its units came in packs. */
export const enterCost = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, layerId: v.id('stockValuationLayers'), unitCost: v.number(), per: v.union(v.literal('unit'), v.literal('pack')), reason: v.string() },
  returns: v.object({ revaluation: v.number(), units: v.number() }),
  handler: async (ctx, { branchId, layerId, unitCost, per, reason }) => {
    await requireCostReader(ctx, ctx.staff, branchId);
    stockQuantity(unitCost, 'Unit cost in satang', 0, PURCHASING_MAX_UNIT_COST);
    const why = stockText(reason, 'Reason', 500, true)!;
    const row = await stockRead(ctx, () => ctx.db.get('stockValuationLayers', layerId));
    let pack: PurchasePack | undefined;
    if (per === 'pack') {
      const [movement, variant] = row ? await Promise.all([
        rowMovement(ctx, row), stockRead(ctx, () => ctx.db.get('productVariants', row.variantId)),
      ]) : [null, null];
      pack = await rowPack(ctx, movement, variant);
      if (!pack) stockError('STOCK_PACK_UNKNOWN', 'These units have no purchase pack. Enter the cost per unit.');
    }
    return revalueLayer(ctx, { layerId, branchId, price: { unitCost, pack }, actor: ctx.staff.email, reason: why });
  },
});

async function startValuation(ctx: MutationCtx, actor: StaffActor, args: { method: CostMethod; reason: string; settingsRevision: number; key: string }) {
  if (!/^[A-Za-z0-9:_-]{1,100}$/.test(args.key)) stockError('INVALID_STOCK_KEY', 'Use a valid operation key.');
  const clientKey = `stock-valuation:${args.key}`;
  const started = (await readCommerceSettings(ctx)).stockCosting?.startedAt !== undefined;
  // A retry of the start that went through replays its receipt; anything else is refused once the method is locked.
  if (started && !await stockRead(ctx, () => ctx.db.query('commerceAdjustments').withIndex('by_requesterKey_and_clientKey', q =>
    q.eq('requesterKey', actor.tokenIdentifier).eq('clientKey', clientKey)).first())) {
    stockError('STOCK_COSTING_LOCKED', 'The cost method is locked. Changing it needs Revenue Department approval.');
  }
  const reason = stockText(args.reason, 'Reason', 500, true)!;
  const startedAt = Date.now();
  await editCommerceSettings(ctx, actor, {
    kind: 'updateSettings', expectedRevision: args.settingsRevision, clientKey, reason,
    input: { operation: 'stockValuationStart', method: args.method },
  }, async current => {
    if (current.stockCosting?.startedAt !== undefined) stockError('STOCK_COSTING_LOCKED', 'The cost method is locked. Changing it needs Revenue Department approval.');
    return { stockCosting: { method: args.method, startedAt, startedBy: actor.email } };
  }, () => startBackfill(ctx, startedAt), stockCostingAudit);
  const saved = (await readCommerceSettings(ctx)).stockCosting;
  if (saved?.startedAt === undefined) throw new Error('Stock valuation start was not saved'); // invariant-only: the settings edit must write it
  return { method: saved.method, startedAt: saved.startedAt };
}

/** Start valuation (owner only, once): saves the company's cost method, locks it and values existing stock. */
export const start = staffMutation({
  capability: 'settings',
  args: { method: stockCostMethod, reason: v.string(), settingsRevision: v.number(), key: v.string() },
  returns: v.object({ method: stockCostMethod, startedAt: v.number() }),
  handler: (ctx, args) => startValuation(ctx, ctx.staff, args),
});

/** The one-time backfill: one page per run, scheduling the next until every item is valued. */
export const backfill = internalMutation({
  args: { maxMovements: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { maxMovements }) => {
    await backfillValuationPage(ctx, maxMovements);
    return null;
  },
});

/** Resume valuing existing stock after a run failed (owner only); see `resumeBackfill`. */
export const resume = staffMutation({
  capability: 'settings',
  args: {},
  returns: v.null(),
  handler: async ctx => {
    await resumeBackfill(ctx);
    return null;
  },
});

/**
 * What an inbound or an emptying left for later (past its budget): deficits to fill beside stock and rows to unlist,
 * a batch per run until none are left. `at` dates the corrections: when the inbound made the cost known.
 */
export const fillDeficits = internalMutation({
  args: { branchId: v.id('branches'), variantId: v.id('productVariants'), at: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await fillPendingDeficits(ctx, args.branchId, args.variantId, args.at)) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockValuation.fillDeficits, args);
    }
    return null;
  },
});

/**
 * Operator-only, after the Revenue Department's Director-General approved a new cost method (Revenue Code §65 bis (6)).
 * Records the change through the settings audit with its approval reference, effective at the start of a future month
 * (resort time); from then each item's open rows merge and follow the new method. There is no button for it.
 */
export const changeMethod = internalMutation({
  args: { ownerEmail: v.string(), to: stockCostMethod, effectiveAt: v.number(), approvalRef: v.string(), reason: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerEmail, ...args }) => {
    const actor = await operatorOwner(ctx, ownerEmail);
    // The operator's own request key: the approval reference and the settings revision it starts from. Running the same
    // command again after it recorded the change starts from a newer revision and is refused as already waiting
    // (STOCK_COSTING_CHANGE_PENDING), so it never records twice; after a cancel (another newer revision), the same
    // reference can be recorded again. Ask AI uses ask-ai:<changeId> instead (commerce/private/aiTasks/changeCostMethod.ts).
    const { revision } = await readCommerceSettings(ctx);
    await changeCostMethod(ctx, actor, args, { clientKey: `stock-costing-change:${args.approvalRef.trim()}:r${revision}` });
    return null;
  },
});

/**
 * Operator-only: takes back a method change that is still waiting to start (recorded by changeMethod or by Ask AI), with
 * its scheduled merge. Name it by its method, start and approval reference. Refused once it has started. When Ask AI
 * recorded it, that change's Undo is closed too (concierge closeUndo), so the page and the AI stop offering it.
 */
export const cancelMethodChange = internalMutation({
  args: { ownerEmail: v.string(), to: stockCostMethod, effectiveAt: v.number(), approvalRef: v.string() },
  returns: v.null(),
  handler: async (ctx, { ownerEmail, ...ref }) => {
    const actor = await operatorOwner(ctx, ownerEmail);
    // A key per cancel run, so a cancel, a redo and a second cancel of the same change are each their own edit. Running
    // it again once nothing waits is refused (STOCK_COSTING_CHANGE_NOT_PENDING) before any write.
    const { revision } = await readCommerceSettings(ctx);
    const { cancelled } = await cancelCostMethodChange(ctx, actor, { ...ref, approvalRef: ref.approvalRef.trim() }, { clientKey: `stock-costing-cancel:r${revision}` });
    if (cancelled?.origin?.via === 'askAi') await closeUndo(ctx, cancelled.origin.changeId);
    return null;
  },
});

/** The company owner an operator command acts as, by email: the real person on the settings history. */
async function operatorOwner(ctx: MutationCtx, ownerEmail: string): Promise<StaffActor> {
  const grant = await findStaffGrantByEmail(ctx, ownerEmail.trim().toLowerCase());
  if (grant?.role !== 'owner' || !grant.tokenIdentifier) stockError('STOCK_FORBIDDEN', 'Name a company owner.');
  return {
    email: grant.email, tokenIdentifier: grant.tokenIdentifier, grantId: grant._id, role: 'owner', companyScope: true,
    branchIds: grant.branchIds, capabilities: staffCapabilities('owner'), pendingInvitation: null,
  };
}

/** At a method change's effective date: merge every item's open rows for the new method, a page at a time. */
export const mergeMethod = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { cursor }) => {
    const result = budgetPage(ctx, await ctx.db.query('stockValues').paginate({ numItems: 50, cursor }));
    for (const row of result.page) await mergeForMethod(ctx, row);
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.commerce.stockValuation.mergeMethod, { cursor: result.continueCursor });
    return null;
  },
});
