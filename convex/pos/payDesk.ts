import { ConvexError, v, type Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffQuery } from '../auth/model';
import { requireBranchAccess } from '../branches/model';
import { allocateStockLots, readDefaultBranch, readSellMode, readStockAvailability } from '../commerce/model';
import { readBudget } from '../lib/readBudget';
import { orderSellingBranch } from '../shared/branchTypes';
import { CHECKOUT_STOCK_HOLD_MS } from '../shared/commerce/caps';
import { stockSellMode } from '../shared/commerce/stock';
import { canReadCheckoutOrder } from './private/checkoutAccess';
import { orderLines } from './private/orderLines';
import { readOrderStockRows, sumStockDemand } from './private/stockDemand';

/*
 * The pay panel's Products box: the order's stock demand per item (the same rows payment counts),
 * what the selling branch can sell of each, and the lot payment would take. Quantities only, never
 * cost. Payment re-checks everything inside its own transaction; this read only shows it earlier.
 */

/** Why payment refuses a line in every mode: lots, holds, the order's own hold, bins or lots expiring within the checkout hold. */
const protectReason = v.union(v.literal('lots'), v.literal('held'), v.literal('till'), v.literal('reserved'), v.literal('bins'), v.literal('expiring'));
const stockLine = v.object({
  variantId: v.id('productVariants'), label: v.string(),
  /** Units the order takes, over every row (package contents included). */
  quantity: v.number(), onHand: v.number(),
  /** Held for other orders or tills. */
  held: v.number(), sellable: v.number(),
  /** The most payment accepts now (sellable, less units still in bins or expiring within the hold). */
  limit: v.number(),
  protected: v.boolean(), protectReason: v.optional(protectReason),
  /** For a till's hold: when the earliest one ends. */
  heldUntil: v.optional(v.number()),
  /** Warn asks the in-hand question for this line, with `onHand` as the number seen. */
  confirm: v.boolean(),
  nextLot: v.optional(v.object({ code: v.string(), expiresAt: v.number() })),
  /** The rows this item comes from, for Reduce and Remove. */
  lines: v.array(v.object({ lineId: v.id('orderLines'), units: v.number(), package: v.boolean() })),
  otherBranches: v.array(v.object({ branchId: v.id('branches'), name: v.string(), sellable: v.number() })),
});

/** Other branches shown per short line, and the stock rows read to find them. */
const OTHER_BRANCHES = 3;
const OTHER_BRANCH_SCAN = 12;

async function counted<T>(ctx: QueryCtx, read: () => Promise<T>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const result = await read();
  for (const row of Array.isArray(result) ? result : [result]) if (row) budget.document(row);
  budget.assert();
  return result;
}

/** "Straw beach hat · Natural": the product and its option, as the cashier knows it. */
function variantLabel(variant: Doc<'productVariants'> | null) {
  if (!variant) return '';
  return variant.productName && variant.productName !== variant.label ? `${variant.productName} · ${variant.label}` : variant.label;
}

async function onHandAt(ctx: QueryCtx, branchId: Id<'branches'>, variantId: Id<'productVariants'>) {
  const rows = await counted(ctx, () => ctx.db.query('stockLevels')
    .withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).take(2));
  if (rows.length > 1) throw new ConvexError({ code: 'stock_changed', message: 'There is more than one stock record for this variant.' });
  return rows[0]?.onHand ?? 0;
}

/** Sellable stock of the item at up to three other active branches. A branch whose stock can't be read is left out. */
async function otherBranches(ctx: QueryCtx, variantId: Id<'productVariants'>, here: Id<'branches'>) {
  const levels = await counted(ctx, () => ctx.db.query('stockLevels')
    .withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).take(OTHER_BRANCH_SCAN));
  const found: Array<{ branchId: Id<'branches'>; name: string; sellable: number }> = [];
  for (const level of levels) {
    if (found.length >= OTHER_BRANCHES) break;
    if (level.branchId === here || level.onHand <= 0) continue;
    const branch = await counted(ctx, () => ctx.db.get(level.branchId));
    if (branch?.state !== 'active') continue;
    try {
      const { sellable } = await readStockAvailability(ctx, { branchId: branch._id, variantId, onHand: level.onHand });
      if (sellable > 0) found.push({ branchId: branch._id, name: branch.name, sellable });
    } catch (error) {
      if (!(error instanceof ConvexError)) throw error;
    }
  }
  return found;
}

