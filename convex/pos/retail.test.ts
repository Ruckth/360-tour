// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api } from '../_generated/api';
import { resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import schema from '../schema';
import { readMarketingReport } from '../marketing/reportRead';
import { ReadBudget } from '../lib/readBudget';
import { projectOrderSale } from '../shared/tenderProjection';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const retail = api.pos.retail;
const payments = api.pos.commands;
const deviceKey = 'retail-test-payment-device-01';
const tabKey = 'retail-test-tab-position';

afterEach(() => vi.useRealTimers());

async function stockFixture(initialQuantity: number, lotExpiry?: number) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'stockowner@example.com', emailVerified: true, tokenIdentifier: 'retail-test-owner' });
  const data = await t.run(async ctx => {
    const primary = await seedTestBranch(ctx);
    const branchId = await seedTestBranch(ctx, 'phuket');
    const categoryId = await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Travel pouch', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, label: 'Blue', sku: 'POUCH', normalizedSku: 'pouch', productName: 'Travel pouch', productStatus: 'active', searchText: 'Travel pouch Blue POUCH', price: 30000, status: 'active', optionValueIds: [], revision: 0 });
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    if (lotExpiry) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    const lotReceipt = lotExpiry ? { code: '2026-A', expiresAt: lotExpiry } : undefined;
    await writeStockMovement(ctx, { branchId: primary, variantId, delta: 12, kind: 'opening', actor: 'seed', sourceKey: 'primary-opening', lotReceipt });
    if (initialQuantity) await writeStockMovement(ctx, { branchId, variantId, delta: initialQuantity, kind: 'opening', actor: 'seed', sourceKey: 'sales-opening', lotReceipt });
    return { primary, branchId, variantId };
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
  const load = { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };
  return { t, owner, ...data, tillId, load };
}

it('adds a product exactly once, fixes the branch, and forbids cross-branch edits', async () => {
  const { t, owner, branchId, primary, variantId } = await stockFixture(8);
  const args = { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'retail-add-key-0001' };
  const result = await owner.mutation(retail.add, args);
  await expect(owner.mutation(retail.add, args)).resolves.toEqual(result);
  await expect(owner.mutation(retail.add, { ...args, quantity: 3 })).rejects.toThrow('changed product or quantity');
  await expect(owner.mutation(retail.add, { ...args, orderId: result.orderId, branchId: primary, clientKey: 'retail-add-key-0002' })).rejects.toThrow('different branch');
  await expect(owner.mutation(retail.add, { ...args, orderId: result.orderId, expectedPrice: 1, clientKey: 'retail-add-key-0003' })).rejects.toThrow('price changed');
  await expect(owner.query(retail.browse, { branchId, search: 'POUCH', paginationOpts: { cursor: null, numItems: 24 } })).resolves.toMatchObject({ page: [{ variantId, onHand: 8 }] });
  expect(await t.run(ctx => ctx.db.get(result.lineId))).toMatchObject({ qty: 2, unitPrice: 30000 });
  expect(await t.run(ctx => ctx.db.get(result.orderId))).toMatchObject({ stockBranchId: branchId, due: 60000 });

  const identity = { email: 'another.branch@example.com', emailVerified: true, tokenIdentifier: 'branch-test-staff' };
  await t.run(ctx => ctx.db.insert('staffGrants', { email: identity.email, role: 'manager', tokenIdentifier: identity.tokenIdentifier, branchIds: [primary], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com' }));
  const other = t.withIdentity(identity);
  await expect(other.query(api.pos.orders.getOrder, { orderId: result.orderId })).resolves.toBeNull();
  const orderNumber = (await t.run(ctx => ctx.db.get(result.orderId)))!.orderNumber;
  await expect(other.query(api.pos.orders.findOrderByNumber, { orderNumber })).resolves.toBeNull();
  await expect(other.query(api.pos.orders.restoreCheck, { orderId: result.orderId })).resolves.toBeNull();
  await expect(other.query(api.pos.staffApprovals.forOrder, { orderId: result.orderId })).rejects.toThrow('Order not found');
  await expect(other.query(api.pos.sourceReads.listAttachable, { orderId: result.orderId })).rejects.toThrow('Order not found');
  await expect(other.query(api.pos.sourceReads.attachLookupStatus, { orderId: result.orderId })).rejects.toThrow('Order not found');
  const lifecycle = { orderId: result.orderId, expectedRevision: 1, idempotencyKey: 'another-branch-lifecycle' };
  await expect(other.mutation(payments.discardOrder.discardOrder, lifecycle)).rejects.toThrow('Order not found');
  await expect(other.mutation(payments.restoreOrder.restoreOrder, lifecycle)).rejects.toThrow('Order not found');
  const history = { orderId: result.orderId, paginationOpts: { cursor: null, numItems: 20 } };
  await expect(other.query(api.pos.orders.orderHistory, history)).rejects.toThrow('Order not found');
  for (const ledger of [api.pos.orderHistoryPages.audit, api.pos.orderHistoryPages.corrections,
    api.pos.orderHistoryPages.bookingRefunds, api.pos.orderHistoryPages.appointmentRefunds, api.pos.orderHistoryPages.orderRefunds]) {
    await expect(other.query(ledger, history)).rejects.toThrow('Order not found');
  }
  const otherOrders = await other.query(api.pos.orders.listOrders, { filter: 'unpaid', paginationOpts: history.paginationOpts });
  expect(otherOrders.page).toHaveLength(0);
  await expect(other.mutation(retail.add, { ...args, orderId: result.orderId, branchId: primary, clientKey: 'retail-add-key-0004' })).rejects.toThrow('Order not found');
});

it('keeps retail additions at the selling branch of a standalone credit top-up', async () => {
  const { t, owner, primary, branchId, variantId } = await stockFixture(5);
  await t.run(async ctx => {
    const settings = (await ctx.db.query('commerceSettings').unique())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, credit: 'everyone' } });
  });
  const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Credit guest' });
  const productFirst = await owner.mutation(retail.add, { customerId, branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'product-before-topup' });
  await owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { customerId, branchId, orderId: productFirst.orderId, amount: 50000 });
  await owner.mutation(payments.removeLine.removeLine, { lineId: productFirst.lineId });
  expect((await t.run(ctx => ctx.db.get(productFirst.orderId)))?.creditBranchId).toBe(branchId);

  const { orderId } = await owner.mutation(api.pos.checkoutCredit.addCreditTopUp, { customerId, branchId, amount: 50000 });
  const add = { orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'retail-after-topup' };
  await expect(owner.mutation(retail.add, { ...add, branchId: primary })).rejects.toThrow('different branch');
  const { lineId } = await owner.mutation(retail.add, { ...add, branchId });
  await owner.mutation(payments.removeLine.removeLine, { lineId });
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ creditBranchId: branchId });
  await expect(owner.mutation(retail.add, { ...add, clientKey: 'retail-after-removal', branchId: primary })).rejects.toThrow('different branch');
});

it('checks sellable stock on quantity increases and releases the branch when the product is removed', async () => {
  const { t, owner, branchId, primary, variantId } = await stockFixture(3, Date.now() + 86_400_000);
  const { orderId, lineId } = await owner.mutation(retail.add, {
    branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'retail-quantity-test',
  });
  await expect(owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: 2 })).rejects.toThrow('not enough sellable stock');
  await owner.mutation(payments.updateLine.updateLine, { lineId, qtyChange: 1 });
  expect(await t.run(ctx => ctx.db.get(lineId))).toMatchObject({ qty: 3 });
  await owner.mutation(payments.removeLine.removeLine, { lineId });
  expect((await t.run(ctx => ctx.db.get(orderId)))?.stockBranchId).toBeUndefined();
  await owner.mutation(retail.add, {
    branchId: primary, orderId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'retail-new-branch',
  });
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ stockBranchId: primary });
});

