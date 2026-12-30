// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api } from '../_generated/api';
import { reserveStock, resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import type { StockSellMode } from '../shared/commerce/stock';
import { resortDateTime, resortMidnight, resortTodayIso } from '../shared/time';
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
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const lotReceipt = tracked ? { code: 'L-0402', expiresAt: Date.now() + 30 * 86_400_000 } : undefined;
    if (tracked) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    if (initialQuantity) {
      await writeStockMovement(ctx, { branchId, variantId, delta: initialQuantity, kind: 'opening', actor: 'seed', sourceKey: 'opening', lotReceipt });
      await writeStockMovement(ctx, { branchId, variantId: otherVariantId, delta: 10, kind: 'opening', actor: 'seed', sourceKey: 'opening-other' });
    }
    return { branchId, variantId, otherVariantId };
  });
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const load = { tillId, deviceKey };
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

async function startPay({ t, owner, tillId, load }: Fixture, orderId: Id<'orders'>, key: string) {
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  return owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: `pay-desk-${key}-payment`, expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: order.customerId ? [{ customerId: order.customerId, revision: 0 }] : [], vouchers: [],
    legs: order.due ? [{ key: 'card', method: 'card', amount: order.due }] : [],
  });
}

async function payOrder(fx: Fixture, orderId: Id<'orders'>, key: string) {
  const { owner, tillId, load } = fx;
  const opened = await startPay(fx, orderId, key);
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
  expect(row.lines).toEqual(expect.arrayContaining([{ lineId: packageLine, units: 2, package: true, name: 'Beach kit', qty: 1, unitPrice: 30000 }]));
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

it('other branches are a separate, bounded read: the decision never reads them, and at most three show', async () => {
  const fx = await fixture(1);
  const { t, owner, branchId, variantId } = fx;
  const others = await t.run(async ctx => {
    const ids = [];
    for (let index = 0; index < 14; index++) {
      const id = await seedTestBranch(ctx, `resort-${index}`);
      await ctx.db.patch(id, { name: `Resort ${index}`, state: 'active' });
      await writeStockMovement(ctx, { branchId: id, variantId, delta: 8, kind: 'opening', actor: 'seed', sourceKey: `resort-opening-${index}` });
      ids.push(id);
    }
    return ids;
  });
  const orderId = await addLines(fx, 'other-branches', [{ variantId, quantity: 3 }]);
  const panel = (await owner.query(stockLines, { orderId }))!;
  expect(panel.rows[0]).not.toHaveProperty('otherBranches');
  expect(JSON.stringify(panel)).not.toMatch(/cost|Resort/i);
  const elsewhere = await owner.query(api.pos.payDesk.stockElsewhere, { variantId, branchId });
  expect(elsewhere).toHaveLength(3);
  expect(elsewhere.every(other => others.includes(other.branchId) && other.sellable === 8)).toBe(true);
  expect(JSON.stringify(elsewhere)).not.toMatch(/cost/i);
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

it('receipt flags show only to staff of the branch that sold the item, even on an order without a branch', async () => {
  const fx = await fixture(1);
  const { t, owner, variantId } = fx;
  const orderId = await addLines(fx, 'flag-leak', [{ variantId, quantity: 3 }]);
  const sale = await payOrder(fx, orderId, 'flag-leak');
  await expect(sale.arm({ stockReview: [{ variantId, quantity: 3, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  await t.run(async ctx => {
    // An order with no branch of its own passes the order check for any cashier.
    await ctx.db.patch(orderId, { stockBranchId: undefined, creditBranchId: undefined });
    const elsewhere = await seedTestBranch(ctx, 'main-resort');
    await ctx.db.insert('staffGrants', { email: 'resort.cashier@example.com', role: 'cashier', tokenIdentifier: 'resort-cashier', branchIds: [elsewhere], createdAt: 1, updatedAt: 1, updatedByEmail: OWNER });
  });
  const cashier = t.withIdentity({ email: 'resort.cashier@example.com', emailVerified: true, tokenIdentifier: 'resort-cashier' });
  await expect(cashier.query(api.pos.payDesk.stockFlags, { orderId })).resolves.toEqual([]);
  await expect(owner.query(api.pos.payDesk.stockFlags, { orderId })).resolves.toHaveLength(1);
});

it('Reduce and Remove carry the numbers they were read with: a second till acting on the same read is refused', async () => {
  const fx = await fixture(3);
  const { t, owner, variantId } = fx;
  const orderId = await addLines(fx, 'stale', [{ variantId, quantity: 5 }]);
  const [line] = (await rowOf(fx, orderId)).lines;
  expect(line).toMatchObject({ qty: 5, unitPrice: 30000 });
  // Both tills saw 5 and press "Reduce to 3".
  const reduce = { lineId: line.lineId, qtyChange: 3 - line.qty, expectedQty: line.qty };
  await owner.mutation(payments.updateLine.updateLine, reduce);
  await expect(owner.mutation(payments.updateLine.updateLine, reduce)).rejects.toThrow(/line_changed/);
  await expect(owner.mutation(payments.removeLine.removeLine, { lineId: line.lineId, expected: { qty: line.qty, unitPrice: line.unitPrice } })).rejects.toThrow(/line_changed/);
  expect((await t.run(ctx => ctx.db.get(line.lineId)))?.qty).toBe(3);
  await owner.mutation(payments.removeLine.removeLine, { lineId: line.lineId, expected: { qty: 3, unitPrice: 30000 } });
  expect(await t.run(ctx => ctx.db.get(line.lineId))).toBeNull();
});

async function twoLots(fx: Fixture, soon: number) {
  return fx.t.run(async ctx => {
    await writeStockMovement(ctx, { branchId: fx.branchId, variantId: fx.variantId, delta: 2, kind: 'direct_receipt', actor: 'stock', sourceKey: 'soon-lot', lotReceipt: { code: 'L-SOON', expiresAt: soon } });
    const lots = await ctx.db.query('stockLotBalances').collect();
    return { late: lots.find(lot => lot.expiresAt !== soon)!.lotId, soon: lots.find(lot => lot.expiresAt === soon)!.lotId };
  });
}

it('packed lots: the panel checks the packed lot as payment does, and names packing that no longer adds up', async () => {
  vi.useFakeTimers();
  // Five to midnight: today's lot ends inside the ten-minute checkout hold.
  vi.setSystemTime(resortDateTime('2026-11-20', '23:55'));
  const fx = await fixture(3, { tracked: true });
  const { t, variantId } = fx;
  const lots = await twoLots(fx, resortMidnight('2026-11-20'));
  const orderId = await addLines(fx, 'packed', [{ variantId, quantity: 1 }]);
  const [line] = (await rowOf(fx, orderId)).lines;
  await t.run(ctx => ctx.db.patch(line.lineId, { packing: [{ contentKey: 'product', allocations: [{ lotId: lots.soon, quantity: 1 }] }] }));
  expect(await rowOf(fx, orderId)).toMatchObject({ packed: true, protectReason: 'expiring', nextLot: { code: 'L-SOON' } });
  const sale = await payOrder(fx, orderId, 'packed');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'STOCK_HOLD_LOT_EXPIRY' });

  // Packed for fewer units than the row takes: payment refuses the packing itself.
  const partial = await addLines(fx, 'packed-partial', [{ variantId, quantity: 2 }]);
  const [partialLine] = (await rowOf(fx, partial)).lines;
  await t.run(ctx => ctx.db.patch(partialLine.lineId, { packing: [{ contentKey: 'product', allocations: [{ lotId: lots.late, quantity: 1 }] }] }));
  expect(await rowOf(fx, partial)).toMatchObject({ protectReason: 'packing' });
  await expect(startPay(fx, partial, 'packed-partial')).resolves.toMatchObject({ status: 'refused', code: 'packing_changed' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('nothing to charge: lots expiring within ten minutes stop only a sale that places a checkout hold', async () => {
  vi.useFakeTimers();
  // Five to midnight: today's lot ends inside the ten-minute checkout hold.
  vi.setSystemTime(resortDateTime('2026-11-20', '23:55'));
  const fx = await fixture(0, { tracked: true });
  const { t, owner, branchId, variantId } = fx;
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: 3, kind: 'opening', actor: 'seed', sourceKey: 'only-soon', lotReceipt: { code: 'L-SOON', expiresAt: resortMidnight('2026-11-20') } }));
  const orderId = await addLines(fx, 'zero-due', [{ variantId, quantity: 1 }]);
  const [line] = (await rowOf(fx, orderId)).lines;
  await owner.mutation(payments.updateLine.updateLine, { lineId: line.lineId, discount: { type: 'percent', value: 10000 } });
  expect((await t.run(ctx => ctx.db.get(orderId)))?.due).toBe(0);
  expect(await rowOf(fx, orderId)).toMatchObject({ protectReason: 'expiring' });
  const free = (await owner.query(stockLines, { orderId, charge: false }))!.rows[0];
  expect(free).toMatchObject({ quantity: 1, limit: 3, nextLot: { code: 'L-SOON' } });
  expect(free.protectReason).toBeUndefined();
  const sale = await payOrder(fx, orderId, 'zero-due');
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('an item at its live-hold cap: the panel refuses as arm does, when it can\'t add the checkout hold', async () => {
  vi.useFakeTimers();
  const fx = await fixture(101);
  const { t, branchId, variantId } = fx;
  const orderId = await addLines(fx, 'hold-cap', [{ variantId, quantity: 1 }]);
  await t.run(async ctx => {
    for (let index = 0; index < 100; index++) {
      await ctx.db.insert('stockReservations', { branchId, variantId, sourceKey: `guest-hold-${index}`, quantity: 1, expiresAt: Date.now() + 3_600_000, allocations: [], state: 'active', actor: 'stock', createdAt: Date.now() });
    }
  });
  expect(await rowOf(fx, orderId)).toMatchObject({ sellable: 1, protectReason: 'holds' });
  const sale = await payOrder(fx, orderId, 'hold-cap');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'refused', code: 'STOCK_RESERVATION_LIMIT' });
});

it('a suspended selling branch: the panel says so instead of showing its stock, as payment refuses it', async () => {
  const fx = await fixture(3);
  const { t, owner, branchId, variantId } = fx;
  const orderId = await addLines(fx, 'suspended', [{ variantId, quantity: 1 }]);
  await t.run(ctx => ctx.db.patch(branchId, { state: 'suspended' }));
  await expect(owner.query(stockLines, { orderId })).resolves.toMatchObject({ branchUnavailable: true, rows: [] });
  await expect(startPay(fx, orderId, 'suspended')).resolves.toMatchObject({ status: 'refused', code: 'branch_unavailable' });
});

it('a branch suspended after the first part was armed: payment goes on with the frozen catalogue, and so does the panel', async () => {
  vi.useFakeTimers();
  const fx = await fixture(3);
  const { t, owner, branchId, variantId } = fx;
  const orderId = await addLines(fx, 'frozen', [{ variantId, quantity: 1 }]);
  const sale = await payOrder(fx, orderId, 'frozen');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  await t.run(ctx => ctx.db.patch(branchId, { state: 'suspended' }));
  await expect(owner.query(stockLines, { orderId })).resolves.toMatchObject({ branchUnavailable: false, rows: [{ variantId, quantity: 1 }] });
  await sale.take();
  await expect(sale.settle()).resolves.toMatchObject({ status: 'settled' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('a started payment decides by what it stored, not by what this till holds: its credit branch and its parts still to charge', async () => {
  vi.useFakeTimers();
  // Five to midnight: today's lot ends inside the ten-minute checkout hold.
  vi.setSystemTime(resortDateTime('2026-11-20', '23:55'));
  const fx = await fixture(0, { tracked: true });
  const { t, owner, branchId, variantId } = fx;
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: 3, kind: 'opening', actor: 'seed', sourceKey: 'soon', lotReceipt: { code: 'L-SOON', expiresAt: resortMidnight('2026-11-20') } }));
  const orderId = await addLines(fx, 'stored', [{ variantId, quantity: 1 }]);
  await payOrder(fx, orderId, 'stored');
  // As payment reads it: the attempt pinned this branch as the order's credit branch, and a card part is still to arm.
  await t.run(async ctx => {
    await seedTestBranch(ctx);
    await ctx.db.patch(orderId, { stockBranchId: undefined, creditBranchId: branchId });
  });
  // Another till (or a reload) knows of no credit and nothing to charge.
  const panel = (await owner.query(stockLines, { orderId, charge: false }))!;
  expect(panel.branchId).toBe(branchId);
  expect(panel.rows[0]).toMatchObject({ protectReason: 'expiring' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('money already taken: a full hold cap refuses the next part without ending the payment, which goes on once a hold ends', async () => {
  vi.useFakeTimers();
  const fx = await fixture(103);
  const { t, owner, tillId, load, branchId, variantId } = fx;
  const orderId = await addLines(fx, 'split-cap', [{ variantId, quantity: 1 }]);
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const half = order.due / 2;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'pay-desk-split-cap-payment', expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: [{ key: 'card-one', method: 'card', amount: half }, { key: 'card-two', method: 'card', amount: order.due - half }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  const arm = (legKey: string) => owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey });
  await expect(arm('card-one')).resolves.toMatchObject({ status: 'instruct' });
  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card-one', outcome: 'taken' });
  // The first part's hold ends, and meanwhile the item fills up with other guests' holds.
  await t.run(async ctx => {
    for (const hold of await ctx.db.query('stockReservations').collect()) await ctx.db.patch(hold._id, { state: 'expired', closedAt: Date.now() });
    for (let index = 0; index < 100; index++) {
      await ctx.db.insert('stockReservations', { branchId, variantId, sourceKey: `guest-hold-${index}`, quantity: 1, expiresAt: Date.now() + 3_600_000, allocations: [], state: 'active', actor: 'stock', createdAt: Date.now() });
    }
  });
  await expect(arm('card-two')).resolves.toMatchObject({ status: 'refused', code: 'STOCK_RESERVATION_LIMIT' });
  expect((await t.run(ctx => ctx.db.get(attempt.attemptId)))?.status).toBe('collecting');
  await t.run(async ctx => {
    const hold = (await ctx.db.query('stockReservations').collect()).find(row => row.sourceKey === 'guest-hold-0')!;
    await ctx.db.patch(hold._id, { state: 'released', closedAt: Date.now() });
  });
  await expect(arm('card-two')).resolves.toMatchObject({ status: 'instruct' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('an order without a stock branch keeping an old credit branch sells from the default branch, as payment does', async () => {
  const fx = await fixture(0);
  const { t, owner, branchId, variantId } = fx;
  const primary = await t.run(async ctx => {
    const id = await seedTestBranch(ctx);
    await writeStockMovement(ctx, { branchId: id, variantId, delta: 3, kind: 'opening', actor: 'seed', sourceKey: 'primary-opening' });
    return id;
  });
  const orderId = await addLines(fx, 'old-credit', [{ variantId, quantity: 1 }]);
  await t.run(ctx => ctx.db.patch(orderId, { stockBranchId: undefined, creditBranchId: branchId }));
  const panel = (await owner.query(stockLines, { orderId }))!;
  expect(panel.branchId).toBe(primary);
  expect(panel.rows[0]).toMatchObject({ onHand: 3, sellable: 3, confirm: false });
  const sale = await payOrder(fx, orderId, 'old-credit');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
});

it('the answer says when it next changes by time alone: a lot crossing the hold\'s edge', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(resortDateTime('2026-11-20', '23:00'));
  const fx = await fixture(0, { tracked: true });
  const { t, owner, branchId, variantId } = fx;
  const expiresAt = resortMidnight('2026-11-20');
  // The lot is good through that day: it expires at the next midnight, an hour from now.
  const expired = resortMidnight('2026-11-21');
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: 3, kind: 'opening', actor: 'seed', sourceKey: 'hour-lot', lotReceipt: { code: 'L-HOUR', expiresAt } }));
  const orderId = await addLines(fx, 'recheck', [{ variantId, quantity: 1 }]);
  await expect(owner.query(stockLines, { orderId })).resolves.toMatchObject({ recheckAt: expired - 10 * 60_000 });
  await expect(owner.query(stockLines, { orderId, charge: false })).resolves.toMatchObject({ recheckAt: expired });
});

it('an item a count pauses: the panel names the count and its leads as payment refuses it, in every mode, until the count is cancelled', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const fx = await fixture(5);
  const { t, owner, branchId, variantId, otherVariantId } = fx;
  await t.run(async ctx => {
    await ctx.db.patch(branchId, { name: 'Beach shop' });
    const staffGrantId = await ctx.db.insert('staffGrants', {
      email: 'nok@example.com', displayName: 'Nok', role: 'manager', tokenIdentifier: 'lead-nok', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: OWNER,
    });
    await ctx.db.insert('stockGrants', { branchId, staffGrantId, roles: { requester: false, approver: false, buyer: false, receiver: false, lead: true }, revision: 1, changedBy: OWNER, changedAt: 1 });
  });
  const orderId = await addLines(fx, 'paused', [{ variantId, quantity: 1 }, { variantId: otherVariantId, quantity: 1 }]);
  const sessionId = await owner.mutation(api.commerce.stockCount.startCount, {
    branchId, operationKey: 'pay-desk-pause', scope: { kind: 'items', variantIds: [variantId] }, salesMode: 'pause',
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const sale = await payOrder(fx, orderId, 'paused');
  for (const mode of ['off', 'warn', 'block'] as const) {
    await setMode(fx, mode);
    const panel = (await owner.query(stockLines, { orderId }))!;
    expect(panel.rows.find(row => row.variantId === variantId)).toMatchObject({
      label: 'Straw beach hat · Natural', sellable: 5, limit: 5, protectReason: 'counting', counting: { scope: 'Beach shop', leads: ['Nok'] }, confirm: false,
    });
    const other = panel.rows.find(row => row.variantId === otherVariantId)!;
    expect(other.protectReason).toBeUndefined();
    expect(other).not.toHaveProperty('counting');
    await expect(sale.arm()).resolves.toMatchObject({
      status: 'refused', code: 'stock_being_counted', message: 'Being counted. Straw beach hat · Natural can\'t be sold until the count at Beach shop is finished. Ask Nok.',
    });
  }
  await owner.mutation(api.commerce.stockCount.cancelCount, { branchId, sessionId, reason: 'Counted after closing' });
  const row = await rowOf(fx, orderId);
  expect(row.protectReason).toBeUndefined();
  expect(row).not.toHaveProperty('counting');
  await expect(sale.arm()).resolves.toMatchObject({ status: 'instruct' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});
