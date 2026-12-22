import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { internalMutation, staffMutation, staffQuery, type StaffActor } from '../auth/model';
import { readBranch } from '../branches/model';
import { readBudget, reserveWrites } from '../lib/readBudget';
import { canReadCheckoutOrder } from '../pos/model';
import { DAY_MS, resortDay } from '../shared/time';
import { readStockAccess, requireStockAccess } from './private/stockAccess';
import {
  activeReservations, expansionError, expansionRead, holdNeedsLotsUntil, maxActiveLots, maxActiveReservations, maxBinPositions, readBinPositions, stockAvailability,
  stockText as lotText,
} from './private/stockAvailability';
import { invalidateLotExpiry, isPlaceholderLot, lotArrivalKinds, readLotMovement } from './private/stockExpansionLedger';
import { readStockLevel, stockError, stockQuantity, stockText, writeStockMovement } from './private/stockLedger';
import { STOCK_LINE_LIMIT, stockOperationKey, stockPage } from './private/stockOperations';
import { lotCorrectionReason, lotDetails } from './stockExpansionTables';
import { stockMovementKind } from './validators';

/** An expiry less than this many days after the day the lot arrived is more likely a typo than a real date. */
const LIKELY_TYPED_WRONG_DAYS = 7;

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
    const unidentified = isPlaceholderLot(lot.code);
    const arrivalDay = lot.receivedAt === undefined || unidentified ? undefined : resortDay(lot.receivedAt);
    return [{
      lotId: lot._id, variantId: row.variantId, revision: row.revision ?? 0,
      productName: variant?.productName, label: variant?.label,
      code: lot.code, unidentified, expiresAt: lot.expiresAt, receivedAt: lot.receivedAt, onHand: row.onHand,
      // A person who corrected the expiry has checked it: it stands, however soon after arrival.
      likelyTypedWrong: arrivalDay !== undefined && lot.expiryCorrectedAt === undefined && lot.expiresAt < arrivalDay + LIKELY_TYPED_WRONG_DAYS * DAY_MS,
      daysAfterArrival: arrivalDay === undefined ? undefined : Math.round((resortDay(lot.expiresAt) - arrivalDay) / DAY_MS),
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
    /**
     * `free`: the lot's free units the review showed; `found`: those seen on the shelf (0 to `free`). The rest of the
     * free units leave as Lost, so a change in the free units refuses the write-off.
     */
    lots: v.array(v.object({ lotId: v.id('stockLots'), expectedRevision: v.number(), free: v.number(), found: v.number() })),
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
      // Only free units can leave; held and binned units stay and are counted separately. Bin moves and hold releases
      // leave the lot's revision alone, so the free units the lead reviewed are checked here.
      if (request.free !== writable || request.found > writable) {
        stockError('STOCK_FOUND_NOT_FREE', 'The free units of this lot changed. Reload the lots and review again.', { lotId: request.lotId, writable });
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

/** Why units of one lot leave stock: the codes an adjustment of any other item uses, so Losses groups them together. */
const lotWriteOffReason = v.union(v.literal('damaged'), v.literal('expired'), v.literal('lost'), v.literal('other'));

/**
 * Writes off some free units of one lot. A lead's own write-off, like an adjustment of an item without lots: one
 * operation, one `write_off` movement on that lot, which the correction path can undo into the same lot.
 */
export const writeOffLotUnits = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    branchId: v.id('branches'), lotId: v.id('stockLots'), operationKey: v.string(),
    /** The lot's revision the sheet showed; stock that moved since refuses the write-off. */
    expectedRevision: v.number(), quantity: v.number(),
    reasonCode: lotWriteOffReason, reason: v.optional(v.string()),
  },
  returns: v.object({ operationId: v.id('stockOperations'), movementId: v.id('stockMovements') }),
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId, lotId, reasonCode } = input;
    await requireStockAccess(ctx, ctx.staff, branchId, 'lead');
    const quantity = stockQuantity(input.quantity, 'Quantity', 1);
    const reason = stockText(input.reason, 'Reason', 500);
    if (reasonCode === 'other' && !reason) stockError('STOCK_REASON_REQUIRED', 'Enter a reason for this stock change.');
    const key = await stockOperationKey(ctx, ctx.staff, branchId, 'lot_write_off', operationKey, input);
    if (key.previous) {
      const operation = await ctx.db.get(ctx.db.normalizeId('stockOperations', key.previous.resultId)!);
      if (!operation) stockError('STOCK_OPERATION_NOT_FOUND', 'This write-off no longer exists.');
      return { operationId: operation._id, movementId: operation.lines[0]!.movementId };
    }
    const balance = await readLotHere(ctx, branchId, lotId);
    if (!balance) stockError('STOCK_LOT_NOT_FOUND', 'This lot has no stock at the selected branch.', { lotId });
    if ((balance.revision ?? 0) !== input.expectedRevision) {
      stockError('STALE_STOCK_LOT', 'Stock changed after your review. Reload the lots and review again.', { lotId });
    }
    const now = Date.now();
    const { variantId } = balance;
    const level = await readStockLevel(ctx, branchId, variantId);
    const { lots } = await stockAvailability(ctx, { branchId, variantId }, level?.onHand ?? 0, now);
    // Bin moves and new holds leave the lot's revision alone, so the free units are checked here as well.
    const writable = Math.max(0, lots.find(lot => lot.lotId === lotId)?.available ?? 0);
    if (quantity > writable) {
      stockError('STOCK_LOT_NOT_FREE', 'Fewer units of this lot are free now. Held units and units in bins stay in stock.', { lotId, writable });
    }
    const header = {
      branchId, createdAt: now, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email, reasonCode, ...(reason ? { reason } : {}),
    };
    const operationId = await ctx.db.insert('stockOperations', { ...header, kind: 'adjust', lines: [] });
    const movement = await writeStockMovement(ctx, {
      ...header, kind: 'write_off', variantId, delta: -quantity,
      sourceKey: `stock:${operationId}:${lotId}:${reasonCode}`, sourceId: operationId, sourceRef: operationId,
      lotAllocations: [{ lotId, quantity }],
    }, level);
    await ctx.db.patch(operationId, { lines: [{
      variantId, quantity: -quantity, before: movement.before, after: movement.after, delta: -quantity,
      revision: level?.revision ?? 0, needsRecount: level?.needsRecount ?? false, movementId: movement.movementId,
    }] });
    await key.save('operation', operationId);
    return { operationId, movementId: movement.movementId };
  },
});

