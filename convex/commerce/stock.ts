import { purchasePack } from '../shared/commerce/stock';
import { assertRangedPrice, rangedPriceValidator, sameRangedPrice } from '../shared/rangedPrice';
import { orderSellingBranch } from '../shared/branchTypes';
import { mergedStream } from 'convex-helpers/server/stream';
import { streams } from '../lib/streams';
import { createStockBin, readBinBalances, relocateStockBetweenBins } from './private/stockBins';
import { paginationOptsValidator, type PaginationResult } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { adminQuery, internalMutation, staffMutation, staffQuery, type StaffActor, readStockGrant, readStockPolicy, stockGrantRoles } from '../auth/model';
import { requireBranchAccess } from '../branches/model';
import { budgetPage } from '../lib/readBudget';
import { reorderAlert } from '../shared/commerce/stock';
import { MAX_MONEY } from '../shared/money';
import { catalogueFields, recordCatalogueEdit, SKU_REPAIR_ACTOR } from './private/adjustments';
import { checkProductRows, createProductDrafts } from './private/productDrafts';
import { clearDuplicateSku } from './private/skuRepair';
import {
  canReadStockCost, listBranchStockGrants, purchasingPolicyPatch, readPolicyForSave, readStockAccess, requireStockAccess, sellModeOf, writeStockPolicy,
  type StockPermission,
} from './private/stockAccess';
import { loosensSellMode, STOCK_MODE_REASON_MAX, stockSellMode } from '../shared/commerce/stock';
import { BARCODE_MAX_LENGTH, looksLikeBarcode, normalizeBarcode, sameBarcode } from '../shared/commerce/barcode';
import { duplicateBarcode, findVariantsByBarcode, requireFreeBarcode, requireProductEditor } from './private/stockBarcode';
import { activeStockVariants, byCodeOrder, findStockSku, getProductCategory, normalizeStockSku, pendingStockSkus, refreshStockSearch, requireUniqueStockSku, stockSearchFields, stockSearchTerm } from './private/stockCatalog';
import { lowStockMarked } from './private/stockToday';
import { normalizeStockFilter, readIncomingUnits, readReorderPoint, readStockLevel, stockActorLabel, stockError, stockQuantity, stockRead, stockText, writeStockMovement } from './private/stockLedger';
import { writeReorderPoint } from './private/reorderPoint';
import { readItemUse } from './private/stockUse';
import { previewStockCorrection, previewStockOperation, requireBranchMovement, sameStockRevision, STOCK_LINE_LIMIT, stockOperationKey, stockPage, type StockOperationInputKind } from './private/stockOperations';
import { stockOperationInputKind, stockOperationLine, stockReportedStatus } from './stockValidators';
import { PURCHASING_MAX_QUANTITY } from './purchasingTables';
import { lotReceipt } from './stockExpansionTables';
import { catalogueStatus, stockMovementKind, vatProfile } from './validators';
import { canReadCheckoutOrder } from '../pos/model';
import { readCommerceSettings } from './private/readSettings';
import { readGoLiveChecks, startStockSelling } from './private/stockGoLive';
import { supplyItem } from './private/serviceUse';
import { availableApproval } from './private/purchasingCore';
import { anyOpenCountHolds, refuseItemsInOpenCount } from './private/stockCount';
import { costInput, enteredValue } from '../shared/commerce/stockCost';

const branchIdArg = { branchId: v.id('branches') };
const operationLine = v.object(stockOperationLine);
const postOperationLine = v.object({
  ...stockOperationLine,
  expectedRevision: v.number(),
  lotReceipt: v.optional(lotReceipt),
  unitCost: v.optional(v.number()),
});
const operationArgs = {
  ...branchIdArg, kind: stockOperationInputKind, reason: v.optional(v.string()), reasonCode: v.optional(v.string()),
};
const correctionArgs = {
  ...branchIdArg, movementId: v.id('stockMovements'), quantity: v.number(),
};
const paged = { paginationOpts: paginationOptsValidator };
const requestKey = { operationKey: v.string() };
const selected = 'selectedBranch' as const;

export const access = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    const [{ branch, ...access }, { stockGoLive }] = await Promise.all([readStockAccess(ctx, ctx.staff, branchId), readCommerceSettings(ctx)]);
    return {
      ...access,
      canManageGrants: ctx.staff.capabilities.manageTeam,
      canManageProducts: access.lead && ctx.staff.capabilities.operations,
      branchName: branch.name,
      actorEmail: ctx.staff.email,
      canChangeMode: ctx.staff.capabilities.manageTeam,
      /** Unit costs and stock value: the owner, buyers and stock leads. */
      canReadCost: canReadStockCost(ctx.staff, access),
      /** Stocktake rounds: leads start them; leads and receivers count. The owner may do both. */
      canStartCount: access.lead || ctx.staff.role === 'owner',
      canCount: access.lead || access.receiver || ctx.staff.role === 'owner',
      /** Set once the owner started stock selling (goLive); until then the owner sees the checklist button. */
      stockGoLive: stockGoLive ? { at: stockGoLive.at } : null,
    };
  },
});

/**
 * What Balances shows about counting: items flagged "Needs recount" (read to 101) and when a count last posted. Its own
 * query, so the other pages neither read it with `access` nor reload when a flag changes.
 */
export const recountSummary = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const [recountRows, lastCount] = await Promise.all([
      stockRead(ctx, () => ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q =>
        q.eq('branchId', branchId).eq('needsRecount', true)).take(101)),
      stockRead(ctx, () => ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q =>
        q.eq('branchId', branchId).eq('kind', 'count')).order('desc').first()),
    ]);
    return { recountCount: recountRows.length, lastVerifiedCountAt: lastCount?.createdAt ?? null };
  },
});

/**
 * Open problem reports for Activity's "Needs review" tab (read to 101), which only stock leads have. The page asks
 * before it knows the role, so another stock role gets null rather than a refusal.
 */
export const openReportCount = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    if (!(await requireStockAccess(ctx, ctx.staff, branchId, 'read')).lead) return null;
    const reports = await stockRead(ctx, () => ctx.db.query('stockProblemReports').withIndex('by_branch_status_date', q =>
      q.eq('branchId', branchId).eq('status', 'open')).take(101));
    return reports.length;
  },
});

export const setReorderPoint = staffMutation({
  capability: 'checkout', scope: selected,
  args: {
    ...branchIdArg, variantId: v.id('productVariants'),
    quantity: v.union(v.number(), v.null()), expectedRevision: v.number(),
  },
  // The revision this call wrote, or null when the point already was that and nothing changed.
  returns: v.union(v.number(), v.null()),
  handler: (ctx, args) => writeReorderPoint(ctx, ctx.staff, args),
});

async function stockBalanceRow(ctx: QueryCtx, branchId: Id<'branches'>, variant: Doc<'productVariants'>,
  { balance: loaded, includeReorderPoint, includeUse, reorderPoint: loadedPoint }: {
    balance?: Doc<'stockLevels'>; includeReorderPoint?: boolean; includeUse?: boolean; reorderPoint?: Doc<'stockReorderPoints'>;
  } = {},
) {
  const [balance, onOrder, product, reorderPoint, use] = await Promise.all([
    loaded ?? readStockLevel(ctx, branchId, variant._id),
    readIncomingUnits(ctx, branchId, variant._id),
    variant.productName ? null : stockRead(ctx, () => ctx.db.get(variant.productId)),
    loadedPoint ?? (includeReorderPoint ? readReorderPoint(ctx, branchId, variant._id) : null),
    includeUse ? readItemUse(ctx, branchId, variant._id, Date.now()) : null,
  ]);
  const productStatus = variant.productStatus ?? product?.status ?? 'archived';
  return {
    variantId: variant._id, productId: variant.productId,
    productName: variant.productName ?? product?.name ?? variant.label, label: variant.label, sku: variant.sku,
    status: productStatus === 'active' ? variant.status : productStatus,
    price: variant.price, ...(variant.rangedPrice ? { rangedPrice: variant.rangedPrice } : {}), onHand: balance?.onHand ?? 0, onOrder,
    revision: balance?.revision ?? 0, needsRecount: balance?.needsRecount ?? false, hasBalance: balance !== null,
    ...(variant.stockUnit ? { stockUnit: variant.stockUnit } : {}),
    ...(variant.purchasePack ? { purchasePack: variant.purchasePack } : {}),
    lotTracked: variant.lotTracked === true,
    ...(use ? { use } : {}),
    ...(reorderPoint ? {
      reorderPointRevision: reorderPoint.revision,
      ...(reorderPoint.quantity === undefined ? {} : { reorderPoint: reorderPoint.quantity }),
    } : {}),
  };
}

// Service recipes are common to all branches. Editing one never grants access to branch balances.
export const supplyItems = adminQuery({
  args: { ...paged, search: v.optional(v.string()) },
  handler: async (ctx, { search, paginationOpts }) => {
    const result = await activeStockVariants(ctx, stockSearchTerm(search), stockPage(paginationOpts));
    const items = await Promise.all(result.page.map(async variant => {
      const product = await stockRead(ctx, () => ctx.db.get(variant.productId));
      return product?.status === 'active' ? { variantId: variant._id, ...supplyItem(variant, product) } : null;
    }));
    return { ...result, page: items.filter(item => item !== null) };
  },
});

