import { mergedStream, stream } from 'convex-helpers/server/stream';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { listBranchesForAccess } from '../../branches/model';
import { budgetPage, readBudget } from '../../lib/readBudget';
import schema from '../../schema';
import { balanceAlert } from '../../shared/commerce/stock';
import { holdsStockRole, readStaffGrantId, readStockAccess } from './stockAccess';
import { activeStockVariants } from './stockCatalog';
import { readIncomingUnits, readReorderPoint, readStockLevel, stockError, stockRead } from './stockLedger';
import type { stockPage } from './stockOperations';
import { transferLines } from './stockTransfers';

/**
 * Stock › Balances › All branches. One grid of on-hand and incoming units per item across the branches the viewer
 * may read. A branch counts only where the viewer is assigned (or is the owner) AND holds a stock role there: the
 * same rule the single-branch Balances list applies (readStockAccess). Every other branch is never read, named or
 * summed. No money values: cashiers with a stock role see Balances.
 */

/** Columns in the grid. A viewer with more readable branches sees the first ones by name, and is told. */
export const COMPARE_BRANCH_LIMIT = 12;
/** In-transit transfers read per branch. Past this the branch's incoming reports it is not complete. */
export const COMPARE_TRANSIT_LIMIT = 30;
/** Items per page: each reads a cell at up to COMPARE_BRANCH_LIMIT branches. */
export const COMPARE_PAGE_MAX = 20;

export type CompareFilter = 'all' | 'low' | 'out';

/**
 * The branches the viewer reads, by name. `canSendFrom`: the viewer may raise a transfer out of it (a Requester there,
 * and the branch is open). `active`: it can receive one.
 */
export async function compareBranches(ctx: QueryCtx, actor: StaffActor) {
  const listed = (await listBranchesForAccess(ctx, actor)).sort((a, b) => a.name.localeCompare(b.name) || (a._id < b._id ? -1 : 1));
  // The cheap check first (one grant read each); the full access (branch and policy reads) only for the branches that stay.
  const staffGrantId = await readStaffGrantId(ctx, actor);
  const holds = await Promise.all(listed.map(branch => holdsStockRole(ctx, staffGrantId, branch._id)));
  const readable = listed.filter((_, index) => holds[index]);
  const kept = await Promise.all(readable.slice(0, COMPARE_BRANCH_LIMIT).map(async branch => ({ branch, access: await readStockAccess(ctx, actor, branch._id) })));
  return {
    branches: kept.filter(({ access }) => access.read).map(({ branch, access }) => ({
      branchId: branch._id, name: branch.name, active: branch.state === 'active',
      canSendFrom: access.requester && branch.state === 'active',
    })),
    capped: readable.length > COMPARE_BRANCH_LIMIT,
  };
}

type CompareBranch = Awaited<ReturnType<typeof compareBranches>>['branches'][number];

/** Units still to arrive at the branch on transfers in transit (sent, not yet received), per item. */
async function readTransitUnits(ctx: QueryCtx, branchId: Id<'branches'>) {
  const transfers = await stockRead(ctx, () => ctx.db.query('stockTransfers').withIndex('by_destinationId_and_state', q =>
    q.eq('destinationId', branchId).eq('state', 'inTransit')).take(COMPARE_TRANSIT_LIMIT + 1));
  const lines = await Promise.all(transfers.slice(0, COMPARE_TRANSIT_LIMIT).map(transfer => stockRead(ctx, () => transferLines(ctx, transfer._id))));
  const units = new Map<Id<'productVariants'>, number>();
  for (const line of lines.flat()) units.set(line.variantId, (units.get(line.variantId) ?? 0) + Math.max(0, line.quantity - line.received));
  return { units, complete: transfers.length <= COMPARE_TRANSIT_LIMIT };
}

type Transit = Awaited<ReturnType<typeof readTransitUnits>>;

