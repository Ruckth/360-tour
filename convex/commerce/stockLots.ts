import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { readBudget } from '../lib/readBudget';
import { canReadCheckoutOrder } from '../pos/model';
import { requireStockAccess } from './private/stockAccess';
import { expansionRead, stockAvailability } from './private/stockAvailability';
import { legacyUnattributedLotCode } from './private/stockExpansionLedger';
import { readStockLevel, stockError, stockQuantity, writeStockMovement } from './private/stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './private/stockOperations';

const day = 24 * 60 * 60 * 1000;
/** An expiry this soon after arrival is more likely a typo than a real date. */
export const LIKELY_TYPED_WRONG_DAYS = 7;

const reviewLot = v.object({
  lotId: v.id('stockLots'), variantId: v.id('productVariants'), revision: v.number(),
  productName: v.optional(v.string()), label: v.optional(v.string()), sku: v.optional(v.string()),
  code: v.string(), unidentified: v.boolean(), expiresAt: v.number(), receivedAt: v.optional(v.number()),
  onHand: v.number(), held: v.number(), inBins: v.number(), writable: v.number(),
  likelyTypedWrong: v.boolean(), heldOrderId: v.optional(v.id('orders')),
});

/** Every lot with stock at the branch whose expiry has passed, with what a write-off could take now. */
async function readExpiredLots(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, now: number) {
  const rows = await expansionRead(ctx, () => ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_inStock_and_expiresAt', q => q.eq('branchId', branchId).eq('inStock', true).lte('expiresAt', now))
    .take(STOCK_LINE_LIMIT + 1));
  const shown = rows.slice(0, STOCK_LINE_LIMIT);
  const byVariant = new Map<Id<'productVariants'>, Doc<'stockLotBalances'>[]>();
  for (const row of shown) byVariant.set(row.variantId, [...(byVariant.get(row.variantId) ?? []), row]);
  const lots = [];
  for (const [variantId, variantRows] of byVariant) {
    const scope = { branchId, variantId };
    const [variant, level] = await Promise.all([expansionRead(ctx, () => ctx.db.get(variantId)), readStockLevel(ctx, branchId, variantId)]);
    const availability = await stockAvailability(ctx, scope, level?.onHand ?? 0, now);
    const positions = new Map(availability.lots.map(lot => [lot.lotId, lot]));
    for (const row of variantRows) {
      const lot = await expansionRead(ctx, () => ctx.db.get(row.lotId));
      if (!lot) continue;
      const position = positions.get(row.lotId);
      const held = position?.reserved ?? 0;
      const hold = held ? availability.reservations.find(hold => hold.orderId && hold.allocations.some(line => line.lotId === row.lotId)) : undefined;
      const order = hold?.orderId ? await expansionRead(ctx, () => ctx.db.get(hold.orderId!)) : null;
      const unidentified = lot.code === legacyUnattributedLotCode;
      lots.push({
        lotId: lot._id, variantId, revision: row.revision ?? 0,
        productName: variant?.productName, label: variant?.label, sku: variant?.sku,
        code: lot.code, unidentified, expiresAt: lot.expiresAt, receivedAt: lot.receivedAt,
        onHand: row.onHand, held, inBins: position?.assigned ?? 0, writable: Math.max(0, position?.available ?? 0),
        likelyTypedWrong: !unidentified && lot.receivedAt !== undefined && lot.expiresAt < lot.receivedAt + LIKELY_TYPED_WRONG_DAYS * day,
        heldOrderId: order && canReadCheckoutOrder(staff, order) ? order._id : undefined,
      });
    }
  }
  lots.sort((a, b) => Number(b.likelyTypedWrong) - Number(a.likelyTypedWrong) || a.expiresAt - b.expiresAt);
  return { lots, more: rows.length > STOCK_LINE_LIMIT };
}

export const expiredLotsReview = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.object({ canWriteOff: v.boolean(), more: v.boolean(), lots: v.array(reviewLot) }),
  handler: async (ctx, { branchId }) => {
    const access = await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    return { canWriteOff: access.lead, ...await readExpiredLots(ctx, ctx.staff, branchId, Date.now()) };
  },
});