export const listBalances = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...paged, search: v.optional(v.string()), recountOnly: v.optional(v.boolean()), lowOnly: v.optional(v.boolean()), includeReorderPoint: v.optional(v.boolean()),
    /** Also what each item used lately, for whoever sets its reorder point (a stock lead). */
    includeUse: v.optional(v.boolean()) },
  handler: async (ctx, { branchId, search, recountOnly, lowOnly, includeReorderPoint, includeUse, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, includeUse ? 'lead' : 'read');
    const options = stockPage(paginationOpts);
    const term = stockSearchTerm(search);
    if ((term && (recountOnly || lowOnly)) || (recountOnly && lowOnly)) {
      stockError('STOCK_FILTER_CONFLICT', 'Choose item search, Low stock or Needs recount.');
    }
    if (lowOnly) {
      // Only the low items, once every point carries its mark; the row checks below stay for archived items.
      const points = ctx.db.query('stockReorderPoints');
      const result = budgetPage(ctx, await (await lowStockMarked(ctx, branchId)
        ? points.withIndex('by_branchId_and_low_and_variantId', q => q.eq('branchId', branchId).eq('low', true))
        : points.withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId))).paginate(options));
      const page = await Promise.all(result.page.map(async reorderPoint => {
        if (reorderPoint.quantity === undefined) return null;
        const balance = await readStockLevel(ctx, branchId, reorderPoint.variantId);
        // Low stock lists every item at or below its reorder point: low, out and below zero (its badge tells which).
        if (!balance || reorderAlert(balance.onHand, reorderPoint.quantity) === null) return null;
        const variant = await stockRead(ctx, () => ctx.db.get(reorderPoint.variantId));
        if (!variant) return null;
        const row = await stockBalanceRow(ctx, branchId, variant, { balance, reorderPoint });
        return row.status === 'active' ? row : null;
      }));
      return { ...result, page: page.filter(row => row !== null) };
    }
    if (recountOnly) {
      const result = budgetPage(ctx, await ctx.db.query('stockLevels').withIndex('by_branchId_and_needsRecount', q =>
        q.eq('branchId', branchId).eq('needsRecount', true)).paginate(options));
      const page = await Promise.all(result.page.map(async balance => {
        const variant = await stockRead(ctx, () => ctx.db.get(balance.variantId));
        return variant ? await stockBalanceRow(ctx, branchId, variant, { balance, includeReorderPoint }) : null;
      }));
      return { ...result, page: page.filter(row => row !== null) };
    }
    const result = await activeStockVariants(ctx, term, options);
    const page = await Promise.all(result.page.map(variant => stockBalanceRow(ctx, branchId, variant, { includeReorderPoint, includeUse })));
    return { ...result, page: page.filter(row => row.status === 'active') };
  },
});

/** What the branch used of one item lately: the suggestion in its reorder point dialog. */
export const itemUse = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, variantId: v.id('productVariants') },
  returns: v.object({ used: v.number(), days: v.number(), busy: v.optional(v.literal(true)) }),
  handler: async (ctx, { branchId, variantId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    // eslint-disable-next-line convex-queries/no-clock -- a suggestion from the last days' use, as of when the dialog was opened
    return await readItemUse(ctx, branchId, variantId, Date.now());
  },
});

/** Resolve items already selected in a form or deep link without paging the catalog. */
export const selectedBalances = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, variantIds: v.array(v.string()), includeRecount: v.optional(v.boolean()), includeReorderPoint: v.optional(v.boolean()) },
  handler: async (ctx, { branchId, variantIds, includeRecount, includeReorderPoint }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    if (variantIds.length > STOCK_LINE_LIMIT) stockError('INVALID_STOCK_LINES', 'Choose at most 50 different stock items.');
    const rows = await Promise.all([...new Set(variantIds)].map(async rawId => {
      const id = ctx.db.normalizeId('productVariants', rawId);
      const variant = id && await stockRead(ctx, () => ctx.db.get(id));
      return variant ? await stockBalanceRow(ctx, branchId, variant, { includeReorderPoint }) : null;
    }));
    return rows.flatMap(row => row && (row.status === 'active' || includeRecount && row.needsRecount) ? [row] : []);
  },
});

const activityFacet = {
  variantId: v.optional(v.id('productVariants')), kind: v.optional(stockMovementKind),
  actor: v.optional(v.string()), reasonCode: v.optional(v.string()),
};
const activityDates = { from: v.optional(v.number()), to: v.optional(v.number()) };

const CORRECTABLE_KINDS: Doc<'stockMovements'>['kind'][] = ['opening', 'adjust', 'write_off', 'return'];

async function activityRow(ctx: QueryCtx, movement: Doc<'stockMovements'>) {
  const variant = movement.itemLabel ? null : await stockRead(ctx, () => ctx.db.get(movement.variantId));
  const name = variant?.productName ?? (variant ? (await stockRead(ctx, () => ctx.db.get(variant.productId)))?.name : undefined);
  return { ...movement, fingerprint: undefined, actor: undefined, actorSearch: undefined,
    itemLabel: movement.itemLabel ?? (variant && name ? `${name} · ${variant.label}` : variant?.label) ?? 'Stock item',
    sku: movement.sku ?? variant?.sku, actorLabel: stockActorLabel(movement.actor, movement.actorLabel) ?? 'Staff member' };
}

/**
 * Rows one step of a filtered Activity list looks at; the screen asks for more steps until its page is full or the list
 * ends. Twice the screen's page at most: a longer page is split by the client, which reads the same rows again.
 */
const ACTIVITY_SCAN = 50;

/** Units postCorrection can still put back on this movement; 0 for the kinds it refuses. */
async function reversibleUnits(ctx: QueryCtx, movement: Doc<'stockMovements'>) {
  if (!CORRECTABLE_KINDS.includes(movement.kind) || !movement.delta) return 0;
  const correction = await stockRead(ctx, () => ctx.db.query('stockCorrections').withIndex('by_original', q => q.eq('originalMovementId', movement._id)).unique());
  return Math.max(0, Math.abs(movement.delta) - (correction?.reversed ?? 0));
}

export const listActivity = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...activityFacet, ...activityDates, ...paged },
  handler: async (ctx, { branchId, variantId, kind, actor, reasonCode, from, to, paginationOpts }) => {
    const access = await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const listRows = (rows: Doc<'stockMovements'>[]) => Promise.all(rows.map(async row => ({
      ...await activityRow(ctx, row), reversibleQuantity: access.lead ? await reversibleUnits(ctx, row) || undefined : undefined,
    })));
    const actorFilter = normalizeStockFilter(actor, 400, 'Staff member');
    const reasonFilter = normalizeStockFilter(reasonCode, 60, 'Reason code');
    const lower = stockQuantity(from ?? 0, 'Start time');
    const upper = stockQuantity(to ?? Number.MAX_SAFE_INTEGER, 'End time', lower);
    const query = ctx.db.query('stockMovements');
    const range = variantId ? query.withIndex('by_variantId_and_branchId_and_createdAt', q =>
      q.eq('variantId', variantId).eq('branchId', branchId).gte('createdAt', lower).lte('createdAt', upper))
      // Stored as the filter is normalized (writeStockMovement), so the index starts at the answer.
      : reasonFilter ? query.withIndex('by_branch_and_reason_and_date', q =>
        q.eq('branchId', branchId).eq('reasonCode', reasonFilter).gte('createdAt', lower).lte('createdAt', upper))
      : kind ? query.withIndex('by_branch_and_kind_and_date', q =>
        q.eq('branchId', branchId).eq('kind', kind).gte('createdAt', lower).lte('createdAt', upper))
      : query.withIndex('by_branch_and_date', q => q.eq('branchId', branchId).gte('createdAt', lower).lte('createdAt', upper));
    const options = stockPage(paginationOpts);
    // Whatever the chosen index doesn't cover is matched after reading.
    if (!actorFilter && !(variantId && (kind || reasonFilter)) && !(reasonFilter && kind)) {
      const result = budgetPage(ctx, await range.order('desc').paginate(options));
      return { ...result, page: await listRows(result.page) };
    }
    // Matched after reading, on a page of the index itself: only a native page keeps its end when rows arrive, and
    // splits where its rows are. The row limit leaves such a page room to grow before it splits.
    const result = budgetPage(ctx, await range.order('desc').paginate({
      ...options, numItems: ACTIVITY_SCAN, maximumRowsRead: 2 * ACTIVITY_SCAN, maximumBytesRead: 512 * 1024,
    }));
    // The staff name is checked on each row's shown label, so rows without a search key match too.
    return { ...result, page: await listRows(result.page.filter(row => (!kind || row.kind === kind) &&
      (!actorFilter || Boolean(normalizeStockFilter(stockActorLabel(row.actor, row.actorLabel), 400, 'Staff member')?.includes(actorFilter))) &&
      (!reasonFilter || row.reasonCode === reasonFilter))) };
  },
});