it('keeps an open approval in its original scope when an existing order is claimed for retail', async () => {
  const { t, owner, branchId, primary, variantId } = await stockFixture(8);
  const serviceId = await t.run(ctx => ctx.db.insert('services', {
    slug: 'retail-approval-service', name: 'Massage', description: '', category: 'Spa', durationMin: 60, bufferMin: 0,
    price: 30000, currency: 'THB', staffIds: [], status: 'active', createdAt: Date.now(), updatedAt: Date.now(),
  }));
  const identities = {
    cashier: { email: 'retail.approval.cashier@example.com', emailVerified: true, tokenIdentifier: 'retail-approval-cashier' },
    manager: { email: 'retail.approval.manager@example.com', emailVerified: true, tokenIdentifier: 'retail-approval-manager' },
  };
  for (const role of ['cashier', 'manager'] as const) {
    const { email, tokenIdentifier } = identities[role];
    await t.run(ctx => ctx.db.insert('staffGrants', {
      role, email, tokenIdentifier, branchIds: [primary], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
    }));
  }
  const cashier = t.withIdentity(identities.cashier);
  const manager = t.withIdentity(identities.manager);
  const { orderId, lineId } = await cashier.mutation(payments.addItem.addItem, { item: { kind: 'service', serviceId } });
  const approvals = api.pos.staffApprovals;
  const { requestId } = await cashier.mutation(approvals.create, {
    orderId, payload: { kind: 'discount', lineId, discount: { type: 'percent', value: 3000 } }, reason: 'Discount request',
  });
  const add = { orderId, branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'retail-prior-approval' };
  await expect(owner.mutation(retail.add, add)).rejects.toThrow('Resolve the manager request before choosing a selling branch');
  await manager.mutation(approvals.reject, { requestId });
  await owner.mutation(retail.add, add);
  await expect(manager.query(approvals.detail, { requestId })).resolves.toBeNull();
});

it('checks stock before an instruction and settles once at the pinned branch', async () => {
  const { t, owner, branchId, primary, variantId, tillId, load } = await stockFixture(1);
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'stock-review-cart' });
  const order = await t.run(ctx => ctx.db.get(orderId));
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'payment-stock-review', expectedRevision: order!.revision, expectedDue: 60000,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: 60000 }],
  });
  expect(opened.status).toBe('ready');
  if (opened.status !== 'ready') return;
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  const instruction = { ...attempt, load, legKey: 'card' };
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, instruction)).resolves.toMatchObject({ status: 'confirm_stock', shortages: [{ variantId, quantity: 2, onHand: 1 }] });
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...instruction, stockInHand: true })).resolves.toMatchObject({ status: 'confirm_stock' });
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...instruction, stockReview: [{ variantId, quantity: 1, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'confirm_stock' });
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...instruction, stockReview: [{ variantId, quantity: 2, onHandSeen: 1 }] })).resolves.toMatchObject({ status: 'instruct' });
  await expect(owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken', reference: 'sample authorization' })).resolves.toMatchObject({ status: 'recorded' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled', replayed: false });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled', replayed: true });
  const outcome = await t.run(async ctx => {
    const stock = (branch: typeof branchId) => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branch)).unique();
    return { selling: await stock(branchId), original: await stock(primary), movement: await ctx.db.query('stockMovements').withIndex('by_sourceKey', q => q.eq('sourceKey', `sale:${orderId}:${variantId}`)).unique() };
  });
  expect(outcome.selling).toMatchObject({ onHand: -1, needsRecount: true });
  expect(outcome.original).toMatchObject({ onHand: 12 });
  expect(outcome.movement).toMatchObject({ branchId, before: 1, after: -1, delta: -2 });
});

async function openRetailPayment(fixture: Awaited<ReturnType<typeof stockFixture>>, key: string, split = false) {
  const { t, owner, branchId, variantId, tillId, load } = fixture;
  const { orderId } = await owner.mutation(retail.add, {
    branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'retail-' + key,
  });
  const order = await t.run(ctx => ctx.db.get(orderId));
  const status = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'payment-' + key, expectedRevision: order!.revision, expectedDue: 60000,
    businessDate: resortTodayIso(), customers: [], vouchers: [],
    legs: split
      ? [{ key: 'card', method: 'card', amount: 30000 }, { key: 'cash', method: 'cash', amount: 30000 }]
      : [{ key: 'card', method: 'card', amount: 60000 }],
  });
  if (status.status !== 'ready') throw new Error(JSON.stringify(status));
  return { orderId, attempt: { attemptId: status.attempt.attemptId, ownerRevision: status.attempt.ownerRevision, tillId, tabKey } };
}

it('requires current selling-branch access for an authorized return and its payouts', async () => {
  const fixture = await stockFixture(8);
  const { t, owner, branchId, primary, load } = fixture;
  const { orderId, attempt } = await openRetailPayment(fixture, 'return-branch-scope');
  await owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' });
  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled' });
  const receipt = await owner.query(api.pos.orders.getOrder, { orderId });
  if (!receipt) throw new Error('Expected the settled receipt.');
  const identity = { email: 'return.branch@example.com', emailVerified: true, tokenIdentifier: 'retail-return-manager' };
  const grantId = await t.run(ctx => ctx.db.insert('staffGrants', {
    email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'manager', branchIds: [branchId],
    createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
  }));
  const manager = t.withIdentity(identity);
  const tillId = 'branch-return-desk';
  const returns = api.pos.commands.returnItems;
  const authorized = await manager.mutation(returns.authorize, {
    orderId, tillId, reason: 'Wrong size', clientKey: 'branch-return-request',
    expectedRevision: receipt.order.revision, expectedCorrectionRevision: receipt.paymentRecord.correctionRevision,
    parts: [{ kind: 'line', lineId: receipt.lines[0]._id, units: 1, disposition: 'sellable' }],
  });
  expect(authorized.status).toBe('authorized');
  await t.run(ctx => ctx.db.patch(grantId, { branchIds: [primary] }));
  const control = { returnId: authorized.returnId, tillId, operatorRevision: authorized.operatorRevision };
  await expect(manager.query(returns.get, { returnId: control.returnId })).resolves.toBeNull();
  await expect(manager.query(returns.get, { orderId, tillId })).rejects.toThrow('Order not found');
  await expect(manager.mutation(returns.claim, control)).rejects.toThrow('Return not found');
  await expect(manager.mutation(returns.recordPayout, { ...control, destinationKey: authorized.claims[0].key, outcome: 'given' }))
    .rejects.toThrow('Return not found');
  await expect(owner.query(returns.get, { returnId: control.returnId })).resolves.toMatchObject({ status: 'authorized' });
});

