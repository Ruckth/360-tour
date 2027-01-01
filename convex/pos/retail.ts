import { insertOrder } from './private/orderLinks';
import { assertNoOpenReturn } from './private/returnGuards';
import { matchesPickupBalance, matchesPickupHold, matchesPickupOrder, pickupHoldDeadline, refundablePickupDeposit } from './private/retailRange';
import { assertFinalRangePrice, rangeAmounts, rangedPriceValidator, sameRangedPrice, defaultRangeCancellation, validPickupDeadline } from '../shared/rangedPrice';
import { reserveStock, releaseStock } from '../commerce/model';
import { orderSellingBranch } from '../shared/branchTypes';
import { paginationOptsValidator, paginationResultValidator } from 'convex/server';
import { v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { requireBranchAccess } from '../branches/model';
import { activeItemsByCode, readCommerceSettings, readSellMode, readStockAvailability } from '../commerce/model';
import { normalizeBarcode } from '../shared/commerce/barcode';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { readBudget } from '../lib/readBudget';
import { MAX_QTY } from '../shared/orderMath';
import { assertRoom, CURRENCY, lineSnapshot, logOrder, orderForWrite, refreshOrder } from './private/orderModel';
import { orderLines } from './private/orderLines';
import { assertRetailQuantity, productsEnabled, requireRetailBranch, retailError, retailProductLines } from './private/retailStock';
import { readOrderStockDemand } from './private/stockDemand';
import { assertNoPendingApprovals } from './private/staffApprovalState';
import { canReadCheckoutOrder, requireCashierAction } from './private/checkoutAccess';

const variantValidator = v.object({
  variantId: v.id('productVariants'), productName: v.string(), label: v.string(),
  sku: v.union(v.string(), v.null()), price: v.number(), rangedPrice: v.optional(rangedPriceValidator), onHand: v.number(), needsRecount: v.boolean(),
  /** Counted lot by lot, on Balances; the till offers no one-number count. */
  lotTracked: v.optional(v.literal(true)),
});

/** The till's card for each product, with the branch's stock. */
async function variantCards(ctx: QueryCtx, branchId: Id<'branches'>, variants: Doc<'productVariants'>[]) {
  const budget = readBudget(ctx);
  budget.range();
  const results = await Promise.all(variants.map(async variant => {
    budget.document(variant);
    budget.range();
    const stock = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
      q.eq('variantId', variant._id).eq('branchId', branchId)).unique();
    if (stock) budget.document(stock);
    return { variantId: variant._id, label: variant.label, productName: variant.productName ?? variant.label,
      sku: variant.sku ?? null, price: variant.price, ...(variant.rangedPrice ? { rangedPrice: variant.rangedPrice } : {}), onHand: stock?.onHand ?? 0, needsRecount: stock?.needsRecount ?? false,
      ...(variant.lotTracked ? { lotTracked: true as const } : {}) };
  }));
  budget.assert();
  return results;
}

export const browse = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), search: v.string(), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(variantValidator),
  handler: async (ctx, { branchId, search, paginationOpts }) => {
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    const settings = await readCommerceSettings(ctx);
    if (branch.state !== 'active' || !productsEnabled(settings.saleSwitches.products, ctx.staff.capabilities.approve)) {
      return { page: [], isDone: true, continueCursor: '' };
    }
    const term = search.trim().slice(0, 120);
    const opts = { ...paginationOpts, numItems: Math.min(24, Math.max(1, paginationOpts.numItems)), maximumRowsRead: 96 };
    const source = term ? ctx.db.query('productVariants').withSearchIndex('search_stock', q =>
      q.search('searchText', term).eq('status', 'active').eq('productStatus', 'active')) :
      ctx.db.query('productVariants').withIndex('by_active_product', q => q.eq('status', 'active').eq('productStatus', 'active'));
    const page = await source.paginate(opts);
    const results = await variantCards(ctx, branchId, page.page);
    return { ...page, page: results };
  },
});

/** What a code scanned at the till sells here: the items with that barcode or SKU. None where products aren't sold. */
export const scanned = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), code: v.string() },
  returns: v.array(variantValidator),
  handler: async (ctx, { branchId, code: read }) => {
    const branch = await requireBranchAccess(ctx, ctx.staff, branchId);
    const settings = await readCommerceSettings(ctx);
    const code = normalizeBarcode(read);
    if (branch.state !== 'active' || !productsEnabled(settings.saleSwitches.products, ctx.staff.capabilities.approve) || !code || code.length > 100) return [];
    return await variantCards(ctx, branchId, (await activeItemsByCode(ctx, code)).all.map(item => item.variant));
  },
});

