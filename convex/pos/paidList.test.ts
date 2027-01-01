// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { DAY_MS, resortDay, resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');

it('finds paid bills by day, exact amount or name; a cashier only ever gets today’s', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const today = resortTodayIso(), yesterday = resortTodayIso(Date.now() - DAY_MS);
  const paid = async (price: number, paidAt: number, name?: string) => {
    const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price } });
    await t.run(async (ctx) => {
      const customerSnapshot = name ? { name, phone: '', email: '' } : undefined;
      await ctx.db.patch(orderId, { status: 'paid', paidAt, due: 0, ...(customerSnapshot ? { customerSnapshot: customerSnapshot as never } : {}) });
    });
    return orderId;
  };
  const now = await paid(12000, resortDay(Date.now()), 'Sample Guest');
  const before = await paid(9900, resortDay(Date.now()) - 60_000);
  const ids = async (args: { date?: string; amount?: number; name?: string }, as: typeof owner = owner) =>
    (await as.query(api.pos.orders.listPaidOrders, { ...args, paginationOpts: { cursor: null, numItems: 20 } })).page.map((row) => row._id);
  expect(await ids({})).toEqual([now, before]);
  expect(await ids({ date: today })).toEqual([now]);
  expect(await ids({ date: yesterday })).toEqual([before]);
  expect(await ids({ amount: 9900 })).toEqual([before]);
  expect(await ids({ name: 'sample' })).toEqual([now]);

  await t.run(async (ctx) => ctx.db.insert('staffGrants', { role: 'cashier', email: 'mint@example.com', tokenIdentifier: 'mint', branchIds: [await seedTestBranch(ctx)], createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
  const cashier = t.withIdentity({ email: 'mint@example.com', tokenIdentifier: 'mint', emailVerified: true });
  expect(await ids({}, cashier as typeof owner)).toEqual([now]);
  expect(await ids({ date: yesterday }, cashier as typeof owner)).toEqual([]);
});