it('holds tracked stock before arming, excludes competing payment and transfers, and releases or consumes precisely', async () => {
  vi.useFakeTimers();
  const fixture = await stockFixture(2, Date.now() + 60 * 60_000);
  const { t, owner, branchId, variantId, load } = fixture;
  const first = await openRetailPayment(fixture, 'checkout-1', true);
  const second = await openRetailPayment(fixture, 'checkout-2');

  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...first.attempt, load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'instruct' });
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...second.attempt, load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'refused', code: 'stock_unavailable' });
  await expect(t.run(ctx => writeStockMovement(ctx, {
    branchId, variantId, delta: -1, kind: 'transfer_out', sourceKey: 'blocked-transfer', actor: 'stock',
  }))).rejects.toThrow('held for another order');

  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...first.attempt, legKey: 'card', outcome: 'declined' });
  expect(await t.run(ctx => ctx.db.query('stockReservations').take(1))).toMatchObject([{ state: 'active' }]);
  await expect(owner.mutation(payments.cancelPaymentAttempt.cancelPaymentAttempt, first.attempt))
    .resolves.toMatchObject({ status: 'cancelled' });
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...second.attempt, load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'instruct' });
  await expect(owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...second.attempt, legKey: 'card', outcome: 'taken' }))
    .resolves.toMatchObject({ status: 'recorded' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, second.attempt))
    .resolves.toMatchObject({ status: 'settled', replayed: false });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, second.attempt))
    .resolves.toMatchObject({ status: 'settled', replayed: true });
  const reservations = await t.run(ctx => ctx.db.query('stockReservations').take(3));
  expect(reservations).toMatchObject([
    { orderId: first.orderId, branchId, variantId, quantity: 2, state: 'released' },
    { orderId: second.orderId, branchId, variantId, quantity: 2, state: 'consumed' },
  ]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('won’t arm stock whose lots expire during the hold, and a paid sale after its hold expired finishes with an exception', async () => {
  vi.useFakeTimers();
  const near = await stockFixture(2, Date.now() + 5 * 60_000);
  const soon = await openRetailPayment(near, 'soon-expiring');
  await expect(near.owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...soon.attempt, load: near.load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'refused', code: 'STOCK_HOLD_LOT_EXPIRY', message: expect.stringContaining('ten-minute checkout hold') });
  expect(await near.t.run(ctx => ctx.db.query('stockReservations').take(1))).toEqual([]);
  const expectedExpiry = Date.now() + 10 * 60_000;
  await near.t.run(ctx => writeStockMovement(ctx, {
    branchId: near.branchId, variantId: near.variantId, delta: 2, kind: 'lot_adjustment',
    sourceKey: 'later-expiry', actor: 'stock', lotReceipt: { code: 'later-expiry', expiresAt: expectedExpiry + 10 * 60_000 },
  }));
  await expect(near.owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...soon.attempt, load: near.load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'instruct', leg: { stockHoldUntil: expectedExpiry } });
  expect(await near.t.run(ctx => ctx.db.query('stockReservations').take(1))).toMatchObject([{ expiresAt: expectedExpiry }]);
  await near.t.finishAllScheduledFunctions(vi.runAllTimers);

  const fixture = await stockFixture(2);
  const { t, owner, branchId, variantId, load } = fixture;
  const opened = await openRetailPayment(fixture, 'expired-protection');
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...opened.attempt, load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'instruct' });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  await t.run(ctx => writeStockMovement(ctx, {
    branchId, variantId, delta: -2, kind: 'transfer_out', sourceKey: 'after-hold-expiry', actor: 'stock',
  }));
  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...opened.attempt, legKey: 'card', outcome: 'taken' });
  // The expired hold no longer protects anything: the money is in, so the sale finishes short and says so.
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, opened.attempt))
    .resolves.toMatchObject({ status: 'settled' });
  expect(await t.run(ctx => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
    q.eq('variantId', variantId).eq('branchId', branchId)).unique())).toMatchObject({ onHand: -2 });
  expect(await t.run(ctx => ctx.db.query('stockExceptions').collect())).toMatchObject([
    { branchId, variantId, orderId: opened.orderId, kind: 'oversold', quantity: 2, sellableSeen: 0, status: 'open' },
  ]);
});