/** Bills rarely hold more products than this; a row past it is only stopped by the server, as before. */
const MAX_LIMITS = 20;

/**
 * How many of each product on a bill this branch can sell, for a till that blocks sales past its stock; null while it
 * doesn't. What this bill itself holds counts as free. A hint for the plus button: the sale is still checked on its own.
 */
export const sellable = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), orderId: v.id('orders'), variantIds: v.array(v.id('productVariants')) },
  returns: v.union(v.null(), v.array(v.object({ variantId: v.id('productVariants'), units: v.number() }))),
  handler: async (ctx, { branchId, orderId, variantIds }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    if (await readSellMode(ctx, branchId) !== 'block') return null;
    return await Promise.all([...new Set(variantIds)].slice(0, MAX_LIMITS).map(async variantId => {
      const stock = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
        q.eq('variantId', variantId).eq('branchId', branchId)).unique();
      const { sellable: units } = await readStockAvailability(ctx, { branchId, variantId, orderId, onHand: stock?.onHand ?? 0 });
      return { variantId, units: Math.max(0, units) };
    }));
  },
});

export const add = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  // customerId: the payer to link when this addition starts a new order (orderForWrite).
  args: { branchId: v.id('branches'), orderId: v.optional(v.id('orders')), customerId: v.optional(v.id('customers')), variantId: v.id('productVariants'),
    acceptedRange: v.optional(rangedPriceValidator), acceptedLocale: v.optional(v.string()), pickupBy: v.optional(v.number()),
    quantity: v.number(), expectedPrice: v.number(), clientKey: v.string() },
  returns: v.object({ orderId: v.id('orders'), lineId: v.id('orderLines') }),
  handler: async (ctx, args) => {
    const { branchId, orderId, variantId, quantity, expectedPrice, clientKey } = args;
    const actor = ctx.staff;
    await requireBranchAccess(ctx, actor, branchId);
    if (!/^[a-zA-Z0-9_-]{16,100}$/.test(clientKey)) retailError('invalid_key', 'Start the product addition again.');
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_QTY) retailError('quantity', `Enter a quantity from 1 to ${MAX_QTY}.`);
    // The payer counts only when this addition starts the order; without one the fingerprint keeps its
    // original five fields, so a retry of a key stored before payers existed still matches.
    const payer = orderId ? undefined : args.customerId;
    const parts = payer ? [branchId, null, payer, variantId, quantity, expectedPrice] : [branchId, orderId ?? null, variantId, quantity, expectedPrice];
    const fingerprint = JSON.stringify(args.acceptedRange ? [...parts, args.acceptedRange.minimum, args.acceptedRange.maximum,
      args.acceptedRange.deposit, args.acceptedRange.conditions, args.acceptedRange.cancellationPolicy ?? '', args.pickupBy, args.acceptedLocale ?? 'en'] : parts);
    const previous = await ctx.db.query('retailCartAdds').withIndex('by_actor_and_clientKey', q =>
      q.eq('actor', actor.tokenIdentifier).eq('clientKey', clientKey)).unique();
    if (previous) {
      if (previous.fingerprint !== fingerprint) retailError('key_conflict', 'Start a new addition for the changed product or quantity.');
      return { orderId: previous.orderId, lineId: previous.lineId };
    }
    await requireRetailBranch(ctx, actor, branchId);
    const order = await orderForWrite(ctx, { orderId, customerId: args.customerId }, actor);
    const sellingBranch = orderSellingBranch(order);
    if (sellingBranch && sellingBranch !== branchId) retailError('branch_changed', 'This order belongs to a different branch.');
    if (orderId && !order.stockBranchId) await assertNoPendingApprovals(ctx, order._id, 'choosing a selling branch');
    const variant = await ctx.db.get('productVariants', variantId);
    const product = variant ? await ctx.db.get('products', variant.productId) : null;
    if (variant?.status !== 'active' || product?.status !== 'active') retailError('catalogue_changed', 'This product is no longer for sale.');
    if (variant.price !== expectedPrice) retailError('price_changed', 'The product price changed. Check the current price and add it again.');
    if (!sameRangedPrice(variant.rangedPrice, args.acceptedRange)) {
      retailError('price_changed', 'Review the current range, deposit and terms with the customer before adding this item.');
    }
    const lines = await orderLines(ctx, order._id);
    if (lines.some(line => line.retailRange && line.retailRange.branchId !== branchId)) {
      retailError('branch_changed', 'This order belongs to a different branch.');
    }
    const productLines = await retailProductLines(ctx, order, lines, variantId);
    // Package contents count too, exactly as payment will count them.
    await assertRetailQuantity(ctx, { branchId, variantId, orderId: order._id,
      demand: quantity + ((await readOrderStockDemand(ctx, order, lines)).get(variantId) ?? 0) });
    if (variant.rangedPrice) {
      const now = Date.now();
      const pickupBy = args.pickupBy;
      if (!validPickupDeadline(pickupBy, now)) {
        retailError('pickup_date', 'Choose a pickup deadline within the next 90 days.');
      }
      const range = variant.rangedPrice;
      const acceptedLocale = args.acceptedLocale ?? 'en';
      if (!/^[a-z]{2}(?:-[A-Z]{2})?$/.test(acceptedLocale)) retailError('locale_invalid', 'Choose the language used for the review.');
      const disclosedCancellation = range.cancellationPolicy?.trim() || defaultRangeCancellation(acceptedLocale);
      const amounts = rangeAmounts(range, quantity);
      await assertRoom(ctx, order._id);
      const reservationId = await reserveStock(ctx, { branchId, variantId, quantity, actor: actor.email,
        sourceKey: 'range:' + order._id + ':' + clientKey, expiresAt: Math.min(now + 3600000, pickupBy), protectLotsUntil: pickupBy });
      const display = (value: number) => '฿' + (value / 100).toLocaleString('en-US');
      const lineId = await ctx.db.insert('orderLines', {
        kind: 'extra', orderId: order._id, name: product.name + ' · deposit', currency: CURRENCY,
        unitPrice: range.deposit, catalogUnitPrice: range.deposit, qty: quantity, createdAt: now,
        detail: [variant.label, display(amounts.minimum) + '–' + display(amounts.maximum), range.conditions,
          disclosedCancellation, 'Pickup by ' + new Date(pickupBy).toISOString().slice(0, 10)].join(' · '),
        retailRangeState: 'draft', retailRange: { offer: range, quantity, variantId, branchId, reservationId, pickupBy,
          acceptedAt: now, acceptedBy: actor.email, acceptedLocale, disclosedCancellation, exempt: product.vatProfile === 'exempt' },
      });
      if (!order.stockBranchId) await ctx.db.patch(order._id, { stockBranchId: branchId });
      await refreshOrder(ctx, order._id);
      await logOrder(ctx, order._id, actor.email, 'line_added', { after: { lineId, branchId, quantity, unitPrice: range.deposit } });
      await ctx.db.insert('retailCartAdds', { actor: actor.tokenIdentifier, clientKey, branchId, fingerprint, orderId: order._id, lineId });
      return { orderId: order._id, lineId };
    }
    const line = {
      orderId: order._id, kind: 'product' as const, variantId, name: product.name,
      ...(variant.label === product.name ? {} : { detail: variant.label }),
      unitPrice: variant.price, catalogUnitPrice: variant.price, currency: CURRENCY, qty: quantity, createdAt: Date.now(),
    };
    // Staff pay: a new unit has no seller yet, so it never joins a row someone was credited for.
    const matching = productLines.find(row => !row.saleSnapshot && row.unitPrice === variant.price && !row.sellerId &&
      row.catalogUnitPrice === variant.price && !row.discount && !row.priceOverride && row.qty + quantity <= MAX_QTY);
    let lineId;
    if (matching) {
      const qty = matching.qty + quantity;
      await ctx.db.patch(matching._id, { qty });
      await logOrder(ctx, order._id, actor.email, 'line_updated', { before: lineSnapshot(matching), after: lineSnapshot({ ...matching, qty }) });
      lineId = matching._id;
    } else {
      await assertRoom(ctx, order._id);
      lineId = await ctx.db.insert('orderLines', line);
      await logOrder(ctx, order._id, actor.email, 'line_added', { after: { ...lineSnapshot(line), lineId, branchId } });
    }
    if (!order.stockBranchId) await ctx.db.patch(order._id, { stockBranchId: branchId });
    await refreshOrder(ctx, order._id);
    await ctx.db.insert('retailCartAdds', { actor: actor.tokenIdentifier, clientKey, branchId, fingerprint, orderId: order._id, lineId });
    return { orderId: order._id, lineId };
  },
});

