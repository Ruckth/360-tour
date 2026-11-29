// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { seedTestBranch } from '../testing/staff.test-support';
import { resortTodayIso } from '../shared/time';
import { catalog, day, now, payment, product, receipt, settings, setup } from '../../tests/support/return-items-fixture';

afterEach(() => vi.restoreAllMocks());

const find = api.pos.orders.findOrderByNumber;

async function branches(fixture: Awaited<ReturnType<typeof setup>>) {
  const { t } = fixture;
  return t.run(async ctx => {
    const samui = await seedTestBranch(ctx);
    const phuket = await seedTestBranch(ctx, 'phuket');
    // A cashier at both branches.
    await ctx.db.insert('staffGrants', { branchIds: [samui, phuket], role: 'cashier', email: 'both@example.com', tokenIdentifier: 'both',
      createdAt: now, updatedAt: now, updatedByEmail: 'owner@example.com' });
    return { samui, phuket };
  });
}

it('collects a voided sale only at its own branch and issues the receipt from that branch run', async () => {
  const fixture = await setup();
  const { t, owner, cashier } = fixture;
  const { phuket } = await branches(fixture);
  const sale = await t.run(async ctx => {
    const orderId = await receipt(ctx, 129000);
    await ctx.db.patch(orderId, { stockBranchId: phuket });
    await product(ctx, await catalog(ctx, phuket), orderId, 129000);
    await payment(ctx, orderId, { amount: 129000, method: 'card' });
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts' });
    return orderId;
  });
  await owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, {
    orderId: sale, reason: 'Cash was never taken', expectedCorrectionRevision: 0, idempotencyKey: 'void-phuket-sale',
  });
  const successor = (await t.run(ctx => ctx.db.query('orderCorrections').first()))!.recollectionOrderId!;
  const recollection = (await t.run(ctx => ctx.db.get(successor)))!;
  expect(recollection).toMatchObject({ stockBranchId: phuket, orderNumberBranchId: phuket, orderNumber: 1 });

  // A Samui-only cashier can neither find nor collect it.
  await expect(cashier.query(find, { orderNumber: recollection.orderNumber })).resolves.toBeNull();
  await expect(cashier.query(api.pos.orders.getOrder, { orderId: successor })).resolves.toBeNull();
  const pay = async (staff: typeof owner, key: string) => {
    const deviceKey = `branch-lookup-device-${key}`, tabKey = `branch-lookup-tab-${key}`;
    const { tillId } = await staff.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
    const load = { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 };
    const started = await staff.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId: successor, tillId, tabKey, load, clientKey: `collect-${key}`, expectedRevision: recollection.revision, expectedDue: 129000,
      businessDate: resortTodayIso(now), customers: [], vouchers: [], legs: [{ key: 'cash', method: 'cash', amount: 129000 }],
    });
    if (started.status !== 'ready') throw new Error(JSON.stringify(started));
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
    await staff.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'cash' });
    await staff.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'cash', outcome: 'taken', received: 129000 });
    return staff.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt);
  };
  await expect(pay(cashier, 'samui-cashier')).rejects.toThrow('Order not found');

  // Phuket staff collect it, and the receipt comes from Phuket's run.
  await expect(pay(owner, 'owner')).resolves.toMatchObject({ status: 'settled', receiptNumber: 1 });
  expect(await t.run(ctx => ctx.db.get(successor))).toMatchObject({ receiptNumber: 1, receiptNumberBranchId: phuket });
  expect(await t.run(async ctx => (await ctx.db.query('orderCounters').collect()).map(row => row.key).sort())).toEqual(['order:phuket', 'receipt:phuket']);
});

it('finds a number in the right branch, applies the read policy first and keeps legacy receipts', async () => {
  const fixture = await setup();
  const { t, owner } = fixture;
  const { samui, phuket } = await branches(fixture);
  const both = t.withIdentity({ tokenIdentifier: 'both', email: 'both@example.com', emailVerified: true });
  const paid = (receiptNumber: number, fields: Record<string, unknown>) => t.run(async ctx => {
    const id = await receipt(ctx, 100);
    await ctx.db.patch(id, { receiptNumber, orderNumber: 900 + receiptNumber, ...fields });
    return id;
  });
  // R-000001 in both branches: Samui's in the default run (today), Phuket's in its own run (today).
  const samuiToday = await paid(1, { stockBranchId: samui });
  const phuketToday = await paid(1, { stockBranchId: phuket, receiptNumberBranchId: phuket });
  // R-000002: Samui's from yesterday, Phuket's from today.
  await paid(2, { stockBranchId: samui, paidAt: now - day });
  const phuketToday2 = await paid(2, { stockBranchId: phuket, receiptNumberBranchId: phuket });
  // R-000003: a Phuket receipt issued before branch runs existed (no issuing branch recorded).
  const phuketLegacy = await paid(3, { stockBranchId: phuket });

  // Several readable matches without a working branch: a choice, never an arbitrary pick.
  const choices = await owner.query(find, { orderNumber: 1, receipt: true });
  expect(choices).toMatchObject({ choices: expect.arrayContaining([
    expect.objectContaining({ orderId: samuiToday, branchName: 'Koh Samui' }), expect.objectContaining({ orderId: phuketToday, branchName: 'phuket' }),
  ]) });
  expect((choices as { choices: unknown[] }).choices).toHaveLength(2);
  // The working branch's match opens directly.
  await expect(owner.query(find, { orderNumber: 1, receipt: true, branchId: phuket })).resolves.toBe(phuketToday);
  await expect(owner.query(find, { orderNumber: 1, receipt: true, branchId: samui })).resolves.toBe(samuiToday);

  // A cashier can't reopen yesterday's Samui receipt, so today's Phuket receipt is the one match, with or without a branch.
  await expect(both.query(find, { orderNumber: 2, receipt: true })).resolves.toBe(phuketToday2);
  await expect(both.query(find, { orderNumber: 2, receipt: true, branchId: samui })).resolves.toBe(phuketToday2);

  // A receipt without an issuing branch belongs to its selling branch.
  await expect(owner.query(find, { orderNumber: 3, receipt: true, branchId: phuket })).resolves.toBe(phuketLegacy);
  await expect(both.query(find, { orderNumber: 3, receipt: true, branchId: phuket })).resolves.toBe(phuketLegacy);
  await expect(owner.query(find, { orderNumber: 3, receipt: true })).resolves.toBe(phuketLegacy);

  // A branch the caller isn't granted is ignored as a working branch, and its orders stay hidden.
  await expect(fixture.cashier.query(find, { orderNumber: 1, receipt: true, branchId: phuket })).resolves.toBe(samuiToday);
  await expect(fixture.cashier.query(find, { orderNumber: 3, receipt: true })).resolves.toBeNull();
});

it('treats an order numbered in another branch run as that branch’s, even without a selling branch', async () => {
  const fixture = await setup();
  const { t, cashier } = fixture;
  const { phuket } = await branches(fixture);
  const orderId = await t.run(async ctx => {
    const id = await receipt(ctx, 100);
    await ctx.db.patch(id, { status: 'draft', due: 100, receiptNumber: undefined, paidAt: undefined, orderNumber: 41, orderNumberBranchId: phuket });
    return id as Id<'orders'>;
  });
  await expect(cashier.query(find, { orderNumber: 41 })).resolves.toBeNull();
  await expect(cashier.query(api.pos.orders.getOrder, { orderId })).resolves.toBeNull();
});