/** Lots read for each letter case of a code search, across all branches, and how many of this branch's are listed. */
const CODE_SEARCH_READ = 50;
const CODE_SEARCH_SHOWN = 20;

/**
 * Finds this branch's lots by the start of their code: as typed, in capitals and in lower case (a mixed-case code is
 * found only as typed). An exact code comes first. `more`: not everything that starts this way was read or is
 * listed, so an empty list then doesn't mean there is no such lot.
 */
export const findByCode = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), code: v.string() },
  returns: v.object({
    more: v.boolean(),
    lots: v.array(v.object({
      lotId: v.id('stockLots'), variantId: v.id('productVariants'), code: v.string(),
      productName: v.optional(v.string()), label: v.optional(v.string()),
      expiresAt: v.number(), expired: v.boolean(), onHand: v.number(),
    })),
  }),
  handler: async (ctx, { branchId, ...args }) => {
    await requireStockAccess(ctx, ctx.staff, branchId, 'read');
    if (!args.code.trim()) return { more: false, lots: [] };
    const code = lotText(args.code, 80, 'a lot code');
    const forms = [...new Set([code, code.toUpperCase(), code.toLowerCase()])];
    const ranges = await Promise.all(forms.map(form => expansionRead(ctx, () => ctx.db.query('stockLots')
      .withIndex('by_code', q => q.gte('code', form).lt('code', `${form}\u{10FFFF}`))
      .take(CODE_SEARCH_READ + 1))));
    const found = [...new Map(ranges.flatMap(range => range.slice(0, CODE_SEARCH_READ)).map(lot => [lot._id, lot])).values()];
    // The code as typed ranks above its capitals or lower case form.
    const rank = (lotCode: string) => lotCode === code ? 2 : forms.includes(lotCode) ? 1 : 0;
    const now = Date.now();
    const rows = (await Promise.all(found.map(async lot => {
      if (isPlaceholderLot(lot.code)) return [];
      const balance = await readLotHere(ctx, branchId, lot._id);
      return balance ? [{ lot, balance }] : [];
    }))).flat();
    // Exact codes, then lots with units; the order read holds within each group.
    rows.sort((a, b) => rank(b.lot.code) - rank(a.lot.code) || Number(b.balance.onHand > 0) - Number(a.balance.onHand > 0));
    return {
      more: ranges.some(range => range.length > CODE_SEARCH_READ) || rows.length > CODE_SEARCH_SHOWN,
      lots: await Promise.all(rows.slice(0, CODE_SEARCH_SHOWN).map(async ({ lot, balance }) => {
        const variant = await expansionRead(ctx, () => ctx.db.get(lot.variantId));
        return {
          lotId: lot._id, variantId: lot.variantId, code: lot.code, productName: variant?.productName, label: variant?.label,
          expiresAt: lot.expiresAt, expired: lot.expiresAt <= now, onHand: balance.onHand,
        };
      })),
    };
  },
});