/** A paid reservation carries its original conditions through pickup, even if the variant is archived. */
export const pickups = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), state: v.union(v.literal('reserved'), v.literal('quoted'), v.literal('cancelled'), v.literal('fulfilled')), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { branchId, state, paginationOpts }) => {
    await requireBranchAccess(ctx, ctx.staff, branchId);
    const rows = await ctx.db.query('orderLines').withIndex('by_range_branch_state', q =>
      q.eq('retailRange.branchId', branchId).eq('retailRangeState', state)).order('desc')
      .paginate({ ...paginationOpts, numItems: Math.min(25, paginationOpts.numItems) });
    const page = [];
    // eslint-disable-next-line convex-queries/no-clock -- hold expiry: whether a pickup can still be collected; the open list goes on from `pickupExpiresAt`
    const now = Date.now();
    for (const row of rows.page) {
      const [order, hold, balance] = await Promise.all([
        ctx.db.get(row.orderId),
        row.retailRange ? ctx.db.get(row.retailRange.reservationId) : null,
        row.rangeBalanceLineId ? ctx.db.get(row.rangeBalanceLineId) : null,
      ]);
      const terms = row.retailRange;
      if (!terms || !order || order.status !== 'paid' || terms.sourceLineId ||
          !matchesPickupOrder(order, terms) || !matchesPickupHold(row, hold)) continue;
      const balanceOrder = balance && await ctx.db.get(balance.orderId);
      const canOpenBalance = balance && balanceOrder && matchesPickupBalance(balanceOrder, balance, order, row) &&
        canReadCheckoutOrder(ctx.staff, balanceOrder);
      const pickupExpiresAt = pickupHoldDeadline(row, hold);
      page.push({ id: row._id, name: row.name, orderId: row.orderId, orderNumber: order.orderNumber, quantity: row.qty,
        range: terms.offer, disclosedCancellation: terms.disclosedCancellation, pickupBy: terms.pickupBy,
        canOpenDeposit: canReadCheckoutOrder(ctx.staff, order),
        balanceOrderId: canOpenBalance && state === 'fulfilled' ? balanceOrder._id : undefined,
        draftBalanceOrderId: canOpenBalance && state === 'quoted' && balanceOrder.status === 'draft' ? balanceOrder._id : undefined,
        pickupExpiresAt, canQuote: state === 'reserved' && !row.saleSnapshot?.returnedAmount && (pickupExpiresAt ?? 0) > now,
        refundDue: Math.max(0, refundablePickupDeposit(row) - (row.saleSnapshot?.returnedAmount ?? 0)) });
    }
    return { ...rows, page };
  },
});

