// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { FunctionArgs } from 'convex/server';
import { ConvexError } from 'convex/values';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import type { MutationCtx } from '../_generated/server';
import { releaseCheckoutHolds, reserveStock, resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import type { StockSellMode } from '../shared/commerce/stock';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { readBudget } from '../lib/readBudget';
import { assertRetailQuantity } from './private/retailStock';
import { decideStock } from './private/stockDecision';

/*
 * The plan's "Checkout rules by mode" table: Off, Warn and Block for an unprotected item with enough
 * stock, an unprotected short item and a protected short item, plus a mode change while paying.
 * Then pause sales during a count, which refuses in every mode until the count closes.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const retail = api.pos.retail;
const payments = api.pos.commands;
const deviceKey = 'stock-mode-payment-device-01';
const tabKey = 'stock-mode-tab-position';
const OWNER = 'stockowner@example.com';

afterEach(() => vi.useRealTimers());

async function fixture(initialQuantity: number, { tracked = false } = {}) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'stock-mode-owner' });
  const data = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'beach-shop');
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Straw beach hat', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 2, sort: 0, revision: 0 });
    const variant = (label: string, sku: string) => ctx.db.insert('productVariants', {
      productId, label, sku, normalizedSku: sku.toLowerCase(), productName: 'Straw beach hat', productStatus: 'active',
      searchText: `Straw beach hat ${label} ${sku}`, price: 30000, status: 'active', optionValueIds: [], revision: 0,
    });
    const variantId = await variant('Natural', 'HAT-N');
    const otherVariantId = await variant('Black', 'HAT-B');
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const lotReceipt = tracked ? { code: '2026-A', expiresAt: Date.now() + 30 * 86_400_000 } : undefined;
    if (tracked) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    if (initialQuantity) {
      await writeStockMovement(ctx, { branchId, variantId, delta: initialQuantity, kind: 'opening', actor: 'seed', sourceKey: 'opening', lotReceipt });
      await writeStockMovement(ctx, { branchId, variantId: otherVariantId, delta: initialQuantity, kind: 'opening', actor: 'seed', sourceKey: 'opening-other' });
    }
    return { branchId, variantId, otherVariantId };
  });
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const load = { tillId, deviceKey };
  return { t, owner, ...data, tillId, load };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** Seeds the mode as the owner's setting would leave it (Block also needs the count that unlocks it). */
async function setMode({ t, branchId }: Fixture, sellMode: StockSellMode) {
  await t.run(async ctx => {
    const policy = await ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
    const fields = { sellMode, blockUnlockedAt: 1, revision: (policy?.revision ?? 0) + 1, changedBy: 'seed', changedAt: Date.now() };
    if (policy) await ctx.db.patch(policy._id, fields);
    else await ctx.db.insert('stockBranchPolicies', { ...fields, branchId, directOrder: false, directReceipt: false });
  });
}

async function openPayment(fx: Fixture, key: string, lines: Array<{ variantId: Id<'productVariants'>; quantity: number }>, split = false) {
  const { owner, branchId } = fx;
  let orderId: Id<'orders'> | undefined;
  for (const [index, line] of lines.entries()) {
    ({ orderId } = await owner.mutation(retail.add, { branchId, orderId, ...line, expectedPrice: 30000, clientKey: `stock-mode-${key}-line-${index}` }));
  }
  return await payOrder(fx, orderId!, key, split);
}

/** Starts a payment of the whole order (as `staff`, the owner by default). */
async function payOrder(fx: Fixture, orderId: Id<'orders'>, key: string, split = false, staff = fx.owner) {
  const { t, tillId, load } = fx;
  const owner = staff;
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const due = order.due;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: `stock-mode-${key}-payment`, expectedRevision: order.revision, expectedDue: due,
    businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: split ? [{ key: 'card', method: 'card', amount: due / 2 }, { key: 'card-2', method: 'card', amount: due / 2 }] : [{ key: 'card', method: 'card', amount: due }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  const arm = (legKey = 'card', extra: Record<string, unknown> = {}) => owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey, ...extra });
  const take = (legKey = 'card', outcome: 'taken' | 'declined' = 'taken') => owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey, outcome });
  const settle = () => owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt);
  return { orderId, attempt, arm, take, settle };
}

/** An older order with products but no selling branch (no current command makes one); it sells from the default branch. */
async function branchlessOrder(fx: Fixture, key: string, quantity: number, defaultStock: number) {
  const { t, owner, branchId, variantId } = fx;
  const primary = await t.run(async ctx => {
    const id = await seedTestBranch(ctx);
    if (defaultStock) await writeStockMovement(ctx, { branchId: id, variantId, delta: defaultStock, kind: 'opening', actor: 'seed', sourceKey: `default-${key}` });
    return id;
  });
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity, expectedPrice: 30000, clientKey: `stock-mode-${key}-branchless` });
  await t.run(ctx => ctx.db.patch(orderId, { stockBranchId: undefined }));
  return { orderId, primary };
}

function readState({ t, branchId }: Fixture, variantId: Id<'productVariants'>, orderId?: Id<'orders'>) {
  return t.run(async ctx => ({
    stock: await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique(),
    exceptions: (await ctx.db.query('stockExceptions').withIndex('by_branchId_and_status', q => q.eq('branchId', branchId).eq('status', 'open')).collect())
      .filter(row => row.variantId === variantId && (!orderId || row.orderId === orderId)),
  }));
}

it.each(['off', 'warn', 'block'] as const)('%s: an unprotected item with enough sellable sells without a question or an exception', async mode => {
  const fx = await fixture(5);
  await setMode(fx, mode);
  const sale = await openPayment(fx, `enough-${mode}`, [{ variantId: fx.variantId, quantity: 3 }]);
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled', replayed: false });
  const { stock, exceptions } = await readState(fx, fx.variantId);
  expect(stock).toMatchObject({ onHand: 2 });
  expect(exceptions).toHaveLength(0);
});

it('off: a short unprotected item sells with no question, goes negative and writes one exception', async () => {
  const fx = await fixture(1);
  await setMode(fx, 'off');
  const sale = await openPayment(fx, 'short-off', [{ variantId: fx.variantId, quantity: 3 }]);
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  expect((await fx.t.run(ctx => ctx.db.get(sale.attempt.attemptId)))?.stockReview).toBeUndefined();
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  const { stock, exceptions } = await readState(fx, fx.variantId);
  expect(stock).toMatchObject({ onHand: -2, needsRecount: true });
  expect(exceptions).toEqual([expect.objectContaining({
    kind: 'oversold', orderId: sale.orderId, attemptId: sale.attempt.attemptId, quantity: 3, sellableSeen: 1, mode: 'off', status: 'open',
    dedupeKey: `oversold:${sale.orderId}:${fx.variantId}`,
  })]);
  expect(exceptions[0].confirmedBy).toBeUndefined();
});

