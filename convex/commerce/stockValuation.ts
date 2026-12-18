import { paginationOptsValidator, type PaginationResult } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { findStaffGrantByEmail, internalMutation, staffCapabilities, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { listBranchesForAccess } from '../branches/model';
import { budgetPage } from '../lib/readBudget';
import { type PurchasePack } from '../shared/commerce/stock';
import { methodAt, stockCostMethod, worstQuality, type CostMethod, type CostQuality } from '../shared/commerce/stockCost';
import { resortLocalParts, resortMidnight } from '../shared/time';
import { PURCHASING_MAX_UNIT_COST } from './purchasingTables';
import { readCommerceSettings } from './private/readSettings';
import { editCommerceSettings, type AuditValues } from './private/settings';
import { canReadStockCost, readStockAccess } from './private/stockAccess';
import { stockItemLabel } from './private/stockAvailability';
import { stockSearchTerm } from './private/stockCatalog';
import { stockError, stockQuantity, stockRead, stockText } from './private/stockLedger';
import { stockPage } from './private/stockOperations';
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
/** Running totals one summary reads; past this it reports a partial total. */
const TOTALS_LIMIT = 4000;
const SEARCH_LIMIT = 20;

/** Cost readers only; All branches is the owner's. Returns the names of the branches the read covers. */
async function requireCostReader(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, allBranches?: boolean) {
  const access = await readStockAccess(ctx, actor, branchId);
  if (!canReadStockCost(actor, access)) stockError('STOCK_FORBIDDEN', 'Only the owner, buyers and stock leads see stock costs.');
  if (!allBranches) return new Map([[branchId, access.branch.name]]);
  if (actor.role !== 'owner') stockError('STOCK_FORBIDDEN', 'Only the owner sees all branches together.');
  const branches = await listBranchesForAccess(ctx, actor);
  return new Map(branches.map(branch => [branch._id, branch.name]));
}

const stockCostingAudit: AuditValues = {
  stockCosting: costing => ({
    method: costing.method, startedAt: costing.startedAt ?? null, startedBy: costing.startedBy ?? null, changes: costing.changes?.length ?? 0,
  }),
};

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
      } : null,
    };
  },
});

/** Stock value, items in stock, value in transit (all branches), and how many items need a cost or are below zero. */
export const totals = staffQuery({
  capability: 'checkout', scope: selected,
  args: scopeArgs,
  handler: async (ctx, { branchId, allBranches }) => {
    await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const rows = await stockRead(ctx, () => allBranches
      ? ctx.db.query('stockValues').take(TOTALS_LIMIT + 1)
      : ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).take(TOTALS_LIMIT + 1));
    const counted = rows.slice(0, TOTALS_LIMIT);
    const transit = allBranches ? await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_scope_and_open', q =>
      q.eq('scope', 'transit').eq('open', true)).take(TOTALS_LIMIT + 1)) : null;
    return {
      value: counted.reduce((sum, row) => sum + row.value, 0),
      items: counted.filter(row => row.quantity > 0).length,
      needsCost: counted.filter(row => row.needsCost).length,
      belowZero: counted.filter(row => row.quantity < 0).length,
      inTransit: transit && { value: transit.slice(0, TOTALS_LIMIT).reduce((sum, row) => sum + row.remainingValue, 0) },
      partial: rows.length > TOTALS_LIMIT || (transit?.length ?? 0) > TOTALS_LIMIT,
      limit: TOTALS_LIMIT,
    };
  },
});

type VariantInfo = { variant: Doc<'productVariants'> | null; label: string };

/** Items read once per call: an item listed at several branches, or with several rows, reads its variant once. */
function variantReader(ctx: QueryCtx) {
  const cache = new Map<Id<'productVariants'>, Promise<VariantInfo>>();
  return (variantId: Id<'productVariants'>) => {
    let info = cache.get(variantId);
    if (!info) {
      info = stockRead(ctx, () => ctx.db.get('productVariants', variantId)).then(async variant =>
        ({ variant, label: variant ? await stockItemLabel(ctx, variant) : 'Stock item' }));
      cache.set(variantId, info);
    }
    return info;
  };
}

function itemRow(row: Doc<'stockValues'>, { variant, label }: VariantInfo, branchNames: Map<Id<'branches'>, string>) {
  return {
    id: row._id, branchId: row.branchId, branchName: branchNames.get(row.branchId) ?? '', variantId: row.variantId,
    itemLabel: label, sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack,
    quantity: row.quantity, value: row.value, estimatedQty: row.estimatedQty, missingQty: row.missingQty,
    estimatedRows: row.estimatedRows, missingRows: row.missingRows,
  };
}

const itemFlag = v.union(v.literal('needsCost'), v.literal('belowZero'));
const matchesFlag = (flag: 'needsCost' | 'belowZero' | undefined) => (row: Doc<'stockValues'>) =>
  !flag || (flag === 'needsCost' ? row.needsCost : row.quantity < 0);

