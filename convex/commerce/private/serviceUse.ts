import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { reserveWrites } from '../../lib/readBudget';
import type { StockSellMode } from '../../shared/commerce/stock';
import { readSellMode } from './stockAccess';
import { stockAvailability, type StockScope } from './stockAvailability';
import { readStockLevel, stockError, stockRead, writeStockMovement, markLowStock } from './stockLedger';

/** How the supplies editor, picker and appointment sheet name an item and its unit. */
export function supplyItem(variant: Doc<'productVariants'> | null, product: Doc<'products'> | null) {
  return {
    productName: product?.name ?? 'Unavailable item', label: variant?.label ?? '', sku: variant?.sku,
    ...(variant?.stockUnit ? { stockUnit: variant.stockUnit } : {}),
  };
}

async function readVariant(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const variant = await stockRead(ctx, () => ctx.db.get(variantId));
  const product = variant && await stockRead(ctx, () => ctx.db.get(variant.productId));
  return { variant, product };
}

export async function readSupplyItem(ctx: QueryCtx, variantId: Id<'productVariants'>) {
  const { variant, product } = await readVariant(ctx, variantId);
  return { ...supplyItem(variant, product), active: variant?.status === 'active' && product?.status === 'active' };
}

// With nothing sellable there is no movement to carry the ledger's markRecount flag.
async function flagRecount(ctx: MutationCtx, scope: StockScope, stock: Doc<'stockLevels'> | null) {
  reserveWrites(ctx, 1);
  const recountSince = Date.now();
  if (stock) {
    // Flagged already: only the time moves, so lots counted before this shortage are counted again.
    await ctx.db.patch(stock._id, stock.needsRecount ? { recountSince } : { needsRecount: true, recountSince, revision: stock.revision + 1 });
    return;
  }
  const variant = await stockRead(ctx, () => ctx.db.get(scope.variantId));
  if (!variant) stockError('STOCK_VARIANT_NOT_FOUND', 'This stock item no longer exists.');
  await ctx.db.insert('stockLevels', { ...scope, productId: variant.productId, onHand: 0, revision: 1, needsRecount: true, recountSince });
  await markLowStock(ctx, scope.branchId, scope.variantId, 0);
}

type ServiceUseLine = Doc<'appointmentSupplyUses'>['lines'][number];
type Availability = Pick<Awaited<ReturnType<typeof stockAvailability>>, 'sellable' | 'tracking' | 'held' | 'unassigned'>;

/** Unprotected stock may go negative. Lots, live holds or bins limit the post to what is sellable. */
function serviceUsePlan(quantity: number, { sellable, tracking, held, unassigned }: Availability) {
  const allowNegative = !tracking && held === 0 && unassigned === null;
  return { allowNegative, postedQuantity: allowNegative ? quantity : Math.min(quantity, sellable), shortage: quantity > sellable };
}

type ServiceVisit = {
  appointmentId: Id<'appointments'>; confirmationCode: string; revision: number; actor: string; branchId: Id<'branches'>;
};

async function postSupply(ctx: MutationCtx, visit: ServiceVisit, mode: StockSellMode, variantId: Id<'productVariants'>, quantity: number) {
  const { branchId, appointmentId } = visit;
  const scope = { branchId, variantId };
  const stock = await readStockLevel(ctx, branchId, variantId);
  // A visit owns no checkout reservation, so every live hold belongs to someone else.
  const availability = await stockAvailability(ctx, scope, stock?.onHand ?? 0);
  const { allowNegative, postedQuantity, shortage } = serviceUsePlan(quantity, availability);
  // The visit revision distinguishes a fresh completion after a correction from a retry.
  const sourceKey = `service_use:${appointmentId}:${visit.revision}:${variantId}`;
  const outcome: ServiceUseLine = { variantId, postedQuantity };
  if (postedQuantity > 0) {
    outcome.movementId = (await writeStockMovement(ctx, {
      ...scope, delta: -postedQuantity, kind: 'service_use', actor: visit.actor, sourceKey, sourceId: appointmentId,
      sourceRef: visit.confirmationCode, allowNegative, markRecount: shortage,
    }, stock)).movementId;
  } else {
    await flagRecount(ctx, scope, stock);
  }
  if (shortage) {
    reserveWrites(ctx, 1);
    outcome.exceptionId = await ctx.db.insert('stockExceptions', {
      ...scope, appointmentId, kind: 'service_shortage', quantity, unpostedQuantity: quantity - postedQuantity,
      sellableSeen: availability.sellable, mode, status: 'open', dedupeKey: sourceKey, createdAt: Date.now(),
    });
  }
  return outcome;
}

export async function recordServiceUse(ctx: MutationCtx, visit: ServiceVisit, lines: { variantId: Id<'productVariants'>; quantity: number }[]) {
  const mode = await readSellMode(ctx, visit.branchId);
  const outcomes: ServiceUseLine[] = [];
  for (const { variantId, quantity } of lines) outcomes.push(await postSupply(ctx, visit, mode, variantId, quantity));
  return outcomes;
}

/** What a completed visit took and any shortage, for the appointment sheet. */
export async function readServiceUse(ctx: QueryCtx, lines: ServiceUseLine[]) {
  return await Promise.all(lines.map(async ({ variantId, postedQuantity, exceptionId }) => {
    const [{ variant, product }, exception] = await Promise.all([
      readVariant(ctx, variantId),
      exceptionId ? stockRead(ctx, () => ctx.db.get(exceptionId)) : null,
    ]);
    return {
      variantId, ...supplyItem(variant, product), postedQuantity,
      shortage: exception ? { quantity: exception.quantity, unpostedQuantity: exception.unpostedQuantity ?? 0 } : null,
    };
  }));
}

export async function reverseServiceUse(ctx: MutationCtx, line: ServiceUseLine, actor: string) {
  const { movementId, exceptionId, variantId, postedQuantity } = line;
  if (movementId) {
    const original = await stockRead(ctx, () => ctx.db.get(movementId));
    if (original?.kind !== 'service_use' || original.variantId !== variantId || original.delta !== -postedQuantity) {
      stockError('STOCK_SOURCE_MISMATCH', 'The movement does not match the service supply use.');
    }
    const { branchId, sourceId, sourceRef, sourceKey } = original;
    await writeStockMovement(ctx, {
      branchId, variantId, sourceId, sourceRef, actor, kind: 'correction', delta: postedQuantity, originalMovementId: movementId,
      sourceKey: `reverse:${sourceKey}`, reasonCode: 'service_use', reason: 'Appointment corrected',
    });
  }
  if (exceptionId) {
    reserveWrites(ctx, 1);
    await ctx.db.patch(exceptionId, { status: 'resolved' });
  }
}