it('warn: the tick still names its cashier when another till sells during the payment', async () => {
  const fx = await fixture(1);
  await setMode(fx, 'warn');
  const sale = await openPayment(fx, 'warn-moved', [{ variantId: fx.variantId, quantity: 2 }]);
  await expect(sale.arm('card', { stockReview: [{ variantId: fx.variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  // Another till sells the last unit while the card terminal runs.
  await fx.t.run(async ctx => {
    const level = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', fx.variantId)).first();
    await ctx.db.patch(level!._id, { onHand: 0 });
  });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  const { exceptions } = await readState(fx, fx.variantId);
  expect(exceptions).toEqual([expect.objectContaining({ quantity: 2, mode: 'warn', confirmedBy: OWNER })]);
});

it('warn: the tick on the numbers seen is needed before payment, is stored on the attempt and names who ticked', async () => {
  const fx = await fixture(1);
  await setMode(fx, 'warn');
  const sale = await openPayment(fx, 'short-warn', [{ variantId: fx.variantId, quantity: 3 }]);
  await expect(sale.arm()).resolves.toMatchObject({ status: 'confirm_stock', shortages: [{ variantId: fx.variantId, quantity: 3, onHand: 1 }] });
  await expect(sale.arm('card', { stockReview: [{ variantId: fx.variantId, quantity: 3, onHandSeen: 2 }] })).resolves.toMatchObject({ status: 'confirm_stock' });
  await expect(sale.arm('card', { stockReview: [{ variantId: fx.variantId, quantity: 3, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  expect((await fx.t.run(ctx => ctx.db.get(sale.attempt.attemptId)))?.stockReview).toEqual({
    rows: [{ variantId: fx.variantId, quantity: 3, onHandSeen: 1 }], reviewedBy: OWNER, reviewedAt: expect.any(Number) as unknown,
  });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  const { stock, exceptions } = await readState(fx, fx.variantId);
  expect(stock).toMatchObject({ onHand: -2, needsRecount: true });
  expect(exceptions).toEqual([expect.objectContaining({ quantity: 3, sellableSeen: 1, mode: 'warn', confirmedBy: OWNER, attemptId: sale.attempt.attemptId })]);
});

it('block: a short unprotected line is refused at payment with stock_short and the short lines', async () => {
  const fx = await fixture(1);
  // Lines added in Warn; the branch moves to Block before the first payment part.
  const sale = await openPayment(fx, 'short-block', [{ variantId: fx.variantId, quantity: 3 }, { variantId: fx.otherVariantId, quantity: 2 }]);
  await setMode(fx, 'block');
  await expect(sale.arm()).resolves.toEqual({
    status: 'refused', code: 'stock_short', message: '2 products are short at this branch. Reduce or remove them before payment.',
    shortages: [
      { variantId: fx.variantId, label: 'Natural', quantity: 3, sellable: 1 },
      { variantId: fx.otherVariantId, label: 'Black', quantity: 2, sellable: 1 },
    ],
  });
  // The tick does not override Block.
  await expect(sale.arm('card', { stockReview: [{ variantId: fx.variantId, quantity: 3, onHandSeen: 1 }, { variantId: fx.otherVariantId, quantity: 2, onHandSeen: 1 }] }))
    .resolves.toMatchObject({ status: 'refused', code: 'stock_short' });
  const { stock, exceptions } = await readState(fx, fx.variantId);
  expect(stock).toMatchObject({ onHand: 1 });
  expect(exceptions).toHaveLength(0);
});

it('says how many the branch can sell only while it blocks, the bill\'s own hold counted as free', async () => {
  const fx = await fixture(3);
  const { owner, branchId, variantId } = fx;
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'stock-mode-limits-add-two' });
  const ask = () => owner.query(retail.sellable, { branchId, orderId, variantIds: [variantId] });
  for (const mode of ['off', 'warn'] as const) {
    await setMode(fx, mode);
    expect(await ask()).toBeNull();
  }
  await setMode(fx, 'block');
  expect((await ask())![0]).toEqual({ variantId, units: 3 });
  const payment = await payOrder(fx, orderId, 'limits');
  await payment.arm();
  expect((await ask())![0]).toEqual({ variantId, units: 3 });
});

it('block: adding or raising a line past sellable is refused, and reducing is allowed', async () => {
  const fx = await fixture(2);
  const { owner, branchId, variantId } = fx;
  await setMode(fx, 'block');
  await expect(owner.mutation(retail.add, { branchId, variantId, quantity: 3, expectedPrice: 30000, clientKey: 'stock-mode-block-add-too-many' }))
    .rejects.toMatchObject({ data: { code: 'stock_short', sellable: 2, message: 'Only 2 can be sold at this branch. Reduce the quantity or choose another product.' } });
  const { orderId, lineId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'stock-mode-block-add-enough' });
  await expect(owner.mutation(retail.add, { branchId, orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-block-add-one-more' }))
    .rejects.toMatchObject({ data: { code: 'stock_short' } });
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: 1 })).rejects.toMatchObject({ data: { code: 'stock_short' } });
  await owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: -1 });
  // Warn leaves the decision to payment.
  await setMode(fx, 'warn');
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: 4 })).resolves.toBeDefined();
});

it.each(['off', 'warn', 'block'] as const)('%s: a protected short item (lots, or held for another order) is refused with stock_unavailable', async mode => {
  vi.useFakeTimers();
  const lots = await fixture(3, { tracked: true });
  const lotSale = await openPayment(lots, `lots-${mode}`, [{ variantId: lots.variantId, quantity: 3 }]);
  await lots.t.run(async ctx => {
    const [lot] = await ctx.db.query('stockLotBalances').collect();
    await writeStockMovement(ctx, { branchId: lots.branchId, variantId: lots.variantId, delta: -2, kind: 'write_off', actor: 'stock', sourceKey: `lots-loss-${mode}`, lotAllocations: [{ lotId: lot.lotId, quantity: 2 }] });
  });
  await setMode(lots, mode);
  await expect(lotSale.arm('card', { stockReview: [{ variantId: lots.variantId, quantity: 3, onHandSeen: 1 }] }))
    .resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });

  const held = await fixture(3);
  const heldSale = await openPayment(held, `held-${mode}`, [{ variantId: held.variantId, quantity: 3 }]);
  await held.t.run(ctx => reserveStock(ctx, { branchId: held.branchId, variantId: held.variantId, sourceKey: `other-guest-${mode}`, actor: 'stock', quantity: 1, expiresAt: Date.now() + 3_600_000 }));
  await setMode(held, mode);
  await expect(heldSale.arm('card', { stockReview: [{ variantId: held.variantId, quantity: 3, onHandSeen: 3 }] }))
    .resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });
  expect((await readState(held, held.variantId)).exceptions).toHaveLength(0);
  await held.t.finishAllScheduledFunctions(vi.runAllTimers);
  await lots.t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('a mode change between arm and settle never fails a paid sale: it finishes and records the short line', async () => {
  const fx = await fixture(1);
  const sale = await openPayment(fx, 'warn-then-block', [{ variantId: fx.variantId, quantity: 2 }]);
  await expect(sale.arm('card', { stockReview: [{ variantId: fx.variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await setMode(fx, 'block');
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  expect((await readState(fx, fx.variantId, sale.orderId)).exceptions).toEqual([
    expect.objectContaining({ quantity: 2, sellableSeen: 1, mode: 'block', confirmedBy: OWNER }),
  ]);

  // Off at the first part, Block before the second: money was taken, so the second part arms too.
  const split = await fixture(1);
  await setMode(split, 'off');
  const twoParts = await openPayment(split, 'off-then-block', [{ variantId: split.variantId, quantity: 2 }], true);
  await expect(twoParts.arm('card')).resolves.toMatchObject({ status: 'instruct' });
  await twoParts.take('card');
  await setMode(split, 'block');
  await expect(twoParts.arm('card-2')).resolves.toMatchObject({ status: 'instruct' });
  await twoParts.take('card-2');
  await expect(twoParts.settle()).resolves.toMatchObject({ status: 'settled' });
  const after = await readState(split, split.variantId, twoParts.orderId);
  expect(after.stock).toMatchObject({ onHand: -1, needsRecount: true });
  expect(after.exceptions).toEqual([expect.objectContaining({ quantity: 2, sellableSeen: 1, mode: 'block' })]);
  expect(after.exceptions[0].confirmedBy).toBeUndefined();
});

it('block sells from the real negative balance: −3, receive 5, sell 5 is refused (sellable 2)', async () => {
  const fx = await fixture(0);
  const { t, owner, branchId, variantId } = fx;
  await setMode(fx, 'off');
  const first = await openPayment(fx, 'go-negative', [{ variantId, quantity: 3 }]);
  await first.arm();
  await first.take();
  await first.settle();
  expect((await readState(fx, variantId)).stock).toMatchObject({ onHand: -3 });
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: 5, kind: 'direct_receipt', actor: 'stock', sourceKey: 'receive-five' }));
  expect((await readState(fx, variantId)).stock).toMatchObject({ onHand: 2 });

  const pending = await openPayment(fx, 'sell-five', [{ variantId, quantity: 5 }]);
  await setMode(fx, 'block');
  await expect(owner.mutation(retail.add, { branchId, variantId, quantity: 5, expectedPrice: 30000, clientKey: 'stock-mode-block-five' }))
    .rejects.toMatchObject({ data: { code: 'stock_short', sellable: 2 } });
  await expect(pending.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_short', shortages: [{ variantId, quantity: 5, sellable: 2 }] });
  const two = await openPayment(fx, 'sell-two', [{ variantId, quantity: 2 }]);
  await expect(two.arm()).resolves.toMatchObject({ status: 'instruct' });
});

it('writes one exception per short item, none for items in stock, and nothing more on a replay', async () => {
  const fx = await fixture(1);
  await setMode(fx, 'off');
  // Two saved rows of the same short item count as one item; the other item is in stock. The first
  // row's discount keeps the second add from merging into it.
  const { owner, branchId, variantId, otherVariantId } = fx;
  const add = (orderId: Id<'orders'> | undefined, id: Id<'productVariants'>, quantity: number, n: number) =>
    owner.mutation(retail.add, { branchId, orderId, variantId: id, quantity, expectedPrice: 30000, clientKey: `stock-mode-one-per-item-line-${n}` });
  const first = await add(undefined, variantId, 1, 0);
  await owner.mutation(payments.updateLine.updateLine, { lineId: first.lineId, discount: { type: 'amount', value: 1000 } });
  await add(first.orderId, variantId, 2, 1);
  await add(first.orderId, otherVariantId, 1, 2);
  const rows = await fx.t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', first.orderId)).collect());
  expect(rows.filter(row => row.variantId === variantId).map(row => row.qty).sort()).toEqual([1, 2]);
  const sale = await payOrder(fx, first.orderId, 'one-per-item');
  await sale.arm();
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled', replayed: false });
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled', replayed: true });
  const all = await fx.t.run(ctx => ctx.db.query('stockExceptions').collect());
  expect(all).toEqual([expect.objectContaining({ variantId: fx.variantId, quantity: 3, sellableSeen: 1 })]);
});

it('a sale with nothing to collect asks in Warn and is refused in Block when it is settled', async () => {
  const fx = await fixture(1);
  const { t, owner, branchId, variantId, tillId, load } = fx;
  const freeSale = async (key: string) => {
    const { orderId, lineId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: `stock-mode-free-${key}` });
    await owner.mutation(payments.updateLine.updateLine, { lineId, discount: { type: 'amount', value: 60000 } });
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    expect(order.due).toBe(0);
    const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: `stock-mode-free-${key}-payment`, expectedRevision: order.revision, expectedDue: 0,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [],
    });
    if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
    return { orderId, attempt: { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey } };
  };

  // Added in Warn; the branch moves to Block before it is settled.
  const blocked = await freeSale('block');
  await setMode(fx, 'block');
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, blocked.attempt)).resolves.toMatchObject({
    status: 'refused', code: 'stock_short', shortages: [{ variantId, quantity: 2, sellable: 1 }],
  });

  await setMode(fx, 'warn');
  const warned = await freeSale('warn');
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, warned.attempt))
    .resolves.toMatchObject({ status: 'confirm_stock', shortages: [{ variantId, quantity: 2, onHand: 1 }] });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, { ...warned.attempt, stockReview: [{ variantId, quantity: 2, onHandSeen: 1 }] }))
    .resolves.toMatchObject({ status: 'settled' });
  expect((await t.run(ctx => ctx.db.get(warned.attempt.attemptId)))?.stockReview).toMatchObject({ reviewedBy: OWNER });
  expect((await readState(fx, variantId, warned.orderId)).exceptions).toEqual([
    expect.objectContaining({ quantity: 2, sellableSeen: 1, mode: 'warn', confirmedBy: OWNER, attemptId: warned.attempt.attemptId }),
  ]);
});