export const quotePickup = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), lineId: v.id('orderLines'), unitPrice: v.number(), reason: v.string() },
  returns: v.id('orders'),
  handler: async (ctx, args) => {
    await requireBranchAccess(ctx, ctx.staff, args.branchId);
    const line = await ctx.db.get(args.lineId);
    const terms = line?.retailRange;
    const order = line && await ctx.db.get(line.orderId);
    if (!line || !terms || terms.branchId !== args.branchId || terms.sourceLineId || order?.status !== 'paid' ||
        !matchesPickupOrder(order, terms)) retailError('pickup_missing', 'Choose a paid reservation in this branch.');
    await assertNoOpenReturn(ctx, order);
    assertFinalRangePrice(terms.offer, args.unitPrice, args.reason);
    const reason = args.reason.trim();
    const hold = await ctx.db.get(terms.reservationId);
    if ((pickupHoldDeadline(line, hold) ?? 0) <= Date.now() || line.saleSnapshot?.returnedAmount) {
      retailError('pickup_expired', 'The pickup hold expired or is unavailable. Remove any unpaid balance, then review cancellation.');
    }
    if (line.rangeBalanceLineId) {
      const previous = await ctx.db.get(line.rangeBalanceLineId);
      const balance = previous && await ctx.db.get(previous.orderId);
      if (line.retailRangeState === 'quoted' && previous && balance?.status === 'draft' &&
          matchesPickupBalance(balance, previous, order, line) &&
          previous.unitPrice === args.unitPrice && previous.retailRange?.finalReason === reason) return balance._id;
      retailError('pickup_changed', 'Remove the old balance line before quoting a different price.');
    }
    if (line.retailRangeState !== 'reserved') retailError('pickup_changed', 'Choose an open pickup reservation.');
    const balance = await insertOrder(ctx, ctx.staff.email, { stockBranchId: args.branchId, customerId: order.customerId, parentOrderId: order._id });
    const balanceLine = await ctx.db.insert('orderLines', {
      orderId: balance._id, kind: 'product', variantId: terms.variantId, name: line.name.replace(/ · deposit$/, '') + ' · pickup',
      detail: terms.offer.conditions + ' · ' + reason + ' · deposit receipt #' + order.orderNumber,
      currency: line.currency, qty: line.qty, unitPrice: args.unitPrice, catalogUnitPrice: args.unitPrice,
      deposit: terms.offer.deposit * line.qty, createdAt: Date.now(),
      retailRange: { ...terms, sourceLineId: line._id, finalReason: reason, finalizedAt: Date.now(), finalizedBy: ctx.staff.email },
    });
    await ctx.db.patch(line._id, { rangeBalanceLineId: balanceLine, retailRangeState: 'quoted' });
    await logOrder(ctx, balance._id, ctx.staff.email, 'line_added', { after: { lineId: balanceLine, sourceLineId: line._id, unitPrice: args.unitPrice, reason } });
    await refreshOrder(ctx, balance._id);
    return balance._id;
  },
});