it('settles explicitly packed lots by row and rejects returning the package with the standalone lot', async () => {
  const { t, owner, branchId, primary, variantId, tillId, load } = await stockFixture(3, Date.now() + 3_600_000);
  const { orderId, lineId } = await owner.mutation(retail.add, {
    branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'packed-product-add',
  });
  const packageLine = await t.run(async ctx => {
    const now = Date.now();
    await writeStockMovement(ctx, {
      branchId, variantId, delta: 1, kind: 'opening', sourceKey: 'packed-second-lot', actor: 'seed',
      lotReceipt: { code: '2026-B', expiresAt: now + 7_200_000 },
    });
    const settings = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(settings._id, { saleSwitches: { ...settings.saleSwitches, mixedPackages: 'everyone' } });
    const customerId = await ctx.db.insert('customers', { name: 'Packing guest', createdAt: now, updatedAt: now, createdBy: 'seed' });
    const packageId = await ctx.db.insert('packages', { name: 'Packed gift', status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Packed gift', price: 30000, validityDays: 180, allowTransfer: false,
      contents: [{ kind: 'product', contentKey: 'pouch', variantId, units: 1 }], estimatedSplit: [],
    });
    await ctx.db.patch(packageId, { currentVersionId: packageVersionId });
    const id = await ctx.db.insert('orderLines', {
      orderId, kind: 'package', packageVersionId, name: 'Packed gift', currency: 'THB', qty: 1,
      unitPrice: 30000, catalogUnitPrice: 30000, createdAt: now,
    });
    await ctx.db.patch(orderId, { customerId, due: 60000 });
    return id;
  });
  const orders = api.pos.orders;
  const options = (await owner.query(orders.packedLotOptions, { lineId }))!;
  const early = options.parts[0].lots.find(lot => lot.code === '2026-A')!;
  const late = options.parts[0].lots.find(lot => lot.code === '2026-B')!;
  const identity = { email: 'packing-other@example.com', tokenIdentifier: 'packing-other', emailVerified: true };
  await t.run(ctx => ctx.db.insert('staffGrants', {
    role: 'manager', branchIds: [primary], email: identity.email, tokenIdentifier: identity.tokenIdentifier,
    createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
  }));
  const outsider = t.withIdentity(identity);
  await expect(outsider.query(orders.packedLotOptions, { lineId })).resolves.toBeNull();
  await expect(outsider.mutation(orders.savePackedLots, { lineId, expectedRevision: options.revision, parts: [] })).rejects.toThrow('Order not found');
  const packed = (lotId: typeof early.lotId) => [{ lotId, quantity: 1 }];
  const otherIdentity = { email: 'packing-peer@example.com', tokenIdentifier: 'packing-peer', emailVerified: true };
  await t.run(ctx => ctx.db.insert('staffGrants', {
    role: 'manager', branchIds: [branchId], email: otherIdentity.email, tokenIdentifier: otherIdentity.tokenIdentifier,
    createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
  }));
  const peer = t.withIdentity(otherIdentity);
  const peerDraft = (await peer.query(orders.packedLotOptions, { lineId }))!;
  await owner.mutation(orders.savePackedLots, {
    lineId, expectedRevision: options.revision, parts: [{ contentKey: 'product', allocations: packed(late.lotId) }],
  });
  await expect(peer.mutation(orders.savePackedLots, {
    lineId, expectedRevision: peerDraft.revision, parts: [{ contentKey: 'product', allocations: packed(early.lotId) }],
  })).rejects.toThrow('This order changed');
  await expect(peer.query(orders.packedLotOptions, { lineId })).resolves.toMatchObject({
    packing: [{ contentKey: 'product', allocations: packed(late.lotId) }],
  });
  const packageOptions = (await owner.query(orders.packedLotOptions, { lineId: packageLine }))!;
  await owner.mutation(orders.savePackedLots, {
    lineId: packageLine, expectedRevision: packageOptions.revision, parts: [{ contentKey: 'pouch', allocations: packed(early.lotId) }],
  });
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'packed-payment', expectedRevision: order.revision, expectedDue: 60000,
    businessDate: resortTodayIso(), customers: [{ customerId: order.customerId!, revision: 0 }], vouchers: [], legs: [{ key: 'card', method: 'card', amount: 60000 }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  await expect(owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' }))
    .resolves.toMatchObject({ status: 'instruct' });
  await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
  await expect(owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled' });

  const paid = (await owner.query(orders.getOrder, { orderId }))!;
  expect(paid.lines.find(line => line._id === lineId)?.saleSnapshot?.contents[0].packedLots).toEqual(packed(late.lotId));
  expect(paid.lines.find(line => line._id === packageLine)?.saleSnapshot?.contents[0].packedLots).toEqual(packed(early.lotId));
  const returns = payments.returnItems;
  const [productLots, packageLots] = await owner.query(returns.lots, {
    orderId, parts: [{ lineId }, { lineId: packageLine, contentKey: 'pouch' }],
  });
  expect(productLots).toMatchObject({ packed: true, lots: [{ code: '2026-B', quantity: 1 }] });
  expect(packageLots).toMatchObject({ packed: true, lots: [{ code: '2026-A', quantity: 1 }] });
  const part = { kind: 'content', lineId: packageLine, contentKey: 'pouch', units: 1, disposition: 'sellable' } as const;
  const selection = { orderId, tillId, reason: 'Wrong product', clientKey: 'packed-return-preview',
    expectedRevision: paid.order.revision, expectedCorrectionRevision: paid.paymentRecord.correctionRevision };
  await expect(owner.query(returns.preview, { ...selection, parts: [{ ...part, lotAllocations: packed(late.lotId) }] }))
    .rejects.toThrow('exceeds the original stock movement');
  const correct = { ...selection, parts: [{ ...part, lotAllocations: packed(early.lotId) }] };
  await expect(owner.query(returns.preview, correct)).resolves.toMatchObject({ amount: 30000 });
  await expect(owner.query(returns.preview, {
    ...selection, parts: [{ ...part, disposition: 'damaged', lotAllocations: packed(late.lotId) }],
  })).rejects.toThrow('exceeds the original stock movement');
  const authorized = await owner.mutation(returns.authorize, correct);
  expect(authorized.status).toBe('authorized');
  const destination = { returnId: authorized.returnId, tillId, operatorRevision: authorized.operatorRevision, destinationKey: authorized.claims[0].key };
  expect(authorized.claims[0].state).toBe('instructed');
  await expect(owner.mutation(returns.recordPayout, { ...destination, outcome: 'given' }))
    .resolves.toMatchObject({ status: 'completed' });
  expect((await t.run(ctx => ctx.db.get(packageLine)))?.saleSnapshot?.contents[0].returnedPackedLots).toEqual(packed(early.lotId));
  expect(await owner.query(returns.lots, { orderId, parts: [{ lineId }] }))
    .toMatchObject([{ packed: true, lots: [{ code: '2026-B', quantity: 1 }] }]);
}, 20_000);

it('reads available lots once for twenty packed components sharing one variant', async () => {
  const { t, owner, branchId, variantId } = await stockFixture(1, Date.now() + 3_600_000);
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'pack-budget-cart' });
  const lineId = await t.run(async ctx => {
    const now = Date.now();
    for (let index = 0; index < 40; index++) {
      const code = 'budget-lot-' + index;
      const expiresAt = now + 3_600_000 + index;
      const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt });
      await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: 1, inStock: true, revision: 1 });
    }
    const stock = (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
      q.eq('variantId', variantId).eq('branchId', branchId)).unique())!;
    await ctx.db.patch(stock._id, { onHand: 41 });
    const packageId = await ctx.db.insert('packages', { name: 'Packing budget', status: 'active', sort: 0, revision: 0 });
    const packageVersionId = await ctx.db.insert('packageVersions', {
      packageId, version: 1, name: 'Packing budget', price: 30000, validityDays: 180, allowTransfer: false, estimatedSplit: [],
      contents: Array.from({ length: 20 }, (_, index) => ({ kind: 'product' as const, contentKey: 'item-' + index, variantId, units: 1 })),
    });
    return ctx.db.insert('orderLines', {
      orderId, kind: 'package', packageVersionId, name: 'Packing budget', currency: 'THB', qty: 1,
      unitPrice: 30000, catalogUnitPrice: 30000, createdAt: now,
    });
  });
  const documents = vi.spyOn(ReadBudget.prototype, 'document');
  const ranges = vi.spyOn(ReadBudget.prototype, 'range');
  try {
    const options = (await owner.query(api.pos.orders.packedLotOptions, { lineId }))!;
    expect(options.parts).toHaveLength(20);
    expect(options.parts.every(part => part.lots.length === 41)).toBe(true);
    expect(documents.mock.calls.length).toBeLessThan(100);
    expect(ranges.mock.calls.length).toBeLessThan(60);
    documents.mockClear();
    ranges.mockClear();
    await owner.mutation(api.pos.orders.savePackedLots, {
      lineId, expectedRevision: options.revision, parts: options.parts.map((part, index) => ({
        contentKey: part.contentKey, allocations: [{ lotId: part.lots[index].lotId, quantity: 1 }],
      })),
    });
    expect(documents.mock.calls.length).toBeLessThan(55);
    expect(ranges.mock.calls.length).toBeLessThan(15);
  } finally {
    documents.mockRestore();
    ranges.mockRestore();
  }
}, 20_000);

it('links the payer when a product addition starts the order, and refuses archived or merged payers', { timeout: 30_000 }, async () => {
  const { t, owner, branchId, variantId } = await stockFixture(8);
  const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Payer' });
  const args = { branchId, variantId, quantity: 1, expectedPrice: 30000, customerId, clientKey: 'retail-payer-key-0001' };
  const { orderId } = await owner.mutation(retail.add, args);
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ customerId });
  // The same key with a different payer is a different request.
  await expect(owner.mutation(retail.add, { ...args, customerId: await owner.mutation(api.pos.customers.createCustomer, { name: 'Other' }) })).rejects.toThrow('changed product or quantity');
  const archived = await owner.mutation(api.pos.customers.createCustomer, { name: 'Gone' });
  await owner.mutation(api.pos.customers.setCustomerArchived, { customerId: archived, archived: true, expectedRevision: 0 });
  await expect(owner.mutation(retail.add, { ...args, customerId: archived, clientKey: 'retail-payer-key-0002' })).rejects.toThrow('Restore this customer');
  const source = await owner.mutation(api.pos.customers.createCustomer, { name: 'Dup' });
  await owner.mutation(api.pos.customers.mergeCustomers, { sourceId: source, destinationId: customerId, sourceRevision: 0, destinationRevision: 0, reason: 'Same guest', idempotencyKey: 'merge-key-retail' });
  await expect(owner.mutation(retail.add, { ...args, customerId: source, clientKey: 'retail-payer-key-0003' })).rejects.toThrow('merged');
  expect(await t.run(ctx => ctx.db.query('orders').collect())).toHaveLength(1);
});