/**
 * One-time operator command: fills `receivedAt` on lots made before the field existed, from each lot's
 * earliest receipt (`lotArrivalKinds`). Lots with no receipt stay empty and never get the typed-wrong check.
 * Taking the earliest receipt keeps pages order-independent and a rerun a no-op. A lot whose arrival a
 * person corrected (`arrivalCorrectedAt`) keeps it; a correction to anything else doesn't stop the fill.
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
      if (!lot || lot.arrivalCorrectedAt !== undefined || (lot.receivedAt !== undefined && lot.receivedAt <= at)) continue;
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

// Lot correction: a lot is the same box at every branch, so its code, supplier code, expiry and arrival live once
// on `stockLots` (the expiry is copied to each branch's balance). Quantity changes only through the ledger.

type LotDetails = Infer<typeof lotDetails>;

/** Past this many branch copies of one lot, a correction refuses instead of reading on. */
const MAX_LOT_BRANCHES = 50;
/** Lot history shows the item's latest movements here, and the lot's latest corrections. */
const HISTORY_LIMIT = 50;
const LOT_FIELDS = ['code', 'supplierCode', 'expiresAt', 'receivedAt'] as const;

function detailsOf(lot: Doc<'stockLots'>): LotDetails {
  return {
    code: lot.code, expiresAt: lot.expiresAt,
    ...(lot.supplierCode === undefined ? {} : { supplierCode: lot.supplierCode }),
    ...(lot.receivedAt === undefined ? {} : { receivedAt: lot.receivedAt }),
  };
}

const changedFields = (before: LotDetails, after: LotDetails) => LOT_FIELDS.filter(field => before[field] !== after[field]).length;
/** The lot was expired before the change and can be sold once it is saved. */
const sellsAgain = (before: LotDetails, after: LotDetails, at: number) => before.expiresAt <= at && after.expiresAt > at;

function forbidden(): never {
  return stockError('STOCK_FORBIDDEN', 'You do not have the required stock permission for this branch.');
}

/** Whether the actor leads stock at a branch other than the one they work in. Never throws for a branch they can't open. */
async function leadsAt(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>) {
  if (!staff.companyScope && !staff.branchIds.includes(branchId)) return false;
  try {
    return (await readStockAccess(ctx, staff, branchId)).lead;
  } catch (cause) {
    if (cause instanceof ConvexError) return false;
    throw cause;
  }
}

async function branchName(ctx: QueryCtx, branchId: Id<'branches'>) {
  return (await expansionRead(ctx, () => readBranch(ctx, branchId)))?.name ?? '';
}

function lastCorrection(ctx: QueryCtx, lotId: Id<'stockLots'>) {
  return expansionRead(ctx, () => ctx.db.query('stockLotCorrections')
    .withIndex('by_lotId_and_createdAt', q => q.eq('lotId', lotId)).order('desc').first());
}

/**
 * The lot, its copies, and who may correct it from `branchId`: the owner, or a stock lead at this branch who also
 * leads every other branch where the lot has stock. Only someone who may correct lots reads the other branches.
 */