async function compareCell(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>, transit: Transit) {
  const [balance, onOrder, point] = await Promise.all([
    readStockLevel(ctx, branchId, variantId), readIncomingUnits(ctx, branchId, variantId), readReorderPoint(ctx, branchId, variantId),
  ]);
  const onHand = balance?.onHand ?? 0;
  const reorderPoint = point?.quantity;
  return {
    branchId, onHand, onOrder, inTransit: transit.units.get(variantId) ?? 0,
    ...(transit.complete ? {} : { transitMore: true as const }),
    hasBalance: balance !== null, needsRecount: balance?.needsRecount ?? false,
    ...(reorderPoint === undefined ? {} : { reorderPoint }),
    alert: balanceAlert({ hasBalance: balance !== null, onHand, reorderPoint }),
  };
}

async function compareRow(ctx: QueryCtx, variant: Doc<'productVariants'>, branches: CompareBranch[], transits: Transit[]) {
  const product = variant.productName ? null : await stockRead(ctx, () => ctx.db.get(variant.productId));
  const productStatus = variant.productStatus ?? product?.status ?? 'archived';
  if (productStatus !== 'active' || variant.status !== 'active') return null;
  return {
    variantId: variant._id, productId: variant.productId,
    productName: variant.productName ?? product?.name ?? variant.label, label: variant.label, sku: variant.sku,
    ...(variant.stockUnit ? { stockUnit: variant.stockUnit } : {}),
    ...(variant.purchasePack ? { purchasePack: variant.purchasePack } : {}),
    lotTracked: variant.lotTracked === true,
    cells: await Promise.all(branches.map((branch, index) => compareCell(ctx, branch.branchId, variant._id, transits[index]))),
  };
}

/**
 * One page of items with a cell for every readable branch. Low and Out list the items with a reorder point at some readable
 * branch where reorderAlert says so (Balances' Low stock view, across branches); the page walks the reorder points of the
 * readable branches merged by item, so it stays stable and a short page still has a cursor.
 */
export async function compareBalances(
  ctx: QueryCtx, actor: StaffActor, options: ReturnType<typeof stockPage>, term: string | undefined, filter: CompareFilter,
) {
  if (options.numItems > COMPARE_PAGE_MAX) stockError('INVALID_STOCK_QUANTITY', `Compare branches pages at most ${COMPARE_PAGE_MAX} items.`);
  const { branches } = await compareBranches(ctx, actor);
  // Nothing to compare with fewer than two readable branches: say nothing about the one there is.
  if (branches.length < 2) return { page: [], isDone: true, continueCursor: '' };

  const source = filter === 'all'
    ? await activeStockVariants(ctx, term, options)
    : await lowStockVariants(ctx, branches, options);
  const transits = source.page.length ? await Promise.all(branches.map(branch => readTransitUnits(ctx, branch.branchId))) : [];
  const rows = await Promise.all(source.page.map(variant => compareRow(ctx, variant, branches, transits)));
  const wanted = (row: NonNullable<(typeof rows)[number]>) => filter === 'all'
    || row.cells.some(cell => filter === 'low' ? cell.alert !== null : cell.alert === 'out');
  return { page: rows.flatMap(row => row && wanted(row) ? [row] : []), isDone: source.isDone, continueCursor: source.continueCursor };
}

/**
 * Items with a reorder point row at any of the branches, each once, in item order. A cleared point keeps its row with no
 * quantity, so rows are not filtered here: a filter below `distinct` would let a page that reads only such rows jump its cursor
 * past an item another branch has a real point on. The page's own check (`wanted`) drops items with no alert.
 */
async function lowStockVariants(ctx: QueryCtx, branches: CompareBranch[], options: ReturnType<typeof stockPage>) {
  const points = mergedStream(branches.map(branch => stream(ctx.db, schema).query('stockReorderPoints')
    .withIndex('by_branchId_and_variantId', q => q.eq('branchId', branch.branchId))), ['variantId']).distinct(['variantId']);
  const result = budgetPage(ctx, await points.paginate(options));
  // `distinct` over the merged streams opens one range per branch for each item it returns; budgetPage counted one.
  // A page that ends inside the stream opens one more per branch to look past its last item: counted too, so this errs high.
  const budget = readBudget(ctx);
  for (let n = 0; n < (result.page.length + 1) * branches.length; n++) budget.range();
  budget.assert();
  const variants = await Promise.all(result.page.map(point => stockRead(ctx, () => ctx.db.get(point.variantId))));
  return { ...result, page: variants.filter(variant => variant !== null) };
}
