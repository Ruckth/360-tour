import type { Doc, Id } from '../../_generated/dataModel';
import { maxActiveReservations, readCountPause, readStockAvailability, type CountPause } from '../../commerce/model';
import { orderSellingBranch } from '../../shared/branchTypes';
import { paymentError, paymentGet, paymentRange, type PaymentCtx } from './paymentAttempt';
import { lotExpired } from '../../shared/commerce/stock';

/*
 * Payment's stock decision for one item, shared by payment (prepareCommercePayment) and the pay
 * panel (pos.payDesk.stockLines), so the panel decides exactly as payment does. A refusal is
 * returned, not thrown: payment throws it, the panel explains it.
 */

type Line = Doc<'orderLines'>;
type Packed = Map<Id<'stockLots'>, number>;

/** The branch payment sells from: the order's own (stock, else credit), else a pickup's. Without one, the default branch. */
export function paymentSellsAt(order: Pick<Doc<'orders'>, 'stockBranchId' | 'creditBranchId'>, lines: readonly Pick<Line, 'retailRange'>[]) {
  return orderSellingBranch(order) ?? lines.find(line => line.retailRange)?.retailRange?.branchId;
}

/** Packed lots per item over the rows (each row's `packing`), and the rows whose packing doesn't add up, which payment refuses. */
export function packedLots(rows: ReadonlyArray<{ line: Line; handover?: unknown; parts: ReadonlyArray<{ contentKey: string; variant?: { id: Id<'productVariants'> }; units: number }> }>) {
  const byVariant = new Map<Id<'productVariants'>, Packed>();
  const invalid: Id<'orderLines'>[] = [];
  for (const { line, parts, handover } of rows) {
    if (handover) continue;
    for (const packed of line.packing ?? []) {
      const part = parts.find(candidate => candidate.contentKey === packed.contentKey);
      if (!part?.variant || packed.allocations.reduce((sum, entry) => sum + entry.quantity, 0) !== part.units) {
        invalid.push(line._id);
        continue;
      }
      const lots = byVariant.get(part.variant.id) ?? new Map<Id<'stockLots'>, number>();
      for (const { lotId, quantity } of packed.allocations) lots.set(lotId, (lots.get(lotId) ?? 0) + quantity);
      byVariant.set(part.variant.id, lots);
    }
  }
  return { byVariant, invalid };
}

export type StockRefusalReason = 'bins' | 'packing' | 'protected' | 'expiring' | 'holds' | 'counting';

/** "Straw beach hat · Natural": the product and its option, as the cashier knows it. */
export function variantLabel(variant: Pick<Doc<'productVariants'>, 'label' | 'productName'> | null) {
  if (!variant) return '';
  return variant.productName && variant.productName !== variant.label ? `${variant.productName} · ${variant.label}` : variant.label;
}

/**
 * Pause sales: the till refuses an item an open count pauses. The same words at line add, in the pay panel and at
 * payment; `args` lets the till say it in its own language (Commerce.refusals.stockBeingCounted).
 */
export function countingRefusal(label: string, { scope, leads }: CountPause) {
  const [lead, otherLead] = leads;
  const ask = otherLead ? `Ask ${lead} or ${otherLead}.` : lead ? `Ask ${lead}.` : 'Ask a stock lead.';
  return {
    code: 'stock_being_counted', message: `Being counted. ${label} can't be sold until the count at ${scope} is finished. ${ask}`,
    args: { label, scope, leads: leads.length, ...(lead ? { lead } : {}), ...(otherLead ? { otherLead } : {}) },
  };
}

type StockRefusal = {
  code: string; reason: StockRefusalReason; message: string;
  /** Pause sales only: the count's scope and leads, and the same as copy arguments. */
  pause?: CountPause; args?: ReturnType<typeof countingRefusal>['args'];
};

/**
 * The live counts for one item at the selling branch and whether payment takes `quantity` of it.
 * `stockHoldUntil`: when a checkout hold placed now would end; absent when payment places none
 * (a sale with nothing to charge settles at once), so lots expiring within ten minutes don't matter.
 */