// --- Audit regressions ---

it('a branchless product order never reviews or sells stock at a branch the cashier cannot access', async () => {
  const fx = await fixture(3);
  const { t, branchId, variantId } = fx;
  const { orderId, primary } = await branchlessOrder(fx, 'cross-branch', 2, 1);
  await t.run(ctx => ctx.db.insert('staffGrants', {
    email: 'beach.cashier@example.com', role: 'cashier', tokenIdentifier: 'beach-cashier', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
  }));
  const cashier = t.withIdentity({ email: 'beach.cashier@example.com', emailVerified: true, tokenIdentifier: 'beach-cashier' });
  await expect(payOrder(fx, orderId, 'cross-branch', false, cashier)).rejects.toThrow(/BRANCH_FORBIDDEN/);
  const atDefault = await t.run(async ctx => ({
    stock: await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', primary)).unique(),
    exceptions: await ctx.db.query('stockExceptions').collect(),
  }));
  expect(atDefault).toMatchObject({ stock: { onHand: 1 }, exceptions: [] });
  // The owner, who works at every branch, can still take it.
  const sale = await payOrder(fx, orderId, 'cross-branch-owner');
  await expect(sale.arm('card', { stockReview: [{ variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
});

it('warn needs the exact reviewed rows, also on an order without a selling branch', async () => {
  const fx = await fixture(3);
  const { t, variantId } = fx;
  const { orderId, primary } = await branchlessOrder(fx, 'legacy-warn', 2, 1);
  const sale = await payOrder(fx, orderId, 'legacy-warn');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'confirm_stock', shortages: [{ variantId, quantity: 2, onHand: 1 }] });
  // The bare in-hand answer is not a confirmation of any numbers.
  await expect(sale.arm('card', { stockInHand: true })).resolves.toMatchObject({ status: 'confirm_stock' });
  // Stock drops after the cashier looked: the old numbers no longer confirm the sale.
  await t.run(ctx => writeStockMovement(ctx, { branchId: primary, variantId, delta: -1, kind: 'write_off', actor: 'stock', sourceKey: 'legacy-warn-loss' }));
  await expect(sale.arm('card', { stockInHand: true, stockReview: [{ variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'confirm_stock', shortages: [{ onHand: 0 }] });
  await expect(sale.arm('card', { stockReview: [{ variantId, quantity: 2, onHandSeen: 0 }] })).resolves.toMatchObject({ status: 'instruct' });
});

it('off: a released hold no longer protects, so a paid sale of a unit that moved away finishes with an exception', async () => {
  const fx = await fixture(1);
  const { t, branchId, variantId } = fx;
  await setMode(fx, 'off');
  const sale = await openPayment(fx, 'released-hold', [{ variantId, quantity: 1 }]);
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  expect(await t.run(ctx => ctx.db.query('stockReservations').collect())).toMatchObject([{ orderId: sale.orderId, state: 'active' }]);
  await sale.take('card', 'declined');
  await t.run(ctx => releaseCheckoutHolds(ctx, sale.orderId, 'stock'));
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: -1, kind: 'transfer_out', actor: 'stock', sourceKey: 'released-hold-transfer' }));
  await expect(fx.owner.mutation(payments.changePaymentPlan.changePaymentPlan, { ...sale.attempt, legs: [{ key: 'card-2', method: 'card', amount: 30000 }] }))
    .resolves.toMatchObject({ status: 'updated' });
  await expect(sale.arm('card-2')).resolves.toMatchObject({ status: 'instruct' });
  await sale.take('card-2');
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  const { stock, exceptions } = await readState(fx, variantId, sale.orderId);
  expect(stock).toMatchObject({ onHand: -1, needsRecount: true });
  expect(exceptions).toEqual([expect.objectContaining({ quantity: 1, sellableSeen: 0, mode: 'off' })]);
});

it('block counts package contents when a standalone line is added or raised', async () => {
  const fx = await fixture(2);
  const { t, owner, branchId, variantId, otherVariantId } = fx;
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId: otherVariantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-package-demand-other' });
  await t.run(async ctx => {
    const packageId = await ctx.db.insert('packages', { name: 'Beach kit', status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Beach kit', price: 30000, validityDays: 180, allowTransfer: false, estimatedSplit: [],
      contents: [{ kind: 'product', contentKey: 'hat', variantId, units: 1 }],
    });
    await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
    await ctx.db.insert('orderLines', { orderId, kind: 'package', name: 'Beach kit', packageVersionId, qty: 1, unitPrice: 30000, catalogUnitPrice: 30000, currency: 'THB', createdAt: Date.now() });
  });
  await setMode(fx, 'block');
  // 2 sellable: the package needs 1, so one standalone unit fits and a second does not.
  const { lineId } = await owner.mutation(retail.add, { branchId, orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-package-demand-one' });
  await expect(owner.mutation(retail.add, { branchId, orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-package-demand-two' }))
    .rejects.toMatchObject({ data: { code: 'stock_short', sellable: 2 } });
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: 1 })).rejects.toMatchObject({ data: { code: 'stock_short' } });
});

it('recovery keeps the first review as evidence but credits nobody with a quantity they never confirmed', async () => {
  const fx = await fixture(1);
  const { t, owner, variantId, tillId, load } = fx;
  const sale = await openPayment(fx, 'recover-raise', [{ variantId, quantity: 2 }], true);
  await expect(sale.arm('card', { stockReview: [{ variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  await sale.take('card');
  const before = (await t.run(ctx => ctx.db.get(sale.orderId)))!;
  await owner.mutation(payments.recoverPaymentAttempt.beginPaymentSwap, { ...sale.attempt, expectedRevision: before.revision });
  const [line] = await t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', sale.orderId)).collect());
  await owner.mutation(payments.updateLine.updateLine, { lineId: line._id, qtyChange: 1, swapOwner: { tillId, tabKey } });
  const raised = (await t.run(ctx => ctx.db.get(sale.orderId)))!;
  const recovered = await owner.mutation(payments.recoverPaymentAttempt.startPaymentRecovery, {
    ...sale.attempt, expectedRevision: raised.revision, customers: [], vouchers: [],
    clientKey: 'stock-mode-recover-raise-child', legs: [{ key: 'card-rest', method: 'card', amount: raised.due - 30000 }],
  });
  if (recovered.status !== 'ready') throw new Error(JSON.stringify(recovered));
  const child = { ...sale.attempt, attemptId: recovered.attempt.attemptId, ownerRevision: recovered.attempt.ownerRevision };
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...child, load, legKey: 'card-rest' })).resolves.toMatchObject({ status: 'instruct' });
  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...child, legKey: 'card-rest', outcome: 'taken' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, child)).resolves.toMatchObject({ status: 'settled' });
  const { exceptions } = await readState(fx, variantId, sale.orderId);
  expect(exceptions).toEqual([expect.objectContaining({ quantity: 3, sellableSeen: 1, mode: 'warn' })]);
  expect(exceptions[0].confirmedBy).toBeUndefined();
  // The cashier's original tick stays on the attempts as evidence.
  expect((await t.run(ctx => ctx.db.get(child.attemptId)))?.stockReview).toMatchObject({ rows: [{ variantId, quantity: 2, onHandSeen: 1 }], reviewedBy: OWNER });
});

it('a replayed Block refusal returns the same short lines', async () => {
  const fx = await fixture(1);
  const { t, owner, branchId, variantId, tillId, load } = fx;
  const { orderId, lineId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'stock-mode-replay-block' });
  await owner.mutation(payments.updateLine.updateLine, { lineId, discount: { type: 'amount', value: 60000 } });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'stock-mode-replay-block-payment', expectedRevision: order.revision, expectedDue: 0,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  await setMode(fx, 'block');
  const refusal = { status: 'refused', code: 'stock_short', shortages: [{ variantId, label: 'Natural', quantity: 2, sellable: 1 }] };
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject(refusal);
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject(refusal);
  expect((await t.run(ctx => ctx.db.get(attempt.attemptId)))?.refusal).toMatchObject({ code: 'stock_short', shortages: refusal.shortages });
});

// --- Pause sales during a count ---

const NAT = 'Straw beach hat · Natural';
const being = (item: string, scope = 'Beach shop', ask = 'Ask Nok or Ploy.') =>
  `Being counted. ${item} can't be sold until the count at ${scope} is finished. ${ask}`;
const counting = (item = NAT, scope?: string, ask?: string) =>
  ({ data: expect.objectContaining({ code: 'stock_being_counted', message: being(item, scope, ask) }) as unknown });

/** Nok and Ploy lead stock at the branch; Mai only receives, so isn't named. The owner starts the rounds here. */
async function addLeads({ t, branchId }: Fixture) {
  await t.run(async ctx => {
    await ctx.db.patch(branchId, { name: 'Beach shop' });
    for (const [name, lead] of [['Nok', true], ['Ploy', true], ['Mai', false]] as const) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: `${name.toLowerCase()}@example.com`, displayName: name, role: 'manager', tokenIdentifier: `lead-${name}`, branchIds: [branchId],
        createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
      });
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: true, lead }, revision: 1, changedBy: OWNER, changedAt: 1,
      });
    }
  });
}