export const getMovement = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, movementId: v.id('stockMovements') },
  handler: async (ctx, { branchId, movementId }) => {
    const access = await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const movement = await requireBranchMovement(ctx, branchId, movementId);
    const [item, reports, reversibleQuantity] = await Promise.all([
      activityRow(ctx, movement),
      stockRead(ctx, () => ctx.db.query('stockProblemReports').withIndex('by_movement_actor', q =>
        q.eq('movementId', movementId).eq('actor', ctx.staff.tokenIdentifier)).order('desc').take(5)),
      reversibleUnits(ctx, movement),
    ]);
    const raw = movement.sourceId ?? movement.sourceKey.split(':')[1];
    const orderId = raw && ctx.db.normalizeId('orders', raw);
    const returnId = raw && movement.sourceKey.startsWith('return:') ? ctx.db.normalizeId('orderReturns', raw) : null;
    const returned = returnId ? await stockRead(ctx, () => ctx.db.get(returnId)) : null;
    const sourceOrderId = orderId || returned?.orderId;
    const order = sourceOrderId ? await stockRead(ctx, () => ctx.db.get(sourceOrderId)) : null;
    const sellingBranch = orderSellingBranch(order);
    return {
      ...item, canCorrect: access.lead && reversibleQuantity > 0, reversibleQuantity,
      /** A kind this sheet corrects; with nothing left to put back it was already corrected in full. */
      correctableKind: CORRECTABLE_KINDS.includes(movement.kind),
      operationId: raw ? ctx.db.normalizeId('stockOperations', raw) ?? undefined : undefined,
      receiptId: raw ? ctx.db.normalizeId('supplierReceipts', raw) ?? undefined : undefined,
      orderId: order && (!sellingBranch || sellingBranch === branchId) && canReadCheckoutOrder(ctx.staff, order) ? order._id : undefined,
      reports: reports.map(({ _id, status, resolution }) => ({ _id, status, resolution })),
    };
  },
});

export const getOperation = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, operationId: v.id('stockOperations') },
  handler: async (ctx, { branchId, operationId }) => {
    const access = await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const operation = await stockRead(ctx, () => ctx.db.get(operationId));
    if (!operation || operation.branchId !== branchId) stockError('STOCK_OPERATION_NOT_FOUND', 'This operation was not found in the selected branch.');
    const canReadCost = canReadStockCost(ctx.staff, access);
    return {
      ...operation,
      actor: undefined,
      lines: canReadCost ? operation.lines : operation.lines.map(line => ({ ...line, unitCost: undefined })),
    };
  },
});

export const sourceActivity = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, sourceId: v.string(), ...paged },
  handler: async (ctx, { branchId, sourceId, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    stockText(sourceId, 'Source', 200, true);
    const result = budgetPage(ctx, await ctx.db.query('stockMovements').withIndex('by_branch_and_source', q =>
      q.eq('branchId', branchId).eq('sourceId', sourceId)).order('desc').paginate(stockPage(paginationOpts)));
    return { ...result, page: await Promise.all(result.page.map(row => activityRow(ctx, row))) };
  },
});

export const correctionHistory = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, movementId: v.id('stockMovements'), ...paged },
  handler: async (ctx, { branchId, movementId, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    await requireBranchMovement(ctx, branchId, movementId);
    const result = budgetPage(ctx, await ctx.db.query('stockMovements').withIndex('by_originalMovementId', q =>
      q.eq('originalMovementId', movementId)).order('desc').paginate(stockPage(paginationOpts)));
    const page = result.page.filter(row => row.branchId === branchId);
    return { ...result, page: await Promise.all(page.map(row => activityRow(ctx, row))) };
  },
});

function operationPermission(kind: StockOperationInputKind): StockPermission {
  return kind === 'adjust' ? 'lead' : 'receiver';
}

export const previewOperation = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...operationArgs, lines: v.array(operationLine) },
  handler: async (ctx, { branchId, kind, lines, reason, reasonCode }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, operationPermission(kind));
    return await previewStockOperation(ctx, branchId, kind, lines, reason, reasonCode);
  },
});

export const postOperation = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...operationArgs, ...requestKey, lines: v.array(postOperationLine) },
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId, kind } = input;
    await requireStockAccess(ctx, ctx.staff, branchId, operationPermission(kind));
    if (input.lines.length > STOCK_LINE_LIMIT) stockError('INVALID_STOCK_LINES', 'Choose at most 50 different stock items.');
    const key = await stockOperationKey(ctx, ctx.staff, branchId, kind, operationKey, input);
    if (key.previous) return ctx.db.normalizeId('stockOperations', key.previous.resultId)!;
    if (kind === 'count') await refuseItemsInOpenCount(ctx, branchId, input.lines.map(line => line.variantId));
    const preview = await previewStockOperation(ctx, branchId, kind, input.lines, input.reason, input.reasonCode);
    if (preview.requiresReason && (!preview.reason || (kind === 'adjust' && /^other\s*:?$/i.test(preview.reason.normalize('NFKC'))))) {
      stockError('STOCK_REASON_REQUIRED', 'Enter a reason for this stock change.');
    }
    for (const [index, line] of preview.lines.entries()) {
      sameStockRevision(input.lines[index].expectedRevision, line.revision);
      const unitCost = input.lines[index].unitCost;
      if (unitCost !== undefined) stockQuantity(unitCost, 'Unit cost in satang', 0, MAX_MONEY);
    }
    const header = {
      branchId, kind, createdAt: Date.now(), actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email,
      reason: preview.reason ?? (kind === 'adjust' ? preview.reasonCode : undefined), reasonCode: kind === 'opening' ? 'opening_stock' : preview.reasonCode,
    };
    const operationId = await ctx.db.insert('stockOperations', { ...header, lines: [] });
    const lines = [];
    for (const [index, line] of preview.lines.entries()) {
      const damagedStock = kind === 'adjust' && line.delta < 0 && ['damaged', 'expired', 'lost'].includes(header.reasonCode ?? '');
      const unitCost = input.lines[index].unitCost;
      const movement = await writeStockMovement(ctx, {
        ...header, variantId: line.variantId, delta: line.delta, kind: damagedStock ? 'write_off' : kind,
        sourceKey: `stock:${operationId}:${line.variantId}`,
        sourceId: operationId, sourceRef: operationId, clearRecount: kind === 'count', lotReceipt: input.lines[index].lotReceipt,
        // Stock valuation: inbound units at the line's entered cost.
        ...costInput(enteredValue(unitCost, line.delta)),
      });
      lines.push({ ...line, movementId: movement.movementId, ...(unitCost !== undefined ? { unitCost } : {}) });
    }
    await ctx.db.patch(operationId, { lines });
    await key.save('operation', operationId);
    return operationId;
  },
});

export const previewCorrection = staffQuery({
  capability: 'checkout', scope: selected,
  args: correctionArgs,
  handler: async (ctx, { branchId, movementId, quantity }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    const { available, line, requiresReconciliation } = await previewStockCorrection(ctx, branchId, movementId, quantity);
    return { available, line, requiresReconciliation };
  },
});

async function resolveStockReport(ctx: MutationCtx, actor: StaffActor, report: Doc<'stockProblemReports'>, resolution: string, correctionId?: Id<'stockOperations'>) {
  await ctx.db.patch(report._id, { status: 'resolved', revision: report.revision + 1, resolution,
    resolvedAt: Date.now(), resolvedBy: actor.tokenIdentifier, correctionId });
}

async function readReport(ctx: QueryCtx, branchId: Id<'branches'>, reportId: Id<'stockProblemReports'>) {
  const report = await stockRead(ctx, () => ctx.db.get(reportId));
  if (!report || report.branchId !== branchId) stockError('STOCK_REPORT_NOT_FOUND', 'This report was not found in the selected branch.');
  return report;
}

