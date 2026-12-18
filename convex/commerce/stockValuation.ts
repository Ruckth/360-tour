import { paginationOptsValidator, type PaginationResult } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { findStaffGrantByEmail, internalMutation, staffCapabilities, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { listBranchesForAccess } from '../branches/model';
import { budgetPage } from '../lib/readBudget';
import { type PurchasePack } from '../shared/commerce/stock';
import { stockCostMethod, worstQuality, type CostMethod, type CostQuality } from '../shared/commerce/stockCost';
import { resortLocalParts, resortMidnight } from '../shared/time';
import { PURCHASING_MAX_UNIT_COST } from './purchasingTables';
import { readCommerceSettings } from './private/readSettings';
import { editCommerceSettings, type AuditValues } from './private/settings';
import { readStockAccess } from './private/stockAccess';
import { stockSearchTerm } from './private/stockCatalog';
import { stockError, stockQuantity, stockRead, stockText } from './private/stockLedger';
import { stockPage } from './private/stockOperations';
import {
  backfillValuationPage, mergeForMethod, methodAt, readStockValues, readValuationBackfill, revalueLayer,
} from './private/stockValuation';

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

async function costAccess(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  const access = await readStockAccess(ctx, actor, branchId);
  return actor.role === 'owner' || access.buyer || access.lead;
}

/** Cost readers only; All branches is the owner's. Returns the branches the read covers, with their names. */
async function requireCostReader(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>, allBranches?: boolean) {
  if (!await costAccess(ctx, actor, branchId)) stockError('STOCK_FORBIDDEN', 'Only the owner, buyers and stock leads see stock costs.');
  if (allBranches && actor.role !== 'owner') stockError('STOCK_FORBIDDEN', 'Only the owner sees all branches together.');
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
    if (!await costAccess(ctx, ctx.staff, branchId)) return { canRead: false as const, isOwner };
    const settings = await readCommerceSettings(ctx);
    const costing = settings.stockCosting;
    const started = costing?.startedAt !== undefined ? costing : undefined;
    const progress = started ? await readValuationBackfill(ctx) : null;
    const now = Date.now();
    const changes = [...started?.changes ?? []].sort((a, b) => a.effectiveAt - b.effectiveAt);
    const pending = changes.find(change => change.effectiveAt > now);
    const applied = changes.filter(change => change.effectiveAt <= now);
    const branches = isOwner ? (await listBranchesForAccess(ctx, ctx.staff)).filter(branch => branch.state !== 'archived') : [];
    return {
      canRead: true as const, isOwner, settingsRevision: settings.revision,
      method: started ? methodAt(started, now) : null,
      startedAt: started?.startedAt ?? null,
      since: applied.length ? applied[applied.length - 1].effectiveAt : started?.startedAt ?? null,
      pendingChange: pending ? { to: pending.to, effectiveAt: pending.effectiveAt } : null,
      backfill: progress ? { state: progress.state, variantsDone: progress.variantsDone, oversized: progress.oversized.length } : null,
      branches: branches.map(branch => ({ branchId: branch._id, name: branch.name })),
    };
  },
});

/** Stock value, units, in transit (all branches), and how many items need a cost or are below zero. */
export const totals = staffQuery({
  capability: 'checkout', scope: selected,
  args: scopeArgs,
  handler: async (ctx, { branchId, allBranches }) => {
    await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const rows = await stockRead(ctx, () => allBranches
      ? ctx.db.query('stockValues').take(TOTALS_LIMIT + 1)
      : ctx.db.query('stockValues').withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId)).take(TOTALS_LIMIT + 1));
    const counted = rows.slice(0, TOTALS_LIMIT);
    const transit = allBranches ? await stockRead(ctx, () => ctx.db.query('stockValuationLayers').withIndex('by_scope_and_open_and_cost', q =>
      q.eq('scope', 'transit').eq('open', true)).take(TOTALS_LIMIT + 1)) : null;
    return {
      value: counted.reduce((sum, row) => sum + row.value, 0),
      units: counted.reduce((sum, row) => sum + row.quantity, 0),
      needsCost: counted.filter(row => row.needsCost).length,
      belowZero: counted.filter(row => row.quantity < 0).length,
      inTransit: transit && {
        value: transit.slice(0, TOTALS_LIMIT).reduce((sum, row) => sum + row.remainingValue, 0),
        units: transit.slice(0, TOTALS_LIMIT).reduce((sum, row) => sum + row.remainingQty, 0),
      },
      partial: rows.length > TOTALS_LIMIT || (transit?.length ?? 0) > TOTALS_LIMIT,
    };
  },
});

async function readVariant(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const variant = await stockRead(ctx, () => ctx.db.get(variantId));
  const product = variant && !variant.productName ? await stockRead(ctx, () => ctx.db.get(variant.productId)) : null;
  return { variant, name: variant?.productName ?? product?.name };
}