type CountScopeArg = FunctionArgs<typeof api.commerce.stockCount.startCount>['scope'];

/** Starts a round (the owner leads any round) and lets it prepare its lines. */
async function startRound(fx: Fixture, scope: CountScopeArg, key: string, salesMode: 'keep' | 'pause' = 'pause', branchId = fx.branchId) {
  const sessionId = await fx.owner.mutation(api.commerce.stockCount.startCount, { branchId, operationKey: `pause-${key}`, scope, salesMode });
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  return sessionId;
}

const addOne = ({ owner, branchId }: Fixture, variantId: Id<'productVariants'>, key: string, orderId?: Id<'orders'>) =>
  owner.mutation(retail.add, { branchId, orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: `stock-mode-pause-${key}` });

it.each(['off', 'warn', 'block'] as const)('%s: an item a count pauses is refused at line add, line raise and arm, naming the count and its leads', async mode => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { owner, branchId, variantId } = fx;
  await addLeads(fx);
  await setMode(fx, mode);
  const sale = await openPayment(fx, `paused-${mode}`, [{ variantId, quantity: 1 }]);
  const editing = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: `stock-mode-pause-${mode}-edit` });
  await startRound(fx, { kind: 'items', variantIds: [variantId] }, mode);

  await expect(addOne(fx, variantId, `${mode}-add`)).rejects.toMatchObject(counting());
  await expect(addOne(fx, variantId, `${mode}-add-more`, editing.orderId)).rejects.toMatchObject(counting());
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId: editing.lineId, qtyChange: 1 })).rejects.toMatchObject(counting());
  await expect(sale.arm('card', { stockReview: [{ variantId, quantity: 1, onHandSeen: 5 }] })).resolves.toEqual({
    status: 'refused', code: 'stock_being_counted', message: being(NAT),
    args: { label: NAT, scope: 'Beach shop', leads: 2, lead: 'Nok', otherLead: 'Ploy' },
  });
  // Reducing the line is still allowed, and the item outside the count sells.
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId: editing.lineId, qtyChange: -1 })).resolves.toBeDefined();
  const other = await openPayment(fx, `paused-${mode}-other`, [{ variantId: fx.otherVariantId, quantity: 1 }]);
  await expect(other.arm()).resolves.toMatchObject({ status: 'instruct' });
  expect((await readState(fx, variantId)).stock).toMatchObject({ onHand: 5 });
});