async function readLotScope(ctx: QueryCtx, staff: StaffActor, branchId: Id<'branches'>, lotId: Id<'stockLots'>) {
  const access = await readStockAccess(ctx, staff, branchId);
  const owner = staff.role === 'owner';
  const editor = owner || access.lead;
  const lot = await expansionRead(ctx, () => ctx.db.get(lotId));
  if (!lot) stockError('STOCK_LOT_NOT_FOUND', 'This lot no longer exists.', { lotId });
  const copies = editor
    ? await expansionRead(ctx, () => ctx.db.query('stockLotBalances').withIndex('by_lotId', q => q.eq('lotId', lotId)).take(MAX_LOT_BRANCHES + 1))
    : [await readLotHere(ctx, branchId, lotId)].filter(row => row !== null);
  if (copies.length > MAX_LOT_BRANCHES) stockError('STOCK_LOT_BRANCH_LIMIT', 'This lot is at too many branches to correct here.');
  const holding = await Promise.all(copies.filter(row => row.onHand > 0).map(async row => {
    const here = row.branchId === branchId;
    return {
      row, here, name: here ? access.branch.name : await branchName(ctx, row.branchId),
      canEdit: owner || (here ? access.lead : await leadsAt(ctx, staff, row.branchId)),
    };
  }));
  return { access, owner, editor, lot, copies, holding, unidentified: isPlaceholderLot(lot.code) };
}

function readLotHere(ctx: QueryCtx, branchId: Id<'branches'>, lotId: Id<'stockLots'>) {
  return expansionRead(ctx, () => ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique());
}

/** Active holds on this lot at every branch where it has stock. `expiresAt` is when the lot must still be good. */
async function readLotHolds(ctx: QueryCtx, lot: Doc<'stockLots'>, holding: { row: Doc<'stockLotBalances'> }[], now: number) {
  const holds = [];
  for (const { row } of holding) {
    for (const hold of await activeReservations(ctx, { branchId: row.branchId, variantId: lot.variantId }, now)) {
      const quantity = hold.allocations.reduce((sum, line) => sum + (line.lotId === lot._id ? line.quantity : 0), 0);
      if (quantity) holds.push({ branchId: row.branchId, expiresAt: holdNeedsLotsUntil(hold), quantity });
    }
  }
  return holds;
}

/** Applies and checks the requested changes. Unchanged fields keep their value; an empty supplier code clears it. */
function correctedDetails(before: LotDetails, changes: Partial<LotDetails>, now: number): LotDetails {
  const after = { ...before };
  if (changes.code !== undefined) {
    after.code = lotText(changes.code, 80, 'a lot code');
    if (isPlaceholderLot(after.code)) expansionError('INVALID_STOCK_LOT', 'Enter the lot code printed on the stock.');
  }
  if (changes.supplierCode !== undefined) {
    const supplierCode = stockText(changes.supplierCode, 'Supplier lot code', 80);
    if (supplierCode) after.supplierCode = supplierCode;
    else delete after.supplierCode;
  }
  if (changes.expiresAt !== undefined) {
    if (!Number.isSafeInteger(changes.expiresAt) || changes.expiresAt <= 0) expansionError('INVALID_LOT_EXPIRY', 'Enter a valid lot expiry timestamp.');
    after.expiresAt = changes.expiresAt;
  }
  if (changes.receivedAt !== undefined) {
    if (!Number.isSafeInteger(changes.receivedAt) || changes.receivedAt <= 0) expansionError('INVALID_LOT_ARRIVAL', 'Enter a valid arrival date.');
    if (changes.receivedAt > now) stockError('LOT_ARRIVAL_IN_FUTURE', "The arrival date can't be after today.");
    after.receivedAt = changes.receivedAt;
  }
  return after;
}

const lotBranch = v.object({ branchId: v.id('branches'), name: v.string(), onHand: v.number(), here: v.boolean() });