async function itemRow(ctx: QueryCtx, row: Doc<'stockValues'>, branchNames: Map<Id<'branches'>, string>) {
  const { variant, name } = await readVariant(ctx, row.variantId);
  return {
    id: row._id, branchId: row.branchId, branchName: branchNames.get(row.branchId) ?? '', variantId: row.variantId,
    itemLabel: variant ? (name ? `${name} · ${variant.label}` : variant.label) : 'Stock item',
    sku: variant?.sku, stockUnit: variant?.stockUnit, purchasePack: variant?.purchasePack,
    quantity: row.quantity, value: row.value, estimatedQty: row.estimatedQty, missingQty: row.missingQty,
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
    return { ...result, page: await Promise.all(page.map(row => itemRow(ctx, row, branchNames))) };
  },
});

/** The purchase pack a cost row's units came in: the receipt line's (a snapshot), else the item's. */
async function rowPack(ctx: QueryCtx, movement: Doc<'stockMovements'> | null, variant: Doc<'productVariants'> | null): Promise<PurchasePack | undefined> {
  const lineId = movement?.sourceKey.startsWith('purchasing:receipt:')
    ? ctx.db.normalizeId('supplierReceiptLines', movement.sourceKey.slice('purchasing:receipt:'.length)) : null;
  const line = lineId ? await stockRead(ctx, () => ctx.db.get(lineId)) : null;
  return line ? line.pack : variant?.purchasePack;
}

/** Needs a cost: the open stock rows with an estimated or missing cost, oldest first, with where their units came from. */
export const listNeedsCost = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...scopeArgs, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, allBranches, paginationOpts }) => {
    const branchNames = await requireCostReader(ctx, ctx.staff, branchId, allBranches);
    const options = stockPage(paginationOpts);
    const result = budgetPage(ctx, allBranches
      ? await ctx.db.query('stockValuationLayers').withIndex('by_scope_and_open_and_cost', q =>
        q.eq('scope', 'branch').eq('open', true).gt('cost', 'actual')).paginate(options)
      : await ctx.db.query('stockValuationLayers').withIndex('by_scope_and_branchId_and_open_and_cost', q =>
        q.eq('scope', 'branch').eq('branchId', branchId).eq('open', true).gt('cost', 'actual')).paginate(options));
    // Deficit rows (below zero) are open too; they get their cost from the next receipt, not from a person.
    const rows = result.page.filter(row => row.remainingQty > 0);
    const variants = new Map<Id<'productVariants'>, Awaited<ReturnType<typeof readVariant>>>();
    for (const row of rows) if (!variants.has(row.variantId)) variants.set(row.variantId, await readVariant(ctx, row.variantId));
    const page = await Promise.all(rows.map(async row => {
      const { variant, name } = variants.get(row.variantId)!;
      const movement = await stockRead(ctx, () => ctx.db.get(row.movementId));
      return {
        layerId: row._id, branchId: row.branchId, branchName: branchNames.get(row.branchId) ?? '', variantId: row.variantId,
        itemLabel: variant ? (name ? `${name} · ${variant.label}` : variant.label) : 'Stock item', sku: variant?.sku,
        stockUnit: variant?.stockUnit, purchasePack: await rowPack(ctx, movement, variant),
        kind: movement?.kind ?? row.kind, sourceRef: movement?.sourceRef, createdAt: row.createdAt,
        remainingQty: row.remainingQty, remainingValue: row.remainingValue, cost: row.cost,
      };
    }));
    return { ...result, page };
  },
});

/** The movement's cost for the inspect sheet: the value it moved at the branch (else in transit) and its quality. */
export const movementCost = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, movementId: v.id('stockMovements') },
  handler: async (ctx, { branchId, movementId }) => {
    await requireCostReader(ctx, ctx.staff, branchId);
    const movement = await stockRead(ctx, () => ctx.db.get(movementId));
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
    const row = await stockRead(ctx, () => ctx.db.get(layerId));
    let pack: PurchasePack | undefined;
    if (per === 'pack') {
      const [movement, variant] = row ? await Promise.all([
        stockRead(ctx, () => ctx.db.get(row.movementId)), stockRead(ctx, () => ctx.db.get(row.variantId)),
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
  }, async () => {
    if (!await readValuationBackfill(ctx)) {
      await ctx.db.insert('stockValuationBackfill', { state: 'running', throughCreationTime: 0, variantsDone: 0, oversized: [], startedAt });
    }
    await ctx.scheduler.runAfter(0, internal.commerce.stockValuation.backfill, {});
  }, stockCostingAudit);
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
    if (await backfillValuationPage(ctx, maxMovements)) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockValuation.backfill, maxMovements ? { maxMovements } : {});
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
