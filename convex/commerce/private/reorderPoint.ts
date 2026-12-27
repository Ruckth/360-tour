import type { Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { PURCHASING_MAX_QUANTITY } from '../purchasingTables';
import { requireStockAccess } from './stockAccess';
import { isLowAt, readReorderPoint, readStockLevel, stockError, stockQuantity } from './stockLedger';

/** Who may set a reorder point, and for what. */
export type ReorderPointChange = { branchId: Id<'branches'>; variantId: Id<'productVariants'>; quantity: number | null };

/** `writeReorderPoint`'s own refusals and the point as it is now. Reads only. */
export async function checkReorderPoint(ctx: QueryCtx, actor: StaffActor, { branchId, variantId, quantity }: ReorderPointChange) {
  const { branch } = await requireStockAccess(ctx, actor, branchId, 'lead');
  if (quantity !== null) stockQuantity(quantity, 'Reorder point', 0, PURCHASING_MAX_QUANTITY);
  const variant = await ctx.db.get(variantId);
  const product = variant && await ctx.db.get(variant.productId);
  if (variant?.status !== 'active' || product?.status !== 'active') {
    stockError('ITEM_NOT_AVAILABLE', 'Choose an active stock item.');
  }
  return { current: await readReorderPoint(ctx, branchId, variantId), branch, variant, product };
}

/** Sets or clears a reorder point. The revision this call wrote, or null when the point already was that. */
export async function writeReorderPoint(ctx: MutationCtx, actor: StaffActor, change: ReorderPointChange & { expectedRevision: number }) {
  const { branchId, variantId, quantity, expectedRevision } = change;
  const { current } = await checkReorderPoint(ctx, actor, change);
  if ((current?.quantity ?? null) === quantity) return null;
  const revision = current?.revision ?? 0;
  if (revision !== expectedRevision) stockError('STALE_REORDER_POINT', 'The reorder point changed. Review the latest value and try again.');
  const level = await readStockLevel(ctx, branchId, variantId);
  const patch = { quantity: quantity ?? undefined, low: isLowAt(level?.onHand, quantity ?? undefined), revision: revision + 1, changedAt: Date.now(), changedBy: actor.email };
  if (current) await ctx.db.patch(current._id, patch);
  else await ctx.db.insert('stockReorderPoints', { branchId, variantId, ...patch });
  return patch.revision;
}