/** What a correction from this branch would touch, for the date-fix and correction sheets. Any stock role can read it. */
export const previewLotCorrection = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), lotId: v.id('stockLots') },
  returns: v.object({
    details: lotDetails,
    canCorrect: v.boolean(),
    blocked: v.optional(v.union(v.literal('role'), v.literal('otherBranch'), v.literal('unidentified'))),
    /** The first branch holding the lot where the actor isn't a stock lead. */
    blockedBranch: v.optional(v.string()),
    /** Units of the lot here, and those neither held nor in a bin: the ones the till could sell. */
    here: v.object({ onHand: v.number(), free: v.number() }),
    branches: v.array(lotBranch),
    holds: v.array(v.object({ expiresAt: v.number(), quantity: v.number() })),
  }),
  handler: async (ctx, { branchId, lotId }) => {
    const { access, owner, editor, lot, holding, unidentified } = await readLotScope(ctx, ctx.staff, branchId, lotId);
    if (!access.read && !owner) forbidden();
    const holds = await readLotHolds(ctx, lot, holding, Date.now());
    const here = holding.find(branch => branch.here)?.row;
    let free = 0;
    if (here) {
      const binned = (await readBinPositions(ctx, { branchId, variantId: lot.variantId }))
        .reduce((sum, position) => sum + (position.lotId === lotId ? position.quantity : 0), 0);
      const held = holds.reduce((sum, hold) => sum + (hold.branchId === branchId ? hold.quantity : 0), 0);
      free = Math.max(0, here.onHand - held - binned);
    }
    const elsewhere = holding.find(branch => !branch.canEdit);
    const blocked = unidentified ? 'unidentified' as const
      : !editor ? 'role' as const
      : elsewhere ? 'otherBranch' as const : undefined;
    return {
      details: detailsOf(lot), canCorrect: blocked === undefined, blocked, blockedBranch: blocked === 'otherBranch' ? elsewhere?.name : undefined,
      here: { onHand: here?.onHand ?? 0, free },
      branches: holding.map(({ row, here, name }) => ({ branchId: row.branchId, name, onHand: row.onHand, here })),
      holds: holds.map(({ expiresAt, quantity }) => ({ expiresAt, quantity })),
    };
  },
});