export const postCorrection = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...correctionArgs, ...requestKey, expectedRevision: v.number(), reason: v.string(), reasonCode: v.optional(v.string()),
    reportId: v.optional(v.id('stockProblemReports')), physicalCount: v.optional(v.number()), confirmNegative: v.optional(v.boolean()) },
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId, movementId, quantity } = input;
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    const key = await stockOperationKey(ctx, ctx.staff, branchId, 'correction', operationKey, input);
    if (key.previous) return {
      operationId: key.previous.resultType === 'operation' ? ctx.db.normalizeId('stockOperations', key.previous.resultId) : null,
      reportId: key.previous.resultType === 'report' ? ctx.db.normalizeId('stockProblemReports', key.previous.resultId) : null,
    };
    const { original, line, counter, requiresReconciliation } = await previewStockCorrection(ctx, branchId, movementId, quantity);
    sameStockRevision(input.expectedRevision, line.revision);
    const reason = stockText(input.reason, 'Reason', 1000, true)!;
    const reasonCode = stockText(input.reasonCode, 'Reason code', 60) ?? 'correction';
    const existingReport = input.reportId ? await readReport(ctx, branchId, input.reportId) : null;
    if (existingReport && (existingReport.status !== 'open' || existingReport.movementId !== movementId)) {
      stockError('STOCK_REPORT_MISMATCH', 'Choose an open report for this movement.');
    }
    if (requiresReconciliation && !input.confirmNegative) {
      const reportId = existingReport?._id ?? await ctx.db.insert('stockProblemReports', {
        branchId, movementId, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email, reason,
        createdAt: Date.now(), status: 'open', revision: 1, requestedQuantity: quantity, reviewedRevision: line.revision,
      });
      if (existingReport) await ctx.db.patch(reportId, {
        requestedQuantity: quantity, reviewedRevision: line.revision, revision: existingReport.revision + 1,
      });
      await key.save('report', reportId);
      return { operationId: null, reportId };
    }
    if (requiresReconciliation && (input.physicalCount === undefined || (existingReport?.requestedQuantity !== undefined && existingReport.requestedQuantity !== quantity))) {
      stockError('STOCK_RECONCILIATION_REQUIRED', 'Enter the physical count before confirming a negative correction.');
    }
    if (input.physicalCount !== undefined) stockQuantity(input.physicalCount, 'Physical count');
    const header = {
      branchId, kind: 'correction' as const, createdAt: Date.now(), actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email,
      reason, reasonCode, originalMovementId: movementId,
    };
    const operationId = await ctx.db.insert('stockOperations', { ...header, physicalCount: input.physicalCount, lines: [] });
    const movement = await writeStockMovement(ctx, {
      ...header, variantId: original.variantId, delta: line.delta, sourceKey: `stock:${operationId}:${original.variantId}`,
      sourceId: operationId, sourceRef: operationId, allowNegative: requiresReconciliation, markRecount: requiresReconciliation,
    });
    await ctx.db.patch(operationId, { lines: [{ ...line, movementId: movement.movementId }] });
    if (counter) await ctx.db.patch(counter._id, { reversed: counter.reversed + quantity, revision: counter.revision + 1 });
    else await ctx.db.insert('stockCorrections', { originalMovementId: movementId, reversed: quantity, revision: 1 });
    if (existingReport) {
      if (requiresReconciliation) await ctx.db.patch(existingReport._id, {
        requestedQuantity: quantity, reviewedRevision: line.revision,
      });
      await resolveStockReport(ctx, ctx.staff, existingReport, reason, operationId);
    } else if (requiresReconciliation) {
      const recordedAt = Date.now();
      await ctx.db.insert('stockProblemReports', {
        branchId, movementId, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email, reason,
        createdAt: recordedAt, status: 'resolved', revision: 1, requestedQuantity: quantity, reviewedRevision: line.revision,
        resolution: reason, resolvedAt: recordedAt, resolvedBy: ctx.staff.tokenIdentifier, correctionId: operationId,
      });
    }
    await key.save('operation', operationId);
    return { operationId, reportId: null };
  },
});

export const reportProblem = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...requestKey, movementId: v.id('stockMovements'), reason: v.string() },
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId, movementId } = input;
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const key = await stockOperationKey(ctx, ctx.staff, branchId, 'report', operationKey, input);
    if (key.previous) return ctx.db.normalizeId('stockProblemReports', key.previous.resultId)!;
    await requireBranchMovement(ctx, branchId, movementId);
    const reportId = await ctx.db.insert('stockProblemReports', {
      branchId, movementId, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email,
      reason: stockText(input.reason, 'Problem', 1000, true)!, createdAt: Date.now(), status: 'open', revision: 1,
    });
    await key.save('report', reportId);
    return reportId;
  },
});

export const listReports = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...paged, status: v.optional(stockReportedStatus) },
  handler: async (ctx, { branchId, status, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    const result = budgetPage(ctx, await ctx.db.query('stockProblemReports').withIndex('by_branch_status_date', q =>
      q.eq('branchId', branchId).eq('status', status ?? 'open')).order('desc').paginate(stockPage(paginationOpts)));
    const page = await Promise.all(result.page.map(async row => {
      const movement = await stockRead(ctx, () => ctx.db.get(row.movementId));
      const item = movement?.branchId === branchId ? await activityRow(ctx, movement) : null;
      return { ...row, actor: undefined, resolvedBy: undefined,
        movement: item && { itemLabel: item.itemLabel, kind: item.kind, delta: item.delta } };
    }));
    return { ...result, page };
  },
});

export const resolveReport = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...requestKey, reportId: v.id('stockProblemReports'), expectedRevision: v.number(), reason: v.string() },
  handler: async (ctx, { operationKey, ...input }) => {
    await requireStockAccess(ctx, ctx.staff, input.branchId, 'lead');
    const key = await stockOperationKey(ctx, ctx.staff, input.branchId, 'resolveReport', operationKey, input);
    if (key.previous) return ctx.db.normalizeId('stockProblemReports', key.previous.resultId)!;
    const report = await readReport(ctx, input.branchId, input.reportId);
    if (report.status !== 'open' || report.revision !== input.expectedRevision) stockError('STALE_STOCK_REPORT', 'This report changed. Reload it and review again.');
    await resolveStockReport(ctx, ctx.staff, report, stockText(input.reason, 'Resolution', 1000, true)!);
    await key.save('report', report._id);
    return report._id;
  },
});

export const listCategories = staffQuery({
  capability: 'checkout', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    return await stockRead(ctx, () => ctx.db.query('productCategories').withIndex('by_parentId_and_sort').take(100));
  },
});

async function withProductCategories(ctx: QueryCtx, result: PaginationResult<Doc<'products'>>) {
  const ids = [...new Set(result.page.map(product => product.categoryId))];
  const categories = new Map(await Promise.all(ids.map(async id =>
    [id, (await stockRead(ctx, () => ctx.db.get(id)))?.name] as const)));
  return { ...result, page: result.page.map(product => ({
    ...product, ...(categories.get(product.categoryId) ? { categoryName: categories.get(product.categoryId) } : {}),
  })) };
}

export const listProducts = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...paged, search: v.optional(v.string()), status: v.optional(catalogueStatus) },
  handler: async (ctx, { branchId, search, status, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const term = stockSearchTerm(search);
    const options = stockPage(paginationOpts);
    // What the code finds by SKU or barcode goes first; a barcode never hides what matches by name.
    let first: Doc<'products'>[] = [];
    let skuProductId: Id<'products'> | undefined;
    if (term) {
      const match = await findStockSku(ctx, term);
      skuProductId = match?.productId;
      const product = match && await stockRead(ctx, () => ctx.db.get(match.productId));
      const bySku = product && (!status || product.status === status) ? [product] : [];
      const coded = looksLikeBarcode(term) ? await findVariantsByBarcode(ctx, term) : [];
      const ids = [...new Set(coded.filter(variant => status === 'archived' || variant.status !== 'archived').map(variant => variant.productId))];
      const byBarcode = (await Promise.all(ids.map(id => stockRead(ctx, () => ctx.db.get(id)))))
        .filter(row => row !== null).filter(row => (status ? row.status === status : row.status !== 'archived'));
      if (bySku.length && !byBarcode.length) {
        return await withProductCategories(ctx, { page: options.cursor ? [] : bySku, isDone: true, continueCursor: '' });
      }
      first = byCodeOrder(term, bySku, byBarcode, row => row._id);
    }
    const result = budgetPage(ctx, term
      ? await ctx.db.query('products').withSearchIndex('search_name', q => {
        const result = q.search('name', term);
        return status ? result.eq('status', status) : result;
      }).paginate(options)
      : await ctx.db.query('products').withIndex('by_status_and_sort', q => q.eq('status', status ?? 'active')).paginate(options));
    if (!first.length) return await withProductCategories(ctx, result);
    const listed = new Set([...first.map(row => row._id), skuProductId]);
    const page = result.page.filter(row => !listed.has(row._id));
    return await withProductCategories(ctx, { ...result, page: options.cursor ? page : [...first, ...page] });
  },
});

export const getProduct = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, productId: v.id('products'), includeStock: v.optional(v.boolean()) },
  handler: async (ctx, { branchId, productId, includeStock }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const product = await stockRead(ctx, () => ctx.db.get(productId));
    if (!product) return null;
    const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId', q =>
      q.eq('productId', productId)).take(STOCK_LINE_LIMIT + 1));
    const visible = variants.slice(0, STOCK_LINE_LIMIT);
    return {
      product, variants: visible, hasMoreVariants: variants.length > STOCK_LINE_LIMIT,
      ...(includeStock ? { balances: await Promise.all(visible.map(variant => stockBalanceRow(ctx, branchId, variant))) } : {}),
    };
  },
});

/** Item and branch pairs checked before a product counts as unused. Past this the archive asks. */
const ARCHIVE_PLACES = 100;
const ARCHIVE_TRANSFERS = 10;
/** Draft-phase orders and draft transfers, at all branches together, whose lines are read before the archive asks. */
const ARCHIVE_DRAFTS = 12;

/** A request in one of these can still be sent or approved. An approved one waits while units are left to order. */
const UNSETTLED_REQUESTS: ReadonlySet<Doc<'purchaseRequestLines'>['requestStatus']> = new Set(['draft', 'needs_changes', 'awaiting_approval']);

/** The product's variants at every branch, since products are shared by all of them; null when too many to check. */
async function productPlaces(ctx: QueryCtx, productId: Id<'products'>) {
  const [variants, branches] = await Promise.all([
    stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId', q => q.eq('productId', productId)).take(STOCK_LINE_LIMIT + 1)),
    stockRead(ctx, () => ctx.db.query('branches').take(ARCHIVE_PLACES + 1)),
  ]);
  if (variants.length > STOCK_LINE_LIMIT || variants.length * branches.length > ARCHIVE_PLACES) return null;
  return { variants, branches, places: branches.flatMap(branch => variants.map(variant => ({ branchId: branch._id, variantId: variant._id }))) };
}