export const stockLines = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders') },
  returns: v.union(v.null(), v.object({
    sellMode: stockSellMode, branchId: v.id('branches'), branchName: v.string(), rows: v.array(stockLine),
  })),
  handler: async (ctx, { orderId }) => {
    const order = await counted(ctx, () => ctx.db.get(orderId));
    if (!order) return null;
    const lines = await counted(ctx, () => orderLines(ctx, order._id));
    // The branch payment sells from: the order's own, a pickup's, else the default branch.
    const sellsAt = orderSellingBranch(order) ?? lines.find(line => line.retailRange)?.retailRange?.branchId;
    const branchId = sellsAt ?? (await readDefaultBranch(ctx))?._id;
    if (!branchId) return null;
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    if (!canReadCheckoutOrder(ctx.staff, order)) return null;

    const rows = await readOrderStockRows(ctx, order, lines);
    const demand = sumStockDemand(rows);
    const sellMode = await readSellMode(ctx, branch._id);
    const holdEnds = Date.now() + CHECKOUT_STOCK_HOLD_MS;
    const result = [];
    for (const [variantId, { quantity }] of demand) {
      const variant = await counted(ctx, () => ctx.db.get(variantId));
      const onHand = await onHandAt(ctx, branch._id, variantId);
      const stock = await readStockAvailability(ctx, { branchId: branch._id, variantId, onHand, orderId: order._id });
      const { sellable, held, tracking, unassigned, reservationId, reservationQuantity, reservationAllocations } = stock;
      // The same checks, in the same order, as payment (prepareCommercePayment).
      const isProtected = tracking || held > 0 || reservationId !== undefined;
      const survivesHold = tracking && !reservationId
        ? stock.lots.filter(lot => lot.expiresAt > holdEnds).reduce((sum, lot) => sum + lot.available, 0)
        : Infinity;
      const limit = Math.max(0, Math.min(sellable, unassigned === null ? Infinity : unassigned - held, survivesHold));
      let reason: Infer<typeof protectReason> | undefined;
      if (unassigned !== null && quantity + held > unassigned) reason = 'bins';
      else if (isProtected && (quantity > sellable || reservationQuantity !== undefined && reservationQuantity !== quantity)) {
        reason = held > 0 && quantity <= sellable + held
          ? (stock.holds.every(hold => hold.checkout) ? 'till' : 'held')
          : tracking ? 'lots' : held > 0 ? 'held' : 'reserved';
      } else if (quantity > survivesHold) reason = 'expiring';
      const heldUntil = reason === 'till' ? Math.min(...stock.holds.map(hold => hold.expiresAt)) : undefined;

      // The lot payment takes first: the order's own hold, else first-expiry-first-out past the hold.
      let lotId = reservationAllocations?.[0]?.lotId;
      const units = Math.min(quantity, limit);
      if (!lotId && tracking && !reservationId && units > 0) lotId = allocateStockLots(stock.lots, units, holdEnds)[0]?.lotId;
      const lot = lotId ? await counted(ctx, () => ctx.db.get(lotId)) : null;

      result.push({
        variantId, label: variantLabel(variant), quantity, onHand, held, sellable, limit,
        protected: isProtected, ...(reason ? { protectReason: reason } : {}), ...(heldUntil !== undefined ? { heldUntil } : {}),
        confirm: !isProtected && reason === undefined && onHand < quantity,
        ...(lot ? { nextLot: { code: lot.code, expiresAt: lot.expiresAt } } : {}),
        lines: rows.flatMap(({ line, handover, parts }) => {
          const take = handover ? 0 : parts.reduce((sum, part) => sum + (part.variant?.id === variantId ? part.units : 0), 0);
          return take ? [{ lineId: line._id, units: take, package: line.kind === 'package' }] : [];
        }),
        otherBranches: quantity > limit ? await otherBranches(ctx, variantId, branch._id) : [],
      });
    }
    return { sellMode, branchId: branch._id, branchName: branch.name, rows: result };
  },
});

/** After payment: the items sold past sellable stock on this order, for the cashier's "stock needs a check" notice. */
export const stockFlags = staffQuery({
  capability: 'checkout',
  args: { orderId: v.id('orders') },
  returns: v.array(v.object({ variantId: v.id('productVariants'), label: v.string(), quantity: v.number(), sellableSeen: v.number() })),
  handler: async (ctx, { orderId }) => {
    const order = await counted(ctx, () => ctx.db.get(orderId));
    if (!canReadCheckoutOrder(ctx.staff, order)) return [];
    const flags = await counted(ctx, () => ctx.db.query('stockExceptions').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(50));
    return await Promise.all(flags.filter(flag => flag.status === 'open').map(async ({ variantId, quantity, sellableSeen }) => ({
      variantId, quantity, sellableSeen, label: variantLabel(await counted(ctx, () => ctx.db.get(variantId))),
    })));
  },
});