/** The item list: on hand, value and flags per item at the branch (all branches: one row per item and branch). */
export const listItems = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, search: v.optional(v.string()), flag: v.optional(itemFlag), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, search, flag, paginationOpts }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = stockPage(paginationOpts);
    const term = stockSearchTerm(search);
    let result: PaginationResult<Doc<'stockValues'>>;
    if (term) {
      // Search names and SKUs (any status: archived stock still has value); one page of matches.
      const variants = options.cursor ? [] : await stockRead(ctx, () => ctx.db.query('productVariants')
        .withSearchIndex('search_stock', q => q.search('searchText', term)).take(SEARCH_LIMIT));
      const branchIds = allBranches ? [...branchNames.keys()] : [branchId];
      const rows = await Promise.all(variants.flatMap(variant => branchIds.map(id => readStockValues(ctx, id, variant._id))));
      result = { page: rows.filter(row => row !== null), isDone: true, continueCursor: '' };
    } else if (flag === 'needsCost' && !allBranches) {
      result = budgetPage(ctx, await ctx.db.query('stockValues').withIndex('by_branchId_and_needsCost', q =>
        q.eq('branchId', branchId).eq('needsCost', true)).paginate(options));
    } else {
      result = budgetPage(ctx, allBranches
        ? await ctx.db.query('stockValues').paginate(options)
        : await ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).paginate(options));
    }
    const page = result.page.filter(matchesFlag(flag));
    const variantOf = variantReader(ctx);
    return { ...result, page: await Promise.all(page.map(async row => itemRow(row, await variantOf(row.variantId), branchNames))) };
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
    const variantOf = variantReader(ctx);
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
 * corrections and entered costs included. Balance rows (seed, merge) belong to no movement and never count here.
 */
export const movementCost = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, movementId: v.id('stockMovements') },
  handler: async (ctx, { branchId, movementId }) => {
    await requireCostReader(ctx, ctx.staff, branchId);
    const movement = await stockRead(ctx, () => ctx.db.get('stockMovements', movementId));
    if (!movement || movement.branchId !== branchId) stockError('STOCK_MOVEMENT_NOT_FOUND', 'This movement was not found in the selected branch.');
    const rows = await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', movementId)).take(100));
    const branchRows = rows.filter(row => row.scope === 'branch' && row.branchId === branchId);
    const counted = branchRows.length ? branchRows : rows.filter(row => row.scope === 'transit');
    if (!counted.length) return null;
    return {
      value: counted.reduce((sum, row) => sum + row.value, 0),
      cost: counted.reduce<CostQuality>((worst, row) => worstQuality(worst, row.cost), 'actual'),
      inTransit: !branchRows.length,
    };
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
  handler: async (ctx, args) => {
    const grant = await findStaffGrantByEmail(ctx, args.ownerEmail.trim().toLowerCase());
    if (grant?.role !== 'owner' || !grant.tokenIdentifier) stockError('STOCK_FORBIDDEN', 'Name a company owner.');
    const actor: StaffActor = {
      email: grant.email, tokenIdentifier: grant.tokenIdentifier, grantId: grant._id, role: 'owner', companyScope: true,
      branchIds: grant.branchIds, capabilities: staffCapabilities('owner'), pendingInvitation: null,
    };
    const settings = await readCommerceSettings(ctx);
    const costing = settings.stockCosting;
    if (costing?.startedAt === undefined) stockError('STOCK_VALUATION_NOT_STARTED', 'Valuation has not started.');
    const now = Date.now();
    const day = resortLocalParts(args.effectiveAt).date;
    if (args.effectiveAt <= now || !day.endsWith('-01') || resortMidnight(day) !== args.effectiveAt) {
      stockError('INVALID_EFFECTIVE_DATE', 'A method change takes effect at the start of a future month.');
    }
    if (costing.changes?.some(change => change.effectiveAt > now)) stockError('STOCK_COSTING_CHANGE_PENDING', 'A method change is already waiting to take effect.');
    const from = methodAt(costing, args.effectiveAt);
    if (from === args.to) stockError('SETTINGS_UNCHANGED', 'The company already uses this method.');
    const approvalRef = stockText(args.approvalRef, 'Approval reference', 100, true)!;
    const reason = stockText(args.reason, 'Reason', 500, true)!;
    const change = { from, to: args.to, effectiveAt: args.effectiveAt, approvalRef, reason, by: actor.email, at: now };
    await editCommerceSettings(ctx, actor, {
      kind: 'updateSettings', expectedRevision: settings.revision, clientKey: `stock-costing-change:${approvalRef}`, reason,
      input: { operation: 'stockCostMethodChange', from, to: args.to, effectiveAt: args.effectiveAt, approvalRef },
    }, async current => ({ stockCosting: { ...costing, ...current.stockCosting, changes: [...current.stockCosting?.changes ?? [], change] } }), async () => {
      await ctx.scheduler.runAt(args.effectiveAt, internal.commerce.stockValuation.mergeMethod, { cursor: null });
    }, stockCostingAudit);
    return null;
  },
});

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