export async function decideStock(ctx: PaymentCtx, input: {
  order: Pick<Doc<'orders'>, '_id' | 'stockBranchId'>; branchId: Id<'branches'>; variant: { id: Id<'productVariants'>; label: string };
  quantity: number; packed?: Packed; stockHoldUntil?: number; now: number;
  /**
   * Money for this sale was already taken: a full hold cap is then left to the hold itself, which refuses without
   * ending the payment, and a count that pauses the item doesn't stop it.
   */
  moneyTaken?: boolean;
}) {
  const { order, branchId, variant, quantity, packed, stockHoldUntil, now, moneyTaken } = input;
  const stocks = await paymentRange(ctx, () => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId',
    q => q.eq('variantId', variant.id).eq('branchId', branchId)).take(2));
  if (stocks.length > 1) paymentError('stock_changed', 'There is more than one stock record for this variant.');
  const stock = stocks[0] ?? null;
  const before = stock?.onHand ?? 0;
  const availability = await readStockAvailability(ctx, { branchId, variantId: variant.id, onHand: before, orderId: order._id });
  const lotAllocations = packed && Array.from(packed, ([lotId, units]) => ({ lotId, quantity: units }));
  // Only what is true now protects: tracked lots, a live hold or this order's live reservation. A
  // hold that was released or expired no longer does.
  const protectedStock = availability.tracking || availability.held > 0 || availability.reservationId !== undefined;
  const holdAtArm = Boolean(order.stockBranchId || protectedStock) && before >= quantity && !availability.reservationId;
  const result = { stock, before, availability, lotAllocations, protectedStock, holdAtArm };
  const refuse = (code: string, reason: StockRefusalReason, message: string, extra: Pick<StockRefusal, 'pause' | 'args'> = {}) =>
    ({ ...result, refusal: { code, reason, message, ...extra } satisfies StockRefusal });

  // A count pausing the item comes first, in every stock mode: the item can't be sold at all until the count closes.
  const pause = moneyTaken ? null : await readCountPause(ctx, branchId, variant.id);
  if (pause) {
    // Named as the cashier knows it ("Straw beach hat · Natural"), as the panel and line add do; read only when refused.
    const { code, message, args } = countingRefusal(variantLabel(await paymentGet(ctx, variant.id)), pause);
    return refuse(code, 'counting', message, { pause, args });
  }
  const { unassigned } = availability;
  if (unassigned !== null && quantity + availability.held > unassigned) {
    return refuse('stock_unavailable', 'bins', `${variant.label}: move the picked units to Unassigned before taking payment.`);
  }
  if (lotAllocations) {
    if (!availability.tracking || lotAllocations.reduce((sum, lot) => sum + lot.quantity, 0) !== quantity) {
      return refuse('packing_changed', 'packing', 'Confirm packed lots for every row containing this variant.');
    }
    const held = availability.reservationAllocations;
    const valid = held
      ? held.length === lotAllocations.length && held.every(lot => packed?.get(lot.lotId) === lot.quantity)
      : lotAllocations.every(lot => availability.lots.some(position =>
        position.lotId === lot.lotId && position.available >= lot.quantity && !lotExpired(position.expiresAt, now)));
    if (!valid) return refuse('packing_changed', 'packing', 'A selected packed lot is no longer available or differs from the order hold.');
  }
  if (protectedStock && (quantity > availability.sellable || availability.reservationQuantity !== undefined && availability.reservationQuantity !== quantity)) {
    return refuse('stock_unavailable', 'protected', `${variant.label} has insufficient sellable stock or its reserved quantity changed. Review the order.`);
  }
  if (stockHoldUntil !== undefined && availability.tracking && !availability.reservationId) {
    const survivesHold = new Map(availability.lots.filter(lot => !lotExpired(lot.expiresAt, stockHoldUntil)).map(lot => [lot.lotId, lot.available]));
    const covered = lotAllocations
      ? lotAllocations.every(lot => (survivesHold.get(lot.lotId) ?? 0) >= lot.quantity)
      : [...survivesHold.values()].reduce((sum, units) => sum + units, 0) >= quantity;
    if (!covered) return refuse('STOCK_HOLD_LOT_EXPIRY', 'expiring',
      `${variant.label}: some units expire before the ten-minute checkout hold ends. Use a later-expiring lot or reduce the quantity.`);
  }
  // The checkout hold placed at arm (reserveStock) has room only below the item's live-hold cap.
  if (stockHoldUntil !== undefined && !moneyTaken && holdAtArm && availability.holds.length >= maxActiveReservations) {
    return refuse('STOCK_RESERVATION_LIMIT', 'holds', 'Too many active stock holds for this item.');
  }
  return { ...result, refusal: undefined };
}