it('a pause stays at its own branch and with its own items: bin, category and items rounds', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, owner, branchId, variantId, otherVariantId } = fx;
  await addLeads(fx);
  const { otherBranch, chips, binId, snacks } = await t.run(async ctx => {
    const otherBranch = await seedTestBranch(ctx, 'main-resort');
    await writeStockMovement(ctx, { branchId: otherBranch, variantId, delta: 4, kind: 'opening', actor: 'seed', sourceKey: 'opening-main' });
    const snacks = await ctx.db.insert('productCategories', { name: 'Snacks', sort: 1 });
    const productId = await ctx.db.insert('products', { categoryId: snacks, name: 'Kettle chips', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 1, revision: 0 });
    const chips = await ctx.db.insert('productVariants', {
      productId, label: 'Kettle chips', sku: 'CHIPS', normalizedSku: 'chips', productName: 'Kettle chips', productStatus: 'active',
      searchText: 'Kettle chips CHIPS', price: 30000, status: 'active', optionValueIds: [], revision: 0,
    });
    await writeStockMovement(ctx, { branchId, variantId: chips, delta: 6, kind: 'opening', actor: 'seed', sourceKey: 'opening-chips' });
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Shop shelf B', normalizedName: 'shop shelf b' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId: otherVariantId, binId, quantity: 2 });
    return { otherBranch, chips, binId, snacks };
  });

  // A whole-branch pause at the other branch leaves this one selling.
  const main = await startRound(fx, { kind: 'branch' }, 'main', 'pause', otherBranch);
  await expect(addOne(fx, variantId, 'other-branch')).resolves.toBeDefined();
  await expect(owner.mutation(retail.add, { branchId: otherBranch, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-pause-at-main' }))
    .rejects.toMatchObject(counting(NAT, 'main-resort', 'Ask a stock lead.'));
  await owner.mutation(api.commerce.stockCount.cancelCount, { branchId: otherBranch, sessionId: main, reason: 'Wrong branch' });

  const rounds: [CountScopeArg, Id<'productVariants'>, string][] = [
    [{ kind: 'bin', binId }, otherVariantId, 'Shop shelf B'],
    [{ kind: 'category', categoryId: snacks }, chips, 'Snacks'],
    [{ kind: 'items', variantIds: [chips] }, chips, 'Beach shop'],
  ];
  for (const [scope, inside, scopeLabel] of rounds) {
    const sessionId = await startRound(fx, scope, scope.kind);
    const label = inside === chips ? 'Kettle chips' : 'Straw beach hat · Black';
    await expect(addOne(fx, inside, `${scope.kind}-inside`)).rejects.toMatchObject(counting(label, scopeLabel));
    // The hat (Natural) is in none of these rounds.
    await expect(addOne(fx, variantId, `${scope.kind}-outside`)).resolves.toBeDefined();
    await owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId, reason: 'Practice round' });
  }
});

