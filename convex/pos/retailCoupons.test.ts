// @vitest-environment edge-runtime
// Shop W12a: coupons with item kinds and branch limits through the real retail, checkout and return paths.
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const payments = api.pos.commands;
const deviceKey = 'retail-coupon-payment-device-01';
const tabKey = 'retail-coupon-tab-position';
const weekdays = [0, 1, 2, 3, 4, 5, 6];

afterEach(() => { vi.unstubAllEnvs(); });

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'couponowner@example.com', emailVerified: true, tokenIdentifier: 'retail-coupon-owner' });
  const data = await t.run(async ctx => {
    const samui = await seedTestBranch(ctx);
    const phuket = await seedTestBranch(ctx, 'phuket');
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    // An odd-satang price, so the coupon split and the return need exact rounding.
    const productId = await ctx.db.insert('products', { categoryId, name: 'Travel pouch', status: 'active', vatProfile: 'standard', options: [], minPrice: 30005, maxPrice: 30005, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, label: 'Blue', sku: 'POUCH', normalizedSku: 'pouch', productName: 'Travel pouch', productStatus: 'active', searchText: 'Travel pouch Blue POUCH', price: 30005, status: 'active', optionValueIds: [], revision: 0 });
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    for (const branchId of [samui, phuket]) {
      await writeStockMovement(ctx, { branchId, variantId, delta: 12, kind: 'opening', actor: 'seed', sourceKey: `opening-${branchId}` });
    }
    return { samui, phuket, variantId };
  });
  const hours = { workingHours: weekdays.map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [] };
  const nok = await owner.mutation(api.services.commands.createStaff.createStaff, { name: 'Nok', role: 'Therapist', color: '#abc', ...hours });
  const serviceId = await owner.mutation(api.services.commands.createService.createService, {
    slug: 'thai-massage', name: 'Thai massage', description: '', category: 'Massage', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [nok],
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };

  /** Saves and publishes a 10% code with the switch on. */
  const code = async (couponCode: string, rules: Record<string, unknown>) => {
    vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
    const { couponId } = await owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, { code: couponCode, benefit: { kind: 'percent', percent: 1000 }, scope: 'services', ...rules });
    await owner.mutation(api.marketing.commands.setCouponStatus.setCouponStatus, { couponId, status: 'active' });
    return couponId;
  };
  /** Two pouches from a branch's stock and one massage: 60,010 + 120,000 satang. */
  const cart = async (branchId: Id<'branches'>, key: string) => {
    const { orderId, lineId: productLineId } = await owner.mutation(api.pos.retail.add, { branchId: branchId, variantId: data.variantId, quantity: 2, expectedPrice: 30005, clientKey: `cart-${key}-pouches` });
    const { lineId: serviceLineId } = await owner.mutation(payments.addItem.addItem, { orderId, item: { kind: 'service', serviceId } });
    return { orderId, productLineId, serviceLineId };
  };
  const apply = (orderId: Id<'orders'>, couponCode: string) => owner.mutation(payments.applyOrderCoupon.applyOrderCoupon, { orderId, code: couponCode });
  const view = async (orderId: Id<'orders'>) => (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const startPayment = async (orderId: Id<'orders'>, key: string) => {
    const current = await view(orderId);
    return owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: `payment-${key}`, expectedRevision: current.order.revision, expectedDue: current.totals.due,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: current.totals.due }],
    });
  };
  return { t, owner, ...data, serviceId, tillId, load, code, cart, apply, view, startPayment };
}

