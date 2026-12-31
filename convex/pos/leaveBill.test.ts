// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const { discardOrder: discard, addItem } = api.pos.commands;

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'leave-owner' });
  const serviceId = await t.run(async (ctx) => {
    await seedTestBranch(ctx);
    return ctx.db.insert('services', { slug: 'foot', name: 'Foot spa', description: '', category: 'Massage', durationMin: 45, bufferMin: 0, price: 60000, currency: 'THB', staffIds: [], status: 'active', createdAt: 1, updatedAt: 1 });
  });
  const item = { kind: 'service' as const, serviceId: serviceId as never, expectedPrice: 60000 };
  const custom = { kind: 'extra' as const, name: 'Towel for the lady by the pool', price: 5000 };
  return { t, owner, item, custom };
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