it('a whole-branch pause refuses every item, and a round that keeps selling refuses none', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  await addLeads(fx);
  const keep = await startRound(fx, { kind: 'branch' }, 'keep', 'keep');
  await expect(addOne(fx, fx.variantId, 'keep-natural')).resolves.toBeDefined();
  await fx.owner.mutation(api.commerce.stockCount.cancelCount, { branchId: fx.branchId, sessionId: keep, reason: 'Pause instead' });

  await startRound(fx, { kind: 'branch' }, 'branch');
  await expect(addOne(fx, fx.variantId, 'branch-natural')).rejects.toMatchObject(counting());
  await expect(addOne(fx, fx.otherVariantId, 'branch-black')).rejects.toMatchObject(counting('Straw beach hat · Black'));
});

it('the pause lifts when the count is cancelled: the same line adds and the same payment arms', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, branchId, variantId } = fx;
  const sale = await openPayment(fx, 'lift', [{ variantId, quantity: 2 }]);
  const sessionId = await startRound(fx, { kind: 'items', variantIds: [variantId] }, 'lift');
  // No stock lead at the branch: the cashier is told to ask one.
  await expect(addOne(fx, variantId, 'lift-before')).rejects.toMatchObject({
    data: expect.objectContaining({ code: 'stock_being_counted', message: being(NAT, 'beach-shop', 'Ask a stock lead.') }) as unknown,
  });
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_being_counted', args: { leads: 0 } });
  await fx.owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId, reason: 'Counted after closing' });
  expect(await t.run(ctx => ctx.db.query('stockCountOpenRounds').collect())).toEqual([]);
  await expect(addOne(fx, variantId, 'lift-after')).resolves.toBeDefined();
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
});

it('a sale whose money was already taken finishes through a pause: the next part arms and it settles', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  await addLeads(fx);
  const split = await openPayment(fx, 'paid-split', [{ variantId: fx.variantId, quantity: 2 }], true);
  await expect(split.arm('card')).resolves.toMatchObject({ status: 'instruct' });
  await split.take('card');
  const single = await openPayment(fx, 'paid-single', [{ variantId: fx.variantId, quantity: 1 }]);
  await expect(single.arm()).resolves.toMatchObject({ status: 'instruct' });
  await single.take();

  await startRound(fx, { kind: 'branch' }, 'paid');
  await expect(split.arm('card-2')).resolves.toMatchObject({ status: 'instruct' });
  await split.take('card-2');
  await expect(split.settle()).resolves.toMatchObject({ status: 'settled' });
  await expect(single.settle()).resolves.toMatchObject({ status: 'settled' });
  expect((await readState(fx, fx.variantId)).stock).toMatchObject({ onHand: 2 });
});

it('a lot-tracked item in an Items round is refused, lot lines and all', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5, { tracked: true });
  await addLeads(fx);
  const sale = await openPayment(fx, 'paused-lots', [{ variantId: fx.variantId, quantity: 1 }]);
  await startRound(fx, { kind: 'items', variantIds: [fx.variantId] }, 'lots');
  await expect(addOne(fx, fx.variantId, 'lots-add')).rejects.toMatchObject(counting());
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_being_counted', message: being(NAT) });
});

it('an item a lead adds to an open round is paused at once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { owner, branchId, otherVariantId } = fx;
  await addLeads(fx);
  const sessionId = await startRound(fx, { kind: 'items', variantIds: [fx.variantId] }, 'added');
  await expect(addOne(fx, otherVariantId, 'added-before')).resolves.toBeDefined();
  await owner.mutation(api.commerce.stockCount.addCountItem, { branchId, sessionId, variantId: otherVariantId });
  await expect(addOne(fx, otherVariantId, 'added-after')).rejects.toMatchObject(counting('Straw beach hat · Black'));
});

it('while a round prepares, an Items round sells its items until their lines exist, and a branch round refuses at once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { owner, branchId, variantId } = fx;
  await addLeads(fx);
  const start = (scope: CountScopeArg, key: string) =>
    owner.mutation(api.commerce.stockCount.startCount, { branchId, operationKey: `pause-preparing-${key}`, scope, salesMode: 'pause' });
  const items = await start({ kind: 'items', variantIds: [variantId] }, 'items');
  expect((await fx.t.run(ctx => ctx.db.get(items)))?.state).toBe('preparing');
  await expect(addOne(fx, variantId, 'preparing-items')).resolves.toBeDefined();
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  await expect(addOne(fx, variantId, 'prepared-items')).rejects.toMatchObject(counting());
  await owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId: items, reason: 'Whole branch instead' });

  const branch = await start({ kind: 'branch' }, 'branch');
  expect((await fx.t.run(ctx => ctx.db.get(branch)))?.state).toBe('preparing');
  await expect(addOne(fx, variantId, 'preparing-branch')).rejects.toMatchObject(counting());
});

it('names only leads who can act here: unbound staff and staff of another branch are left out', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, branchId, variantId } = fx;
  await t.run(async ctx => {
    await ctx.db.patch(branchId, { name: 'Beach shop' });
    const elsewhere = await seedTestBranch(ctx, 'main-resort');
    // Listed before Nok, so a missing check would name them first.
    const staff = [
      { name: 'Pim', tokenIdentifier: undefined, branchIds: [branchId] },
      { name: 'Oat', tokenIdentifier: 'lead-oat', branchIds: [elsewhere] },
      { name: 'Nok', tokenIdentifier: 'lead-nok', branchIds: [branchId] },
    ];
    for (const { name, tokenIdentifier, branchIds } of staff) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: `${name.toLowerCase()}@example.com`, displayName: name, role: 'manager', ...(tokenIdentifier ? { tokenIdentifier } : {}), branchIds,
        createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
      });
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: false, lead: true }, revision: 1, changedBy: OWNER, changedAt: 1,
      });
    }
  });
  await startRound(fx, { kind: 'branch' }, 'who-leads');
  await expect(addOne(fx, variantId, 'who-leads')).rejects.toMatchObject(counting(NAT, 'Beach shop', 'Ask Nok.'));
});

it('recovery keeps the refusal\'s copy arguments, so the till can word a paused item', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  await addLeads(fx);
  const sale = await openPayment(fx, 'recover-paused', [{ variantId: fx.variantId, quantity: 1 }]);
  await startRound(fx, { kind: 'branch' }, 'recover');
  const order = (await fx.t.run(ctx => ctx.db.get(sale.orderId)))!;
  const preview = await fx.owner.mutation(payments.recoverPaymentAttempt.previewPaymentRecovery, {
    ...sale.attempt, expectedRevision: order.revision, customers: [], vouchers: [],
  });
  expect(preview).toMatchObject({ status: 'recovery', next: 'swap_or_give_back' });
  expect('refusal' in preview && preview.refusal).toEqual({
    code: 'stock_being_counted', message: being(NAT), args: { label: NAT, scope: 'Beach shop', leads: 2, lead: 'Nok', otherLead: 'Ploy' },
  });
});