it('replays a key stored before payers existed, and keeps the original fingerprint without a payer', async () => {
  const { t, owner, branchId, variantId } = await stockFixture(8);
  const args = { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'retail-legacy-key-0001' };
  const first = await owner.mutation(retail.add, args);
  const stored = await t.run(ctx => ctx.db.query('retailCartAdds').collect());
  expect(stored.map(row => row.fingerprint)).toEqual([JSON.stringify([branchId, null, variantId, 1, 30000])]);
  // A pre-deploy row (same five fields) replays to its original order and line.
  await t.run(ctx => ctx.db.patch(stored[0]._id, { fingerprint: JSON.stringify([branchId, null, variantId, 1, 30000]) }));
  await expect(owner.mutation(retail.add, args)).resolves.toEqual(first);
});

async function pay(fixture: Awaited<ReturnType<typeof stockFixture>>, id: Id<'orders'>, due: number, key: string) {
  const { t, owner, load, tillId } = fixture;
  const order = await t.run(ctx => ctx.db.get(id));
  const opened = await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId: id, tillId, tabKey, load, clientKey: key, expectedRevision: order!.revision, expectedDue: due,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: due ? [{ key: 'card', method: 'card', amount: due }] : [],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
  if (due) {
    expect(await owner.mutation(payments.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' })).toMatchObject({ status: 'instruct' });
    await owner.mutation(payments.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
  }
  expect(await owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).toMatchObject({ status: 'settled' });
  expect(await owner.mutation(payments.settleOrder.settlePaymentAttempt, attempt)).toMatchObject({ status: 'settled', replayed: true });
}

it.each([false, true])('uses exempt VAT on draft and paid fixed products (preexisting line: %s)', async preexisting => {
  const fixture = await stockFixture(1);
  const { t, owner, branchId, variantId } = fixture;
  const add = () => owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000, clientKey: 'exempt-fixed-product' });
  const earlier = preexisting ? await add() : null;
  const product = (await t.run(ctx => ctx.db.get(variantId)))!.productId;
  await t.run(ctx => ctx.db.patch(product, { vatProfile: 'exempt' }));
  const { orderId, lineId } = earlier ?? await add();
  await owner.mutation(payments.overrideLinePrice.overrideLinePrice, { lineId, price: 25000, note: 'Audited floor sample price' });
  await owner.mutation(payments.addItem.addItem, { orderId, item: { kind: 'extra', name: 'Gift wrapping', price: 10700 } });
  const query = () => owner.query(api.pos.orders.getOrder, { orderId });
  await expect(query()).resolves.toMatchObject({ totals: { vat: 700, due: 35700 }, lines: [{ priceOverride: { price: 25000 } }, {}] });
  const clientId = 'vat-display-checkout';
  const link = await owner.mutation(api.pos.displays.createPairLink, { clientId });
  const display = await t.mutation(api.pos.displays.claimLink, { secret: link.secret });
  if (!display.ok) throw new Error('Expected paired display');
  await owner.mutation(api.pos.displays.showOrder, { clientId, orderId });
  const displayView = () => t.query(api.pos.displays.current, { token: display.token });
  await expect(displayView()).resolves.toMatchObject({ state: 'order', vat: 700, due: 35700 });
  await pay(fixture, orderId, 35700, 'exempt-fixed-payment');
  await t.run(ctx => ctx.db.patch(product, { vatProfile: 'standard' }));
  await expect(query()).resolves.toMatchObject({ totals: { vat: 700, due: 35700 }, lines: [{ saleSnapshot: { vatBase: 0 } }, {}] });
});

it('rejects manager requests for fixed deposit adjustments and pickup price overrides', async () => {
  const fixture = await stockFixture(1);
  const { t, owner, branchId, variantId } = fixture;
  const offer = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Standard finish costs the minimum.' };
  const identity = { email: 'range.cashier@example.com', emailVerified: true, tokenIdentifier: 'range-request-cashier' };
  await t.run(async ctx => {
    await ctx.db.patch(variantId, { rangedPrice: offer });
    await ctx.db.insert('staffGrants', {
      email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'cashier', branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
    });
  });
  const cashier = t.withIdentity(identity);
  const { lineId, orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000,
    acceptedRange: offer, pickupBy: Date.now() + 86400000, clientKey: 'approval-range-deposit' });
  const discount = { kind: 'discount' as const, lineId, discount: { type: 'amount' as const, value: 10000 } };
  const price = { kind: 'customPrice' as const, action: 'overrideLinePrice' as const, lineId, price: 20000, note: 'Price change' };
  const approve = api.pos.staffApprovals.create;
  await expect(cashier.mutation(approve, { orderId, payload: discount, reason: 'Review discount' })).rejects.toThrow('Review a new offer');
  await expect(cashier.mutation(approve, { orderId, payload: price, reason: 'Review price' })).rejects.toThrow('Use the agreed range');
  await pay(fixture, orderId, 10000, 'approval-pay-deposit');
  const balanceId = await owner.mutation(retail.quotePickup, { branchId, lineId, unitPrice: 30000, reason: 'Standard finish.' });
  const balanceLineId = (await t.run(ctx => ctx.db.get(lineId)))!.rangeBalanceLineId!;
  for (const proposedPrice of [20000, null]) {
    await expect(cashier.mutation(approve, { orderId: balanceId, payload: { ...price, lineId: balanceLineId, price: proposedPrice }, reason: 'Review price' }))
      .rejects.toThrow('Use the agreed range');
  }
  await expect(cashier.mutation(approve, { orderId: balanceId, payload: { ...discount, lineId: balanceLineId }, reason: 'Review discount' }))
    .resolves.toMatchObject({ status: 'pending' });
});

