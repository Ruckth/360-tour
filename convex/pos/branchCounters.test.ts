// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const payments = api.pos.commands;
const SALES_PER_BRANCH = 6;

async function twoBranchFixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'counterowner@example.com', emailVerified: true, tokenIdentifier: 'counter-test-owner' });
  const data = await t.run(async ctx => {
    const primary = await seedTestBranch(ctx);
    const other = await seedTestBranch(ctx, 'phuket');
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Travel pouch', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, label: 'Blue', sku: 'POUCH', normalizedSku: 'pouch', productName: 'Travel pouch', productStatus: 'active', searchText: 'Travel pouch Blue POUCH', price: 30000, status: 'active', optionValueIds: [], revision: 0 });
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    for (const branchId of [primary, other]) {
      await writeStockMovement(ctx, { branchId, variantId, delta: 100, kind: 'opening', actor: 'seed', sourceKey: `opening-${branchId}` });
    }
    // Existing numbers in the default branch's original run continue unchanged.
    await ctx.db.insert('orderCounters', { key: 'order', value: 4100 });
    await ctx.db.insert('orderCounters', { key: 'receipt', value: 2050 });
    return { primary, other, variantId };
  });
  const tills = await Promise.all(['primary', 'other'].map(async name => {
    const deviceKey = `counter-test-device-${name}`;
    const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
    return { tillId, tabKey: `counter-test-tab-${name}`, load: { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 } };
  }));
  return { t, owner, ...data, tills };
}

type Fixture = Awaited<ReturnType<typeof twoBranchFixture>>;
type Till = Fixture['tills'][number];

async function sell({ t, owner, variantId }: Fixture, branchId: Id<'branches'>, till: Till, key: string) {
  const { orderId } = await owner.mutation(api.pos.retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: `counter-test-add-${key}` });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId: till.tillId, tabKey: till.tabKey, load: till.load, clientKey: `counter-pay-${key}`, expectedRevision: order.revision,
    expectedDue: order.due, businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'cash', method: 'cash', amount: order.due }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId: till.tillId, tabKey: till.tabKey };
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load: till.load, legKey: 'cash' })).resolves.toMatchObject({ status: 'instruct' });
  await expect(owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'cash', outcome: 'taken', received: order.due })).resolves.toMatchObject({ status: 'recorded' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled', replayed: false });
  return orderId;
}

const counters = (t: Fixture['t']) => t.run(async ctx =>
  Object.fromEntries((await ctx.db.query('orderCounters').collect()).map(row => [row.key, { id: row._id, value: row.value }])));

it('gives each branch its own number runs: concurrent sales share no counter write and never repeat a number', async () => {
  const fixture = await twoBranchFixture();
  const { t, owner, primary, other, tills } = fixture;

  // One sale per branch, observing exactly which counter documents each one changed.
  const before = await counters(t);
  const firstPrimary = await sell(fixture, primary, tills[0], 'first-primary');
  const afterPrimary = await counters(t);
  const firstOther = await sell(fixture, other, tills[1], 'first-other');
  const afterOther = await counters(t);
  const changed = (from: typeof before, to: typeof before) =>
    Object.entries(to).filter(([key, row]) => from[key]?.value !== row.value).map(([, row]) => row.id).sort();
  const primaryWrites = changed(before, afterPrimary);
  const otherWrites = changed(afterPrimary, afterOther);
  expect(primaryWrites).toHaveLength(2);
  expect(otherWrites).toHaveLength(2);
  expect(primaryWrites.filter(id => otherWrites.includes(id))).toEqual([]);
  expect(Object.keys(afterOther).sort()).toEqual(['order', 'order:phuket', 'receipt', 'receipt:phuket']);

  // Both branches selling at once, each at its own till.
  await Promise.all([primary, other].map(async (branchId, index) => {
    for (let sale = 0; sale < SALES_PER_BRANCH; sale++) await sell(fixture, branchId, tills[index], `${index}-${sale}`);
  }));

  const orders = await t.run(ctx => ctx.db.query('orders').collect());
  const run = (branchId: Id<'branches'>) => orders.filter(order => order.stockBranchId === branchId);
  const numbers = (rows: Doc<'orders'>[], field: 'orderNumber' | 'receiptNumber') => rows.map(row => row[field]!).sort((a, b) => a - b);
  const sequence = (start: number) => Array.from({ length: SALES_PER_BRANCH + 1 }, (_, index) => start + index);

  // The default branch keeps its original deployment-wide run and records no run branch.
  const primaryOrders = run(primary);
  expect(numbers(primaryOrders, 'orderNumber')).toEqual(sequence(4101));
  expect(numbers(primaryOrders, 'receiptNumber')).toEqual(sequence(2051));
  expect(primaryOrders.every(order => order.orderNumberBranchId === undefined && order.receiptNumberBranchId === undefined)).toBe(true);
  // The other branch counts from 1 in its own run.
  const otherOrders = run(other);
  expect(numbers(otherOrders, 'orderNumber')).toEqual(sequence(1));
  expect(numbers(otherOrders, 'receiptNumber')).toEqual(sequence(1));
  expect(otherOrders.every(order => order.orderNumberBranchId === other && order.receiptNumberBranchId === other)).toBe(true);
  expect(await counters(t)).toMatchObject({
    order: { value: 4101 + SALES_PER_BRANCH }, receipt: { value: 2051 + SALES_PER_BRANCH },
    'order:phuket': { value: 1 + SALES_PER_BRANCH }, 'receipt:phuket': { value: 1 + SALES_PER_BRANCH },
  });

  // "Go to order #" prefers the working branch's run.
  const find = (orderNumber: number, extra: { receipt?: boolean; branchId?: Id<'branches'> } = {}) =>
    owner.query(api.pos.orders.findOrderByNumber, { orderNumber, ...extra });
  await expect(find(4101)).resolves.toBe(firstPrimary);
  await expect(find(2051, { receipt: true, branchId: primary })).resolves.toBe(firstPrimary);
  await expect(find(1, { branchId: other })).resolves.toBe(firstOther);
  await expect(find(1, { receipt: true, branchId: other })).resolves.toBe(firstOther);
  await expect(find(1)).resolves.toBe(firstOther);
  // The working branch has no #1, so the one readable match elsewhere opens.
  await expect(find(1, { branchId: primary })).resolves.toBe(firstOther);
});