/** Record the policy decision. Return items on the original receipt records the actual payout. */
export const cancelPickup = staffMutation({
  capability: 'checkout', scope: 'selectedBranch',
  args: { branchId: v.id('branches'), lineId: v.id('orderLines'), byBusiness: v.boolean(), reason: v.string(), refundDue: v.number() },
  handler: async (ctx, args) => {
    await requireBranchAccess(ctx, ctx.staff, args.branchId);
    await requireCashierAction(ctx, ctx.staff, 'refund');
    const line = await ctx.db.get(args.lineId);
    const terms = line?.retailRange;
    const receipt = line && await ctx.db.get(line.orderId);
    if (!line || !terms || terms.sourceLineId || terms.branchId !== args.branchId || !receipt || receipt.status !== 'paid' ||
        !matchesPickupOrder(receipt, terms)) retailError('pickup_missing', 'Choose a paid reservation in this branch.');
    if (line.rangeCancellation) {
      const prior = line.rangeCancellation;
      if (prior.refundDue === args.refundDue && prior.reason === args.reason.trim() && prior.byBusiness === args.byBusiness) return receipt._id;
      retailError('pickup_changed', 'This cancellation was already recorded.');
    }
    await assertNoOpenReturn(ctx, receipt);
    const reason = args.reason.trim();
    const paid = terms.quantity * terms.offer.deposit;
    if (line.retailRangeState !== 'reserved' || !reason || reason.length > 500) {
      retailError('pickup_changed', 'Choose a reserved item and enter the cancellation reason.');
    }
    if (!Number.isSafeInteger(args.refundDue) || args.refundDue < 0 || args.refundDue > paid ||
        ((args.byBusiness || !terms.offer.cancellationPolicy?.trim()) && args.refundDue !== paid)) {
      retailError('refund_policy', 'Refund the full deposit for a business cancellation or when no policy was disclosed.');
    }
    const hold = await ctx.db.get(terms.reservationId);
    if (!matchesPickupHold(line, hold)) retailError('pickup_changed', 'The stock hold does not match this reservation.');
    await releaseStock(ctx, hold._id, ctx.staff.email);
    await ctx.db.patch(line._id, { retailRangeState: 'cancelled', rangeCancellation: {
      reason, actor: ctx.staff.email, at: Date.now(), refundDue: args.refundDue, byBusiness: args.byBusiness,
    } });
    await logOrder(ctx, receipt._id, ctx.staff.email, 'line_updated', { reason, after: { lineId: line._id, refundDue: args.refundDue } });
    return receipt._id;
  },
});