it('a sale with nothing to collect refused at settlement by a pause stays refused after the count is cancelled, as Block does', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, owner, branchId, variantId, tillId, load } = fx;
  await addLeads(fx);
  const { orderId, lineId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'stock-mode-pause-free' });
  await owner.mutation(payments.updateLine.updateLine, { lineId, discount: { type: 'amount', value: 30000 } });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'stock-mode-pause-free-payment', expectedRevision: order.revision, expectedDue: 0,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  const sessionId = await startRound(fx, { kind: 'branch' }, 'free');
  const refused = { status: 'refused', code: 'stock_being_counted', message: being(NAT) };
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject(refused);
  await owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId, reason: 'Counted after closing' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject(refused);
  expect((await t.run(ctx => ctx.db.get(attempt.attemptId)))?.refusal).toMatchObject({ code: 'stock_being_counted', args: { label: NAT } });
});

it('a whole-branch pause reads the scope and leads once for the whole panel, not once per item', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, branchId } = fx;
  await addLeads(fx);
  const ITEMS = 40;
  const { orderId } = await addOne(fx, fx.variantId, 'many');
  const variants = await t.run(async ctx => {
    // Many stock grants before the leads would be read again for every item.
    for (let index = 0; index < 45; index++) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: `staff-${index}@example.com`, displayName: `Staff ${index}`, role: 'manager', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
      });
      await ctx.db.insert('stockGrants', {
        branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: true, lead: false }, revision: 1, changedBy: OWNER, changedAt: 1,
      });
    }
    const categoryId = await ctx.db.insert('productCategories', { name: 'Many', sort: 2 });
    const ids: Id<'productVariants'>[] = [];
    for (let index = 0; index < ITEMS; index++) {
      const productId = await ctx.db.insert('products', { categoryId, name: `Item ${index}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: index, revision: 0 });
      ids.push(await ctx.db.insert('productVariants', { productId, label: `Item ${index}`, productName: `Item ${index}`, price: 30000, status: 'active', optionValueIds: [], revision: 0 }));
    }
    return ids;
  });
  const documentsRead = () => t.run(async ctx => {
    const order = (await ctx.db.get(orderId))!;
    for (const id of variants) await decideStock(ctx, { order, branchId, variant: { id, label: 'Item' }, quantity: 1, now: Date.now() });
    return readBudget(ctx).documents;
  });
  const selling = await documentsRead();
  await startRound(fx, { kind: 'branch' }, 'many');
  const paused = await documentsRead();
  // Per item: the marker and the item's own name for its refusal. Once: the branch, the grants and the leads.
  expect(paused - selling).toBeLessThanOrEqual(2 * ITEMS + 60);
});

// --- A paused round through review, recount and posting ---

const counts = api.commerce.stockCount;

/** Counts every line of the round as the owner: `changed` items at the given number, the rest as the system has them. */
async function countRound(fx: Fixture, sessionId: Id<'stockCountSessions'>, tag: string, changed: Partial<Record<Id<'productVariants'>, number>> = {}) {
  const lines = await fx.t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId)).collect());
  const open = lines.filter(line => line.status === 'pending' || line.status === 'recount');
  for (let i = 0; i < open.length; i += 50) {
    await fx.owner.mutation(counts.saveCounts, {
      branchId: fx.branchId, sessionId, entries: open.slice(i, i + 50).map(line => ({
        lineId: line._id, quantity: changed[line.variantId] ?? line.snapshotOnHand, mode: 'replace' as const, clientKey: `${tag}-${line._id}`, expectedRevision: line.revision,
      })),
    });
  }
}

/** Gives each changed line a reason and approves as the owner; posting is scheduled, not run. */
async function approveRound(fx: Fixture, sessionId: Id<'stockCountSessions'>) {
  const where = { branchId: fx.branchId, sessionId };
  const changed = await fx.t.run(ctx => ctx.db.query('stockCountLines')
    .withIndex('by_sessionId_and_changed_and_reasonCode', q => q.eq('sessionId', sessionId).eq('changed', true)).collect());
  if (changed.length) {
    await fx.owner.mutation(counts.setCountReasons, { ...where, entries: changed.map(line => ({ lineId: line._id, reasonCode: 'entry_error', expectedRevision: line.revision })) });
  }
  const { revision } = (await fx.t.run(ctx => ctx.db.get(sessionId)))!;
  await fx.owner.mutation(counts.approveCount, { ...where, operationKey: `approve-${sessionId}`, expectedRevision: revision });
}

const roundState = (fx: Fixture, sessionId: Id<'stockCountSessions'>) => fx.t.run(async ctx => (await ctx.db.get(sessionId))!);
const markers = (fx: Fixture) => fx.t.run(ctx => ctx.db.query('stockCountOpenRounds').collect());

it('a paused item stays paused in review, in a recount, and while posting runs between pages', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, owner, branchId, variantId } = fx;
  await addLeads(fx);
  // More lines than one posting page, so posting stops between pages.
  await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shelf', sort: 3 });
    for (let index = 0; index < 55; index++) {
      const productId = await ctx.db.insert('products', { categoryId, name: `Shelf item ${index}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: index, revision: 0 });
      const id = await ctx.db.insert('productVariants', { productId, label: `Shelf item ${index}`, productName: `Shelf item ${index}`, price: 30000, status: 'active', optionValueIds: [], revision: 0 });
      await writeStockMovement(ctx, { branchId, variantId: id, delta: 1, kind: 'opening', actor: 'seed', sourceKey: `opening-shelf-${index}` });
    }
  });
  const sale = await openPayment(fx, 'life', [{ variantId, quantity: 1 }]);
  const sessionId = await startRound(fx, { kind: 'branch' }, 'life');
  const stillPaused = async (state: string, key: string) => {
    expect((await roundState(fx, sessionId)).state).toBe(state);
    await expect(addOne(fx, variantId, `life-${key}`)).rejects.toMatchObject(counting());
    await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_being_counted' });
  };

  await countRound(fx, sessionId, 'first', { [variantId]: 4 });
  await owner.mutation(counts.sendCountForReview, { branchId, sessionId });
  await stillPaused('review', 'review');

  const natural = (await t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId).eq('variantId', variantId)).unique()))!;
  await owner.mutation(counts.sendBackForRecount, { branchId, sessionId, lineIds: [natural._id], expectedRevision: (await roundState(fx, sessionId)).revision });
  await stillPaused('recount', 'recount');
  await countRound(fx, sessionId, 'recount', { [variantId]: 4 });
  await owner.mutation(counts.sendCountForReview, { branchId, sessionId });

  await approveRound(fx, sessionId);
  await stillPaused('posting', 'approved');
  // The first page runs; the rest waits for the next run.
  await t.mutation(internal.commerce.stockCount.postCountPage, { sessionId, cursor: '' });
  expect((await roundState(fx, sessionId)).postCursor).toBeTruthy();
  await stillPaused('posting', 'between-pages');

  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await roundState(fx, sessionId)).toMatchObject({ state: 'posted', open: false });
  expect(await markers(fx)).toEqual([]);
  expect((await readState(fx, variantId)).stock).toMatchObject({ onHand: 4 });
  await expect(addOne(fx, variantId, 'life-posted')).resolves.toBeDefined();
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
}, 60000);