export const writeOffExpiredLots = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    branchId: v.id('branches'), operationKey: v.string(),
    lots: v.array(v.object({ lotId: v.id('stockLots'), expectedRevision: v.number(), found: v.number() })),
  },
  returns: v.object({
    operationId: v.id('stockOperations'), units: v.number(),
    skipped: v.array(v.object({ lotId: v.id('stockLots'), held: v.number(), inBins: v.number() })),
  }),
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId } = input;
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    if (input.lots.length < 1 || input.lots.length > STOCK_LINE_LIMIT || new Set(input.lots.map(lot => lot.lotId)).size !== input.lots.length) {
      stockError('INVALID_STOCK_LINES', 'Choose 1–50 different lots.');
    }
    const key = await stockOperationKey(ctx, ctx.staff, branchId, 'expired_write_off', operationKey, input);
    if (key.previous) {
      const operationId = ctx.db.normalizeId('stockOperations', key.previous.resultId)!;
      const operation = await ctx.db.get(operationId);
      // The first response listed what was skipped; a replay only confirms what was written.
      return { operationId, units: (operation?.lines ?? []).reduce((sum, line) => sum - line.delta, 0), skipped: [] };
    }
    const now = Date.now();
    // Check every lot before writing anything: one changed lot refuses the whole batch.
    const balances = await Promise.all(input.lots.map(({ lotId }) => expansionRead(ctx, () => ctx.db.query('stockLotBalances')
      .withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique())));
    for (const [index, request] of input.lots.entries()) {
      const balance = balances[index];
      if (!balance) stockError('STOCK_LOT_NOT_FOUND', 'This lot has no stock at the selected branch.', { lotId: request.lotId });
      if ((balance.revision ?? 0) !== request.expectedRevision) {
        stockError('STALE_STOCK_LOT', 'Stock changed after your review. Reload the lots and review again.', { lotId: request.lotId });
      }
      if (balance.expiresAt > now) stockError('STOCK_LOT_NOT_EXPIRED', 'Only expired lots can be written off here.', { lotId: request.lotId });
      stockQuantity(request.found, 'Units found', 0, balance.onHand);
    }
    const availability = new Map<Id<'productVariants'>, Awaited<ReturnType<typeof stockAvailability>>>();
    for (const balance of balances) {
      if (!balance || availability.has(balance.variantId)) continue;
      const level = await readStockLevel(ctx, branchId, balance.variantId);
      availability.set(balance.variantId, await stockAvailability(ctx, balance, level?.onHand ?? 0, now));
    }
    const plan = input.lots.map((request, index) => {
      const balance = balances[index]!;
      const position = availability.get(balance.variantId)!.lots.find(lot => lot.lotId === request.lotId);
      const writable = Math.max(0, position?.available ?? 0);
      // Units not found leave as Lost; only free units can go, so held and binned ones stay.
      const lost = Math.min(balance.onHand - request.found, writable);
      return { lotId: request.lotId, variantId: balance.variantId, expired: writable - lost, lost,
        held: position?.reserved ?? 0, inBins: position?.assigned ?? 0, writable };
    });
    if (plan.every(lot => lot.writable === 0)) {
      stockError('STOCK_NOTHING_TO_WRITE_OFF', 'These units are held for orders or in bins. Release or move them first.');
    }

    const header = {
      branchId, kind: 'adjust' as const, createdAt: now, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email,
      reasonCode: 'expired',
    };
    const operationId = await ctx.db.insert('stockOperations', { ...header, lines: [] });
    const lines = [];
    for (const lot of plan) {
      for (const reasonCode of ['expired', 'lost'] as const) {
        const units = lot[reasonCode];
        if (!units) continue;
        const level = await readStockLevel(ctx, branchId, lot.variantId);
        const movement = await writeStockMovement(ctx, {
          ...header, kind: 'write_off', reasonCode, variantId: lot.variantId, delta: -units,
          sourceKey: `stock:${operationId}:${lot.lotId}:${reasonCode}`, sourceId: operationId, sourceRef: operationId,
          lotAllocations: [{ lotId: lot.lotId, quantity: units }],
        }, level);
        lines.push({
          variantId: lot.variantId, quantity: -units, before: movement.before, after: movement.after, delta: -units,
          revision: level?.revision ?? 0, needsRecount: level?.needsRecount ?? false, movementId: movement.movementId,
        });
      }
    }
    await ctx.db.patch(operationId, { lines });
    await key.save('operation', operationId);
    return {
      operationId, units: plan.reduce((sum, lot) => sum + lot.writable, 0),
      skipped: plan.filter(lot => lot.held || lot.inBins).map(({ lotId, held, inBins }) => ({ lotId, held, inBins })),
    };
  },
});

/**
 * One-time operator command: fills `receivedAt` on lots made before the field existed, from each
 * lot's earliest stock increase. Taking the earliest makes it order-independent and safe to rerun.
 * Run once with `continueBatches: true`; it schedules its own next page.
 */
export const backfillLotArrival = internalMutation({
  args: { paginationOpts: paginationOptsValidator, continueBatches: v.optional(v.boolean()) },
  returns: v.object({ updated: v.number(), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { paginationOpts, continueBatches }) => {
    const options = stockPage(paginationOpts);
    const result = await ctx.db.query('stockLotMovements').paginate(options);
    const budget = readBudget(ctx);
    budget.range();
    for (const row of result.page) budget.document(row);
    budget.assert();
    const earliest = new Map<Id<'stockLots'>, number>();
    for (const row of result.page) {
      const movement = await expansionRead(ctx, () => ctx.db.get(row.movementId));
      if (!movement || movement.delta <= 0) continue;
      for (const { lotId } of row.allocations) {
        earliest.set(lotId, Math.min(earliest.get(lotId) ?? movement.createdAt, movement.createdAt));
      }
    }
    let updated = 0;
    for (const [lotId, at] of earliest) {
      const lot = await expansionRead(ctx, () => ctx.db.get(lotId));
      if (!lot || (lot.receivedAt !== undefined && lot.receivedAt <= at)) continue;
      await ctx.db.patch(lotId, { receivedAt: at });
      updated++;
    }
    if (continueBatches && !result.isDone) {
      await ctx.scheduler.runAfter(0, internal.commerce.stockLots.backfillLotArrival, {
        paginationOpts: { numItems: options.numItems, cursor: result.continueCursor }, continueBatches,
      });
    }
    return { updated, isDone: result.isDone, continueCursor: result.continueCursor };
  },
});
