import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { requireBranchAccess } from '../../branches/model';
import { readCommerceSettings, readCountPause, readSellMode, readStockAvailability } from '../../commerce/model';
import { openHandoversForOrder } from './handoverCustody';
import { handoverLineId } from './stockDemand';
import { countingRefusal, variantLabel } from './stockDecision';

export function retailError(code: string, message: string): never {
  throw new ConvexError({ code, message });
}

export function productsEnabled(flag: 'off' | 'managers' | 'everyone', manager: boolean) {
  return flag === 'everyone' || flag === 'managers' && manager;
}

export async function requireRetailBranch(ctx: QueryCtx, actor: StaffActor, branchId: Id<'branches'>) {
  const [branch, settings] = await Promise.all([requireBranchAccess(ctx, actor, branchId), readCommerceSettings(ctx)]);
  if (branch.state !== 'active') retailError('branch_unavailable', 'Choose an active selling branch.');
  if (settings.paymentsMode !== 'attempts' || !productsEnabled(settings.saleSwitches.products, actor.capabilities.approve)) {
    retailError('sale_disabled', 'Product sales require the new payments at this checkout.');
  }
}

/** This variant's standalone rows not yet handed over: the rows a new unit may merge into. */
export async function retailProductLines(ctx: QueryCtx, order: Doc<'orders'>, lines: Doc<'orderLines'>[], variantId: Id<'productVariants'>) {
  const heldLines = new Set((await openHandoversForOrder(ctx, order)).map(handover => handoverLineId(handover, order)));
  return lines.filter(row => row.kind === 'product' && row.variantId === variantId && !row.retailRange && !heldLines.has(row._id));
}

export async function assertRetailQuantity(ctx: QueryCtx, args: {
  branchId: Id<'branches'>; orderId: Id<'orders'>; variantId: Id<'productVariants'>; demand: number;
}) {
  const { branchId, orderId, variantId, demand } = args;
  // A count pausing the item refuses it in every mode, as payment does.
  const pause = await readCountPause(ctx, branchId, variantId);
  if (pause) throw new ConvexError(countingRefusal(variantLabel(await ctx.db.get(variantId)), pause));
  const stock = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
    q.eq('variantId', variantId).eq('branchId', branchId)).unique();
  const { tracking, held, sellable, reservationId, unassigned } = await readStockAvailability(ctx, { branchId, variantId, orderId, onHand: stock?.onHand ?? 0 });
  if (demand <= sellable) return;
  if (tracking || held > 0 || reservationId || unassigned !== null) {
    retailError('stock_unavailable', 'There is not enough sellable stock at this branch. Reduce the quantity or choose another product.');
  }
  // Block: no line goes past sellable. Off and Warn decide at payment.
  if (await readSellMode(ctx, branchId) === 'block') {
    throw new ConvexError({ code: 'stock_short', message: `Only ${sellable} can be sold at this branch. Reduce the quantity or choose another product.`, sellable });
  }
}
