// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

/** Voucher products: who may make them, what a change writes down, and what Checkout is offered. */
const modules = import.meta.glob('/convex/**/*.ts');
const { forSale, products, saveProduct } = api.commerce.vouchers;
const refusal = (code: string) => ({ data: expect.objectContaining({ code }) });
const SPA = { name: 'Spa gift', amount: 2_000_00, days: 365, onSale: true };

async function fixture() {
  const t = convexTest(schema, modules);
  await t.run(async ctx => {
    const branchIds = [await seedTestBranch(ctx)];
    for (const role of ['manager', 'cashier'] as const) {
      await ctx.db.insert('staffGrants', { branchIds, role, email: `${role}@example.com`, tokenIdentifier: role, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    }
  });
  const as = (who: string) => t.withIdentity({ email: `${who}@example.com`, tokenIdentifier: who, emailVerified: true });
  return { t, owner: await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' }), manager: as('manager'), cashier: as('cashier') };
}

it('starts with no products and selling off, and lets a manager make one while it is off', async () => {
  const { manager, cashier } = await fixture();
  expect(await manager.query(products, {})).toEqual({ selling: 'off', canTurnOn: false, defaultDays: 365, products: [] });
  const { templateId } = await manager.mutation(saveProduct, SPA);
  await manager.mutation(saveProduct, { ...SPA, name: 'Small gift', amount: 500_00 });
  expect((await cashier.query(forSale, {})).products.map(row => row.name)).toEqual(['Small gift', 'Spa gift']);
  await manager.mutation(saveProduct, { ...SPA, templateId, expectedRevision: 1, onSale: false });
  expect((await cashier.query(forSale, {})).products.map(row => row.name)).toEqual(['Small gift']);
  expect((await manager.query(products, {})).products.map(row => [row.name, row.onSale])).toEqual([['Small gift', true], ['Spa gift', false]]);
});

it('refuses a cashier who calls the product commands directly', async () => {
  const { t, cashier } = await fixture();
  await expect(cashier.query(products, {})).rejects.toThrow();
  await expect(cashier.mutation(saveProduct, SPA)).rejects.toThrow();
  await expect(t.mutation(saveProduct, SPA)).rejects.toThrow();
  expect(await t.run(ctx => ctx.db.query('voucherTemplates').first())).toBeNull();
});

it('writes who changed what, and refuses a change made on an old screen', async () => {
  const { t, owner, manager } = await fixture();
  const { templateId } = await manager.mutation(saveProduct, SPA);
  const changed = { ...SPA, templateId, expectedRevision: 1, amount: 2_500_00 };
  expect(await manager.mutation(saveProduct, changed)).toEqual({ templateId, revision: 2 });
  await expect(owner.mutation(saveProduct, { ...changed, amount: 100_00 })).rejects.toThrow();
  // The same values again write nothing.
  expect(await manager.mutation(saveProduct, { ...changed, expectedRevision: 2 })).toEqual({ templateId, revision: 2 });
  const rows = await t.run(ctx => ctx.db.query('commerceAdjustments').collect());
  expect(rows.map(row => [row.actor, row.before, row.after])).toEqual([
    ['manager', { name: null, price: null, validityDays: null, onSale: null }, { name: 'Spa gift', price: 2_000_00, validityDays: 365, onSale: true }],
    ['manager', { price: 2_000_00 }, { price: 2_500_00 }],
  ]);
});

it('refuses amounts, days and names a voucher can never have', async () => {
  const { manager } = await fixture();
  for (const amount of [0, 99_00, 150_50, 20_001_00, -500_00, 1e20]) await expect(manager.mutation(saveProduct, { ...SPA, amount })).rejects.toMatchObject(refusal('VOUCHER_AMOUNT'));
  for (const days of [0, 1.5, 3651]) await expect(manager.mutation(saveProduct, { ...SPA, days })).rejects.toMatchObject(refusal('VOUCHER_DAYS'));
  for (const name of [' ', 'x'.repeat(81), 'GV-7K4M-Q9XD']) await expect(manager.mutation(saveProduct, { ...SPA, name })).rejects.toMatchObject(refusal('VOUCHER_NAME'));
});