export const correctLot = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    branchId: v.id('branches'), lotId: v.id('stockLots'), operationKey: v.string(),
    /** The details the sheet showed; a change in between refuses the save. */
    expected: lotDetails,
    changes: v.object({
      code: v.optional(v.string()), supplierCode: v.optional(v.string()), expiresAt: v.optional(v.number()), receivedAt: v.optional(v.number()),
    }),
    reasonCode: lotCorrectionReason, reason: v.optional(v.string()),
  },
  returns: v.object({ correctionId: v.id('stockLotCorrections'), changed: v.number(), sellsAgain: v.boolean() }),
  handler: async (ctx, { operationKey, ...input }) => {
    const { branchId, lotId } = input;
    const { editor, lot, copies, holding, unidentified } = await readLotScope(ctx, ctx.staff, branchId, lotId);
    if (!editor) forbidden();
    const key = await stockOperationKey(ctx, ctx.staff, branchId, 'lot_correction', operationKey, input);
    if (key.previous) {
      const stored = await ctx.db.get(ctx.db.normalizeId('stockLotCorrections', key.previous.resultId)!);
      if (!stored) stockError('STOCK_LOT_NOT_FOUND', 'This correction no longer exists.');
      return { correctionId: stored._id, changed: changedFields(stored.before, stored.after), sellsAgain: sellsAgain(stored.before, stored.after, stored.createdAt) };
    }
    if (unidentified) {
      stockError('STOCK_LOT_UNIDENTIFIED', "Units returned before lot tracking can't be corrected. Write them off, or count them into a lot.");
    }
    const elsewhere = holding.find(branch => !branch.canEdit);
    if (elsewhere) {
      stockError('STOCK_LOT_ELSEWHERE', `This lot also has stock at ${elsewhere.name}, where you're not a stock lead. Ask a lead there or an owner.`,
        { branch: elsewhere.name });
    }
    const before = detailsOf(lot);
    if (changedFields(before, input.expected)) {
      const last = await lastCorrection(ctx, lotId);
      // Carries the lot as it is now, so the sheet can say what changed; `stockError` takes flat values only.
      throw new ConvexError({
        code: 'STALE_STOCK_LOT_DETAILS', message: 'This lot changed after you opened it. Reload to see the latest, then make your change again.',
        current: before, ...(last ? { changedBy: last.actorLabel, changedAt: last.createdAt } : {}),
      });
    }
    const now = Date.now();
    const after = correctedDetails(before, input.changes, now);
    const reason = stockText(input.reason, 'Reason', 500);
    if (input.reasonCode === 'other' && !reason) stockError('STOCK_REASON_REQUIRED', 'Enter a reason for this correction.');
    if (!changedFields(before, after)) stockError('STOCK_LOT_NO_CHANGE', 'Change at least one detail.');
    if (after.code !== before.code) {
      const taken = await expansionRead(ctx, () => ctx.db.query('stockLots')
        .withIndex('by_variantId_and_code', q => q.eq('variantId', lot.variantId).eq('code', after.code)).first());
      if (taken) stockError('LOT_CODE_TAKEN', 'Another lot of this item already uses this code.', { lotCode: after.code });
    }
    const dateChanged = after.expiresAt !== before.expiresAt;
    const arrivalChanged = after.receivedAt !== before.receivedAt;
    if (after.receivedAt !== undefined && (dateChanged || arrivalChanged)) {
      // Lots without an arrival date (converted, or first seen in a count) skip this check.
      const arrivedAt = resortDay(after.receivedAt);
      if (after.expiresAt < arrivedAt) stockError('LOT_EXPIRY_BEFORE_ARRIVAL', "The expiry can't be before the day this lot arrived.", { arrivedAt });
    }
    if (after.expiresAt < before.expiresAt) {
      // An earlier date must not stop held units selling while their hold still needs them. A lot only serves a
      // hold when it expires after the hold ends, as when the hold was placed.
      const units = (await readLotHolds(ctx, lot, holding, now))
        .reduce((sum, hold) => sum + (hold.expiresAt >= after.expiresAt ? hold.quantity : 0), 0);
      if (units) {
        stockError('STOCK_LOT_HELD', 'Units of this lot are held for an order. This date would stop them being sold. Release the hold first, or pick a later date.',
          { units });
      }
    }

    // The lot, the correction and the request key; with a new date also every copy and its expiry job.
    reserveWrites(ctx, 3 + (dateChanged ? copies.length + 1 : 0));
    await ctx.db.patch(lotId, {
      code: after.code, supplierCode: after.supplierCode, expiresAt: after.expiresAt, receivedAt: after.receivedAt,
      ...(dateChanged ? { expiryCorrectedAt: now } : {}),
      ...(arrivalChanged ? { arrivalCorrectedAt: now } : {}),
    });
    if (dateChanged) {
      // Every branch's copy moves together, so the till's first-expiry-first-out order follows the new date at once.
      for (const copy of copies) await ctx.db.patch(copy._id, { expiresAt: after.expiresAt });
      // A job for the old date re-reads the lot and does nothing, so it can stay.
      if (after.expiresAt > now) await ctx.scheduler.runAt(after.expiresAt, internal.commerce.stockExpansion.notifyLotExpiry, { lotId });
      else await invalidateLotExpiry(ctx, lotId);
    }
    const correctionId = await ctx.db.insert('stockLotCorrections', {
      lotId, variantId: lot.variantId, branchId, actor: ctx.staff.tokenIdentifier, actorLabel: ctx.staff.email,
      reasonCode: input.reasonCode, ...(reason ? { reason } : {}), before, after, createdAt: now,
    });
    await key.save('lotCorrection', correctionId);
    return { correctionId, changed: changedFields(before, after), sellsAgain: sellsAgain(before, after, now) };
  },
});

const historyEntry = v.union(
  v.object({
    type: v.literal('correction'), at: v.number(), actorLabel: v.string(),
    /** Set when the correction was made from another branch. */
    branchName: v.optional(v.string()),
    reasonCode: lotCorrectionReason, reason: v.optional(v.string()), before: lotDetails, after: lotDetails,
  }),
  v.object({
    type: v.literal('movement'), at: v.number(), movementId: v.id('stockMovements'), movementKind: stockMovementKind,
    reasonCode: v.optional(v.string()), actorLabel: v.optional(v.string()),
    /** This lot's units in the movement, signed like the movement. */
    quantity: v.number(),
  }),
  /** Worked out from the dates the lot carried: not a stored movement. */
  v.object({ type: v.literal('expired'), at: v.number() }),
);

