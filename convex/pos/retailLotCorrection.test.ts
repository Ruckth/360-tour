// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api } from '../_generated/api';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

/*
 * A lot correction must not move a lot's expiry under a hold the till still relies on: a checkout hold for
 * its ten minutes, and a range order's deposit hold until the agreed pickup, which payment extends it to.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const payments = api.pos.commands;
const lots = api.commerce.stockLots;
const deviceKey = 'lot-correction-device-01';
const tabKey = 'lot-correction-tab-position';
const day = 86_400_000;
const midnight = (ms: number) => resortMidnight(resortTodayIso(ms));

afterEach(() => vi.useRealTimers());

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'lotholds@example.com', emailVerified: true, tokenIdentifier: 'lot-holds-owner' });
  const lotExpiry = midnight(Date.now() + 60 * day);
  const data = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Serum', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0,
    });
    const variantId = await ctx.db.insert('productVariants', {
      productId, label: '30 ml', sku: 'SERUM', normalizedSku: 'serum', productName: 'Serum', productStatus: 'active', searchText: 'Serum',
      price: 30000, status: 'active', optionValueIds: [], revision: 0,
    });
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    await writeStockMovement(ctx, { branchId, variantId, delta: 2, kind: 'opening', actor: 'seed', sourceKey: 'opening', lotReceipt: { code: 'L-1', expiresAt: lotExpiry } });
    const lotId = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', 'L-1')).unique())!._id;
    return { branchId, variantId, lotId };
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };
  const correct = async (key: string, expiresAt: number) => {
    const lot = (await t.run(ctx => ctx.db.get(data.lotId)))!;
    const expected = { code: lot.code, expiresAt: lot.expiresAt, ...(lot.receivedAt === undefined ? {} : { receivedAt: lot.receivedAt }) };
    return owner.mutation(lots.correctLot, {
      branchId: data.branchId, lotId: data.lotId, operationKey: key, expected, changes: { expiresAt }, reasonCode: 'typed_wrong',
    });
  };
  async function pay(orderId: Id<'orders'>, amount: number) {
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: `lot-correction-pay-${orderId}`, expectedRevision: order.revision, expectedDue: amount,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount }],
    });
    if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
    const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
    return {
      arm: () => owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' }),
      take: () => owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' }),
      settle: () => owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt),
    };
  }
  return { t, owner, ...data, correct, pay };
}

it('keeps a range deposit hold\'s lot until pickup: an earlier date before pickup is refused, one after pickup lets the deposit settle', async () => {
  const { t, owner, branchId, variantId, lotId, correct, pay } = await fixture();
  const offer = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Price depends on the finish.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: offer }));
  const pickupBy = midnight(Date.now() + 30 * day);
  const { orderId } = await owner.mutation(api.pos.retail.add, {
    branchId, variantId, quantity: 1, expectedPrice: 30000, acceptedRange: offer, clientKey: 'lot-correction-range-deposit', pickupBy,
  });
  // The unpaid hold ends within the hour, but its lot was picked to last until pickup.
  const hold = (await t.run(ctx => ctx.db.query('stockReservations').collect()))[0]!;
  expect(hold.expiresAt).toBeLessThanOrEqual(Date.now() + 3_600_000);
  expect(hold.protectUntil).toBe(pickupBy);
  expect((await owner.query(lots.previewLotCorrection, { branchId, lotId })).holds).toEqual([{ expiresAt: pickupBy, quantity: 1 }]);

  await expect(correct('before-pickup', midnight(Date.now() + 10 * day))).rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 1 } });
  // Payment needs the lot to expire after pickup, so the pickup day itself is refused too.
  await expect(correct('on-pickup', pickupBy)).rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 1 } });
  await expect(correct('after-pickup', pickupBy + day)).resolves.toMatchObject({ changed: 1 });

  const payment = await pay(orderId, 10000);
  await payment.arm();
  await payment.take();
  await expect(payment.settle()).resolves.toMatchObject({ status: 'settled' });
  expect((await t.run(ctx => ctx.db.get(hold._id)))?.expiresAt).toBe(pickupBy);
});

it('refuses a date before a checkout hold placed when the card leg is armed ends', async () => {
  const { t, owner, branchId, variantId, lotId, correct, pay } = await fixture();
  const { orderId } = await owner.mutation(api.pos.retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'lot-correction-checkout' });
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: Date.now() - 30 * day }));
  const payment = await pay(orderId, 30000);
  await payment.arm();
  const hold = (await t.run(ctx => ctx.db.query('stockReservations').collect())).find(row => row.checkout);
  expect(hold).toMatchObject({ state: 'active', allocations: [{ lotId, quantity: 1 }] });
  expect(hold!.protectUntil).toBeUndefined();
  await expect(correct('past', midnight(Date.now() - 2 * day))).rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 1 } });
  await expect(correct('later', midnight(Date.now() + 20 * day))).resolves.toMatchObject({ changed: 1 });
});
