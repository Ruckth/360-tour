import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { consumeStock, extendPaidPickupHold, releaseStock } from '../../commerce/model';
import { sameRangedPrice } from '../../shared/rangedPrice';
import { incrementalShare } from '../../shared/commerce';
import { lineDepositSurplus, lineNet } from '../../shared/orderMath';
import { assertNoOpenReturn } from './returnGuards';

type Line = Doc<'orderLines'>;

/** A returned product releases the share originally funded by its deposit receipt. */
export function refundablePickupDeposit(line: Line, returnedUnits = line.rangeReturnedUnits ?? 0) {
  if (line.rangeCancellation) return line.rangeCancellation.refundDue;
  if (line.retailRangeState !== 'fulfilled' || !line.saleSnapshot) return 0;
  const surplus = line.rangeSurplus ?? 0;
  const applied = line.saleSnapshot.paidShare - surplus;
  return surplus + incrementalShare(applied, { unitsSold: line.qty, unitsBefore: 0, unitsThrough: returnedUnits }).total;
}

export function matchesPickupOrder(order: Doc<'orders'>, terms: NonNullable<Line['retailRange']>) {
  return (!order.stockBranchId || order.stockBranchId === terms.branchId) &&
    (!order.creditBranchId || order.creditBranchId === terms.branchId);
}

export function matchesPickupHold(line: Line, hold: Doc<'stockReservations'> | null): hold is Doc<'stockReservations'> {
  const terms = line.retailRange;
  return !!terms && !!hold && !hold.orderId && !hold.checkout &&
    hold.sourceKey.startsWith('range:') && hold._id === terms.reservationId &&
    hold.branchId === terms.branchId && hold.variantId === terms.variantId &&
    hold.quantity === terms.quantity && terms.quantity === line.qty;
}

export function pickupHoldDeadline(line: Line, hold: Doc<'stockReservations'> | null) {
  const terms = line.retailRange;
  return terms && matchesPickupHold(line, hold) && hold.state === 'active'
    ? Math.min(hold.expiresAt, terms.pickupBy) : null;
}

export function matchesPickupBalance(order: Doc<'orders'>, line: Line, receipt: Doc<'orders'>, source: Line) {
  const terms = line.retailRange;
  const original = source.retailRange;
  return !!terms && !!original && !original.sourceLineId && line.kind === 'product' &&
    line.orderId === order._id && source.orderId === receipt._id &&
    terms.sourceLineId === source._id && source.rangeBalanceLineId === line._id &&
    matchesPickupOrder(order, terms) && matchesPickupOrder(receipt, original) &&
    line.variantId === terms.variantId && terms.variantId === original.variantId &&
    terms.branchId === original.branchId && terms.reservationId === original.reservationId &&
    terms.quantity === original.quantity && original.quantity === source.qty && terms.quantity === line.qty &&
    terms.pickupBy === original.pickupBy && sameRangedPrice(terms.offer, original.offer);
}

export async function reviewRetailRange(ctx: QueryCtx, order: Doc<'orders'>, line: Line, frozen: boolean, now: number) {
  const terms = line.retailRange;
  if (!terms) return;
  const hold = await ctx.db.get(terms.reservationId);
  if (!matchesPickupOrder(order, terms) || line.orderId !== order._id) {
    throw new ConvexError('The pickup order does not match its reservation branch.');
  }
  if ((pickupHoldDeadline(line, hold) ?? 0) <= now) {
    throw new ConvexError('The pickup hold expired or is unavailable. Review the reservation before collection.');
  }
  if (terms.sourceLineId) {
    const source = await ctx.db.get(terms.sourceLineId);
    if (!source || source.retailRangeState !== 'quoted' || source.rangeBalanceLineId !== line._id ||
        source.saleSnapshot?.returnedAmount || line.unitPrice < terms.offer.minimum || line.unitPrice > terms.offer.maximum ||
        line.priceOverride || line.deposit !== terms.offer.deposit * terms.quantity) {
      throw new ConvexError('The deposit or settlement price changed. Reopen this reservation.');
    }
    const receipt = await ctx.db.get(source.orderId);
    if (!receipt || receipt.status !== 'paid' || !matchesPickupBalance(order, line, receipt, source)) throw new ConvexError('The original deposit receipt is unavailable.');
    await assertNoOpenReturn(ctx, receipt);
  } else {
    if (line.kind !== 'extra' || line.retailRangeState !== 'draft' || line.unitPrice !== terms.offer.deposit || lineNet(line) !== terms.offer.deposit * terms.quantity) {
      throw new ConvexError('Collect the agreed deposit in full. Apply discounts to the final price.');
    }
    if (!frozen) {
      const variant = await ctx.db.get(terms.variantId);
      const product = variant && await ctx.db.get(variant.productId);
      if (variant?.status !== 'active' || product?.status !== 'active' || !sameRangedPrice(terms.offer, variant.rangedPrice)) {
        throw new ConvexError('The offer changed. Remove this deposit and review the new terms with the customer.');
      }
    }
  }
}

export async function settleRetailRange(ctx: MutationCtx, line: Line, actor: string) {
  const terms = line.retailRange;
  if (!terms) return;
  const order = await ctx.db.get(line.orderId);
  if (order && !order.stockBranchId) await ctx.db.patch(order._id, { stockBranchId: terms.branchId });
  if (terms.sourceLineId) {
    const stock = await consumeStock(ctx, terms.reservationId, line._id, actor);
    await ctx.db.patch(terms.sourceLineId, { retailRangeState: 'fulfilled', rangeSurplus: lineDepositSurplus(line) });
    return stock.movementId;
  }
  await extendPaidPickupHold(ctx, terms.reservationId, terms.pickupBy);
  await ctx.db.patch(line._id, { retailRangeState: 'reserved' });
}

/** Dropping an unpaid balance puts its paid reservation back in the pickup list. */
export async function releaseDraftRange(ctx: MutationCtx, line: Line, actor: string) {
  const terms = line.retailRange;
  if (!terms) return;
  if (terms.sourceLineId) {
    const source = await ctx.db.get(terms.sourceLineId);
    if (source?.rangeBalanceLineId === line._id && source.retailRangeState === 'quoted') {
      await ctx.db.patch(source._id, { rangeBalanceLineId: undefined, retailRangeState: 'reserved' });
    }
  } else {
    const hold = await ctx.db.get(terms.reservationId);
    if (matchesPickupHold(line, hold)) await releaseStock(ctx, hold._id, actor);
  }
}
