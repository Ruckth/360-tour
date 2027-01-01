import type { Id } from '../../convex/_generated/dataModel';
import { api } from '../../convex/_generated/api';
import { branchStorageKeys } from '../../src/components/admin/branch/branch-selection';
import { signedInBackend } from './backend';
import { expect, test } from './fixtures';
import { readingTheSheet } from './opened-sheet';
import { grantAllStockRoles } from './stock-roles';

const stock = api.commerce.stock;
const purchasing = api.commerce.purchasing;
const firstPage = { cursor: null, numItems: 25 };

/** Picks from a row's ⋯. A list still answering what was typed takes an open menu with it, so it is opened again. */
async function fromRowMenu(row: import('@playwright/test').Locator, name: string) {
  await expect(async () => {
    await row.getByRole('button', { name: /^More actions/ }).click({ timeout: 2_000 });
    await row.page().getByRole('menuitem', { name, exact: true }).click({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

const isStalePolicy = (error: unknown) => (error as { data?: { code?: unknown } } | null)?.data?.code === 'STALE_STOCK_POLICY';

/**
 * Turns on direct ordering and receiving in the branch. Specs run in parallel as the same owner on one
 * branch, so this writes only when something is off: a write by one spec re-runs every Stock query
 * another spec's page holds, and two writes from the same revision make one of them fail as stale.
 */
async function allowDirectPurchasing(owner: Awaited<ReturnType<typeof signedInBackend>>, branchId: Id<'branches'>) {
  for (let attempt = 1; ; attempt++) {
    const policy = await owner.query(stock.branchPolicy, { branchId });
    if (policy?.directOrder && policy.directReceipt) return;
    try {
      await owner.mutation(stock.setBranchPolicy, { branchId, directOrder: true, directReceipt: true, expectedRevision: policy?.revision ?? 0 });
      return;
    } catch (error) {
      if (attempt >= 3 || !isStalePolicy(error)) throw error;
    }
  }
}

async function setupStockOwner(page: import('@playwright/test').Page) {
  const owner = await signedInBackend(page);
  const branch = (await owner.query(api.branches.branches.list)).find(b => b.key === 'koh-samui');
  if (!branch) throw new Error('The integration seed must provide the Koh Samui branch.');
  const branchId = branch._id;
  const access = await owner.query(api.auth.staffAccess.myAccess);
  if (!access.email) throw new Error('The integration owner must be signed in.');
  await grantAllStockRoles(owner, branchId, access.email);
  await allowDirectPurchasing(owner, branchId);
  await page.evaluate(({ storageKey, branchId }) => sessionStorage.setItem(storageKey, branchId), {
    storageKey: branchStorageKeys(access.email).session, branchId,
  });
  return { owner, branchId };
}

test('staff can receive a partial tracked purchase order on a phone and inspect its balance on desktop', async ({ page }) => {
  test.setTimeout(60_000);
  const { owner, branchId } = await setupStockOwner(page);

  const token = crypto.randomUUID().slice(0, 8);
  const sku = `STOCK-${token}`;
  const name = `Travel pouch ${token}`;
  const productId = await owner.mutation(stock.saveProduct, {
    branchId, name, vatProfile: 'standard', variants: [{ label: 'Blue', sku, price: 12000, status: 'active' }],
  });
  const product = await owner.query(stock.getProduct, { branchId, productId });
  const variantId = product?.variants[0]?._id;
  if (!variantId) throw new Error('The saved product needs its first variant.');
  await owner.mutation(api.commerce.stockExpansion.enableLotTracking, { branchId, variantId });
  const supplier = await owner.mutation(purchasing.addSupplier, { branchId, name: `Local supplier ${token}`, confirmSimilar: true, operationKey: crypto.randomUUID() });
  const draft = await owner.mutation(purchasing.saveOrder, {
    branchId, supplierId: supplier.id as Id<'suppliers'>, lines: [{ variantId, quantity: 7, unitCost: 7000 }], operationKey: crypto.randomUUID(),
  });
  const orderId = draft.id as Id<'purchaseOrders'>;
  const path = `/admin/stock/purchasing/orders/${orderId}`;

  for (const viewport of [{ width: 360, height: 800 }, { width: 430, height: 844 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto(path);
    const nav = page.getByRole('navigation', { name: 'Stock pages' });
    await expect(nav.getByRole('link')).toHaveCount(7);
    await expect(nav.getByRole('link', { name: 'Purchasing' })).toHaveAttribute('aria-current', 'page');
    // The links are one row that scrolls sideways; the page itself never does, and the current page is in view.
    await expect(nav.getByRole('link', { name: 'Purchasing' })).toBeInViewport({ ratio: 1 });
    const pageOverflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(pageOverflows).toBe(false);
    const navLinks = nav.getByRole('link');
    await navLinks.first().focus();
    for (let index = 1; index < 7; index++) {
      await page.keyboard.press('Tab');
      await expect(navLinks.nth(index)).toBeFocused();
      await expect(navLinks.nth(index)).toBeInViewport();
    }
    const links = await nav.getByRole('link').evaluateAll(items => items.map(item => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x, y, width, height, tabIndex: (item as HTMLElement).tabIndex };
    }));
    expect(links.every(link => link.height >= 44 && link.tabIndex === 0)).toBe(true);
    const issue = page.getByRole('button', { name: 'Issue order', exact: true });
    await expect(issue).toBeInViewport({ ratio: 1 });
    await test.info().attach(`stock-layout-${viewport.width}`, { contentType: 'application/json', body: JSON.stringify({ viewport, links, issue: await issue.boundingBox() }) });
  }
  await page.getByRole('button', { name: 'Issue order', exact: true }).click();
  await expect(page.locator('[aria-label="Order quantities"]')).toHaveText('Ordered7Received0Due7');
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  const form = page.getByRole('dialog', { name: /Receive delivery/ });
  const rejected = form.getByLabel('Rejected (optional)');
  const reason = form.getByLabel('Rejection details (optional)');
  await expect(reason).toHaveCount(0);
  await rejected.fill('1');
  await reason.fill('Damaged packaging');
  await rejected.fill('0');
  await expect(reason).toHaveCount(0);
  await rejected.fill('1');
  await expect(reason).toHaveValue('Damaged packaging');
  await rejected.fill('0');
  await form.getByLabel('Accepted now').fill('5');
  await form.getByLabel('Delivery reference / invoice #').fill(`SLIP-${token}`);
  await expect(form.getByLabel('Lot code (required for accepted units)')).toBeVisible();
  await readingTheSheet(form.getByRole('button', { name: 'Receive 5 units', exact: true }));
  await form.getByRole('button', { name: 'Receive 5 units', exact: true }).click();
  await expect(form.getByText(`Enter a lot code for ${name}.`)).toBeVisible();
  await expect(form.getByLabel('Accepted now')).toHaveValue('5');
  await form.getByLabel('Lot code (required for accepted units)').fill(`LOT-${token}`);
  await form.getByLabel('Lot expiry date (required)').click();
  await expect(page.getByRole('grid')).toBeVisible();
  const expires = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const expiryDay = page.locator(`[data-day="${expires}"] button`);
  if (!await expiryDay.isVisible()) await page.getByRole('button', { name: /next month/i }).click();
  await expiryDay.click();
  await form.getByRole('button', { name: 'Receive 5 units', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.locator('[aria-label="Receipt quantities"]')).toHaveText('Accepted5Rejected0Order due now2');
  await page.getByRole('link', { name: 'Stock movement', exact: true }).click();
  await page.getByRole('link', { name: `LOT-${token}`, exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Lot', exact: true })).toContainText(`LOT-${token}`);
  await expect(page.getByLabel('Counted quantity on shelf')).toHaveValue('');
  const posted = await owner.query(purchasing.order, { orderId });
  expect(posted.lines[0]).toMatchObject({ accepted: 5, due: 2 });
  expect(posted.order.status).toBe('partially_received');
  await expect(owner.query(api.commerce.stockExpansion.lotBalances, { branchId, variantId }))
    .resolves.toMatchObject({ onHand: 5, lots: [{ code: `LOT-${token}`, onHand: 5 }] });
  await owner.mutation(stock.setReorderPoint, { branchId, variantId, expectedRevision: 0, quantity: 6 });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(`/admin/stock/balances?q=${encodeURIComponent(sku)}`);
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toBeVisible();
  await expect(row).toContainText('5');
  await expect(row).toContainText('2');
  await expect(row.getByText('Low', { exact: true }).filter({ visible: true })).toBeVisible();
  // iPad portrait folds the status under the item name and hides the Status column.
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(row.getByText('Low', { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByRole('columnheader', { name: 'Status', exact: true })).toBeHidden();
  await page.setViewportSize({ width: 1366, height: 900 });
  await expect(page.getByRole('columnheader', { name: 'Status', exact: true })).toBeVisible();
  const balances = await owner.query(stock.listBalances, { branchId, search: sku, paginationOpts: firstPage });
  expect(balances.page).toEqual(expect.arrayContaining([expect.objectContaining({ variantId, onHand: 5, onOrder: 2 })]));
  await fromRowMenu(row, 'Open lots');
  await expect(page.getByRole('tab', { name: 'Lots', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(`LOT-${token}`, { exact: true })).toBeVisible();
  const lot = page.getByRole('row').filter({ hasText: `LOT-${token}` });
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(lot).toHaveCSS('display', 'table-row');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(lot).toHaveCSS('display', 'grid');
  await page.getByRole('link', { name: 'Back to Balances' }).click();
  await page.getByRole('tab', { name: 'Low stock', exact: true }).click();
  await expect(page).toHaveURL(/stock\/balances\?view=low-stock/);
  await expect(row.getByText('Low', { exact: true }).filter({ visible: true })).toBeVisible();
});

test('bad adjust shows inline preview error without crashing and balance-to-request prefill consumes URL flags for Back', async ({ page }) => {
  test.setTimeout(60_000);
  const { owner, branchId } = await setupStockOwner(page);

  const token = crypto.randomUUID().slice(0, 8);
  const sku = `ADJ-${token}`;
  const name = `Sun lotion ${token}`;
  const productId = await owner.mutation(stock.saveProduct, {
    branchId, name, vatProfile: 'standard', variants: [{ label: '100 ml', sku, price: 25000, status: 'active' }],
  });
  const product = await owner.query(stock.getProduct, { branchId, productId });
  const variantId = product?.variants[0]?._id;
  if (!variantId) throw new Error('The saved product needs its first variant.');

  await owner.mutation(stock.postOperation, {
    branchId, kind: 'opening', operationKey: crypto.randomUUID(), reason: 'Opening stock', reasonCode: 'opening_stock',
    lines: [{ variantId, quantity: 3, expectedRevision: 0 }],
  });

  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/admin/stock/balances');
  const balanceSearch = page.getByRole('searchbox', { name: 'Search catalog by name or SKU' });
  await balanceSearch.pressSequentially(sku);
  await expect(page).toHaveURL(new RegExp(`stock/balances\\?q=${sku}`));
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toBeVisible();

  // 1. Writing off more than is on hand says so in the sheet instead of crashing the route
  await fromRowMenu(row, 'Write off');
  const writeOffDialog = page.getByRole('dialog', { name: /Write off/ });
  await expect(writeOffDialog).toBeVisible();
  const qtyInput = writeOffDialog.getByLabel('Units', { exact: true });
  const noteInput = writeOffDialog.getByLabel(/Note/);
  await writeOffDialog.getByText('Damaged', { exact: true }).click();
  await expect(writeOffDialog.getByRole('radio', { name: 'Damaged', exact: true })).toBeChecked();
  await qtyInput.fill('10');
  await noteInput.fill('Damaged on shelf');
  await expect(writeOffDialog).toContainText('Only 3 on hand.');
  await expect(qtyInput).toHaveValue('10');
  await expect(noteInput).toHaveValue('Damaged on shelf');

  // Recover with a valid decrease and verify updated balance
  await qtyInput.fill('2');
  await expect(writeOffDialog).toContainText('3 → 1');
  await readingTheSheet(writeOffDialog.getByRole('button', { name: 'Write off 2', exact: true }));
  await writeOffDialog.getByRole('button', { name: 'Write off 2', exact: true }).click();
  await expect(writeOffDialog).toBeHidden();
  await expect(row).toContainText('1');

  // 2. Balances -> Request stock prefills real variant and strips one-shot URL flags so browser Back stays clean
  await row.getByLabel(`Select ${name} 100 ml`).check();
  await page.getByLabel('Actions for selected item').getByRole('button', { name: 'Request 1', exact: true }).click();

  const requestDialog = page.getByRole('dialog', { name: /Request stock/ });
  await expect(requestDialog).toBeVisible();
  await expect(requestDialog).toContainText(name);
  await expect(requestDialog).toContainText('Items (1/50)');
  await expect.poll(() => {
    const url = new URL(page.url());
    return url.pathname === '/admin/stock/purchasing' && !url.searchParams.has('new') && !url.searchParams.has('variants');
  }).toBe(true);

  await readingTheSheet(requestDialog.getByRole('button', { name: 'Submit request', exact: true }));
  await requestDialog.getByRole('button', { name: 'Submit request', exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/stock\/purchasing\/requests\//);
  await expect(page.getByText(name)).toBeVisible();

  // Browser Back returns to Purchasing without reopening the one-shot Request dialog
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/stock\/purchasing/);
  await expect(page.getByRole('dialog', { name: /Request stock/ })).toHaveCount(0);
  await page.goBack();
  await expect(balanceSearch).toHaveValue(sku);
  await expect(row).toBeVisible();
});

test('purchasing searches posted documents and restores filtered queues from detail', async ({ page }) => {
  test.setTimeout(60_000);
  const { owner, branchId } = await setupStockOwner(page);
  const token = crypto.randomUUID().slice(0, 8);
  const productId = await owner.mutation(stock.saveProduct, {
    branchId, name: `Purchasing stock ${token}`, vatProfile: 'standard',
    variants: [{ label: 'Default', sku: `PUR-${token}`, price: 10000, status: 'active' }],
  });
  const product = await owner.query(stock.getProduct, { branchId, productId });
  const variantId = product?.variants[0]?._id;
  if (!variantId) throw new Error('The saved product needs its first variant.');
  const supplierName = `Purchasing supplier ${token}`;
  const supplierId = (await owner.mutation(purchasing.addSupplier, {
    branchId, name: supplierName, confirmSimilar: true, operationKey: crypto.randomUUID(),
  })).id as Id<'suppliers'>;
  const deliveryReference = `INV-${token}`;
  const receipt = await owner.mutation(purchasing.receiveWithoutOrder, {
    branchId, supplierId, deliveryReference, reason: 'Walk-in delivery',
    lines: [{ variantId, accepted: 1 }], operationKey: crypto.randomUUID(),
  });
  const request = await owner.mutation(purchasing.saveRequest, {
    branchId, lines: [{ variantId, quantity: 3 }], operationKey: crypto.randomUUID(),
  });
  const draft = await owner.mutation(purchasing.saveOrder, {
    branchId, supplierId, lines: [{ variantId, quantity: 3, unitCost: 7000 }], operationKey: crypto.randomUUID(),
  });
  if (!draft.reference || !request.reference || !receipt.reference) throw new Error('Seeded purchasing documents need printable references.');
  const hub = '/admin/stock/purchasing';

  // A seven-digit issued order with a one-word supplier name keeps its total whole and in view at every width:
  // nothing is clipped and the card never needs a sideways scroll. What is to come is the same amount, so it is
  // said once (tests/browser/stock-purchasing.spec.ts has an order with both).
  const wideSupplierId = (await owner.mutation(purchasing.addSupplier, {
    branchId, name: `Kohsamuiwholesalespasuppliescooperative${token}`, confirmSimilar: true, operationKey: crypto.randomUUID(),
  })).id as Id<'suppliers'>;
  const large = await owner.mutation(purchasing.saveOrder, {
    branchId, supplierId: wideSupplierId, lines: [{ variantId, quantity: 3, unitCost: 41152263 }], operationKey: crypto.randomUUID(),
  });
  await owner.mutation(purchasing.issuePurchaseOrder, {
    orderId: large.id as Id<'purchaseOrders'>, expectedRevision: large.revision!, operationKey: crypto.randomUUID(),
  });
  await page.goto(`${hub}?tab=orders&orderFilter=open`);
  const largeRow = page.getByRole('row').filter({ hasText: large.reference! });
  for (const [width, height] of [[390, 844], [680, 1000], [784, 1024], [820, 1180]]) {
    await page.setViewportSize({ width, height });
    const amounts = largeRow.getByText('฿1,234,567.89', { exact: true });
    await expect(amounts).toHaveCount(1);
    await expect(largeRow).not.toContainText('to come');
    for (const amount of await amounts.all()) {
      expect((await amount.boundingBox())!.height).toBeLessThan(24);
      // The long name wraps inside its column, so the whole amount shows without scrolling the card.
      // Poll: the navigation rail animates its width right after a resize near 768px.
      await expect.poll(() => amount.evaluate((el) => {
        const box = el.getBoundingClientRect();
        for (let node = el.parentElement; node; node = node.parentElement) {
          if (getComputedStyle(node).overflowX !== 'visible') {
            const edge = node.getBoundingClientRect();
            if (box.left < edge.left - 1 || box.right > edge.right + 1) return false;
          }
        }
        return box.left >= 0 && box.right <= innerWidth + 1;
      }), { message: `amount out of view at ${width}px` }).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // No other cell makes the list card scroll sideways either.
    const ordersRegion = page.getByRole('region', { name: 'Purchase orders', exact: true });
    await expect.poll(() => ordersRegion.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), { message: `orders card scrolls at ${width}px` }).toBe(true);
  }
  // Reference search shows the same long supplier name wrapped inside its result card on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('searchbox', { name: 'PO or request reference' }).fill(large.reference!);
  const longSupplier = page.getByText(`Kohsamuiwholesalespasuppliescooperative${token}`, { exact: true });
  await expect(longSupplier).toBeVisible();
  await expect.poll(() => longSupplier.evaluate((el) => {
    const box = el.getBoundingClientRect();
    for (let node = el.parentElement; node; node = node.parentElement) {
      if (getComputedStyle(node).overflowX !== 'visible' && box.right > node.getBoundingClientRect().right + 1) return false;
    }
    return box.right <= innerWidth + 1;
  }), { message: 'supplier name clipped in search results' }).toBe(true);
  await page.getByRole('searchbox', { name: 'PO or request reference' }).fill('');
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto(`${hub}?tab=orders&orderFilter=item&variantId=nope`);
  await expect(page.getByRole('button', { name: 'Pick item…' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Order filter' })).toContainText('Filter by item');
  await page.goto(`${hub}?tab=requests&requestFilter=item&requestVariantId=${supplierId}`);
  await expect(page.getByRole('button', { name: 'Pick item…' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Request filter' })).toContainText('Filter by item');

  const unusedSupplierName = `Empty queue supplier ${token}`;
  const unusedSupplier = await owner.mutation(purchasing.addSupplier, {
    branchId, name: unusedSupplierName, confirmSimilar: true, operationKey: crypto.randomUUID(),
  });
  await page.goto(`${hub}?tab=orders&orderFilter=supplier&supplierId=${unusedSupplier.id}`);
  await expect(page.getByRole('button', { name: unusedSupplierName, exact: true })).toBeVisible();
  await expect(page.getByText('No purchase orders match this view.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'PO or request reference' }).fill(draft.reference);
  const match = page.getByRole('link', { name: draft.reference, exact: true });
  expect((await match.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await match.click();
  await page.getByRole('link', { name: 'Orders', exact: true }).click();
  await page.getByRole('searchbox', { name: 'PO or request reference' }).fill('');
  await expect(page.getByRole('button', { name: unusedSupplierName, exact: true })).toBeVisible();

  await page.goto(`${hub}?tab=requests&requestFilter=mine`);
  await page.getByRole('link', { name: request.reference, exact: true }).click();
  await page.getByRole('link', { name: 'Requests', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Request filter' })).toHaveText('My requests');
  await expect(page.getByRole('tab', { name: 'Requests' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('searchbox', { name: 'PO or request reference' }).fill(draft.reference);
  await expect(page.getByRole('link', { name: draft.reference, exact: true })).toBeVisible();

  await page.goto(`${hub}?tab=orders&orderFilter=draft`);
  const orderRow = page.getByRole('row').filter({ hasText: draft.reference });
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(orderRow).toHaveCSS('display', 'table-row');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(orderRow).toHaveCSS('display', 'grid');
  await expect(orderRow.getByRole('link')).toHaveCount(1);
  await orderRow.getByRole('link', { name: draft.reference, exact: true }).click();
  await page.getByRole('link', { name: 'Orders', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Order filter' })).toHaveText('Draft orders');
  await expect(page.getByRole('tab', { name: 'Orders' })).toHaveAttribute('aria-selected', 'true');

  await owner.mutation(purchasing.issuePurchaseOrder, {
    orderId: draft.id as Id<'purchaseOrders'>, expectedRevision: draft.revision!, operationKey: crypto.randomUUID(),
  });
  // At phone width the action reads "Receive"; its accessible name matches the visible label.
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: /Receive delivery/ });
  const search = sheet.getByRole('searchbox', { name: 'Search open orders' });
  await search.fill(token);
  await sheet.getByRole('button', { name: new RegExp(draft.reference) }).click();
  const quantity = sheet.getByLabel('Accepted now');
  await quantity.fill('2');
  await search.fill(draft.reference);
  await expect(sheet.getByRole('button', { name: new RegExp(draft.reference) })).toBeVisible();
  await expect(quantity).toHaveValue('2');
  await quantity.fill('');
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sheet).toBeHidden();
  // A closed sheet then takes its own step out of the browser's history, which would stop another page from loading.
  await expect.poll(() => page.evaluate(() => (window.history.state as { __panelStep?: { depth: number } } | null)?.__panelStep?.depth ?? 0)).toBe(0);

  await page.goto(`${hub}?tab=receipts`);
  await page.getByRole('searchbox', { name: 'Receipt or delivery reference' }).fill(deliveryReference);
  const receiptLink = page.getByRole('link', { name: receipt.reference, exact: true });
  await expect(receiptLink.locator('..')).toContainText(supplierName);
  await receiptLink.click();
  await page.getByRole('link', { name: 'Receipts', exact: true }).click();
  await expect(page.getByRole('searchbox', { name: 'Receipt or delivery reference' })).toHaveValue(deliveryReference);
  await expect(receiptLink).toBeVisible();
});

test('Stock sections stay keyboard reachable with an expanded sidebar, icon rail and phone header', async ({ page }) => {
  await setupStockOwner(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/admin/stock/balances');
  const local = page.getByRole('navigation', { name: 'Stock pages', includeHidden: true });
  await expect(local).toBeHidden();
  await expect(page.getByTestId('approvals-button')).toBeVisible();
  const sidebarActivity = page.locator('[data-stock-pages]').getByRole('link', { name: 'Activity' });
  await sidebarActivity.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/stock\/activity/);
  await page.getByRole('button', { name: 'Toggle Sidebar', exact: true }).first().click();
  await expect(local.getByRole('link')).toHaveCount(7);
  await expect(local.getByRole('link', { name: 'Activity' })).toHaveAttribute('aria-current', 'page');
  await page.setViewportSize({ width: 390, height: 844 });
  await local.getByRole('link', { name: 'Balances' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/stock\/balances/);
  // On a phone the branch is in the menu (the admin has no top bar).
  await page.locator('[data-admin-menu]').click();
  await expect(page.locator('[data-mobile="true"]')).toContainText('Koh Samui');
});

test.describe('Stock touch layouts', () => {
  test.use({ hasTouch: true });

  test('catalog and balances adapt to the available iPad width and keep the active selection on rotation', async ({ page }) => {
    test.setTimeout(90_000);
    const { owner, branchId } = await setupStockOwner(page);
    const token = crypto.randomUUID().slice(0, 8);
    const name = `Aloe travel pack ${token}`;
    await owner.mutation(stock.saveProduct, {
      branchId, name, vatProfile: 'standard',
      variants: [{ label: 'Travel size', sku: token, price: 12000, status: 'active' }],
    });
    await page.goto('/admin/stock/products');
    // The list shows the unfiltered first page, which may already hold the new product, until the
    // search term settles (a debounce) and the list reloads. A row opened before then is thrown away
    // with the old list. Search for a term nothing matches first: its empty message proves the
    // filter has been applied, so the list cannot reload again once the real term is typed.
    const search = page.getByRole('searchbox', { name: 'Search products by name or SKU' });
    const unmatched = crypto.randomUUID().slice(0, 8);
    await search.fill(unmatched);
    await expect(page.getByText(`No active products match “${unmatched}”.`)).toBeVisible();
    await search.fill(token);
    const product = page.getByRole('row').filter({ hasText: name });
    const menu = product.getByRole('button', { name: `Actions for ${name}` });

    for (const [width, height] of [[320, 800], [390, 844], [600, 900], [820, 1180], [1180, 820]]) {
      await page.setViewportSize({ width, height });
      await expect(product).toBeVisible();
      const compact = width < 640;
      await expect(product).toHaveCSS('display', compact ? 'grid' : 'table-row');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (compact) {
        const titleButton = product.getByRole('link', { name, exact: true });
        await expect(titleButton).toBeVisible();
        await expect(menu).toBeVisible();
        // A tap anywhere on the row opens the product, so the row is the name's target.
        await expect.poll(async () => {
          const [title, action, row] = await Promise.all([titleButton.boundingBox(), menu.boundingBox(), product.boundingBox()]);
          if (!title || !action || !row) return null;
          const under = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.closest('a, button')?.textContent, [row.x + 4, row.y + row.height - 4]);
          return {
            actionOk: action.height >= 44,
            titleOk: row.height >= 44 && under === name,
            sameRow: Math.min(title.y + title.height, action.y + action.height) > Math.max(title.y, action.y),
          };
        }).toEqual({ actionOk: true, titleOk: true, sameRow: true });
      }
      if (process.env.CAPTURE_SCREENSHOTS) {
        await page.screenshot({ path: test.info().outputPath(`product-list-${width}.png`) });
      }
      await menu.tap();
      await expect(page.getByRole('menuitem', { name: 'Show variants' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menuitem', { name: 'Show variants' })).toBeHidden();
    }

    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/admin/stock/balances?q=${token}`);
    const balance = page.getByRole('row').filter({ hasText: name });
    await page.getByRole('button', { name: 'Select', exact: true }).tap();
    await balance.getByRole('checkbox').check();
    const actions = page.getByRole('toolbar', { name: 'Actions for selected item', exact: true });
    await expect(actions).toContainText('1 selected');
    await expect(actions.getByRole('button', { name: 'Opening stock' })).toBeVisible();
    await actions.getByRole('button', { name: 'More stock actions' }).tap();
    await expect(page.getByRole('menuitem', { name: 'Request 1' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Create order' })).toBeVisible();
    await page.keyboard.press('Escape');
    const clear = actions.getByRole('button', { name: 'Clear selection' });
    await clear.focus();
    for (const [width, height] of [[820, 1180], [1180, 820], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(balance.getByRole('checkbox')).toBeChecked();
      await expect(page.getByRole('toolbar')).toHaveCount(1);
      await expect(clear).toBeInViewport();
      await expect(clear).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await clear.tap();
    await expect(actions).toHaveCount(0);

    await page.goto('/admin/stock/expansion');
    const filters = page.getByRole('button', { name: 'Filters', exact: true });
    await filters.tap();
    const filterSheet = page.getByRole('dialog', { name: 'Transfer filters' });
    await filterSheet.getByRole('combobox', { name: 'Transfer direction' }).tap();
    await page.getByRole('option', { name: 'Incoming', exact: true }).tap();
    await filterSheet.getByRole('button', { name: 'Done', exact: true }).tap();
    await expect(filterSheet).toBeHidden();
    await expect(filters).toBeFocused();
    await expect(page.getByText('Incoming · In transit', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/direction=destination&status=inTransit/);
    await page.reload();
    await expect(page.getByText('Incoming · In transit', { exact: true })).toBeVisible();
  });
});
