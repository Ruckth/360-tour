import { ConvexError, v, type Infer } from 'convex/values';
import type { Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { staffQuery } from '../auth/model';
import { requireBranchAccess } from '../branches/model';
import { allocateStockLots, readDefaultBranch, readSellMode, readStockAvailability } from '../commerce/model';
import { readBudget } from '../lib/readBudget';
import { readPromptPayAccount } from './private/promptPayAccount';
import { COMMERCE_LIMITS } from '../shared/commerce';
import { CHECKOUT_STOCK_HOLD_MS } from '../shared/commerce/caps';
import { lotExpired, lotExpiredFrom, stockSellMode } from '../shared/commerce/stock';
import { canReadCheckoutOrder } from './private/checkoutAccess';
import { paymentCreditBranch } from './private/creditSpend';
import { orderLines } from './private/orderLines';
import { holdsInstruction } from './private/paymentAttempt';
import { orderTitle } from '../shared/orderMath';
import { waitingAttempts } from './private/tillPayments';
import { readOrderStockRows, sumStockDemand } from './private/stockDemand';
import { decideStock, packedLots, paymentSellsAt, variantLabel, type StockRefusalReason } from './private/stockDecision';

/*
 * The pay panel's Products box: the order's stock demand per item (the same rows payment counts),
 * what the selling branch can sell of each, and the lot payment would take. Each item is decided by
 * payment's own check (decideStock), on the branch payment would sell from. Quantities only, never
 * cost. Payment re-checks everything inside its own transaction; this read only shows it earlier.
 */

/**
 * Why payment refuses a line in every mode: lots, holds (another order's, a till's, too many to add
 * one), the order's own hold, bins, packed lots, lots expiring within the checkout hold, or an open
 * count that pauses the item.
 */
const protectReason = v.union(
  v.literal('lots'), v.literal('held'), v.literal('till'), v.literal('reserved'), v.literal('bins'), v.literal('expiring'),
  v.literal('packing'), v.literal('holds'), v.literal('counting'),
);
const stockLine = v.object({
  variantId: v.id('productVariants'), label: v.string(),
  /** Units the order takes, over every row (package contents included). */
  quantity: v.number(),
  /** The recorded count at the branch; it can be negative after an oversell. */
  onHand: v.number(),
  /** Held for other orders or tills. */
  held: v.number(), sellable: v.number(),
  /** The most payment accepts now (sellable, less units still in bins or expiring within the hold). */
  limit: v.number(),
  protected: v.boolean(), protectReason: v.optional(protectReason),
  /** Packed lots were chosen for this item on the order: only the order can change them. */
  packed: v.boolean(),
  /** For a till's hold: when the earliest one ends. */
  heldUntil: v.optional(v.number()),
  /** For a paused item: where the count is and up to two leads to ask. */
  counting: v.optional(v.object({ scope: v.string(), leads: v.array(v.string()) })),
  /** Warn asks the in-hand question for this line, with `onHand` as the number seen. */
  confirm: v.boolean(),
  nextLot: v.optional(v.object({ code: v.string(), expiresAt: v.number() })),
  /** The rows this item comes from, with the quantity and price read, for a guarded Reduce or Remove. */
  lines: v.array(v.object({
    lineId: v.id('orderLines'), units: v.number(), package: v.boolean(), name: v.string(), qty: v.number(), unitPrice: v.number(),
  })),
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

type Availability = Awaited<ReturnType<typeof decideStock>>['availability'];

/** Payment's refusal, named for the cashier: which kind of protected stock stops the line. */
function reasonFor(reason: StockRefusalReason, quantity: number, stock: Availability): Infer<typeof protectReason> {
  if (reason !== 'protected') return reason;
  const { held, sellable, tracking, reservationQuantity } = stock;
  if (reservationQuantity !== undefined && reservationQuantity !== quantity) return 'reserved';
  if (held > 0 && quantity <= sellable + held) return stock.holds.every(hold => hold.checkout) ? 'till' : 'held';
  return tracking ? 'lots' : held > 0 ? 'held' : 'reserved';
}

/** The first moment after `now` when this item's answer can change: a lot or hold expiring, or a lot crossing the hold's edge. */
function nextChange(stock: Availability, now: number, charge: boolean) {
  const times = [
    ...stock.lots.flatMap(lot => {
      const from = lotExpiredFrom(lot.expiresAt);
      return charge ? [from, from - CHECKOUT_STOCK_HOLD_MS] : [from];
    }),
    ...stock.holds.map(hold => hold.expiresAt),
    ...(stock.reservationExpiresAt !== undefined ? [stock.reservationExpiresAt] : []),
  ].filter(time => time > now);
  return times.length ? Math.min(...times) : undefined;
}

export const stockLines = staffQuery({
  capability: 'checkout',
  args: {
    orderId: v.id('orders'),
    /** A part will be charged, so arm places the ten-minute checkout hold. A sale with nothing to charge settles with none. Default true. */
    charge: v.optional(v.boolean()),
    /** The prepaid credit the panel spends, as startPaymentAttempt receives it: it can pin the selling branch. */
    credit: v.optional(v.object({ amount: v.number(), branchId: v.optional(v.id('branches')) })),
    /** The panel's re-check time (`recheckAt`): a new value reads again. The server's own clock decides. */
    asOf: v.optional(v.number()),
  },
  returns: v.union(v.null(), v.object({
    sellMode: stockSellMode, branchId: v.id('branches'), branchName: v.string(),
    /** Payment refuses at a suspended selling branch, whatever the stock. */
    branchUnavailable: v.boolean(),
    rows: v.array(stockLine),
    /** When the answer can next change by time alone; the panel reads again then. */
    recheckAt: v.optional(v.number()),
  })),
  handler: async (ctx, args) => {
    const order = await counted(ctx, () => ctx.db.get(args.orderId));
    if (!order) return null;
    const lines = await counted(ctx, () => orderLines(ctx, order._id));
    // A started payment already pinned its credit branch on the order, and its own parts say whether a
    // hold comes: payment reads those, whatever this till holds locally (another till, a reload).
    const attempt = order.activeAttemptId ? await counted(ctx, () => ctx.db.get(order.activeAttemptId!)) : null;
    const charge = attempt ? attempt.legs.some(leg => leg.state === 'planned' || leg.state === 'instructed') : args.charge ?? true;
    // The order as payment sees it: startPaymentAttempt pins or releases its credit branch first.
    const paying = attempt ? order : { ...order, creditBranchId: await paymentCreditBranch(ctx, order, lines, args.credit) };
    const sellsAt = paymentSellsAt(paying, lines);
    const branchId = sellsAt ?? (await readDefaultBranch(ctx))?._id;
    if (!branchId) return null;
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    if (!canReadCheckoutOrder(ctx.staff, order)) return null;

    const rows = await readOrderStockRows(ctx, order, lines);
    const demand = sumStockDemand(rows);
    if (demand.size > COMMERCE_LIMITS.sale.distinctVariants) throw new ConvexError({ code: 'variant_limit', message: 'Split the product rows into two orders.' });
    const sellMode = demand.size ? await readSellMode(ctx, branch._id) : 'warn';
    const head = { sellMode, branchId: branch._id, branchName: branch.name };
    // Payment skips this once the attempt's catalogue is frozen (its first part was armed).
    if (sellsAt && branch.state !== 'active' && !(attempt && holdsInstruction(attempt))) return { ...head, branchUnavailable: true, rows: [] };

    const packing = packedLots(rows);
    // eslint-disable-next-line convex-queries/no-clock -- availability at payment; the panel asks again at `recheckAt`
    const now = Date.now();
    const stockHoldUntil = charge ? now + CHECKOUT_STOCK_HOLD_MS : undefined;
    const result = [];
    let recheckAt: number | undefined;
    for (const [variantId, { quantity }] of demand) {
      const variant = await counted(ctx, () => ctx.db.get(variantId));
      const label = variantLabel(variant);
      const packed = packing.byVariant.get(variantId);
      const decided = await decideStock(ctx, { order: paying, branchId: branch._id, variant: { id: variantId, label }, quantity, packed, stockHoldUntil, now });
      const { availability: stock, before: onHand, protectedStock } = decided;
      const { sellable, held, tracking, unassigned, reservationId } = stock;
      const from = rows.flatMap(({ line, handover, parts }) => {
        const units = handover ? 0 : parts.reduce((sum, part) => sum + (part.variant?.id === variantId ? part.units : 0), 0);
        return units ? [{ lineId: line._id, units, package: line.kind === 'package', name: line.name, qty: line.qty, unitPrice: line.unitPrice }] : [];
      });
      // Payment refuses a row whose packing doesn't add up before it reads any count.
      const badPacking = from.some(line => packing.invalid.includes(line.lineId));
      const reason = badPacking ? 'packing' as const : decided.refusal && reasonFor(decided.refusal.reason, quantity, stock);
      const survivesHold = stockHoldUntil !== undefined && tracking && !reservationId
        ? stock.lots.filter(lot => !lotExpired(lot.expiresAt, stockHoldUntil)).reduce((sum, lot) => sum + lot.available, 0)
        : Infinity;
      const limit = Math.max(0, Math.min(sellable, unassigned === null ? Infinity : unassigned - held, survivesHold));
      const heldUntil = reason === 'till' ? Math.min(...stock.holds.map(hold => hold.expiresAt)) : undefined;
      const counting = reason === 'counting' ? decided.refusal?.pause : undefined;

      // The lot payment takes first: the order's own hold, the packed lot, else first-expiry-first-out past the hold.
      let lotId = stock.reservationAllocations?.[0]?.lotId ?? decided.lotAllocations?.[0]?.lotId;
      const units = Math.min(quantity, limit);
      if (!lotId && tracking && !reservationId && units > 0) lotId = allocateStockLots(stock.lots, units, stockHoldUntil ?? now)[0]?.lotId;
      const lot = lotId ? await counted(ctx, () => ctx.db.get(lotId)) : null;

      const change = nextChange(stock, now, charge);
      if (change !== undefined) recheckAt = Math.min(recheckAt ?? change, change);
      result.push({
        variantId, label, quantity, onHand, held, sellable, limit, packed: packed !== undefined,
        protected: protectedStock, ...(reason ? { protectReason: reason } : {}), ...(heldUntil !== undefined ? { heldUntil } : {}),
        ...(counting ? { counting } : {}),
        confirm: !protectedStock && !reason && onHand < quantity,
        ...(lot ? { nextLot: { code: lot.code, expiresAt: lot.expiresAt } } : {}),
        lines: from,
      });
    }
    return { ...head, branchUnavailable: false, rows: result, ...(recheckAt !== undefined ? { recheckAt } : {}) };
  },
});

/**
 * Sellable stock of one item at up to three other active branches, for a short line the cashier
 * opens. Strictly bounded and separate from the decision: a branch whose stock can't be read is left out.
 */
export const stockElsewhere = staffQuery({
  capability: 'checkout',
  args: { variantId: v.id('productVariants'), branchId: v.id('branches') },
  returns: v.array(v.object({ branchId: v.id('branches'), name: v.string(), sellable: v.number() })),
  handler: async (ctx, { variantId, branchId: here }) => {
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
    const flags = await counted(ctx, () => ctx.db.query('stockExceptions').withIndex('by_orderId', q => q.eq('orderId', orderId))
      .take(COMMERCE_LIMITS.sale.distinctVariants));
    // Each flag belongs to the branch that sold the item; only staff of that branch see it.
    const { staff } = ctx;
    const shown = flags.filter(flag => flag.status === 'open' && (staff.companyScope || staff.branchIds.includes(flag.branchId)));
    return await Promise.all(shown.map(async ({ variantId, quantity, sellableSeen }) => ({
      variantId, quantity, sellableSeen, label: variantLabel(await counted(ctx, () => ctx.db.get(variantId))),
    })));
  },
});

/** Who a PromptPay QR at the till pays, from Settings → Guest payments; null without a number there. */
export const promptPayAccount = staffQuery({
  capability: 'checkout',
  args: {},
  returns: v.union(v.null(), v.object({ promptPayId: v.string(), accountName: v.string() })),
  handler: async (ctx) => await readPromptPayAccount(ctx),
});

/**
 * Bills with a payment open, oldest first: what Orders lists above the rest, and what sign-out asks
 * this till about. A few attempts a status (the same bounded read Settings uses), one order each.
 */
export const waitingBills = staffQuery({
  capability: 'checkout',
  args: {},
  returns: v.array(v.object({
    orderId: v.id('orders'), attemptId: v.id('paymentAttempts'), title: v.string(), tillId: v.string(), mine: v.boolean(), tillLabel: v.union(v.string(), v.null()), who: v.union(v.string(), v.null()),
    /** waiting: money is out; taken: the money came and the sale is not saved; open: chosen, not yet asked for. */
    state: v.union(v.literal('waiting'), v.literal('taken'), v.literal('open')),
    method: v.union(v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'), v.null()), amount: v.number(),
  })),
  handler: async (ctx) => {
    const attempts = await waitingAttempts(ctx);
    const rows = await Promise.all(attempts.map(async (attempt) => {
      const order = await counted(ctx, () => ctx.db.get(attempt.orderId));
      if (!order || !canReadCheckoutOrder(ctx.staff, order)) return null;
      const legs = attempt.legs;
      const out = legs.find((leg) => leg.state === 'instructed' || leg.state === 'unknown');
      const taken = legs.reduce((sum, leg) => sum + (leg.state === 'taken' ? leg.amount : 0), 0);
      const state = out ? 'waiting' as const : attempt.status !== 'collecting' ? 'taken' as const : 'open' as const;
      return {
        orderId: order._id, attemptId: attempt._id, title: orderTitle(order.orderNumber), tillId: attempt.tillId,
        mine: ctx.staff.tokenIdentifier !== undefined && attempt.ownerToken === ctx.staff.tokenIdentifier, tillLabel: attempt.tillLabel ?? null,
        who: attempt.ownerDisplayName ?? null, state, method: out?.method ?? null,
        amount: out?.amount ?? (state === 'taken' ? taken : attempt.reviewedRequest.due - taken),
      };
    }));
    return rows.filter((row) => row !== null);
  },
});
