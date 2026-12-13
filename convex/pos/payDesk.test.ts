// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api } from '../_generated/api';
import { reserveStock, resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import type { StockSellMode } from '../shared/commerce/stock';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

/*
 * pos.payDesk.stockLines shows the pay panel what payment will decide. Every case below reads the
 * panel's rows and then pays the same order, so the two can't disagree: Block refuses with the same
 * quantity and sellable, Warn accepts the tick built from the rows, protected stock is refused.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const retail = api.pos.retail;
const payments = api.pos.commands;
const stockLines = api.pos.payDesk.stockLines;
const deviceKey = 'pay-desk-stock-device-01';
const tabKey = 'pay-desk-stock-tab-position';
const OWNER = 'paydeskowner@example.com';

afterEach(() => vi.useRealTimers());

async function fixture(initialQuantity: number, { tracked = false } = {}) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'pay-desk-owner' });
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
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const lotReceipt = tracked ? { code: 'L-0402', expiresAt: Date.now() + 30 * 86_400_000 } : undefined;
    if (tracked) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    if (initialQuantity) {
      await writeStockMovement(ctx, { branchId, variantId, delta: initialQuantity, kind: 'opening', actor: 'seed', sourceKey: 'opening', lotReceipt });
      await writeStockMovement(ctx, { branchId, variantId: otherVariantId, delta: 10, kind: 'opening', actor: 'seed', sourceKey: 'opening-other' });
    }
    return { branchId, variantId, otherVariantId };
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };
  return { t, owner, ...data, tillId, load };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function setMode({ t, branchId }: Fixture, sellMode: StockSellMode) {
  await t.run(async ctx => {
    const policy = await ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
    const fields = { sellMode, blockUnlockedAt: 1, revision: (policy?.revision ?? 0) + 1, changedBy: 'seed', changedAt: Date.now() };
    if (policy) await ctx.db.patch(policy._id, fields);
    else await ctx.db.insert('stockBranchPolicies', { ...fields, branchId, directOrder: false, directReceipt: false });
  });
}

async function addLines({ owner, branchId }: Fixture, key: string, lines: Array<{ variantId: Id<'productVariants'>; quantity: number }>, orderId?: Id<'orders'>) {
  for (const [index, line] of lines.entries()) {
    ({ orderId } = await owner.mutation(retail.add, { branchId, orderId, ...line, expectedPrice: 30000, clientKey: `pay-desk-stock-${key}-line-${index}` }));
  }
  return orderId!;
}

async function payOrder({ t, owner, tillId, load }: Fixture, orderId: Id<'orders'>, key: string) {
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: `pay-desk-${key}-payment`, expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: order.customerId ? [{ customerId: order.customerId, revision: 0 }] : [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: order.due }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  return {
    attempt,
    arm: (extra: Record<string, unknown> = {}) => owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card', ...extra }),
    take: () => owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' }),
    settle: () => owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt),
  };
}

const rowOf = async (fx: Fixture, orderId: Id<'orders'>, variantId = fx.variantId) =>
  (await fx.owner.query(stockLines, { orderId }))!.rows.find(row => row.variantId === variantId)!;

it('package contents and two rows of one item: the panel and a Block payment count the same demand and sellable', async () => {
  const fx = await fixture(2);
  const { t, owner, variantId } = fx;
  const orderId = await addLines(fx, 'package', [{ variantId, quantity: 1 }]);
  const packageLine = await t.run(async ctx => {
    const packageId = await ctx.db.insert('packages', { name: 'Beach kit', status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Beach kit', price: 30000, validityDays: 180, allowTransfer: false, estimatedSplit: [],
      contents: [{ kind: 'product', contentKey: 'hat', variantId, units: 2 }],
    });
    await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
    // A package sells to a named owner, with mixed packages switched on.
    const customerId = await ctx.db.insert('customers', { name: 'Guest', phone: '0811111111', phoneDigits: '0811111111', revision: 0, createdBy: OWNER, createdAt: 1, updatedAt: 1 });
    await ctx.db.patch(orderId, { customerId });
    const settings = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, mixedPackages: 'everyone' } });
    return ctx.db.insert('orderLines', { orderId, kind: 'package', name: 'Beach kit', packageVersionId, qty: 1, unitPrice: 30000, catalogUnitPrice: 30000, currency: 'THB', createdAt: Date.now() });
  });
  // A second row of the same item (the first row's discount keeps the add from merging); both writes refresh the order's total.
  const first = (await t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).collect())).find(line => line.kind === 'product')!;
  await owner.mutation(payments.updateLine.updateLine, { lineId: first._id, discount: { type: 'amount', value: 1000 } });
  await addLines(fx, 'package-second', [{ variantId, quantity: 1 }], orderId);
  await setMode(fx, 'block');

  const panel = (await owner.query(stockLines, { orderId }))!;
  expect(panel).toMatchObject({ sellMode: 'block', branchName: expect.any(String) as unknown });
  expect(panel.rows).toHaveLength(1);
  const [row] = panel.rows;
  expect(row).toMatchObject({ variantId, label: 'Straw beach hat · Natural', quantity: 4, onHand: 2, held: 0, sellable: 2, limit: 2, protected: false, confirm: true });
  expect(row.protectReason).toBeUndefined();
  expect(row.lines).toEqual(expect.arrayContaining([{ lineId: packageLine, units: 2, package: true }]));
  expect(row.lines.filter(line => !line.package).map(line => line.units)).toEqual([1, 1]);

  const sale = await payOrder(fx, orderId, 'package');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_short', shortages: [{ variantId, quantity: row.quantity, sellable: row.sellable }] });
});

it('warn: the tick built from the panel rows arms the first part without a second question, and the receipt flags it', async () => {
  const fx = await fixture(1);
  const { owner, variantId, otherVariantId } = fx;
  const orderId = await addLines(fx, 'warn', [{ variantId, quantity: 3 }, { variantId: otherVariantId, quantity: 1 }]);
  const panel = (await owner.query(stockLines, { orderId }))!;
  expect(panel.sellMode).toBe('warn');
  expect(panel.rows.map(row => [row.variantId, row.quantity, row.sellable, row.confirm])).toEqual([[variantId, 3, 1, true], [otherVariantId, 1, 10, false]]);
  const stockReview = panel.rows.filter(row => row.confirm).map(row => ({ variantId: row.variantId, quantity: row.quantity, onHandSeen: row.onHand }));

  const sale = await payOrder(fx, orderId, 'warn');
  await expect(sale.arm({ stockReview })).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  await expect(owner.query(api.pos.payDesk.stockFlags, { orderId })).resolves.toEqual([{ variantId, label: 'Straw beach hat · Natural', quantity: 3, sellableSeen: 1 }]);
});

it('a negative balance: −3, receive 5, the panel shows 2 sellable and Block refuses 5 with the same numbers', async () => {
  const fx = await fixture(0);
  const { t, branchId, variantId } = fx;
  await t.run(async ctx => {
    await writeStockMovement(ctx, { branchId, variantId, delta: -3, kind: 'write_off', actor: 'stock', sourceKey: 'go-negative', allowNegative: true });
    await writeStockMovement(ctx, { branchId, variantId, delta: 5, kind: 'direct_receipt', actor: 'stock', sourceKey: 'receive-five' });
  });
  const orderId = await addLines(fx, 'negative', [{ variantId, quantity: 5 }]);
  await setMode(fx, 'block');
  expect(await rowOf(fx, orderId)).toMatchObject({ quantity: 5, onHand: 2, sellable: 2, limit: 2 });
  const sale = await payOrder(fx, orderId, 'negative');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_short', shortages: [{ variantId, quantity: 5, sellable: 2 }] });
});

it('a lot-tracked item shows its first-expiry lot, and a short one is protected in every mode, as payment refuses it', async () => {
  vi.useFakeTimers();
  const fx = await fixture(3, { tracked: true });
  const { t, branchId, variantId } = fx;
  const enough = await addLines(fx, 'lot-enough', [{ variantId, quantity: 2 }]);
  expect(await rowOf(fx, enough)).toMatchObject({ protected: true, sellable: 3, limit: 3, confirm: false, nextLot: { code: 'L-0402' } });
  expect((await rowOf(fx, enough)).protectReason).toBeUndefined();

  const short = await addLines(fx, 'lot-short', [{ variantId, quantity: 3 }]);
  await t.run(async ctx => {
    const [lot] = await ctx.db.query('stockLotBalances').collect();
    await writeStockMovement(ctx, { branchId, variantId, delta: -2, kind: 'write_off', actor: 'stock', sourceKey: 'lot-loss', lotAllocations: [{ lotId: lot.lotId, quantity: 2 }] });
  });
  await setMode(fx, 'off');
  expect(await rowOf(fx, short)).toMatchObject({ quantity: 3, sellable: 1, limit: 1, protected: true, protectReason: 'lots', confirm: false });
  const sale = await payOrder(fx, short, 'lot-short');
  await expect(sale.arm({ stockReview: [{ variantId, quantity: 3, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('held stock: the order\'s own hold counts for it; another order\'s hold protects and is refused at payment', async () => {
  vi.useFakeTimers();
  const fx = await fixture(3);
  const { t, branchId, variantId } = fx;
  const held = await addLines(fx, 'own-hold', [{ variantId, quantity: 3 }]);
  const other = await addLines(fx, 'other-order', [{ variantId, quantity: 3 }]);
  const third = await addLines(fx, 'third-order', [{ variantId, quantity: 2 }]);
  // The order's own checkout hold, placed when its first part was armed.
  const first = await payOrder(fx, held, 'own-hold');
  await expect(first.arm()).resolves.toMatchObject({ status: 'instruct' });
  expect(await rowOf(fx, held)).toMatchObject({ quantity: 3, held: 0, sellable: 3, protected: true, confirm: false });
  expect((await rowOf(fx, held)).protectReason).toBeUndefined();

  // Another order wanting the same 3: everything is held by the first one's till.
  expect(await rowOf(fx, other)).toMatchObject({ held: 3, sellable: 0, limit: 0, protected: true, protectReason: 'till', heldUntil: expect.any(Number) as unknown });

  // Two more arrive and one is held for another guest (not a till): that reads as held.
  await t.run(async ctx => {
    await writeStockMovement(ctx, { branchId, variantId, delta: 2, kind: 'direct_receipt', actor: 'stock', sourceKey: 'more' });
    await reserveStock(ctx, { branchId, variantId, sourceKey: 'other-guest', actor: 'stock', quantity: 1, expiresAt: Date.now() + 3_600_000 });
  });
  expect(await rowOf(fx, third)).toMatchObject({ held: 4, sellable: 1, protected: true, protectReason: 'held' });
  const sale = await payOrder(fx, third, 'third-order');
  await expect(sale.arm({ stockReview: [{ variantId, quantity: 2, onHandSeen: 5 }] })).resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('units still in a bin are not sellable until moved to Unassigned, in the panel and at payment', async () => {
  const fx = await fixture(3);
  const { t, branchId, variantId } = fx;
  const orderId = await addLines(fx, 'bins', [{ variantId, quantity: 2 }]);
  await t.run(async ctx => {
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Back shelf', normalizedName: 'back shelf' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId, binId, quantity: 2 });
  });
  expect(await rowOf(fx, orderId)).toMatchObject({ quantity: 2, onHand: 3, sellable: 1, limit: 1, protectReason: 'bins', confirm: false });
  const sale = await payOrder(fx, orderId, 'bins');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });
});

it('a short line lists other branches\' sellable stock, quantities only and never cost', async () => {
  const fx = await fixture(1);
  const { t, variantId } = fx;
  const resort = await t.run(async ctx => {
    const id = await seedTestBranch(ctx, 'main-resort');
    await ctx.db.patch(id, { name: 'Main resort' });
    await writeStockMovement(ctx, { branchId: id, variantId, delta: 8, kind: 'opening', actor: 'seed', sourceKey: 'resort-opening' });
    return id;
  });
  const orderId = await addLines(fx, 'other-branches', [{ variantId, quantity: 3 }]);
  const panel = (await fx.owner.query(stockLines, { orderId }))!;
  expect(panel.rows[0].otherBranches).toEqual([{ branchId: resort, name: 'Main resort', sellable: 8 }]);
  expect(JSON.stringify(panel)).not.toMatch(/cost/i);
});

it('a cashier without access to the order\'s branch is refused', async () => {
  const fx = await fixture(3);
  const { t, variantId } = fx;
  const orderId = await addLines(fx, 'forbidden', [{ variantId, quantity: 1 }]);
  await t.run(async ctx => {
    const elsewhere = await seedTestBranch(ctx, 'main-resort');
    await ctx.db.insert('staffGrants', { email: 'resort.cashier@example.com', role: 'cashier', tokenIdentifier: 'resort-cashier', branchIds: [elsewhere], createdAt: 1, updatedAt: 1, updatedByEmail: OWNER });
  });
  const cashier = t.withIdentity({ email: 'resort.cashier@example.com', emailVerified: true, tokenIdentifier: 'resort-cashier' });
  await expect(cashier.query(stockLines, { orderId })).rejects.toThrow(/BRANCH_FORBIDDEN/);
  await expect(cashier.query(api.pos.payDesk.stockFlags, { orderId })).resolves.toEqual([]);
});