/**
 * Whether archiving the product hides stock (or a balance below zero), a customer hold, an open order or a transfer on
 * its way, at any branch. True when there is too much to check.
 */
async function productInUse(ctx: QueryCtx, productId: Id<'products'>): Promise<boolean> {
  const scope = await productPlaces(ctx, productId);
  if (!scope) return true;
  const { variants, branches, places } = scope;
  const levels = await Promise.all(variants.map(variant => stockRead(ctx, () => ctx.db.query('stockLevels')
    .withIndex('by_variantId_and_branchId', q => q.eq('variantId', variant._id)).take(ARCHIVE_PLACES + 1))));
  if (levels.some(rows => rows.some(row => row.onHand !== 0))) return true;
  // A hold is taken from a balance, so only branches with a balance row can have one; units on order come from open order lines.
  const [holds, orders] = await Promise.all([
    Promise.all(levels.flat().map(level => stockRead(ctx, () => ctx.db.query('stockReservations').withIndex('by_branchId_and_variantId_and_state_and_expiresAt',
      q => q.eq('branchId', level.branchId).eq('variantId', level.variantId).eq('state', 'active')).first()))),
    Promise.all(places.map(({ branchId, variantId }) => stockRead(ctx, () => ctx.db.query('purchaseOrderLines').withIndex('by_branchId_and_variantId_and_open',
      q => q.eq('branchId', branchId).eq('variantId', variantId).eq('open', true)).first()))),
  ]);
  if (holds.some(Boolean) || orders.some(Boolean)) return true;
  const transfers = (await Promise.all(branches.map(branch => stockRead(ctx, () => ctx.db.query('stockTransfers')
    .withIndex('by_destinationId_and_state', q => q.eq('destinationId', branch._id).eq('state', 'inTransit')).take(ARCHIVE_TRANSFERS + 1))))).flat();
  if (transfers.length > ARCHIVE_TRANSFERS) return true;
  const ids = new Set(variants.map(variant => variant._id));
  const lines = await Promise.all(transfers.map(transfer => stockRead(ctx, () => ctx.db.query('stockTransferLines')
    .withIndex('by_transferId', q => q.eq('transferId', transfer._id)).take(ARCHIVE_PLACES + 1))));
  return lines.some(rows => rows.length > ARCHIVE_PLACES || rows.some(line => ids.has(line.variantId)));
}

/**
 * Work still waiting on the product at any branch: a delivery held for a decision, a purchase request still to be
 * sent, approved or ordered, or an open count that can still put units on it. `unchecked` means there is too much to
 * check, and `waiting` is then true as well.
 */
async function productWaiting(ctx: QueryCtx, productId: Id<'products'>) {
  const scope = await productPlaces(ctx, productId);
  if (!scope) return { waiting: true, heldDelivery: false, requested: false, counting: false, unchecked: true };
  const [deliveries, requests, counting] = await Promise.all([
    Promise.all(scope.places.map(({ branchId, variantId }) => stockRead(ctx, () => ctx.db.query('purchaseHolds')
      .withIndex('by_branchId_and_status_and_variantId', q => q.eq('branchId', branchId).eq('status', 'open').eq('variantId', variantId)).first()))),
    Promise.all(scope.places.map(({ branchId, variantId }) => stockRead(ctx, () => ctx.db.query('purchaseRequestLines')
      .withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId).eq('variantId', variantId)).order('desc').take(ARCHIVE_PLACES + 1)))),
    anyOpenCountHolds(ctx, scope.variants.map(variant => variant._id)),
  ]);
  const heldDelivery = deliveries.some(Boolean);
  const requested = requests.some(lines => lines.some(line => UNSETTLED_REQUESTS.has(line.requestStatus) || availableApproval(line) > 0));
  // More request lines than one read takes: an older one could still be waiting.
  const unchecked = !requested && requests.some(lines => lines.length > ARCHIVE_PLACES);
  return { waiting: heldDelivery || requested || counting || unchecked, heldDelivery, requested, counting, unchecked };
}

/**
 * Whether an order or a transfer that hasn't been issued yet has the product: a saved draft, or an order waiting for
 * approval. Their lines aren't open, so no other check sees them. `unchecked` means there are too many to read.
 */
async function productUnissued(ctx: QueryCtx, productId: Id<'products'>) {
  const scope = await productPlaces(ctx, productId);
  if (!scope) return { unissued: false, unchecked: true };
  const { variants, branches } = scope;
  // Deleted orders are in their own phase, so the draft phase never holds them.
  const [orders, transfers] = await Promise.all([
    Promise.all(branches.map(branch => stockRead(ctx, () => ctx.db.query('purchaseOrders')
      .withIndex('by_branchId_and_phase_and_updatedAt', q => q.eq('branchId', branch._id).eq('phase', 'draft')).take(ARCHIVE_DRAFTS + 1)))),
    Promise.all(branches.map(branch => stockRead(ctx, () => ctx.db.query('stockTransfers')
      .withIndex('by_destinationId_and_state', q => q.eq('destinationId', branch._id).eq('state', 'draft')).take(ARCHIVE_DRAFTS + 1)))),
  ]);
  const drafts = { orders: orders.flat(), transfers: transfers.flat() };
  if (drafts.orders.length + drafts.transfers.length > ARCHIVE_DRAFTS) return { unissued: false, unchecked: true };
  const lines = await Promise.all([
    ...drafts.orders.map(order => stockRead(ctx, () => ctx.db.query('purchaseOrderLines')
      .withIndex('by_orderId_and_sort', q => q.eq('orderId', order._id)).take(ARCHIVE_PLACES + 1))),
    ...drafts.transfers.map(transfer => stockRead(ctx, () => ctx.db.query('stockTransferLines')
      .withIndex('by_transferId', q => q.eq('transferId', transfer._id)).take(ARCHIVE_PLACES + 1))),
  ]);
  const ids = new Set(variants.map(variant => variant._id));
  const unissued = lines.some(rows => rows.some(line => ids.has(line.variantId)));
  return { unissued, unchecked: !unissued && lines.some(rows => rows.length > ARCHIVE_PLACES) };
}

/** Asked beside `productArchiveImpact`, as its own query: each check reads once per item and branch. */
export const productArchiveWaiting = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, productId: v.id('products') },
  handler: async (ctx, { branchId, productId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    return await productWaiting(ctx, productId);
  },
});

/** A third query for the same reason: it reads each branch's drafts and then their lines. */
export const productArchiveUnissued = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, productId: v.id('products') },
  handler: async (ctx, { branchId, productId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    return await productUnissued(ctx, productId);
  },
});

export const productArchiveImpact = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, productId: v.id('products') },
  handler: async (ctx, { branchId, productId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId',
      q => q.eq('productId', productId)).take(STOCK_LINE_LIMIT + 1));
    const visible = variants.slice(0, STOCK_LINE_LIMIT);
    const rows = await Promise.all(visible.map(async variant => {
      const [balance, hold, lines] = await Promise.all([
        stockBalanceRow(ctx, branchId, variant),
        stockRead(ctx, () => ctx.db.query('stockReservations').withIndex('by_branchId_and_variantId_and_state_and_expiresAt',
          q => q.eq('branchId', branchId).eq('variantId', variant._id).eq('state', 'active')).first()),
        stockRead(ctx, () => ctx.db.query('purchaseOrderLines').withIndex('by_branchId_and_variantId_and_open',
          q => q.eq('branchId', branchId).eq('variantId', variant._id).eq('open', true)).take(21)),
      ]);
      return { balance, hold, lines };
    }));
    return {
      onHand: rows.reduce((total, row) => total + row.balance.onHand, 0),
      onOrder: rows.reduce((total, row) => total + row.balance.onOrder, 0),
      hasStock: rows.some(row => row.balance.onHand !== 0),
      hasReservations: rows.some(row => row.hold !== null),
      /** Something at this or another branch still uses it, so the screen asks before archiving. */
      inUse: await productInUse(ctx, productId),
      openOrders: new Set(rows.flatMap(row => row.lines.map(line => line.orderId))).size,
      partialOrders: rows.some(row => row.lines.length > 20),
      partialVariants: variants.length > STOCK_LINE_LIMIT,
      variantCount: visible.length,
    };
  },
});