/**
 * The moments the lot expired under the date it carried then. A date that stood until a correction replaced it
 * counts if it passed first; a correction to a date already past shows only as that correction. When older
 * corrections aren't shown (`cut`), the date before the oldest shown one may not have stood alone, so that time is left out.
 */
function expiryMoments(lot: Doc<'stockLots'>, corrections: Doc<'stockLotCorrections'>[], cut: boolean, now: number) {
  const oldestFirst = [...corrections].sort((a, b) => a.createdAt - b.createdAt);
  const moments: number[] = [];
  const first = oldestFirst[0];
  let expiresAt = first ? (cut ? first.after.expiresAt : first.before.expiresAt) : lot.expiresAt;
  let from = first && cut ? first.createdAt : -Infinity;
  for (const correction of cut ? oldestFirst.slice(1) : oldestFirst) {
    if (expiresAt >= from && expiresAt < correction.createdAt) moments.push(expiresAt);
    expiresAt = correction.after.expiresAt;
    from = correction.createdAt;
  }
  if (expiresAt >= from && expiresAt <= now) moments.push(expiresAt);
  return moments;
}

/**
 * A lot's story at this branch, newest first: its latest 50 corrections, its movements among the item's latest 50
 * here, and when it expired. `more` when either list goes further back.
 */
export const lotHistory = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), lotId: v.id('stockLots') },
  returns: v.object({ more: v.boolean(), entries: v.array(historyEntry) }),
  handler: async (ctx, { branchId, lotId }) => {
    const access = await readStockAccess(ctx, ctx.staff, branchId);
    if (!access.read && ctx.staff.role !== 'owner') forbidden();
    const lot = await expansionRead(ctx, () => ctx.db.get(lotId));
    if (!lot) stockError('STOCK_LOT_NOT_FOUND', 'This lot no longer exists.', { lotId });
    const [latestCorrections, movements, here] = await Promise.all([
      expansionRead(ctx, () => ctx.db.query('stockLotCorrections')
        .withIndex('by_lotId_and_createdAt', q => q.eq('lotId', lotId)).order('desc').take(HISTORY_LIMIT + 1)),
      expansionRead(ctx, () => ctx.db.query('stockMovements')
        .withIndex('by_variantId_and_branchId_and_createdAt', q => q.eq('variantId', lot.variantId).eq('branchId', branchId))
        .order('desc').take(HISTORY_LIMIT + 1)),
      readLotHere(ctx, branchId, lotId),
    ]);
    const corrections = latestCorrections.slice(0, HISTORY_LIMIT);
    const cut = latestCorrections.length > HISTORY_LIMIT;
    const shown = movements.slice(0, HISTORY_LIMIT);
    // The lot expired here only if this branch held it then: from when its stock row here was made.
    const expired = here && !isPlaceholderLot(lot.code)
      ? expiryMoments(lot, corrections, cut, Date.now()).filter(at => at >= here._creationTime) : [];
    const evidence = await Promise.all(shown.map(movement => readLotMovement(ctx, movement._id)));
    const names = new Map(await Promise.all([...new Set(corrections.map(row => row.branchId).filter(id => id !== branchId))]
      .map(async id => [id, await branchName(ctx, id)] as const)));
    const entries: Infer<typeof historyEntry>[] = [
      ...corrections.map(row => ({
        type: 'correction' as const, at: row.createdAt, actorLabel: row.actorLabel, branchName: names.get(row.branchId),
        reasonCode: row.reasonCode, reason: row.reason, before: row.before, after: row.after,
      })),
      ...expired.map(at => ({ type: 'expired' as const, at })),
      ...shown.flatMap((movement, index) => {
        const units = (evidence[index]?.allocations ?? []).reduce((sum, line) => sum + (line.lotId === lotId ? line.quantity : 0), 0);
        return units ? [{
          type: 'movement' as const, at: movement.createdAt, movementId: movement._id, movementKind: movement.kind,
          reasonCode: movement.reasonCode, actorLabel: movement.actorLabel, quantity: Math.sign(movement.delta) * units,
        }] : [];
      }),
    ];
    entries.sort((a, b) => b.at - a.at);
    return { more: movements.length > HISTORY_LIMIT || cut, entries };
  },
});