it('pays an odd-satang mixed cart with a services-and-products code, freezes the split, and returns one pouch from its paid share', async () => {
  const f = await fixture();
  const couponId = await f.code('SHOP-10', { eligibleKinds: ['service', 'product'] });
  const { orderId, productLineId, serviceLineId } = await f.cart(f.samui, 'paid');
  await f.owner.mutation(payments.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Gift wrap', price: 4500 } });
  await expect(f.apply(orderId, 'shop-10')).resolves.toMatchObject({ code: 'SHOP-10', discount: 18001 });
  const draft = await f.view(orderId);
  const share = (lineId: Id<'orderLines'>) => draft.lines.find(line => line._id === lineId)?.couponDiscount;
  expect([share(serviceLineId), share(productLineId)]).toEqual([12000, 6001]);
  expect(draft.lines.filter(line => line.kind === 'extra').map(line => line.couponDiscount)).toEqual([undefined]);
  expect(draft.totals).toMatchObject({ subtotal: 184510, coupon: 18001, due: 166509 });

  const opened = await f.startPayment(orderId, 'paid');
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId: f.tillId, tabKey };
  // The switch goes off while this payment is open: the started sale still completes on its frozen split.
  vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
  await expect(f.owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load: f.load, legKey: 'card' })).resolves.toMatchObject({ status: 'instruct' });
  await f.owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
  await expect(f.owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled' });

  const paid = await f.view(orderId);
  const product = paid.lines.find(line => line._id === productLineId)!;
  expect(product).toMatchObject({ couponDiscount: 6001, saleSnapshot: { paidShare: 54009 } });
  expect(paid.lines.find(line => line._id === serviceLineId)?.couponDiscount).toBe(12000);
  const ledger = await f.t.run(async ctx => ({
    coupon: await ctx.db.get(couponId),
    redemptions: await ctx.db.query('couponRedemptions').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(5),
  }));
  expect(ledger.redemptions).toMatchObject([{ state: 'consumed', discount: 18001, couponVersion: 1 }]);
  expect(ledger.coupon).toMatchObject({ used: 1, discountGranted: 18001 });
  expect(paid.order.promotion).toMatchObject({ discount: 18001, redemptionId: ledger.redemptions[0]._id });

  // One of the two pouches comes back from the 54,009 satang actually paid for them, not the list price.
  const selection = { orderId, tillId: f.tillId, reason: 'Wrong colour', clientKey: 'return-one-pouch', expectedRevision: paid.order.revision,
    expectedCorrectionRevision: paid.paymentRecord.correctionRevision, parts: [{ kind: 'line' as const, lineId: productLineId, units: 1, disposition: 'sellable' as const }] };
  const preview = await f.owner.query(payments.returnItems.preview, selection);
  expect(preview.amount).toBe(27005);
  const authorized = await f.owner.mutation(payments.returnItems.authorize, selection);
  expect(authorized).toMatchObject({ status: 'authorized' });
  await expect(f.owner.mutation(payments.returnItems.recordPayout, {
    returnId: authorized.returnId, tillId: f.tillId, operatorRevision: authorized.operatorRevision, destinationKey: authorized.claims[0].key, outcome: 'given',
  })).resolves.toMatchObject({ status: 'completed' });
  const returned = await f.t.run(async ctx => ({
    payouts: await ctx.db.query('returnPayouts').withIndex('by_orderId_and_businessDate', q => q.eq('orderId', orderId)).take(5),
    coupon: await ctx.db.get(couponId),
    redemptions: await ctx.db.query('couponRedemptions').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(5),
  }));
  expect(returned.payouts).toMatchObject([{ returnId: authorized.returnId, amount: 27005, method: 'card' }]);
  // A partial return keeps the coupon use and its discount counted.
  expect(returned.coupon).toMatchObject({ used: 1, discountGranted: 18001 });
  expect(returned.redemptions).toMatchObject([{ state: 'consumed', discount: 18001 }]);

  // With the switch off, the same code starts no new sale.
  const next = await f.cart(f.samui, 'after-off');
  await expect(f.apply(next.orderId, 'SHOP-10')).rejects.toMatchObject({ data: { code: 'coupon_unavailable', problem: { code: 'scopes_off' } } });
  expect((await f.view(next.orderId)).order.promotion).toBeUndefined();
});

