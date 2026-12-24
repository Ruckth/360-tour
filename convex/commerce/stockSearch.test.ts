// @vitest-environment edge-runtime
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import { addCountStaff, countBase, fakeCountTimers, seedCountItem } from '../testing/stockCount.test-support';
import type { StockRoles } from './private/stockAccess';

const items = api.commerce.stockSearch.items;

fakeCountTimers();

async function fixture() {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  const person = async (name: string, roles: Partial<StockRoles>) => {
    await t.run(ctx => addCountStaff(ctx, { email: `${name}@example.com`, tokenIdentifier: name, role: 'cashier', branchIds: [branchId], roles }));
    return base.as(`${name}@example.com`, name);
  };
  const seed = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const robe = await seedCountItem(ctx, branchId, categoryId, { name: 'Linen robe', sku: 'ROB-019', onHand: 12 });
    await ctx.db.insert('stockIncoming', { branchId, variantId: robe, quantity: 6 });
    // Another branch's units never count here.
    await ctx.db.insert('stockIncoming', { branchId: otherBranchId, variantId: robe, quantity: 40 });
    await seedCountItem(ctx, branchId, categoryId, { name: 'Linen towel' });
    await seedCountItem(ctx, branchId, categoryId, { name: 'Linen old stock', status: 'archived', onHand: 3 });
    return { categoryId, robe };
  });
  return { ...base, ...seed, person };
}

it('gives a stock role the matching active items with units on hand and on order, and nothing about price or cost', async () => {
  const f = await fixture();
  const nok = await f.person('nok', { requester: true });
  const found = await nok.query(items, { branchId: f.branchId, search: 'linen' });
  expect(found.map(item => [item.productName, item.onHand, item.onOrder]).sort()).toEqual([['Linen robe', 12, 6], ['Linen towel', 0, 0]]);
  expect(Object.keys(found[0]).sort()).toEqual(['label', 'onHand', 'onOrder', 'productName', 'sku', 'variantId']);
  expect((await nok.query(items, { branchId: f.branchId, search: 'ROB-019' }))[0]).toMatchObject({ variantId: f.robe, sku: 'ROB-019' });
});

it('is empty without a stock role, for a blank search, and refused at another branch', async () => {
  const f = await fixture();
  const nobody = await f.person('kai', {});
  expect(await nobody.query(items, { branchId: f.branchId, search: 'linen' })).toEqual([]);
  // The owner holds no stock role until one is given.
  expect(await f.owner.query(items, { branchId: f.branchId, search: 'linen' })).toEqual([]);
  const nok = await f.person('nok', { receiver: true });
  expect(await nok.query(items, { branchId: f.branchId, search: '   ' })).toEqual([]);
  await expect(nok.query(items, { branchId: f.otherBranchId, search: 'linen' })).rejects.toThrow();
});

it('shows at most five items', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    for (let index = 0; index < 8; index++) await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Candle ${index}`, onHand: 1 });
  });
  expect(await (await f.person('nok', { lead: true })).query(items, { branchId: f.branchId, search: 'candle' })).toHaveLength(5);
});