export const productHistory = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, ...paged, productId: v.id('products'), variantId: v.optional(v.id('productVariants')), allTargets: v.optional(v.boolean()) },
  handler: async (ctx, { branchId, productId, variantId, allTargets, paginationOpts }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    if (variantId && (await stockRead(ctx, () => ctx.db.get(variantId)))?.productId !== productId) {
      stockError('STOCK_VARIANT_NOT_FOUND', 'This variant does not belong to the product.');
    }
    const options = stockPage(paginationOpts);
    const variants = allTargets && !variantId ? await stockRead(ctx, () => ctx.db.query('productVariants')
      .withIndex('by_productId', q => q.eq('productId', productId)).take(STOCK_LINE_LIMIT)) : null;
    const result = budgetPage(ctx, variants
      ? await mergedStream([
          streams(ctx.db).query('commerceAdjustments').withIndex('by_targetType_and_targetId_and_recordedAt',
            q => q.eq('targetType', 'product').eq('targetId', productId)).order('desc'),
          ...variants.map(variant => streams(ctx.db).query('commerceAdjustments')
            .withIndex('by_targetType_and_targetId_and_recordedAt',
              q => q.eq('targetType', 'variant').eq('targetId', variant._id)).order('desc')),
        ], ['recordedAt']).paginate(options)
      : await ctx.db.query('commerceAdjustments').withIndex('by_targetType_and_targetId_and_recordedAt',
          q => variantId ? q.eq('targetType', 'variant').eq('targetId', variantId) : q.eq('targetType', 'product').eq('targetId', productId))
        .order('desc').paginate(options));
    const categoryIds = new Set(result.page.flatMap(row => [row.before.categoryId, row.after.categoryId])
      .flatMap(value => typeof value === 'string' ? [ctx.db.normalizeId('productCategories', value)] : []).filter(id => id !== null));
    const categoryNames = Object.fromEntries(await Promise.all([...categoryIds].map(async id =>
      [id, (await stockRead(ctx, () => ctx.db.get(id)))?.name ?? 'Unavailable category'] as const)));
    return { ...result, page: result.page.map(({ _id, actorLabel, before, after, recordedAt, revisionBefore, revisionAfter, targetType, targetId }) =>
      ({ _id, actorLabel, before, after, recordedAt, revisionBefore, revisionAfter, targetType, targetId, categoryNames })) };
  },
});

const productVariantInput = v.object({
  variantId: v.optional(v.id('productVariants')), label: v.string(), sku: v.optional(v.string()),
  /** Missing keeps the saved barcode (older clients); null or empty clears it. */
  barcode: v.optional(v.union(v.string(), v.null())),
  stockUnit: v.optional(v.union(v.string(), v.null())), purchasePack: v.optional(v.union(purchasePack, v.null())),
  price: v.number(), rangedPrice: v.optional(rangedPriceValidator), status: v.optional(catalogueStatus),
});

type ProductEdit = Pick<Doc<'products'>, 'categoryId' | 'name' | 'status' | 'vatProfile' | 'minPrice' | 'maxPrice' | 'variantCount'>;
type VariantEdit = Pick<Doc<'productVariants'>, 'label' | 'sku' | 'barcode' | 'price' | 'status' | 'rangedPrice' | 'stockUnit' | 'purchasePack'>;

async function queueVariantSearchRefresh(ctx: MutationCtx, productId: Id<'products'>) {
  await ctx.scheduler.runAfter(0, internal.commerce.stock.backfillVariantSearch, {
    productId, paginationOpts: { numItems: 25, cursor: null }, continueBatches: true,
  });
}

export const saveProduct = staffMutation({
  capability: 'operations', scope: selected,
  args: {
    ...branchIdArg, productId: v.optional(v.id('products')), expectedRevision: v.optional(v.number()),
    categoryId: v.optional(v.id('productCategories')), name: v.string(), vatProfile,
    variants: v.array(productVariantInput),
  },
  handler: async (ctx, input): Promise<Id<'products'>> => {
    await requireProductEditor(ctx, ctx.staff, input.branchId);
    if (input.variants.length < 1 || input.variants.length > STOCK_LINE_LIMIT) {
      stockError('INVALID_STOCK_LINES', 'Provide 1–50 sellable variants.');
    }
    const previous = input.productId ? await stockRead(ctx, () => ctx.db.get(input.productId!)) : null;
    if (input.productId && !previous) stockError('STOCK_PRODUCT_NOT_FOUND', 'This product no longer exists.');
    if (previous && previous.revision !== input.expectedRevision) stockError('STALE_STOCK_PRODUCT', 'This product changed. Reload before saving.');
    if (previous?.status === 'archived') stockError('STOCK_PRODUCT_ARCHIVED', 'An archived product cannot be edited.');
    const oldVariants = previous ? await stockRead(ctx, () => ctx.db.query('productVariants')
      .withIndex('by_productId', q => q.eq('productId', previous._id)).take(STOCK_LINE_LIMIT + 1)) : [];
    const byId = new Map(oldVariants.map(row => [row._id, row]));
    if (previous && oldVariants.length > STOCK_LINE_LIMIT) {
      const editedVariant = input.variants.some(row => {
        const old = row.variantId ? byId.get(row.variantId) : undefined;
        return !old || normalizeStockSku(row.label) !== normalizeStockSku(old.label) ||
          normalizeStockSku(row.sku ?? '') !== normalizeStockSku(old.sku ?? '') ||
          (row.stockUnit !== undefined && (row.stockUnit ?? undefined) !== old.stockUnit) ||
          (row.purchasePack !== undefined && (row.purchasePack?.size !== old.purchasePack?.size || row.purchasePack?.label !== old.purchasePack?.label)) ||
          (row.barcode !== undefined && normalizeBarcode(row.barcode) !== normalizeBarcode(old.barcode)) ||
          !sameRangedPrice(row.rangedPrice, old.rangedPrice) || row.price !== old.price || (row.status ?? old.status) !== old.status;
      });
      if (editedVariant) stockError('STOCK_PRODUCT_LIMIT', 'This imported product has over 50 variants. Save the product details without changing its variants.');
      const fields = {
        name: stockText(input.name, 'Product name', 150, true)!, vatProfile: input.vatProfile,
        categoryId: await getProductCategory(ctx, input.categoryId ?? previous.categoryId),
      };
      const change = await catalogueFields(previous, fields);
      if (Object.keys(change.after).length) {
        await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'product', targetId: previous._id }, previous.revision, {
          ...change,
          apply: async ({ revisionAfter }) => {
            await ctx.db.patch(previous._id, { ...fields, revision: revisionAfter });
            if (previous.name !== fields.name) await queueVariantSearchRefresh(ctx, previous._id);
            return [];
          },
        });
      }
      return previous._id;
    }
    const seen = new Set<Id<'productVariants'>>();
    const variants = [];
    // Share the bounded import read across this product’s variants.
    const pendingSkus = input.variants.some(variant => variant.sku) ? await pendingStockSkus(ctx) : [];
    for (const inputVariant of input.variants) {
      const oldVariant = inputVariant.variantId ? byId.get(inputVariant.variantId) : undefined;
      if (inputVariant.variantId && (!oldVariant || seen.has(inputVariant.variantId))) {
        stockError('INVALID_STOCK_VARIANT', 'Select different variants from this product.');
      }
      if (oldVariant) seen.add(oldVariant._id);
      const label = stockText(inputVariant.label, 'Variant label', 100, true)!;
      const sku = stockText(inputVariant.sku, 'SKU', 80);
      const rangedPrice = inputVariant.rangedPrice;
      if (rangedPrice) assertRangedPrice(rangedPrice);
      const price = rangedPrice?.minimum ?? stockQuantity(inputVariant.price, 'Price in satang');
      const status = inputVariant.status ?? oldVariant?.status ?? 'active';
      if (sku && (sku !== oldVariant?.sku || oldVariant?.normalizedSku !== normalizeStockSku(sku))) {
        await requireUniqueStockSku(ctx, sku, pendingSkus, oldVariant?._id);
      }
      // Missing fields from older clients preserve the setting. Explicit null clears it.
      const stockUnit = inputVariant.stockUnit === undefined ? oldVariant?.stockUnit : stockText(inputVariant.stockUnit ?? undefined, 'Stock unit', 24);
      const pack = inputVariant.purchasePack === undefined ? oldVariant?.purchasePack : inputVariant.purchasePack;
      // An unchanged barcode is left exactly as stored, so an old untidy or shared one never blocks another edit.
      let barcode = oldVariant?.barcode;
      if (inputVariant.barcode !== undefined && normalizeBarcode(inputVariant.barcode) !== normalizeBarcode(barcode)) {
        barcode = normalizeBarcode(inputVariant.barcode) || undefined;
        if ((barcode?.length ?? 0) > BARCODE_MAX_LENGTH) stockError('INVALID_STOCK_TEXT', `Barcode must contain at most ${BARCODE_MAX_LENGTH} characters.`);
      }
      const fields: VariantEdit = {
        label, sku, barcode, price, status, rangedPrice, stockUnit,
        purchasePack: pack ? {
          label: stockText(pack.label, 'Purchase pack', 40, true)!,
          size: stockQuantity(pack.size, 'Units per pack', 2, PURCHASING_MAX_QUANTITY),
        } : undefined,
      };
      variants.push({ fields, oldVariant });
    }
    for (const oldVariant of oldVariants) {
      if (!seen.has(oldVariant._id)) variants.push({ fields: {
        label: oldVariant.label, sku: oldVariant.sku, barcode: oldVariant.barcode, price: oldVariant.price, rangedPrice: oldVariant.rangedPrice, status: oldVariant.status,
      }, oldVariant });
    }
    if (variants.length > STOCK_LINE_LIMIT) stockError('STOCK_PRODUCT_LIMIT', 'Products can have at most 50 variants.');
    const skuKeys = variants.map(row => normalizeStockSku(row.fields.sku ?? '')).filter(Boolean);
    if (new Set(skuKeys).size !== skuKeys.length) stockError('DUPLICATE_STOCK_SKU', 'Use different SKUs for each variant.');
    // A barcode names one item in use. Only a barcode this save changes, or brings back, is checked (like a SKU).
    const coded = variants.filter(row => row.fields.status !== 'archived' && normalizeBarcode(row.fields.barcode));
    const ownVariants = new Set(byId.keys());
    for (const row of coded) {
      const barcode = normalizeBarcode(row.fields.barcode);
      if (row.oldVariant && row.oldVariant.status !== 'archived' && normalizeBarcode(row.oldVariant.barcode) === barcode) continue;
      const twin = coded.find(other => other !== row && sameBarcode(barcode, other.fields.barcode));
      if (twin) duplicateBarcode(barcode, `${input.name.trim()} · ${twin.fields.label}`);
      await requireFreeBarcode(ctx, barcode, ownVariants);
    }
    const activeVariants = variants.filter(row => row.fields.status === 'active');
    if (new Set(activeVariants.map(row => normalizeStockSku(row.fields.label))).size !== activeVariants.length) {
      stockError('DUPLICATE_STOCK_VARIANT', 'Use different labels for active variants.');
    }
    const prices = activeVariants.map(row => row.fields.price);
    if (!prices.length) stockError('STOCK_ACTIVE_VARIANT_REQUIRED', 'Keep an active sellable variant or archive the product.');
    const fields: ProductEdit = {
      categoryId: await getProductCategory(ctx, input.categoryId ?? previous?.categoryId),
      name: stockText(input.name, 'Product name', 150, true)!, vatProfile: input.vatProfile, status: 'active',
      minPrice: Math.min(...prices), maxPrice: Math.max(...activeVariants.map(({ fields }) => fields.rangedPrice?.maximum ?? fields.price)), variantCount: variants.length,
    };
    const productId = previous?._id ?? await ctx.db.insert('products', { ...fields, options: [], sort: 0, revision: 1 });
    const productChange = await catalogueFields(previous ?? {}, fields);
    const changes = await Promise.all(variants.map(async ({ fields: variant, oldVariant }) =>
      await catalogueFields(oldVariant ?? {}, variant)));
    if (Object.keys(productChange.after).length || changes.some(change => Object.keys(change.after).length)) {
      await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'product', targetId: productId }, previous?.revision ?? 0, {
        ...productChange,
        apply: async ({ revisionAfter }) => {
          if (previous) await ctx.db.patch(productId, { ...fields, revision: revisionAfter });
          return [];
        },
      });
    }
    for (const [index, { fields: variant, oldVariant }] of variants.entries()) {
      const search = stockSearchFields(fields, variant);
      const variantId = oldVariant?._id ?? await ctx.db.insert('productVariants',
        { ...variant, ...search, productId, optionValueIds: [], revision: 1 });
      const change = changes[index];
      if (Object.keys(change.after).length) {
        await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'variant', targetId: variantId }, oldVariant?.revision ?? 0, {
          ...change,
          apply: async ({ revisionAfter }) => {
            if (oldVariant) await ctx.db.patch(variantId, { ...variant, ...search, revision: revisionAfter });
            return [];
          },
        });
      } else if (oldVariant) {
        await refreshStockSearch(ctx, oldVariant, fields);
      }
    }
    return productId;
  },
});

