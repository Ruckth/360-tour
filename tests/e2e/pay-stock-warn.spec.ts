import type { Id } from '../../convex/_generated/dataModel';
import { api } from '../../convex/_generated/api';
import { signedInBackend } from './backend';
import { expect, test } from './fixtures';
import { grantAllStockRoles } from './stock-roles';

/*
 * S4 · A Warn sale at a branch: the pay panel's Products box shows the short line, the methods wait
 * for the cashier's tick, the cash sale goes through without a second stock question, and the
 * receipt says stock needs a check. The branch is put in Warn for the sale, and the shared settings
 * it changed (stock mode, product sales) are put back afterwards.
 */

test('a Warn sale past sellable needs the in-hand tick before payment and flags the receipt', async ({ page }) => {
  test.setTimeout(60_000);
  const owner = await signedInBackend(page);
  const branch = (await owner.query(api.branches.branches.list)).find(b => b.key === 'koh-samui');
  if (!branch) throw new Error('The integration seed must provide the Koh Samui branch.');
  const branchId = branch._id;

  // Stock needs the owner's stock roles in this branch (specs share the owner and leave them).
  const access = await owner.query(api.auth.staffAccess.myAccess);
  if (!access.email) throw new Error('The integration owner must be signed in.');
  await grantAllStockRoles(owner, branchId, access.email);

  // Products on sale for managers (the go-live default), put back afterwards if this spec turned them on.
  const rules = await owner.query(api.commerce.settings.getRules, {});
  const restoreProducts = rules.switches.products === 'off'
    ? (await owner.mutation(api.commerce.settings.updateRules, {
      expectedRevision: rules.revision, clientKey: crypto.randomUUID(), reason: 'Pay panel stock check', switches: { products: 'managers' },
    }), true)
    : false;
  const token = crypto.randomUUID().slice(0, 8);
  const name = `Straw beach hat ${token}`;
  const productId = await owner.mutation(api.commerce.stock.saveProduct, {
    branchId, name, vatProfile: 'standard', variants: [{ label: 'Natural', sku: `HAT-${token}`, price: 45000, status: 'active' }],
  });
  const variantId = (await owner.query(api.commerce.stock.getProduct, { branchId, productId }))?.variants[0]?._id as Id<'productVariants'> | undefined;
  if (!variantId) throw new Error('The saved product needs its first variant.');
  await owner.mutation(api.commerce.stock.postOperation, {
    branchId, kind: 'opening', operationKey: crypto.randomUUID(), reason: 'Opening stock', reasonCode: 'opening_stock',
    lines: [{ variantId, quantity: 1, expectedRevision: 0 }],
  });
  // One unit first (any mode allows it); the order's stock check then says the branch's mode, which is
  // put back after. In Warn the order takes two more than the branch can sell.
  const { orderId } = await owner.mutation(api.pos.retail.add, { branchId, variantId, quantity: 1, expectedPrice: 45000, clientKey: `pay-stock-e2e-${token}-one` });
  const before = (await owner.query(api.pos.payDesk.stockLines, { orderId }))?.sellMode ?? 'warn';
  const policy = async () => (await owner.query(api.commerce.stock.branchPolicy, { branchId }))?.revision ?? 0;
  await owner.mutation(api.commerce.stock.setStockMode, { branchId, sellMode: 'warn', expectedRevision: await policy() });
  try {
    await owner.mutation(api.pos.retail.add, { branchId, orderId, variantId, quantity: 2, expectedPrice: 45000, clientKey: `pay-stock-e2e-${token}-two` });
    await sellPastStock();
  } finally {
    await owner.mutation(api.commerce.stock.setStockMode, { branchId, sellMode: before, reason: 'Put back after the pay panel stock check', expectedRevision: await policy() });
    if (restoreProducts) {
      const now = await owner.query(api.commerce.settings.getRules, {});
      await owner.mutation(api.commerce.settings.updateRules, {
        expectedRevision: now.revision, clientKey: crypto.randomUUID(), reason: 'Put back after the pay panel stock check', switches: { products: 'off' },
      });
    }
  }

  async function sellPastStock() {
    await page.setViewportSize({ width: 1360, height: 950 });
    await page.goto(`/admin/checkout?order=${orderId}`);
    const order = page.getByRole('complementary', { name: 'Order', exact: true });
    await order.getByRole('button', { name: /^Cash(?: ฿[\d,.]+)?$/ }).click();

    const panel = page.getByTestId('pay-panel');
    const products = panel.getByTestId('pay-stock');
    await expect(products).toContainText('Products · 1 short');
    await expect(panel.getByTestId('pay-stock-mode')).toHaveText('Warn');
    await expect(products).toContainText('1 sellable · short 2');
    const methods = panel.getByRole('group', { name: 'Take payment by' });
    await expect(methods.getByRole('button', { name: 'Cash', exact: true })).toBeDisabled();

    await products.getByRole('checkbox', { name: new RegExp(`Yes, 3 × ${name} · Natural are here`) }).check();
    await methods.getByRole('button', { name: 'Cash', exact: true }).click();
    // The cash instruction shows first, so the absent fallback question below is a real answer.
    await expect(panel).toContainText(/Collect ฿[\d,.]+ cash/);
    await expect(panel).not.toContainText('Check the products in hand');
    await panel.getByRole('button', { name: /^Confirm · ฿[\d,.]+ cash received$/ }).click();

    await expect(page.getByRole('article', { name: 'Receipt', exact: true })).toContainText(name);
    await expect(page.getByTestId('receipt-stock-check')).toContainText('Paid, but stock needs a check');
    await expect(page.getByTestId('receipt-stock-check')).toContainText(`${name} · Natural: sold 3, 1 were sellable.`);
    const paid = await owner.query(api.pos.orders.getOrder, { orderId });
    expect(paid?.order.status).toBe('paid');
  }
});
