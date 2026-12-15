import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { readBudget } from '../lib/readBudget';
import { canReadCheckoutOrder } from '../pos/model';
import { DAY_MS, resortMidnight, resortTodayIso } from '../shared/time';
import { requireStockAccess } from './private/stockAccess';
import { expansionRead, maxActiveLots, maxActiveReservations, maxBinPositions, stockAvailability } from './private/stockAvailability';
import { legacyUnattributedLotCode, lotArrivalKinds } from './private/stockExpansionLedger';
import { readStockLevel, stockError, stockQuantity, writeStockMovement } from './private/stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './private/stockOperations';

/** An expiry less than this many days after the day the lot arrived is more likely a typo than a real date. */
export const LIKELY_TYPED_WRONG_DAYS = 7;

/**
 * Worst case for checking one item's free units: its stock level, tracking, holds, bin positions and lots,
 * each read one past its cap. The sheet only starts an item that fits in what is left of the read budget.
 */
const ITEM_CHECK = {
  documents: 2 + (maxActiveReservations + 1) + (maxBinPositions + 1) + (maxActiveLots + 1),
  ranges: 5,
  bytesPerDocument: 512,
};

const expiredLot = {
  lotId: v.id('stockLots'), variantId: v.id('productVariants'), revision: v.number(),
  productName: v.optional(v.string()), label: v.optional(v.string()),
  code: v.string(), unidentified: v.boolean(), expiresAt: v.number(), receivedAt: v.optional(v.number()),
  onHand: v.number(), likelyTypedWrong: v.boolean(),
  /** Calendar days from the arrival day to the expiry day; negative when the expiry is earlier. */
  daysAfterArrival: v.optional(v.number()),
};

const writeOffLot = v.object({
  ...expiredLot,
  held: v.number(), inBins: v.number(), writable: v.number(), heldOrderId: v.optional(v.id('orders')),
  /** The item's stock could not be checked now (its lots, holds or bins need attention); nothing can leave. */
  unchecked: v.boolean(),
});

/** The first 50 lots at the branch whose expiry has passed and that still hold stock. Lot and item lookups only. */
async function readExpiredLots(ctx: QueryCtx, branchId: Id<'branches'>, now: number) {
  const rows = await expansionRead(ctx, () => ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_inStock_and_expiresAt', q => q.eq('branchId', branchId).eq('inStock', true).lte('expiresAt', now))
    .take(STOCK_LINE_LIMIT + 1));
  const shown = rows.slice(0, STOCK_LINE_LIMIT);
  const variants = new Map(await Promise.all([...new Set(shown.map(row => row.variantId))]
    .map(async variantId => [variantId, await expansionRead(ctx, () => ctx.db.get(variantId))] as const)));
  const lots = (await Promise.all(shown.map(async row => {
    const lot = await expansionRead(ctx, () => ctx.db.get(row.lotId));
    if (!lot) return [];
    const variant = variants.get(row.variantId);
    const unidentified = lot.code === legacyUnattributedLotCode;
    const arrivalDay = lot.receivedAt === undefined || unidentified ? undefined : resortMidnight(resortTodayIso(lot.receivedAt));
    return [{
      lotId: lot._id, variantId: row.variantId, revision: row.revision ?? 0,
      productName: variant?.productName, label: variant?.label,
      code: lot.code, unidentified, expiresAt: lot.expiresAt, receivedAt: lot.receivedAt, onHand: row.onHand,
      likelyTypedWrong: arrivalDay !== undefined && lot.expiresAt < arrivalDay + LIKELY_TYPED_WRONG_DAYS * DAY_MS,
      daysAfterArrival: arrivalDay === undefined ? undefined : Math.round((resortMidnight(resortTodayIso(lot.expiresAt)) - arrivalDay) / DAY_MS),
    }];
  }))).flat();
  lots.sort((a, b) => Number(b.likelyTypedWrong) - Number(a.likelyTypedWrong) || a.expiresAt - b.expiresAt);
  return { lots, more: rows.length > STOCK_LINE_LIMIT };
}

/**
 * Adds what a write-off could take now. Each item is checked on its own: one with lots out of step with its
 * stock, or past its hold, bin or lot caps, is marked unchecked instead of failing the whole list.
 */