async function changeProductStatus(
  ctx: MutationCtx, actor: StaffActor,
  { branchId, productId, expectedRevision }: { branchId: Id<'branches'>; productId: Id<'products'>; expectedRevision: number },
  status: 'active' | 'archived',
  /** `draft`: putting pasted drafts on sale. A restore only brings back what was archived. */
  from: 'archived' | 'draft' = 'archived',
): Promise<Id<'products'>> {
  await requireProductEditor(ctx, actor, branchId);
  const product = await stockRead(ctx, () => ctx.db.get(productId));
  if (!product) stockError('STOCK_PRODUCT_NOT_FOUND', 'This product no longer exists.');
  if (product.revision !== expectedRevision) stockError('STALE_STOCK_PRODUCT', 'This product changed. Reload before changing its status.');
  if (product.status === status) return productId;
  if (status === 'active' && product.status !== from) {
    stockError('STOCK_PRODUCT_NOT_ARCHIVED', from === 'draft' ? 'Only drafts can be put on sale here.' : 'Only archived products can be restored.');
  }
  // A barcode another item took while this product was archived would be on two items once it is back.
  if (status === 'active') {
    const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId',
      q => q.eq('productId', productId)).take(STOCK_LINE_LIMIT + 1));
    const own = new Set(variants.map(variant => variant._id));
    for (const variant of variants) {
      const barcode = normalizeBarcode(variant.barcode);
      if (variant.status !== 'archived' && barcode) await requireFreeBarcode(ctx, barcode, own);
    }
  }
  const fields = { status };
  await recordCatalogueEdit(ctx, actor.email, { targetType: 'product', targetId: productId }, expectedRevision, {
    ...await catalogueFields(product, fields),
    apply: async ({ revisionAfter }) => {
      await ctx.db.patch(productId, { ...fields, revision: revisionAfter });
      const variants = await stockRead(ctx, () => ctx.db.query('productVariants').withIndex('by_productId',
        q => q.eq('productId', productId)).take(STOCK_LINE_LIMIT + 1));
      if (variants.length > STOCK_LINE_LIMIT) await queueVariantSearchRefresh(ctx, productId);
      else for (const variant of variants) await refreshStockSearch(ctx, variant, { ...product, ...fields });
      return [];
    },
  });
  return productId;
}

export const archiveProduct = staffMutation({
  capability: 'operations', scope: selected,
  // `onlyUnused`: the screen archived without asking, so anything that started using the product since then refuses it.
  args: { ...branchIdArg, productId: v.id('products'), expectedRevision: v.number(), onlyUnused: v.optional(v.boolean()) },
  handler: async (ctx, { onlyUnused, ...args }) => {
    await requireProductEditor(ctx, ctx.staff, args.branchId);
    if (onlyUnused) {
      const usedNow = await productInUse(ctx, args.productId) || (await productWaiting(ctx, args.productId)).waiting;
      const drafts = usedNow ? null : await productUnissued(ctx, args.productId);
      if (!drafts || drafts.unissued || drafts.unchecked) {
        stockError('STOCK_PRODUCT_IN_USE', 'This product now has stock, holds, open orders, purchase requests or an open count. Check them before archiving.');
      }
    }
    return await changeProductStatus(ctx, ctx.staff, args, 'archived');
  },
});

export const restoreProduct = staffMutation({
  capability: 'operations', scope: selected,
  args: { ...branchIdArg, productId: v.id('products'), expectedRevision: v.number() },
  handler: (ctx, args) => changeProductStatus(ctx, ctx.staff, args, 'active'),
});

/** Products one bulk change takes: each reads and rewrites its own items. The screen sends a longer selection in parts. */
const BULK_PRODUCTS = 10;

/**
 * One change to several products: archive, bring back, put drafts on sale, or move to a category. All or none, so a
 * product somebody changed meanwhile refuses the lot rather than half of it.
 */
export const updateProducts = staffMutation({
  capability: 'operations', scope: selected,
  args: {
    ...branchIdArg, products: v.array(v.object({ productId: v.id('products'), expectedRevision: v.number() })),
    change: v.union(
      v.object({ kind: v.union(v.literal('archive'), v.literal('restore'), v.literal('sell')) }),
      v.object({ kind: v.literal('category'), categoryId: v.id('productCategories') }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { branchId, products, change }) => {
    await requireProductEditor(ctx, ctx.staff, branchId);
    if (products.length < 1 || products.length > BULK_PRODUCTS || new Set(products.map(row => row.productId)).size !== products.length) {
      stockError('INVALID_STOCK_LINES', `Choose 1–${BULK_PRODUCTS} different products.`);
    }
    if (change.kind === 'category') await getProductCategory(ctx, change.categoryId);
    for (const row of products) {
      if (change.kind !== 'category') {
        await changeProductStatus(ctx, ctx.staff, { branchId, ...row }, change.kind === 'archive' ? 'archived' : 'active', change.kind === 'sell' ? 'draft' : 'archived');
        continue;
      }
      const product = await stockRead(ctx, () => ctx.db.get(row.productId));
      if (!product) stockError('STOCK_PRODUCT_NOT_FOUND', 'This product no longer exists.');
      if (product.revision !== row.expectedRevision) stockError('STALE_STOCK_PRODUCT', `“${product.name}” changed. Choose the products again.`);
      if (product.status === 'archived') stockError('STOCK_PRODUCT_ARCHIVED', 'An archived product cannot be edited.');
      if (product.categoryId === change.categoryId) continue;
      const fields = { categoryId: change.categoryId };
      await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'product', targetId: product._id }, product.revision, {
        ...await catalogueFields(product, fields),
        apply: async ({ revisionAfter }) => {
          await ctx.db.patch(product._id, { ...fields, revision: revisionAfter });
          return [];
        },
      });
    }
    return null;
  },
});

const pastedRow = { name: v.string(), barcode: v.optional(v.string()) };

