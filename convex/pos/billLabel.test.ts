// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner } from '../testing/staff.test-support';

const modules = import.meta.glob('/convex/**/*.ts');
const { commands } = api.pos;

it('lists a bill with its first two items and the short label somebody gave it, never cut', async () => {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const { orderId } = await owner.mutation(commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 6000 } });
  for (const name of ['Cake', 'Juice']) await owner.mutation(commands.addItem.addItem, { orderId, item: { kind: 'extra', name, price: 6000 } });
  const row = async () => (await owner.query(api.pos.orders.listOpenOrders, { paginationOpts: { cursor: null, numItems: 10 } })).page[0];
  expect(await row()).toMatchObject({ items: ['Tea', 'Cake'] });
  expect((await row()).label).toBeUndefined();

  await owner.mutation(commands.discardOrder.labelOrder, { orderId, label: '  blue shirt ' });
  expect(await row()).toMatchObject({ label: 'blue shirt' });
  await expect(owner.mutation(commands.discardOrder.labelOrder, { orderId, label: 'x'.repeat(41) })).rejects.toThrow('40');
  expect(await row()).toMatchObject({ label: 'blue shirt' });
  await owner.mutation(commands.discardOrder.labelOrder, { orderId, label: ' ' });
  expect((await row()).label).toBeUndefined();
});