async function readWritableLots(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, now: number) {
  const { lots, more } = await readExpiredLots(ctx, branchId, now);
  const budget = readBudget(ctx);
  const lotsPerItem = new Map<Id<'productVariants'>, number>();
  for (const lot of lots) lotsPerItem.set(lot.variantId, (lotsPerItem.get(lot.variantId) ?? 0) + 1);
  const checks = new Map<Id<'productVariants'>, Awaited<ReturnType<typeof stockAvailability>> | null>();
  for (const [variantId, count] of lotsPerItem) {
    // Room for the item plus one order lookup per lot. Reads never pass the budget, so its error is not caught below.
    const documents = ITEM_CHECK.documents + count;
    const room = budget.documents + documents <= budget.maxDocuments &&
      budget.ranges + ITEM_CHECK.ranges + count <= budget.maxRanges &&
      budget.bytes + documents * ITEM_CHECK.bytesPerDocument <= budget.maxBytes;
    let availability = null;
    if (room) {
      try {
        const level = await readStockLevel(ctx, branchId, variantId);
        availability = await stockAvailability(ctx, { branchId, variantId }, level?.onHand ?? 0, now);
      } catch (cause) {
        if (!(cause instanceof ConvexError)) throw cause;
      }
    }
    checks.set(variantId, availability);
  }
  const result = [];
  for (const lot of lots) {
    const availability = checks.get(lot.variantId);
    const position = availability?.lots.find(row => row.lotId === lot.lotId);
    if (!availability || !position) {
      result.push({ ...lot, held: 0, inBins: 0, writable: 0, heldOrderId: undefined, unchecked: true });
      continue;
    }
    const hold = position.reserved
      ? availability.reservations.find(row => row.orderId && row.allocations.some(line => line.lotId === lot.lotId))
      : undefined;
    const order = hold?.orderId ? await expansionRead(ctx, () => ctx.db.get(hold.orderId!)) : null;
    result.push({
      ...lot, held: position.reserved, inBins: position.assigned, writable: Math.max(0, position.available),
      heldOrderId: order && canReadCheckoutOrder(staff, order) ? order._id : undefined, unchecked: false,
    });
  }
  return { lots: result, more };
}

/** The Balances card: every stock role sees which lots wait for a check. No availability reads, so it can't fail on one item. */
export const expiredLotsReview = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.object({ canWriteOff: v.boolean(), more: v.boolean(), lots: v.array(v.object(expiredLot)) }),
  handler: async (ctx, { branchId }) => {
    const access = await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    return { canWriteOff: access.lead, ...await readExpiredLots(ctx, branchId, Date.now()) };
  },
});

/** The lead's review sheet: the same lots with held, binned and free units. */
export const expiredLotsToWriteOff = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches') },
  returns: v.object({ more: v.boolean(), lots: v.array(writeOffLot) }),
  handler: async (ctx, { branchId }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    return await readWritableLots(ctx, ctx.staff, branchId, Date.now());
  },
});

const skippedLot = v.object({ lotId: v.id('stockLots'), held: v.number(), inBins: v.number() });

export const writeOffExpiredLots = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    branchId: v.id('branches'), operationKey: v.string(),
    /** `found`: free units seen on the shelf (0 to the lot's free units). The rest of the free units leave as Lost. */
    lots: v.array(v.object({ lotId: v.id('stockLots'), expectedRevision: v.number(), found: v.number() })),
  },
  returns: v.object({ operationId: v.id('stockOperations'), units: v.number(), skipped: v.array(skippedLot) }),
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
      return {
        operationId, units: (operation?.lines ?? []).reduce((sum, line) => sum - line.delta, 0), skipped: key.previous.skippedLots ?? [],
      };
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
      // Only free units can leave; held and binned units stay and are counted separately.
      if (request.found > writable) {
        stockError('STOCK_FOUND_NOT_FREE', 'Fewer units of this lot are free now. Reload the lots and review again.', { lotId: request.lotId, writable });
      }
      return { lotId: request.lotId, variantId: balance.variantId, expired: request.found, lost: writable - request.found,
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
    const skipped = plan.filter(lot => lot.held || lot.inBins).map(({ lotId, held, inBins }) => ({ lotId, held, inBins }));
    await key.save('operation', operationId, { skippedLots: skipped });
    return { operationId, units: plan.reduce((sum, lot) => sum + lot.writable, 0), skipped };
  },
});

/**
 * One-time operator command: fills `receivedAt` on lots made before the field existed, from each lot's
 * earliest receipt (`lotArrivalKinds`). Lots with no receipt stay empty and never get the typed-wrong check.
 * Taking the earliest receipt keeps pages order-independent and a rerun a no-op. A lot with a `revision`
 * was corrected by a person, so its arrival date stands: only corrections set `revision`, so skipping
 * those lots doesn't depend on which page runs first either.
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
      if (!movement || movement.delta <= 0 || !lotArrivalKinds.has(movement.kind)) continue;
      for (const { lotId } of row.allocations) {
        earliest.set(lotId, Math.min(earliest.get(lotId) ?? movement.createdAt, movement.createdAt));
      }
    }
    let updated = 0;
    for (const [lotId, at] of earliest) {
      const lot = await expansionRead(ctx, () => ctx.db.get(lotId));
      if (!lot || lot.revision !== undefined || (lot.receivedAt !== undefined && lot.receivedAt <= at)) continue;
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