it.each(['off', 'warn', 'block'] as const)('%s: once the round posts, the paused item sells again at line add and at arm', async mode => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { owner, branchId, variantId } = fx;
  await addLeads(fx);
  await setMode(fx, mode);
  const sale = await openPayment(fx, `posted-${mode}`, [{ variantId, quantity: 1 }]);
  const sessionId = await startRound(fx, { kind: 'items', variantIds: [variantId] }, `posted-${mode}`);
  await countRound(fx, sessionId, mode);
  await owner.mutation(counts.sendCountForReview, { branchId, sessionId });
  await approveRound(fx, sessionId);
  await expect(addOne(fx, variantId, `posted-${mode}-posting`)).rejects.toMatchObject(counting());

  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await roundState(fx, sessionId)).toMatchObject({ state: 'posted', open: false });
  expect(await markers(fx)).toEqual([]);
  await expect(addOne(fx, variantId, `posted-${mode}-after`)).resolves.toBeDefined();
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
});

it('a posting stuck on a line stays paused, and lifts once the retry skips that line and the round posts', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, owner, branchId, variantId } = fx;
  await addLeads(fx);
  const sessionId = await startRound(fx, { kind: 'items', variantIds: [variantId, fx.otherVariantId] }, 'stuck');
  await countRound(fx, sessionId, 'stuck', { [variantId]: 4 });
  await owner.mutation(counts.sendCountForReview, { branchId, sessionId });
  await approveRound(fx, sessionId);
  // Another branch already used the Natural line's movement key, so the ledger refuses that line.
  const natural = (await t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId).eq('variantId', variantId)).unique()))!;
  await t.run(async ctx => {
    const elsewhere = await seedTestBranch(ctx, 'main-resort');
    await writeStockMovement(ctx, { branchId: elsewhere, variantId, delta: 1, kind: 'count', sourceKey: `count:${sessionId}:${natural._id}`, actor: 'other' });
  });
  const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  const retry = () => owner.mutation(counts.retryCountPosting, { branchId, sessionId });
  await drain();
  expect((await roundState(fx, sessionId)).state).toBe('posting');
  await expect(addOne(fx, variantId, 'stuck-posting')).rejects.toMatchObject(counting());
  // Line by line, then the line is skipped and the round posts.
  await retry();
  await drain();
  await expect(addOne(fx, variantId, 'stuck-single')).rejects.toMatchObject(counting());
  await retry();
  await drain();
  expect(await roundState(fx, sessionId)).toMatchObject({ state: 'posted', open: false, skippedLines: 1 });
  expect(await markers(fx)).toEqual([]);
  await expect(addOne(fx, variantId, 'stuck-after')).resolves.toBeDefined();
});

/** Runs `read` with every count table it touches recorded. */
async function countTablesRead(ctx: MutationCtx, read: (ctx: MutationCtx) => Promise<unknown>) {
  const tables = new Set<string>();
  const countTables = ['stockCountSessions', 'stockCountLines', 'stockCountEntries', 'stockCountOpenRounds'] as const;
  const note = (args: unknown[]) => {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      for (const table of countTables) if (arg === table || ctx.db.normalizeId(table, arg)) tables.add(table);
    }
  };
  const db = new Proxy(ctx.db, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (['get', 'query', 'insert', 'patch', 'replace', 'delete'].includes(String(prop))) note(args);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  try {
    await read({ ...ctx, db });
  } catch (error) {
    if (!(error instanceof ConvexError)) throw error;
  }
  return [...tables].sort();
}

it('the sale path reads only the open-round marker when no round pauses the item, and never the round document', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, branchId, variantId } = fx;
  await addLeads(fx);
  const { orderId } = await addOne(fx, variantId, 'reads');
  const salePath = () => t.run(async ctx => {
    const order = (await ctx.db.get(orderId))!;
    return countTablesRead(ctx, async db => {
      await decideStock(db, { order, branchId, variant: { id: variantId, label: 'Natural' }, quantity: 1, now: Date.now() });
      await assertRetailQuantity(db, { branchId, orderId, variantId, demand: 1 });
    });
  });
  expect(await salePath()).toEqual(['stockCountOpenRounds']);
  const keep = await startRound(fx, { kind: 'items', variantIds: [variantId] }, 'reads-keep', 'keep');
  expect(await salePath()).toEqual(['stockCountOpenRounds']);
  await fx.owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId: keep, reason: 'Pause instead' });
  // Paused, but not this item: one line lookup. Paused for this item: the same reads; the scope comes from the marker.
  const other = await startRound(fx, { kind: 'items', variantIds: [fx.otherVariantId] }, 'reads-other');
  expect(await salePath()).toEqual(['stockCountLines', 'stockCountOpenRounds']);
  await fx.owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId: other, reason: 'This item too' });
  await startRound(fx, { kind: 'items', variantIds: [variantId] }, 'reads-paused');
  expect(await salePath()).toEqual(['stockCountLines', 'stockCountOpenRounds']);
});

it('a product goes on no bill while product sales are off, or kept to managers for a cashier', async () => {
  const { t, owner, branchId, variantId } = await fixture(5);
  await t.run(ctx => ctx.db.insert('staffGrants', { branchIds: [branchId], role: 'cashier', email: 'till@example.com', tokenIdentifier: 'till', createdAt: 1, updatedAt: 1, updatedByEmail: OWNER }));
  const cashier = t.withIdentity({ email: 'till@example.com', tokenIdentifier: 'till', emailVerified: true });
  const sell = (who: typeof cashier, key: string) => who.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: `switched-off-${key}` });
  const products = (value: 'off' | 'managers' | 'everyone') => t.run(async ctx => {
    const row = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(row._id, { saleSwitches: { ...row.saleSwitches, products: value } });
  });
  const refused = { data: expect.objectContaining({ code: 'sale_disabled' }) };
  await products('off');
  await expect(sell(owner, 'owner')).rejects.toMatchObject(refused);
  await products('managers');
  await expect(sell(cashier, 'cashier')).rejects.toMatchObject(refused);
  await expect(sell(owner, 'owner-managers')).resolves.toMatchObject({ orderId: expect.any(String) });
  await products('everyone');
  await expect(sell(cashier, 'cashier-everyone')).resolves.toMatchObject({ orderId: expect.any(String) });
});