it('refuses the first payment of an order whose code the switch closed after it was applied', async () => {
  const f = await fixture();
  const couponId = await f.code('SHOP-10', { eligibleKinds: ['service', 'product'] });
  const { orderId } = await f.cart(f.samui, 'first-payment');
  await f.apply(orderId, 'SHOP-10');
  vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', undefined);
  await expect(f.startPayment(orderId, 'first-payment')).resolves.toMatchObject({ status: 'refused', code: 'coupon_unavailable' });
  const state = await f.t.run(async ctx => ({
    order: await ctx.db.get(orderId),
    redemptions: await ctx.db.query('couponRedemptions').withIndex('by_couponId_and_state', q => q.eq('couponId', couponId)).take(5),
  }));
  expect(state.order?.activeAttemptId).toBeUndefined();
  expect(state.redemptions).toEqual([]);
  // Switched on again, the same order pays as quoted.
  vi.stubEnv('EXPANDED_COUPON_SCOPES_ENABLED', 'true');
  await expect(f.startPayment(orderId, 'first-payment-on')).resolves.toMatchObject({ status: 'ready' });
});

it('refuses payment when one satang of the split moves to a typed extra row, totals unchanged', async () => {
  const f = await fixture();
  await f.code('SHOP-10', { eligibleKinds: ['service', 'product'] });
  const { orderId, productLineId } = await f.cart(f.samui, 'moved');
  const { lineId: extraLineId } = await f.owner.mutation(payments.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Gift wrap', price: 4500 } });
  await f.apply(orderId, 'SHOP-10');
  const before = await f.view(orderId);
  await f.t.run(async ctx => {
    await ctx.db.patch(productLineId, { couponDiscount: 6000 });
    await ctx.db.patch(extraLineId, { couponDiscount: 1 });
  });
  // The order total and the coupon total are unchanged; only the split moved.
  expect((await f.view(orderId)).totals).toMatchObject({ coupon: before.totals.coupon, due: before.totals.due });
  await expect(f.startPayment(orderId, 'moved')).resolves.toMatchObject({ status: 'refused', code: 'coupon_changed' });
  expect(await f.t.run(ctx => ctx.db.query('couponRedemptions').take(5))).toEqual([]);
});

it('stops discounting a product once staff type over its price, and keeps the rest of the split', async () => {
  const f = await fixture();
  await f.code('SHOP-10', { eligibleKinds: ['service', 'product'] });
  const { orderId, productLineId, serviceLineId } = await f.cart(f.samui, 'override');
  await f.apply(orderId, 'SHOP-10');
  await f.owner.mutation(payments.overrideLinePrice.overrideLinePrice, { lineId: productLineId, price: 25005, note: 'Display model' });
  const view = await f.view(orderId);
  expect(view.lines.find(line => line._id === productLineId)?.couponDiscount).toBeUndefined();
  expect(view.lines.find(line => line._id === serviceLineId)?.couponDiscount).toBe(12000);
  expect(view.order.promotion).toMatchObject({ discount: 12000 });
  expect(view.totals).toMatchObject({ subtotal: 170010, coupon: 12000 });
});

it('applies a branch-limited code only to an order selling from that branch', async () => {
  const f = await fixture();
  await f.code('SAMUI-10', { eligibleKinds: ['service', 'product'], branchIds: [f.samui] });
  const matching = await f.cart(f.samui, 'branch-match');
  await expect(f.apply(matching.orderId, 'SAMUI-10')).resolves.toMatchObject({ discount: 18001 });

  const other = await f.cart(f.phuket, 'branch-other');
  await expect(f.apply(other.orderId, 'SAMUI-10')).rejects.toMatchObject({ data: { message: "This code can't be used at this branch.", problem: { code: 'wrong_branch' } } });

  const { orderId: servicesOnly } = await f.owner.mutation(payments.addItem.addItem, { item: { kind: 'service', serviceId: f.serviceId } });
  await expect(f.apply(servicesOnly, 'SAMUI-10')).rejects.toMatchObject({ data: { problem: { code: 'branch_unknown' } } });

  // Removing the pouches leaves the matching order without a selling branch: the code stops applying.
  await f.owner.mutation(payments.removeLine.removeLine, { lineId: matching.productLineId });
  expect((await f.view(matching.orderId)).promotion).toMatchObject({ discount: 0, problem: { code: 'branch_unknown' } });
});