it('collects only the disclosed deposit, reserves both bottles, then settles and consumes the hold once', async () => {
  const fixture = await stockFixture(2);
  const { t, owner, branchId, variantId, tillId } = fixture;
  const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Premium finish costs ฿400.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: range }));
  const args = { branchId, variantId, quantity: 2, expectedPrice: 30000, clientKey: 'range-cart-example-01', pickupBy: Date.now() + 86400000 };
  await expect(owner.mutation(retail.add, args)).rejects.toThrow('Review the current range');
  const { lineId, orderId } = await owner.mutation(retail.add, { ...args, acceptedRange: range });
  await expect(owner.mutation(retail.add, { ...args, acceptedRange: range, clientKey: 'range-second-buyer' })).rejects.toThrow();
  const fixed = await t.run(async ctx => {
    const variant = (await ctx.db.get(variantId))!;
    const id = await ctx.db.insert('productVariants', { productId: variant.productId, label: 'Travel soap', price: 15000,
      status: 'active', revision: 0, optionValueIds: [], productName: 'Travel soap', productStatus: 'active', searchText: 'Travel soap' });
    await writeStockMovement(ctx, { branchId, variantId: id, delta: 1, kind: 'opening', sourceKey: 'soap-stock', actor: 'owner' });
    return id;
  });
  await owner.mutation(retail.add, { orderId, branchId, variantId: fixed, quantity: 1, expectedPrice: 15000, clientKey: 'fixed-soap-mixed-sale' });
  await pay(fixture, orderId, 35000, 'range-deposit-payment');
  const saleProjection = (id: typeof orderId) => t.run(async ctx => projectOrderSale(await ctx.db.query('orderLines')
    .withIndex('by_orderId', q => q.eq('orderId', id)).collect()));
  expect(await saleProjection(orderId)).toMatchObject({ saleValue: 15000, vatBase: 35000, vat: 2290 });
  const day = resortTodayIso();
  const report = await t.run(ctx => readMarketingReport(ctx, { from: day, to: day, basis: 'cash' }));
  expect(report.sales.find(sale => sale.id === orderId)).toMatchObject({ paid: true, paidDay: day, collected: 35000, saleValue: 15000 });
  const stock = () => t.run(ctx => ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique());
  expect((await stock())?.onHand).toBe(2);
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: { ...range, conditions: 'New catalog terms.' } }));
  const quote = { lineId, branchId, unitPrice: 40000, reason: 'Premium finish' };
  await expect(owner.mutation(retail.quotePickup, { ...quote, unitPrice: 55000 })).rejects.toThrow('inside the agreed range');
  const balanceId = await owner.mutation(retail.quotePickup, quote);
  expect(await owner.mutation(retail.quotePickup, quote)).toBe(balanceId);
  await pay(fixture, balanceId, 60000, 'range-balance-payment');
  expect(await saleProjection(balanceId)).toMatchObject({ saleValue: 80000, vatBase: 60000, vat: 3925 });
  expect((await stock())?.onHand).toBe(0);
  const source = (await t.run(ctx => ctx.db.get(lineId)))!;
  expect(source.retailRangeState).toBe('fulfilled');
  const returns = payments.returnItems;
  const balance = (await owner.query(api.pos.orders.getOrder, { orderId: balanceId }))!;
  const selection = { orderId: balanceId, tillId, reason: 'One bottle returned', clientKey: 'range-return-one-bottle',
    expectedRevision: balance.order.revision, expectedCorrectionRevision: balance.paymentRecord.correctionRevision,
    parts: [{ kind: 'line' as const, lineId: source.rangeBalanceLineId!, units: 1, disposition: 'sellable' as const }] };
  expect(await owner.query(returns.preview, selection)).toMatchObject({ amount: 30000 });
  const authorized = await owner.mutation(returns.authorize, selection);
  await owner.mutation(returns.recordPayout, { returnId: authorized.returnId, tillId, operatorRevision: authorized.operatorRevision,
    destinationKey: authorized.claims[0].key, outcome: 'given' });
  const afterReturn = await t.run(ctx => readMarketingReport(ctx, { from: day, to: day, basis: 'cash' }));
  expect(afterReturn.sales.find(sale => sale.id === balanceId)).toMatchObject({
    vat: 3925, refundedVatBase: 30000, refundedVat: 1962,
  });
  expect(afterReturn.sales.find(sale => sale.id === orderId)).not.toHaveProperty('refundedVat');
  const depositReceipt = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  expect(await owner.query(returns.preview, { orderId, tillId, reason: 'Return deposit for the returned bottle', clientKey: 'range-return-advance',
    expectedRevision: depositReceipt.order.revision, expectedCorrectionRevision: depositReceipt.paymentRecord.correctionRevision,
    parts: [{ kind: 'line', lineId, units: 1 }] })).toMatchObject({ amount: 10000 });
});

it.each([
  { byBusiness: true, policy: 'Guest cancellations forfeit half the deposit.', refund: 10000 },
  { byBusiness: false, policy: undefined, refund: 10000 },
  { byBusiness: false, policy: 'Guest cancellations forfeit half the deposit.', refund: 5000 },
])('releases a cancelled pickup and refunds the documented amount ($byBusiness / $refund)', async ({ byBusiness, policy, refund }) => {
  vi.useFakeTimers();
  const fixture = await stockFixture(1);
  const { t, owner, variantId, branchId, tillId } = fixture;
  const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Price depends on finish.', cancellationPolicy: policy };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: range }));
  const { lineId, orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000,
    acceptedRange: range, pickupBy: Date.now() + 86400000, clientKey: 'cancel-range-one' });
  await pay(fixture, orderId, 10000, 'pay-cancel-range-one');
  const cancel = { branchId, lineId, reason: 'Pickup cancelled before collection', byBusiness, refundDue: refund };
  if (byBusiness || !policy) await expect(owner.mutation(retail.cancelPickup, { ...cancel, refundDue: 1 })).rejects.toThrow('full deposit');
  expect(await owner.mutation(retail.cancelPickup, cancel)).toBe(orderId);
  expect(await owner.mutation(retail.cancelPickup, cancel)).toBe(orderId);
  const receipt = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const part = { orderId, tillId, reason: cancel.reason, clientKey: 'refund-cancelled-range',
    expectedRevision: receipt.order.revision, expectedCorrectionRevision: receipt.paymentRecord.correctionRevision,
    parts: [{ kind: 'line' as const, lineId, units: 1 }] };
  const returns = payments.returnItems;
  expect(await owner.query(returns.preview, part)).toMatchObject({ amount: refund });
  const authorization = await owner.mutation(returns.authorize, part);
  const saleDay = resortTodayIso();
  const report = (day: string, basis: 'cash' | 'cohort' = 'cash') =>
    t.run(ctx => readMarketingReport(ctx, { from: day, to: day, basis }));
  const originalSale = (await report(saleDay)).sales.find(sale => sale.id === orderId);
  expect(originalSale).toMatchObject({ paid: false, collected: 10000, saleValue: 0, vatBase: 10000, vat: 654 });
  expect(originalSale).not.toHaveProperty('paidDay');
  vi.setSystemTime(Date.now() + 86400000);
  expect(await owner.mutation(returns.recordPayout, { returnId: authorization.returnId, tillId, operatorRevision: authorization.operatorRevision,
    destinationKey: authorization.claims[0].key, outcome: 'given' })).toMatchObject({ status: 'completed' });
  const refundDay = resortTodayIso();
  const refundReport = await report(refundDay);
  const refundTax = { refundedVatBase: refund, refundedVat: refund === 10000 ? 654 : 327 };
  expect(refundReport.sales.find(sale => sale.id === orderId)).toMatchObject(refundTax);
  expect(refundReport.events).toContainEqual({ saleId: orderId, day: refundDay, kind: 'refund', amount: refund });
  expect((await report(saleDay)).sales.find(sale => sale.id === orderId)).toEqual({ ...originalSale, refunded: refund });
  expect((await report(saleDay, 'cohort')).sales.find(sale => sale.id === orderId)).toMatchObject(refundTax);
  expect((await owner.query(api.pos.orders.getOrder, { orderId }))?.totals).toMatchObject({ vat: 654 });
  const list = await owner.query(retail.pickups, { branchId, state: 'cancelled', paginationOpts: { numItems: 10, cursor: null } });
  expect(list.page).toMatchObject([{ id: lineId, refundDue: 0 }]);
  expect(await t.run(ctx => ctx.db.query('stockReservations').collect())).toMatchObject([{ state: 'released' }]);
});

it('requires fresh review when only the pricing condition changes before money is taken', async () => {
  const { t, owner, variantId, branchId, tillId, load } = await stockFixture(1);
  const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Price depends on size.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: range }));
  const { orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000,
    acceptedRange: range, pickupBy: Date.now() + 86400000, clientKey: 'range-stale-offer-cart' });
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: { ...range, conditions: 'Price depends on engraving.' } }));
  const order = (await t.run(ctx => ctx.db.get(orderId)))!;
  expect(await owner.mutation(payments.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey, load, clientKey: 'range-stale-offer-payment', expectedRevision: order.revision, expectedDue: 10000,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: 10000 }],
  })).toMatchObject({ status: 'refused' });
});

