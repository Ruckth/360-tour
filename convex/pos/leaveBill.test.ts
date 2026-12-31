// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { resolveCommerceSettings } from '../commerce/model';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const { commands } = api.pos;
const { discardOrder: discard, addItem } = commands;

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'leave-owner' });
  const serviceId = await t.run(async (ctx) => {
    const branchId = await seedTestBranch(ctx);
    await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) });
    await ctx.db.insert('staffGrants', { role: 'cashier', email: 'mint@example.com', tokenIdentifier: 'mint', branchIds: [branchId], createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    return ctx.db.insert('services', { slug: 'foot', name: 'Foot spa', description: '', category: 'Massage', durationMin: 45, bufferMin: 0, price: 60000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
  });
  const item = { kind: 'service' as const, serviceId: serviceId as never, expectedPrice: 60000 };
  const custom = { kind: 'extra' as const, name: 'Towel for the lady by the pool', price: 5000 };
  const cashier = t.withIdentity({ email: 'mint@example.com', tokenIdentifier: 'mint', emailVerified: true });
  return { t, owner, cashier, item, custom };
}

it('sets a bill with only tapped items aside when it is left, and Keep it brings it back for good', async () => {
  const { t, owner, item } = await fixture();
  const { orderId } = await owner.mutation(addItem.addItem, { item });
  await expect(owner.mutation(discard.leaveBill, { orderId })).resolves.toMatch(/^Order #/);
  expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: 'discarded' });
  await owner.mutation(discard.keepBill, { orderId });
  expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: 'draft', kept: true });
  await expect(owner.mutation(discard.leaveBill, { orderId })).resolves.toBeNull();
});

it('keeps a bill with a typed item, a named guest or a chosen price', async () => {
  const { t, owner, item, custom } = await fixture();
  const typed = await owner.mutation(addItem.addItem, { item: custom });
  await expect(owner.mutation(discard.leaveBill, { orderId: typed.orderId })).resolves.toBeNull();
  const named = await owner.mutation(addItem.addItem, { item });
  const customerId = await owner.mutation(api.pos.customers.createCustomer, { name: 'Test Guest' } as never);
  await t.run((ctx) => ctx.db.patch(named.orderId, { customerId: customerId as never }));
  await expect(owner.mutation(discard.leaveBill, { orderId: named.orderId })).resolves.toBeNull();
  const discounted = await owner.mutation(addItem.addItem, { item });
  await t.run((ctx) => ctx.db.patch(discounted.lineId, { unitPrice: 100 }));
  await expect(owner.mutation(discard.leaveBill, { orderId: discounted.orderId })).resolves.toBeNull();
});

it('keeps a bill a colleague added to at another till', async () => {
  const { t, owner, cashier, item } = await fixture();
  const { orderId } = await owner.mutation(addItem.addItem, { item });
  await cashier.mutation(addItem.addItem, { orderId, item });
  await expect(owner.mutation(discard.leaveBill, { orderId })).resolves.toBeNull();
  expect(await t.run((ctx) => ctx.db.get(orderId))).toMatchObject({ status: 'draft' });
});

it('keeps a bill a payment was begun on, also after it was called off', async () => {
  const { t, owner, item } = await fixture();
  const { orderId } = await owner.mutation(addItem.addItem, { item });
  const deviceKey = 'test-payment-device-aaaa', tabKey = 'test-payment-tab-aaaaaaaa';
  const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
  const load = { tillId, deviceKey };
  const order = (await t.run((ctx) => ctx.db.get(orderId)))!;
  const started = await owner.mutation(commands.startPaymentAttempt.startPaymentAttempt, { orderId, tillId, tabKey, load, clientKey: 'attempt-a', expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'qr-1', method: 'promptpay', amount: order.due }] });
  if (started.status !== 'ready') throw new Error(JSON.stringify(started));
  const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
  await owner.mutation(commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'qr-1' });
  await expect(owner.mutation(discard.leaveBill, { orderId })).resolves.toBeNull();
  await owner.mutation(commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'qr-1', outcome: 'declined' });
  await owner.mutation(commands.cancelPaymentAttempt.cancelPaymentAttempt, attempt);
  await expect(owner.mutation(discard.leaveBill, { orderId })).resolves.toBeNull();
});

it('lists the bills a cashier left today to that cashier only, until one is kept', async () => {
  const { t, owner, cashier, item } = await fixture();
  const { orderId } = await cashier.mutation(addItem.addItem, { item });
  await cashier.mutation(discard.leaveBill, { orderId });
  const date = resortTodayIso(), left = (who: typeof cashier, day = date) => who.query(api.pos.orders.notKeptBills, { date: day });
  await expect(left(cashier)).resolves.toMatchObject([{ _id: orderId, items: ['Foot spa'], total: 60000 }]);
  await expect(left(owner)).resolves.toEqual([]);
  await expect(left(cashier, 'no day')).resolves.toEqual([]);
  // One a manager discarded for a reason of their own is not theirs to take back.
  const other = await cashier.mutation(addItem.addItem, { item });
  await t.run((ctx) => ctx.db.patch(other.orderId, { status: 'discarded', discardedBy: 'owner@example.com', discardReason: 'Mistake' }));
  await expect(left(cashier)).resolves.toHaveLength(1);
  await cashier.mutation(discard.keepBill, { orderId });
  await expect(left(cashier)).resolves.toEqual([]);
});

it('says who is busy at a moment and until when, back to back as one stretch', async () => {
  const { t, owner } = await fixture();
  const id = await t.run((ctx) => ctx.db.insert('staff', { name: 'Mali', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 }));
  const at = Date.parse('2027-01-02T03:00:00Z');
  await t.run(async (ctx) => {
    for (const [start, end, status] of [[-30, 30, 'booked'], [30, 90, 'booked'], [200, 260, 'booked'], [-10, 500, 'cancelled']] as const) {
      await ctx.db.insert('appointments', {
        serviceId: (await ctx.db.query('services').first())!._id, staffId: id, guestName: 'Guest', guestPhone: '', guestPhoneDigits: '', status, paymentStatus: 'unpaid',
        serviceNameSnapshot: 'Foot spa', staffNameSnapshot: 'Mali', start: at + start * 60_000, end: at + end * 60_000, blockedUntil: at + end * 60_000,
        source: 'admin', price: 60000, currency: 'THB', confirmationCode: 'V-1', accessToken: 'test-only', createdAt: 1, amountPaid: 0, amountRefunded: 0,
      });
    }
  });
  await expect(owner.query(api.pos.orders.busyTherapists, { at })).resolves.toEqual([{ staffId: id, until: at + 90 * 60_000 }]);
});