/** Which rows of a pasted list can't be added as they are: the name or the barcode is already in use. */
export const pastedProducts = staffQuery({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, rows: v.array(v.object(pastedRow)) },
  handler: async (ctx, { branchId, rows }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    return await checkProductRows(ctx, rows);
  },
});

/** Adds a pasted list as drafts. A resend of the same list after a lost answer adds nothing twice. */
export const addProductDrafts = staffMutation({
  capability: 'operations', scope: selected,
  args: { ...branchIdArg, ...requestKey, rows: v.array(v.object({ ...pastedRow, price: v.number(), category: v.optional(v.string()) })) },
  returns: v.null(),
  handler: async (ctx, { operationKey, ...input }) => {
    await requireProductEditor(ctx, ctx.staff, input.branchId);
    const key = await stockOperationKey(ctx, ctx.staff, input.branchId, 'productDrafts', operationKey, input);
    if (key.previous) return null;
    const [first] = await createProductDrafts(ctx, ctx.staff, input.rows);
    await key.save('products', first);
    return null;
  },
});

export const clearConflictingSku = internalMutation({
  args: {
    variantId: v.id('productVariants'), keepVariantId: v.id('productVariants'),
    expectedSku: v.string(), expectedProductRevision: v.number(),
  },
  returns: v.null(),
  // The same helper as Ask AI's "Clear a duplicate SKU" card, as the system actor with the edit log's own keys.
  handler: async (ctx, { variantId, keepVariantId, expectedSku, expectedProductRevision }) => {
    await clearDuplicateSku(ctx, SKU_REPAIR_ACTOR, {
      keepVariantId, clearVariantIds: [variantId], expected: [{ variantId, sku: expectedSku, productRevision: expectedProductRevision }],
    }, { undo: false });
    return null;
  },
});

export const backfillVariantSearch = internalMutation({
  args: { ...paged, productId: v.optional(v.id('products')), continueBatches: v.optional(v.boolean()) },
  returns: v.object({ updated: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { productId, paginationOpts, continueBatches }) => {
    const variants = ctx.db.query('productVariants');
    const options = stockPage(paginationOpts);
    const result = budgetPage(ctx, productId
      ? await variants.withIndex('by_productId', q => q.eq('productId', productId)).paginate(options)
      : await variants.paginate(options));
    const products = new Map<Id<'products'>, Doc<'products'> | null>();
    let updated = 0;
    for (const variant of result.page) {
      if (!products.has(variant.productId)) products.set(variant.productId, await stockRead(ctx, () => ctx.db.get(variant.productId)));
      const product = products.get(variant.productId);
      if (product && await refreshStockSearch(ctx, variant, product, true)) updated++;
    }
    if (continueBatches && !result.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stock.backfillVariantSearch, {
        productId, paginationOpts: { numItems: options.numItems, cursor: result.continueCursor }, continueBatches,
      });
    }
    return { updated, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});

export const branchPolicy = staffQuery({
  capability: 'manageTeam', scope: selected,
  args: branchIdArg,
  handler: async (ctx, { branchId }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const policy = await readStockPolicy(ctx, branchId);
    return policy && {
      directOrder: policy.directOrder, directReceipt: policy.directReceipt, revision: policy.revision,
      separateReceiving: policy.separateReceiving ?? false, directOrderLimit: policy.directOrderLimit ?? null,
      overReceiptTolerancePct: policy.overReceiptTolerancePct ?? 0,
      receivingContact: policy.receivingContact ?? '', receivingPhone: policy.receivingPhone ?? '',
    };
  },
});

export const listGrants = staffQuery({
  capability: 'manageTeam', scope: selected,
  args: { ...branchIdArg, ...paged, email: v.optional(v.string()), search: v.optional(v.string()) },
  handler: async (ctx, { branchId, paginationOpts, email, search }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    return await listBranchStockGrants(ctx, branchId, paginationOpts, email, search);
  },
});

export const setGrant = staffMutation({
  capability: 'manageTeam', scope: selected,
  args: { ...branchIdArg, staffGrantId: v.id('staffGrants'), roles: stockGrantRoles, expectedRevision: v.number() },
  handler: async (ctx, { branchId, staffGrantId, roles, expectedRevision }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const staff = await stockRead(ctx, () => ctx.db.get(staffGrantId));
    if (!staff || (staff.role !== 'owner' && !staff.branchIds.includes(branchId))) {
      stockError('BRANCH_FORBIDDEN', 'Assign this staff member to the branch before granting stock permissions.');
    }
    const current = await readStockGrant(ctx, branchId, staffGrantId);
    if ((current?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_GRANT', 'This access grant changed. Reload and try again.');
    const values = { roles, revision: expectedRevision + 1, changedBy: ctx.staff.tokenIdentifier, changedAt: Date.now() };
    if (current) await ctx.db.patch(current._id, values);
    else await ctx.db.insert('stockGrants', { ...values, branchId, staffGrantId });
    return values.revision;
  },
});

export const setBranchPolicy = staffMutation({
  capability: 'manageTeam', scope: selected,
  args: {
    ...branchIdArg, directOrder: v.boolean(), directReceipt: v.boolean(), expectedRevision: v.number(),
    // Purchasing policies; omitted fields keep their current value.
    separateReceiving: v.optional(v.boolean()), directOrderLimit: v.optional(v.union(v.number(), v.null())),
    overReceiptTolerancePct: v.optional(v.number()),
    receivingContact: v.optional(v.string()), receivingPhone: v.optional(v.string()),
  },
  handler: async (ctx, { branchId, directOrder, directReceipt, expectedRevision, ...purchasing }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const current = await readStockPolicy(ctx, branchId);
    if ((current?.revision ?? 0) !== expectedRevision) stockError('STALE_STOCK_POLICY', 'This branch policy changed. Reload and try again.');
    const values = {
      directOrder, directReceipt, ...purchasingPolicyPatch(purchasing),
      revision: expectedRevision + 1, changedBy: ctx.staff.tokenIdentifier, changedAt: Date.now(),
    };
    if (current) await ctx.db.patch(current._id, values);
    else await ctx.db.insert('stockBranchPolicies', { ...values, branchId });
    return values.revision;
  },
});

/**
 * The owner's checkout stock mode for one branch, a separate save from the purchasing policy above
 * (same row and revision). Block needs a whole-branch count first; loosening needs a reason. Each
 * change writes one history row.
 */
export const setStockMode = staffMutation({
  capability: 'manageTeam', scope: selected,
  args: { ...branchIdArg, sellMode: stockSellMode, reason: v.optional(v.string()), expectedRevision: v.number() },
  returns: v.number(),
  handler: async (ctx, { branchId, sellMode, reason, expectedRevision }) => {
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    const current = await readPolicyForSave(ctx, branchId, expectedRevision);
    const before = sellModeOf(current);
    if (before === sellMode) return expectedRevision;
    if (sellMode === 'block' && current?.blockUnlockedAt === undefined) {
      stockError('stock_mode_locked', `Count the whole ${branch.name} before using Block.`, { branchName: branch.name });
    }
    const why = reason?.trim() || undefined;
    if (why && why.length > STOCK_MODE_REASON_MAX) stockError('reason_too_long', `Keep the reason within ${STOCK_MODE_REASON_MAX} characters.`);
    if (loosensSellMode(before, sellMode) && !why) stockError('reason_required', 'Choose a reason first.');
    return await writeStockPolicy(ctx, {
      branchId, current, actor: ctx.staff, values: { sellMode },
      history: { kind: 'sell_mode_changed', before: { sellMode: before }, after: { sellMode }, ...(why ? { reason: why } : {}) },
    });
  },
});

/** The go-live checklist for every selling branch (owner only): blockers, warnings and passed checks. */
export const goLiveChecks = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: (ctx) => readGoLiveChecks(ctx, ctx.staff),
});

/**
 * Starts stock selling (owner only, once): each branch's start mode (Warn unless chosen; Block only
 * where unlocked) and the Products sale switch (Managers only unless chosen), in one transaction.
 */
export const goLive = staffMutation({
  capability: 'manageTeam',
  args: {
    key: v.string(), settingsRevision: v.number(),
    products: v.optional(v.union(v.literal('managers'), v.literal('everyone'))), reason: v.optional(v.string()),
    startModes: v.array(v.object({ branchId: v.id('branches'), expectedRevision: v.number(), sellMode: v.optional(stockSellMode) })),
  },
  handler: (ctx, args) => startStockSelling(ctx, ctx.staff, args),
});

const binVariant = { ...branchIdArg, variantId: v.id('productVariants') };
const binLocation = v.union(v.id('stockBins'), v.null());

export const binBalances = staffQuery({
  capability: 'checkout', scope: selected,
  args: binVariant,
  handler: (ctx, args) => readBinBalances(ctx, ctx.staff, args),
});

export const addBin = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...branchIdArg, name: v.string() },
  handler: (ctx, args) => createStockBin(ctx, ctx.staff, args),
});

export const relocateBinStock = staffMutation({
  capability: 'checkout', scope: selected,
  args: { ...binVariant, from: binLocation, to: binLocation, lotId: v.optional(v.id('stockLots')), quantity: v.number(), requestKey: v.string() },
  handler: (ctx, args) => relocateStockBetweenBins(ctx, ctx.staff, args),
});