it.each([0, 15000])('keeps a surplus on its deposit receipt with %i of other goods due', async fixed => {
  const fixture = await stockFixture(1);
  const { t, owner, branchId, variantId } = fixture;
  const offer = { minimum: 30000, maximum: 50000, deposit: 30000, conditions: 'Standard finish costs the minimum.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: offer }));
  const { lineId, orderId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000,
    acceptedRange: offer, acceptedLocale: 'th', pickupBy: Date.now() + 86400000, clientKey: 'discounted-range-cart' });
  await pay(fixture, orderId, 30000, 'collect-full-range-deposit');
  const balanceId = await owner.mutation(retail.quotePickup, { branchId, lineId, unitPrice: 30000, reason: 'Standard finish.' });
  const source = (await t.run(ctx => ctx.db.get(lineId)))!;
  expect(source.retailRange?.disclosedCancellation).toContain('มัดจำ');
  await owner.mutation(payments.updateLine.updateLine, { lineId: source.rangeBalanceLineId!, discount: { type: 'amount', value: 10000 } });
  if (fixed) await owner.mutation(payments.addItem.addItem, { orderId: balanceId, item: { kind: 'extra', name: 'Gift wrapping', price: fixed } });
  expect((await t.run(ctx => ctx.db.get(balanceId)))?.due).toBe(fixed);
  const depositReceiptNumber = (await t.run(ctx => ctx.db.get(orderId)))!.receiptNumber;
  const settlementView = () => owner.query(api.pos.orders.getOrder, { orderId: balanceId, view: 'checkout' });
  const surplusSummary = { _id: source.rangeBalanceLineId, depositSurplus: 10000, depositReceiptNumber };
  expect((await settlementView())?.lines).toEqual(expect.arrayContaining([expect.objectContaining(surplusSummary)]));
  const clientId = 'surplus-display-checkout';
  const link = await owner.mutation(api.pos.displays.createPairLink, { clientId });
  const display = await t.mutation(api.pos.displays.claimLink, { secret: link.secret });
  if (!display.ok) throw new Error('Expected paired display');
  await owner.mutation(api.pos.displays.showOrder, { clientId, orderId: balanceId });
  const displayView = await t.query(api.pos.displays.current, { token: display.token });
  expect(displayView).toMatchObject({
    state: 'order', deposit: 20000, due: fixed,
    lines: [{ deposit: 20000, depositSurplus: 10000 }, ...(fixed ? [{ name: 'Gift wrapping', deposit: 0, total: fixed }] : [])],
  });
  await pay(fixture, balanceId, fixed, 'close-discounted-balance');
  const day = resortTodayIso();
  const report = await t.run(ctx => readMarketingReport(ctx, { from: day, to: day, basis: 'cash' }));
  expect(report.sales.find(sale => sale.id === balanceId)).toMatchObject({
    paid: true, paidDay: day, settlementDay: day, collected: fixed, saleValue: 20000 + fixed,
  });
  expect(report.events.filter(event => event.saleId === balanceId).map(event => event.amount)).toEqual(fixed ? [fixed] : []);
  expect(await t.run(ctx => ctx.db.get(source.rangeBalanceLineId!))).toMatchObject({ saleSnapshot: { paidShare: 0 } });
  expect(await t.run(ctx => ctx.db.get(lineId))).toMatchObject({ retailRangeState: 'fulfilled', rangeSurplus: 10000 });
  const pickups = await owner.query(retail.pickups, { branchId, state: 'fulfilled', paginationOpts: { numItems: 10, cursor: null } });
  expect(pickups.page).toMatchObject([{ id: lineId, refundDue: 10000 }]);
  const receipt = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  const refund = await owner.mutation(payments.returnItems.authorize, { orderId, tillId: fixture.tillId,
    expectedRevision: receipt.order.revision, expectedCorrectionRevision: receipt.paymentRecord.correctionRevision,
    clientKey: 'refund-original-deposit-surplus', reason: 'Deposit exceeds the discounted price', parts: [{ kind: 'line', lineId, units: 1 }] });
  expect(refund.claims[0].amount).toBe(10000);
  await owner.mutation(payments.returnItems.recordPayout, { returnId: refund.returnId, tillId: fixture.tillId,
    operatorRevision: refund.operatorRevision, destinationKey: refund.claims[0].key, outcome: 'given' });
  expect((await owner.query(retail.pickups, { branchId, state: 'fulfilled', paginationOpts: { numItems: 10, cursor: null } })).page)
    .toMatchObject([{ id: lineId, refundDue: 0 }]);
  expect((await settlementView())?.lines).toEqual(expect.arrayContaining([expect.objectContaining(surplusSummary)]));
});

it('reserves only stock whose shelf life covers the agreed pickup deadline', async () => {
  const now = Date.now();
  const { owner, t, branchId, variantId } = await stockFixture(1, now + 86400000);
  const offer = { minimum: 30000, maximum: 60000, deposit: 15000, conditions: 'Price depends on the finish.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: offer }));
  const args = { branchId, variantId, quantity: 1, expectedPrice: 30000, acceptedRange: offer, clientKey: 'range-perishable' };
  await expect(owner.mutation(retail.add, { ...args, pickupBy: now + 2 * 86400000 })).rejects.toThrow('stock');
  await owner.mutation(retail.add, { ...args, pickupBy: now + 1800000 });
  expect(await t.run(ctx => ctx.db.query('stockReservations').collect())).toHaveLength(1);
});

it('voids a deposit marked received by mistake and releases the reserved product without a payout', async () => {
  const fixture = await stockFixture(1);
  const { t, owner, branchId, variantId } = fixture;
  const offer = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Finish determines the price.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: offer }));
  const { orderId, lineId } = await owner.mutation(retail.add, { branchId, variantId, quantity: 1, expectedPrice: 30000,
    acceptedRange: offer, pickupBy: Date.now() + 86400000, clientKey: 'void-range-cart-at-register' });
  await pay(fixture, orderId, 10000, 'incorrectly-received-deposit');
  const receipt = (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  await owner.mutation(payments.voidUnreceivedOrder.voidUnreceivedOrder, {
    orderId, reason: 'The terminal did not collect the payment', idempotencyKey: 'void-range-deposit',
    expectedCorrectionRevision: receipt.paymentRecord.correctionRevision,
  });
  expect(await t.run(ctx => ctx.db.get(lineId))).toMatchObject({ retailRangeState: 'cancelled' });
  expect(await t.run(ctx => ctx.db.query('stockReservations').collect())).toMatchObject([{ state: 'released' }]);
  expect(await t.run(ctx => ctx.db.query('returnPayouts').collect())).toHaveLength(0);
});

it('keeps a standalone deposit at its branch and lets that branch quote a past-day pickup', async () => {
  const fixture = await stockFixture(2);
  const { t, owner, branchId, primary, variantId } = fixture;
  const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Premium finish.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: range }));
  const { orderId, lineId } = await owner.mutation(retail.add, {
    branchId, variantId, quantity: 1, expectedPrice: 30000, acceptedRange: range,
    pickupBy: Date.now() + 2 * 86400000, clientKey: 'standalone-branch-deposit',
  });
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ stockBranchId: branchId });
  await t.run(ctx => ctx.db.patch(orderId, { stockBranchId: undefined }));
  await pay(fixture, orderId, 10000, 'standalone-branch-deposit-pay');
  expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ status: 'paid', stockBranchId: branchId });

  async function cashierAt(assignedBranch: typeof branchId, name: string) {
    const identity = { email: name + '@example.com', emailVerified: true, tokenIdentifier: name };
    await t.run(ctx => ctx.db.insert('staffGrants', {
      email: identity.email, role: 'cashier', tokenIdentifier: identity.tokenIdentifier, branchIds: [assignedBranch],
      createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'stockowner@example.com',
    }));
    return t.withIdentity(identity);
  }
  const cashier = await cashierAt(branchId, 'pickup-cashier');
  const other = await cashierAt(primary, 'other-pickup-cashier');
  // Legacy paid deposits had no stock branch, and yesterday's receipt is outside cashier recall.
  await t.run(ctx => ctx.db.patch(orderId, { stockBranchId: undefined, paymentEffectiveAt: Date.now() - 86400000 }));
  const list = { branchId, state: 'reserved' as const, paginationOpts: { numItems: 10, cursor: null } };
  const quote = { branchId, lineId, unitPrice: 40000, reason: 'Premium finish' };
  expect(await cashier.query(api.pos.orders.getOrder, { orderId })).toBeNull();
  expect(await cashier.query(retail.pickups, list)).toMatchObject({ page: [{ id: lineId, canOpenDeposit: false, canQuote: true }] });
  await expect(other.query(retail.pickups, list)).rejects.toThrow();
  await expect(other.mutation(retail.quotePickup, quote)).rejects.toThrow();
  await expect(cashier.mutation(retail.cancelPickup, {
    branchId, lineId, byBusiness: true, refundDue: 10000, reason: 'Pickup cancelled',
  })).rejects.toThrow('Ask a manager');
  const balanceId = await cashier.mutation(retail.quotePickup, quote);
  expect(await cashier.query(api.pos.orders.getOrder, { orderId: balanceId })).toMatchObject({ order: { stockBranchId: branchId } });
  await pay(fixture, balanceId, 30000, 'past-day-pickup-balance-pay');
});

it('refuses an expired quote replay and lets staff remove its unpaid line and cancel', async () => {
  const fixture = await stockFixture(2);
  const { t, owner, branchId, primary, variantId } = fixture;
  const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Premium finish.' };
  await t.run(ctx => ctx.db.patch(variantId, { rangedPrice: range }));
  const { orderId, lineId } = await owner.mutation(retail.add, {
    branchId, variantId, quantity: 1, expectedPrice: 30000, acceptedRange: range,
    pickupBy: Date.now() + 2 * 86400000, clientKey: 'expiring-pickup-deposit',
  });
  await pay(fixture, orderId, 10000, 'expiring-pickup-deposit-pay');
  const quote = { branchId, lineId, unitPrice: 40000, reason: 'Premium finish' };
  const source = (await t.run(ctx => ctx.db.get(lineId)))!;
  const holdId = source.retailRange!.reservationId;
  await t.run(ctx => ctx.db.patch(orderId, { stockBranchId: primary }));
  await expect(owner.mutation(retail.quotePickup, quote)).rejects.toThrow('Choose a paid reservation');
  await t.run(async ctx => {
    await ctx.db.patch(orderId, { stockBranchId: branchId });
    await ctx.db.patch(holdId, { branchId: primary });
  });
  await expect(owner.mutation(retail.quotePickup, quote)).rejects.toThrow('hold expired or is unavailable');
  await t.run(ctx => ctx.db.patch(holdId, { branchId }));
  const balanceId = await owner.mutation(retail.quotePickup, quote);
  const balanceLineId = (await t.run(ctx => ctx.db.get(lineId)))!.rangeBalanceLineId!;
  const expiresAt = Date.now() - 1;
  await t.run(ctx => ctx.db.patch(holdId, { expiresAt }));

  const list = { branchId, paginationOpts: { numItems: 10, cursor: null } };
  const { page } = await owner.query(retail.pickups, { ...list, state: 'quoted' });
  expect(page).toMatchObject([{ id: lineId, draftBalanceOrderId: balanceId, pickupExpiresAt: expiresAt, canQuote: false }]);
  expect(page[0].balanceOrderId).toBeUndefined();
  await expect(owner.mutation(retail.quotePickup, quote)).rejects.toThrow('hold expired or is unavailable');
  await owner.mutation(payments.removeLine.removeLine, { lineId: balanceLineId });
  expect(await owner.query(retail.pickups, { ...list, state: 'reserved' })).toMatchObject({ page: [{ id: lineId, canQuote: false }] });
  await expect(owner.mutation(retail.cancelPickup, {
    branchId, lineId, byBusiness: true, refundDue: 10000, reason: 'Pickup hold expired',
  })).resolves.toBe(orderId);
  expect(await owner.query(retail.pickups, { ...list, state: 'cancelled' })).toMatchObject({ page: [{ id: lineId, refundDue: 10000 }] });
});

it('the picker shows sellable stock per item: held, binned and tracked stock counted, unreadable stock as unknown', async () => {
  const { t, owner, branchId, variantId } = await stockFixture(8);
  const ids = await t.run(async ctx => {
    const base = (await ctx.db.get(variantId))!;
    const variant = (label: string) => ctx.db.insert('productVariants', {
      productId: base.productId, label, sku: `POUCH-${label}`, normalizedSku: `pouch-${label.toLowerCase()}`, productName: 'Travel pouch', productStatus: 'active',
      searchText: `Travel pouch ${label}`, price: 30000, status: 'active', optionValueIds: [], revision: 0,
    });
    // Held: 3 of the 8 pouches are held for another guest.
    await ctx.db.insert('stockReservations', { branchId, variantId, sourceKey: 'picker-hold', quantity: 3, expiresAt: Date.now() + 3_600_000, allocations: [], state: 'active', actor: 'stock', createdAt: Date.now() });
    // Binned: 4 of 6 still on a shelf, so only the 2 unassigned sell.
    const binned = await variant('Binned');
    await writeStockMovement(ctx, { branchId, variantId: binned, delta: 6, kind: 'opening', actor: 'seed', sourceKey: 'binned-opening' });
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Back shelf', normalizedName: 'back shelf' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId: binned, binId, quantity: 4 });
    // Tracked: one live lot of 4 and one expired lot of 2.
    const tracked = await variant('Tracked');
    await ctx.db.insert('stockTracking', { variantId: tracked, enabledBy: 'seed', enabledAt: Date.now() });
    await writeStockMovement(ctx, { branchId, variantId: tracked, delta: 4, kind: 'opening', actor: 'seed', sourceKey: 'tracked-live', lotReceipt: { code: 'LIVE', expiresAt: Date.now() + 86_400_000 } });
    await writeStockMovement(ctx, { branchId, variantId: tracked, delta: 2, kind: 'direct_receipt', actor: 'seed', sourceKey: 'tracked-old', lotReceipt: { code: 'OLD', expiresAt: Date.now() + 60_000 } });
    // Unreadable: tracking switched on over untracked units, so lots and the branch count differ.
    const broken = await variant('Broken');
    await writeStockMovement(ctx, { branchId, variantId: broken, delta: 5, kind: 'opening', actor: 'seed', sourceKey: 'broken-opening' });
    await ctx.db.insert('stockTracking', { variantId: broken, enabledBy: 'seed', enabledAt: Date.now() });
    return { binned, tracked, broken };
  });
  await t.run(async ctx => {
    const old = (await ctx.db.query('stockLotBalances').collect()).find(lot => lot.variantId === ids.tracked && lot.expiresAt < Date.now() + 120_000)!;
    await ctx.db.patch(old._id, { expiresAt: Date.now() - 1 });
  });
  const { page } = await owner.query(retail.browse, { branchId, search: '', paginationOpts: { cursor: null, numItems: 24 } });
  const sellable = Object.fromEntries(page.map(row => [row.label, row.sellable]));
  expect(sellable).toEqual({ Blue: 5, Binned: 2, Tracked: 4, Broken: null });
});
