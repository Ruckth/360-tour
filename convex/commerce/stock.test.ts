// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { emptyStockRoles } from './private/stockAccess';
import { writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const paginationOpts = { numItems: 25, cursor: null };

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const manager = t.withIdentity({ email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'manager' });
  const cashier = t.withIdentity({ email: 'cashier@example.com', emailVerified: true, tokenIdentifier: 'cashier' });
  const { branchId, otherBranchId, managerId, cashierId } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const otherBranchId = await seedTestBranch(ctx, 'other');
    const managerId = await ctx.db.insert('staffGrants', {
      role: 'manager', branchIds: [branchId, otherBranchId], email: 'manager@example.com', tokenIdentifier: 'manager',
      createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    const cashierId = await ctx.db.insert('staffGrants', {
      role: 'cashier', branchIds: [branchId], email: 'cashier@example.com', tokenIdentifier: 'cashier',
      createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    return { branchId, otherBranchId, managerId, cashierId };
  });
  await owner.mutation(stock.setGrant, {
    branchId, staffGrantId: managerId, roles: { ...emptyStockRoles, lead: true, buyer: true, receiver: true }, expectedRevision: 0,
  });
  const productId = await manager.mutation(stock.saveProduct, {
    branchId, name: 'Handwoven Robe', vatProfile: 'standard', variants: [{ label: 'Medium', sku: 'ROB-019', price: 74_900 }],
  });
  const product = await manager.query(stock.getProduct, { branchId, productId });
  return { t, owner, cashier, manager, branchId, otherBranchId, productId, managerId, cashierId, variantId: product!.variants[0]._id };
}

it('looks up staff beyond the first grant page without returning another branch’s cashier', async () => {
  const { owner, branchId, otherBranchId, cashier } = await fixture();
  const first = { numItems: 1, cursor: null };
  expect((await owner.query(stock.listGrants, { branchId, paginationOpts: first })).page.map(row => row.email))
    .not.toContain('cashier@example.com');
  const lookup = (branch: typeof branchId, email: string) => owner.query(stock.listGrants, {
    branchId: branch, email, paginationOpts: first,
  });
  const match = await lookup(branchId, ' CASHIER@EXAMPLE.COM ');
  expect(match.page.map(row => row.email)).toEqual(['cashier@example.com']);
  expect(match).toMatchObject({ isDone: true, continueCursor: '' });
  const unavailable = { page: [], isDone: true, continueCursor: '' };
  expect(await lookup(otherBranchId, 'cashier@example.com')).toEqual(unavailable);
  expect(await lookup(branchId, 'cashier@')).toEqual(unavailable);
  expect(await lookup(branchId, 'unknown@example.com')).toEqual(unavailable);
  await expect(lookup(branchId, 'a'.repeat(255))).rejects.toMatchObject({ data: { code: 'INVALID_EMAIL' } });
  await expect(cashier.query(stock.listGrants, { branchId, email: 'manager@example.com', paginationOpts: first })).rejects.toThrow();
});

it('keeps branch roles and direct permissions off until an owner grants them', async () => {
  const { owner, manager, cashier, cashierId, branchId, otherBranchId } = await fixture();
  await expect(cashier.query(stock.listBalances, { branchId, paginationOpts })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  expect((await cashier.query(api.auth.staffAccess.myAccess)).capabilities.stock).toBeUndefined();
  await expect(manager.query(stock.listBalances, { branchId: otherBranchId, paginationOpts })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(cashier.query(stock.access, { branchId: otherBranchId })).rejects.toMatchObject({ data: { code: 'BRANCH_FORBIDDEN' } });
  await expect(manager.query(stock.access, { branchId })).resolves.toMatchObject({
    read: true, buyer: true, receiver: true, directOrder: false, directReceipt: false,
  });
  await owner.mutation(stock.setBranchPolicy, { branchId, directOrder: true, directReceipt: true, expectedRevision: 0 });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: cashierId, roles: { ...emptyStockRoles, requester: true }, expectedRevision: 0 });
  await expect(manager.query(stock.access, { branchId })).resolves.toMatchObject({ directOrder: true, directReceipt: true });
  await expect(cashier.query(stock.access, { branchId })).resolves.toMatchObject({ read: true, requester: true, directOrder: false, directReceipt: false });
  expect((await cashier.query(api.auth.staffAccess.myAccess)).capabilities.stock).toBe(true);
  await expect(cashier.mutation(stock.setBranchPolicy, { branchId, directOrder: false, directReceipt: false, expectedRevision: 1 })).rejects.toThrow('Not authorized');
});

it('returns absent balances from catalog search and joins On order, then audits catalog edits', async () => {
  const { t, manager, branchId, variantId, productId } = await fixture();
  const balance = (search: string) => manager.query(stock.listBalances, { branchId, search, paginationOpts });
  await expect(balance('robe')).resolves.toMatchObject({ page: [{ variantId, onHand: 0, onOrder: 0, revision: 0 }] });
  await expect(manager.query(stock.selectedBalances, { branchId, variantIds: ['invalid-id', variantId, variantId] }))
    .resolves.toMatchObject([{ variantId, onHand: 0, hasBalance: false }]);
  await t.run(async ctx => {
    await ctx.db.insert('stockIncoming', { branchId, variantId, quantity: 12 });
  });
  await expect(balance('rob-019')).resolves.toMatchObject({ page: [{ variantId, onHand: 0, onOrder: 12 }] });
  const product = await manager.query(stock.getProduct, { branchId, productId });
  await manager.mutation(stock.saveProduct, {
    branchId, productId, expectedRevision: product!.product.revision, name: 'Linen Robe', vatProfile: 'standard',
    variants: [{ variantId, label: 'Medium', sku: 'ROB-019', price: 79_900 }],
  });
  await expect(balance('linen')).resolves.toMatchObject({ page: [{ variantId, price: 79_900 }] });
  await expect(balance('handwoven')).resolves.toMatchObject({ page: [] });
  await expect(manager.query(stock.productHistory, { branchId, productId, paginationOpts })).resolves.toMatchObject({
    page: [{ after: { name: 'Linen Robe', minPrice: 79_900 } }, { after: { name: 'Handwoven Robe' } }],
  });
  await manager.mutation(stock.archiveProduct, { branchId, productId, expectedRevision: product!.product.revision + 1 });
  await expect(balance('linen')).resolves.toMatchObject({ page: [] });
  await expect(manager.query(stock.productHistory, { branchId, productId, paginationOpts })).resolves.toMatchObject({
    page: [{ after: { status: 'archived' } }, expect.anything(), expect.anything()],
  });
});

it('supplies branch reorder points to both request lookups without changing stock or valuation', async () => {
  const { t, owner, cashier, cashierId, manager, managerId, branchId, otherBranchId, variantId } = await fixture();
  const args = { branchId, variantId, expectedRevision: 0, quantity: 12 };
  await owner.mutation(stock.setGrant, {
    branchId, staffGrantId: cashierId, roles: { ...emptyStockRoles, requester: true }, expectedRevision: 0,
  });
  await expect(cashier.mutation(stock.setReorderPoint, args)).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(manager.mutation(stock.setReorderPoint, { ...args, branchId: otherBranchId }))
    .rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(manager.mutation(stock.setReorderPoint, { ...args, quantity: 1.5 })).rejects.toThrow();
  // It answers with the revision it wrote, and with null when the point already was that: only a write can be undone.
  await expect(manager.mutation(stock.setReorderPoint, args)).resolves.toBe(1);
  await expect(manager.mutation(stock.setReorderPoint, args)).resolves.toBeNull();
  const ordinary = await cashier.query(stock.listBalances, { branchId, search: 'robe', paginationOpts });
  expect(ordinary.page[0]).toMatchObject({ variantId, onHand: 0, onOrder: 0 });
  expect(ordinary.page[0]).not.toHaveProperty('reorderPoint');
  const read = () => cashier.query(stock.selectedBalances, { branchId, variantIds: [variantId], includeReorderPoint: true });
  await expect(read()).resolves.toMatchObject([{
    variantId, reorderPoint: 12, reorderPointRevision: 1, onHand: 0, onOrder: 0, hasBalance: false, price: 74_900,
  }]);
  await expect(cashier.query(stock.listBalances, { branchId, search: 'robe', paginationOpts, includeReorderPoint: true }))
    .resolves.toMatchObject({ page: [{ variantId, reorderPoint: 12 }] });
  await owner.mutation(stock.setGrant, {
    branchId: otherBranchId, staffGrantId: managerId, roles: { ...emptyStockRoles, lead: true }, expectedRevision: 0,
  });
  await manager.mutation(stock.setReorderPoint, { ...args, branchId: otherBranchId, quantity: 5 });
  await expect(manager.query(stock.selectedBalances, { branchId: otherBranchId, variantIds: [variantId], includeReorderPoint: true }))
    .resolves.toMatchObject([{ variantId, reorderPoint: 5 }]);
  await expect(manager.mutation(stock.setReorderPoint, { ...args, quantity: 15 }))
    .rejects.toMatchObject({ data: { code: 'STALE_REORDER_POINT' } });
  await manager.mutation(stock.setReorderPoint, { ...args, quantity: null, expectedRevision: 1 });
  expect((await read())[0]).not.toHaveProperty('reorderPoint');
  await expect(read()).resolves.toMatchObject([{ reorderPointRevision: 2, hasBalance: false }]);
  expect(await t.run(ctx => ctx.db.query('stockMovements').first())).toBeNull();
});

it('keeps configured low balances within the selected branch, out of stock and below zero included', async () => {
  const { t, owner, manager, managerId, branchId, otherBranchId, variantId } = await fixture();
  await owner.mutation(stock.setGrant, {
    branchId: otherBranchId, staffGrantId: managerId, roles: { ...emptyStockRoles, lead: true }, expectedRevision: 0,
  });
  const point = { variantId, expectedRevision: 0, quantity: 8 };
  await manager.mutation(stock.setReorderPoint, { ...point, branchId });
  await manager.mutation(stock.setReorderPoint, { ...point, branchId: otherBranchId });
  const low = (id: typeof branchId) => manager.query(stock.listBalances, { branchId: id, lowOnly: true, paginationOpts });
  await expect(low(branchId)).resolves.toMatchObject({ page: [] });
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'opening', delta: 8, sourceKey: 'low-stock-opening', actor: 'manager' }));
  await expect(low(branchId)).resolves.toMatchObject({ page: [{ variantId, onHand: 8, reorderPoint: 8 }] });
  await expect(low(otherBranchId)).resolves.toMatchObject({ page: [] });
  // Out of stock and below zero stay on the list: it is everything at or below the reorder point.
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'adjust', delta: -8, sourceKey: 'low-stock-empty', actor: 'manager' }));
  await expect(low(branchId)).resolves.toMatchObject({ page: [{ variantId, onHand: 0, reorderPoint: 8 }] });
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'sale', delta: -2, sourceKey: 'low-stock-oversold', actor: 'cashier', allowNegative: true }));
  await expect(low(branchId)).resolves.toMatchObject({ page: [{ variantId, onHand: -2, reorderPoint: 8 }] });
  await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, kind: 'adjust', delta: 11, sourceKey: 'low-stock-refilled', actor: 'manager' }));
  await expect(low(branchId)).resolves.toMatchObject({ page: [] });
  await expect(manager.query(stock.listBalances, { branchId, lowOnly: true, recountOnly: true, paginationOpts }))
    .rejects.toMatchObject({ data: { code: 'STOCK_FILTER_CONFLICT' } });
});

it('finds legacy variant SKUs, reports archive impact, and restores the same product with merged audit history', async () => {
  const { t, manager, cashier, branchId, productId, variantId } = await fixture();
  await t.run(async ctx => {
    await ctx.db.patch(variantId, { normalizedSku: undefined, sku: 'SPA-ALOE-060' });
    await writeStockMovement(ctx, { branchId, variantId, kind: 'opening', delta: 8, sourceKey: 'catalog-impact-opening', actor: 'manager' });
    const supplier = { name: 'Catalog supplier' };
    const supplierId = await ctx.db.insert('suppliers', {
      ...supplier, nameKey: 'catalog supplier', status: 'active', revision: 1, createdAt: 1, updatedAt: 1,
    });
    const orderId = await ctx.db.insert('purchaseOrders', {
      branchId, reference: 'PO-CATALOG', referenceCode: 'TALOG', supplierId, supplier, status: 'ordered', phase: 'open',
      issuedRevision: 1, revision: 1, lineCount: 1, openLineCount: 1, orderedUnits: 7, acceptedUnits: 0,
      dueUnits: 7, totalCost: 35_000, createdByKey: 'manager', createdByLabel: 'Manager', createdAt: 1, updatedAt: 1,
    });
    await ctx.db.insert('purchaseOrderLines', {
      orderId, branchId, variantId, item: { productName: 'Handwoven Robe', variantLabel: 'Medium' },
      ordered: 7, cancelled: 0, accepted: 0, rejected: 0, acceptedValue: 0, corrected: 0, returned: 0, open: true, sort: 0,
    });
    await ctx.db.insert('stockIncoming', { branchId, variantId, quantity: 7 });
  });
  const find = () => manager.query(stock.listProducts, { branchId, status: 'active', search: 'SPA-ALOE-060', paginationOpts });
  await expect(find()).resolves.toMatchObject({ page: [{ _id: productId, categoryName: 'General' }] });
  await expect(manager.query(stock.productArchiveImpact, { branchId, productId }))
    .resolves.toMatchObject({ onHand: 8, onOrder: 7, openOrders: 1, variantCount: 1 });
  await manager.mutation(stock.archiveProduct, { branchId, productId, expectedRevision: 1 });
  await expect(find()).resolves.toMatchObject({ page: [] });
  await expect(cashier.mutation(stock.restoreProduct, { branchId, productId, expectedRevision: 2 })).rejects.toThrow();
  await expect(manager.mutation(stock.restoreProduct, { branchId, productId, expectedRevision: 1 })).rejects.toThrow('This product changed');
  await manager.mutation(stock.restoreProduct, { branchId, productId, expectedRevision: 2 });
  await expect(find()).resolves.toMatchObject({ page: [{ _id: productId, revision: 3 }] });
  const first = await manager.query(stock.productHistory, { branchId, productId, allTargets: true,
    paginationOpts: { numItems: 2, cursor: null } });
  expect(first.page).toMatchObject([{ targetType: 'product', after: { status: 'active' } },
    { targetType: 'product', after: { status: 'archived' } }]);
  const second = await manager.query(stock.productHistory, { branchId, productId, allTargets: true,
    paginationOpts: { numItems: 2, cursor: first.continueCursor } });
  expect(second.page).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetType: 'variant', targetId: variantId, revisionBefore: 0, after: expect.objectContaining({ price: 74_900 }) }),
    expect.objectContaining({ targetType: 'product', revisionBefore: 0, categoryNames: expect.objectContaining({}) }),
  ]));
});

it('rejects canonical duplicates across imported and indexed variants and stops a conflicting backfill', async () => {
  const { t, manager, branchId, productId, variantId } = await fixture();
  await t.run(ctx => ctx.db.patch(variantId, { sku: ' Ｓｐａ-０１ ', normalizedSku: undefined }));
  const search = () => manager.query(stock.listProducts, { branchId, search: 'sPa-01', paginationOpts });
  await expect(search()).resolves.toMatchObject({ page: [{ _id: productId }] });
  const product = { branchId, name: 'Oil', vatProfile: 'standard' as const, variants: [{ label: 'Large', sku: 'SPA-01', price: 12_000 }] };
  await expect(manager.mutation(stock.saveProduct, product)).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_SKU' } });
  const duplicate = await t.run(ctx => ctx.db.insert('productVariants', {
    productId, optionValueIds: [], label: 'Import', sku: 'spa-01', price: 12_000, status: 'active', revision: 1,
  }));
  const backfill = () => t.mutation(internal.commerce.stock.backfillVariantSearch, { productId, paginationOpts });
  await expect(backfill()).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_SKU' } });
  expect((await t.run(ctx => ctx.db.get(variantId)))?.normalizedSku).toBeUndefined();
  await t.mutation(internal.commerce.stock.clearConflictingSku, {
    variantId: duplicate, keepVariantId: variantId, expectedSku: 'spa-01', expectedProductRevision: 1,
  });
  await expect(backfill()).resolves.toMatchObject({ isDone: true, updated: 1 });
  await expect(backfill()).resolves.toMatchObject({ isDone: true, updated: 0 });
  await expect(search()).resolves.toMatchObject({ page: [{ _id: productId }] });
  await expect(manager.mutation(stock.saveProduct, product)).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_SKU' } });
});

it('clears a blank imported SKU from the pending range during backfill', async () => {
  const { t, productId, variantId } = await fixture();
  await t.run(ctx => ctx.db.patch(variantId, { sku: '　 ', normalizedSku: undefined }));
  const backfill = () => t.mutation(internal.commerce.stock.backfillVariantSearch, { productId, paginationOpts });
  expect((await backfill()).updated).toBe(1);
  const row = await t.run(ctx => ctx.db.get(variantId));
  expect(row?.sku).toBeUndefined();
  expect(row?.normalizedSku).toBeUndefined();
  expect((await backfill()).updated).toBe(0);
});

it('finds a pre-backfill SKU in branch item pickers and filters archived variants and products', async () => {
  const { t, manager, branchId, otherBranchId, productId, variantId } = await fixture();
  // An empty search text, not a missing one: a code is also looked up there, and convex-test cannot search a missing field.
  await t.run(ctx => ctx.db.patch(variantId, { sku: ' ＲＯＢ-０１９ ', normalizedSku: undefined, searchText: '' }));
  await manager.mutation(stock.setReorderPoint, { branchId, variantId, quantity: 2, expectedRevision: 0 });
  const picker = { branchId, search: 'Rob-019', paginationOpts, includeReorderPoint: true };
  await expect(manager.query(stock.listBalances, picker)).resolves.toMatchObject({
    page: [{ variantId, reorderPoint: 2, onHand: 0 }], isDone: true, continueCursor: '',
  });
  await expect(manager.query(stock.listBalances, { ...picker, branchId: otherBranchId })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(manager.query(stock.listBalances, { ...picker, recountOnly: true })).rejects.toMatchObject({ data: { code: 'STOCK_FILTER_CONFLICT' } });
  const activeProduct = await manager.mutation(stock.saveProduct, {
    branchId, name: 'Rob-019 replacement', vatProfile: 'standard',
    variants: [{ label: 'Refill', price: 3500 }],
  });
  const activeVariant = (await manager.query(stock.getProduct, { branchId, productId: activeProduct }))!.variants[0];
  const textMatch = { page: [{ variantId: activeVariant._id }], isDone: true };
  await t.run(ctx => ctx.db.patch(variantId, { status: 'archived', searchText: 'Rob-019' }));
  await expect(manager.query(stock.listBalances, picker)).resolves.toMatchObject(textMatch);
  await t.run(async ctx => {
    await ctx.db.patch(variantId, { status: 'active' });
    await ctx.db.patch(productId, { status: 'archived' });
  });
  await expect(manager.query(stock.listBalances, picker)).resolves.toMatchObject(textMatch);
});

it('audits a targeted SKU repair on an archived oversized import and resumes the blocked backfill', async () => {
  const { t, productId, variantId } = await fixture();
  const duplicate = await t.run(async ctx => {
    await ctx.db.patch(productId, { status: 'archived', variantCount: 54 });
    const dup = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: 'Imported duplicate', sku: ' ＲＯＢ-019 ', barcode: '12345', price: 100,
      status: 'archived', revision: 7,
    });
    for (let i = 0; i < 52; i++) {
      await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: String(i), sku: `IMPORT-${i}`,
        price: 100, status: 'active', revision: 1 });
    }
    return dup;
  });
  const firstBatch = () => t.mutation(internal.commerce.stock.backfillVariantSearch, { productId, paginationOpts });
  await expect(firstBatch()).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_SKU' } });
  const reviewed = { variantId: duplicate, keepVariantId: variantId, expectedSku: ' ＲＯＢ-019 ', expectedProductRevision: 1 };
  const clear = (args: typeof reviewed) => t.mutation(internal.commerce.stock.clearConflictingSku, args);
  await expect(clear({ ...reviewed, expectedSku: 'rob-019' })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
  await expect(clear({ ...reviewed, keepVariantId: duplicate })).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
  await expect(clear({ ...reviewed, expectedProductRevision: 0 })).rejects.toMatchObject({ data: { code: 'STALE_STOCK_PRODUCT' } });
  await expect(clear(reviewed)).resolves.toBeNull();
  await expect(clear(reviewed)).rejects.toMatchObject({ data: { code: 'STOCK_SKU_CONFLICT_CHANGED' } });
  const after = await t.run(async ctx => ({
    repaired: await ctx.db.get(duplicate), kept: await ctx.db.get(variantId), product: await ctx.db.get(productId),
    history: await ctx.db.query('commerceAdjustments').collect(),
  }));
  expect(after.repaired).toMatchObject({ barcode: '12345', price: 100, status: 'archived', revision: 8 });
  expect(after.repaired?.sku).toBeUndefined();
  expect(after.repaired?.normalizedSku).toBeUndefined();
  expect(after.repaired?.searchText).not.toContain('rob-019');
  expect(after.kept).toMatchObject({ sku: 'ROB-019', revision: 1 });
  expect(after.product).toMatchObject({ revision: 2, variantCount: 54, status: 'archived' });
  expect(after.history.filter(a => a.actor === 'system:stock-sku-repair')).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetId: duplicate, before: { sku: ' ＲＯＢ-019 ' }, after: { sku: null }, revisionBefore: 7, revisionAfter: 8 }),
    expect.objectContaining({ targetId: productId, revisionBefore: 1, revisionAfter: 2 }),
  ]));
  let page = await firstBatch();
  while (!page.isDone) {
    page = await t.mutation(internal.commerce.stock.backfillVariantSearch, {
      productId, paginationOpts: { ...paginationOpts, cursor: page.continueCursor },
    });
  }
  await expect(firstBatch()).resolves.toMatchObject({ updated: 0 });
});

it('holds SKU assignment for a large pending import until every possible match fits in the read', async () => {
  const { t, manager, branchId, productId } = await fixture();
  await t.run(async ctx => {
    for (let i = 0; i < 51; i++) {
      await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: String(i), sku: `LOT-${i}`,
        price: 100, status: 'active', revision: 1 });
    }
  });
  const product = { branchId, name: 'Cream', vatProfile: 'standard' as const, variants: [{ label: 'Large', sku: 'NEW', price: 12_000 }] };
  await expect(manager.mutation(stock.saveProduct, product)).rejects.toMatchObject({ data: { code: 'PRODUCT_SEARCH_NOT_READY' } });
  let cursor: string | null = null;
  for (;;) {
    const page: { isDone: boolean; continueCursor: string } = await t.mutation(internal.commerce.stock.backfillVariantSearch, {
      paginationOpts: { numItems: 20, cursor },
    });
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  await expect(manager.mutation(stock.saveProduct, product)).resolves.toBeDefined();
  await expect(manager.query(stock.listProducts, { branchId, search: 'ｌｏｔ-５０', paginationOpts }))
    .resolves.toMatchObject({ page: [{ _id: productId }] });
});

it('backfills existing variant search without rewriting its business revision', async () => {
  const { t, manager, branchId, productId } = await fixture();
  const legacy = await t.run(async ctx => await ctx.db.insert('productVariants', {
    productId, optionValueIds: [], label: 'Legacy Label', sku: 'OLD-43', price: 400, status: 'active', revision: 3,
  }));
  expect(await t.mutation(internal.commerce.stock.backfillVariantSearch, { productId, paginationOpts })).toMatchObject({ updated: 1, isDone: true });
  await expect(manager.query(stock.listBalances, { branchId, search: 'old-43', paginationOpts })).resolves.toMatchObject({ page: [{ variantId: legacy }] });
  await expect(t.run(async ctx => await ctx.db.get(legacy))).resolves.toMatchObject({ revision: 3, normalizedSku: 'old-43' });
});

it('refreshes an imported product with more than 50 variants across bounded rename batches', async () => {
  vi.useFakeTimers();
  try {
    const { t, manager, branchId, productId } = await fixture();
    const last = await t.run(async ctx => {
      const product = await ctx.db.get(productId);
      await ctx.db.patch(productId, { variantCount: 52 });
      let last;
      for (let index = 1; index < 52; index++) {
        last = await ctx.db.insert('productVariants', {
          productId, optionValueIds: [], label: index === 1 ? ' Legacy 1 ' : 'Legacy ' + index, sku: index === 1 ? '' : 'LEG-' + index, price: 100, status: 'active',
          revision: 1, productName: product!.name, productStatus: 'active', searchText: product!.name + ' Legacy ' + index,
        });
      }
      return last!;
    });
    const product = await manager.query(stock.getProduct, { branchId, productId });
    expect(product).toMatchObject({ hasMoreVariants: true });
    await manager.mutation(stock.saveProduct, {
      branchId, productId, expectedRevision: product!.product.revision, name: 'Renamed Linen Robe', vatProfile: 'standard',
      variants: product!.variants.map(({ _id: variantId, label, sku, price, status }) => ({ variantId, label: label.trim(), sku: sku?.trim() || undefined, price, status })),
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(t.run(async ctx => await ctx.db.get(last))).resolves.toMatchObject({ productName: 'Renamed Linen Robe', revision: 1 });
    await manager.mutation(stock.archiveProduct, { branchId, productId, expectedRevision: product!.product.revision + 1 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    await expect(t.run(async ctx => await ctx.db.get(last))).resolves.toMatchObject({ productStatus: 'archived' });
  } finally {
    vi.useRealTimers();
  }
});

it('replays exact posts, rejects changed input or withdrawn permissions, and confirms stale counts safely', async () => {
  const { t, owner, manager, branchId, variantId, managerId } = await fixture();
  const opening = { branchId, kind: 'opening' as const, operationKey: 'open:1', lines: [{ variantId, quantity: 5, expectedRevision: 0 }] };
  const operationId = await manager.mutation(stock.postOperation, opening);
  const staleCount = { branchId, kind: 'count' as const, operationKey: 'count:1', reason: 'Shelf count',
    lines: [{ variantId, quantity: 2, expectedRevision: 1 }] };
  const sale = { branchId, variantId, delta: -3, kind: 'sale' as const, sourceKey: 'sale:test:robe', actor: 'cashier', allowNegative: true };
  const first = await t.run(async ctx => await writeStockMovement(ctx, sale));
  expect(await t.run(async ctx => await writeStockMovement(ctx, sale))).toEqual(first);
  await expect(manager.mutation(stock.postOperation, opening)).resolves.toEqual(operationId);
  await expect(manager.mutation(stock.postOperation, { ...opening, lines: [{ variantId, quantity: 7, expectedRevision: 0 }] }))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
  await expect(manager.mutation(stock.postOperation, staleCount)).rejects.toMatchObject({ data: { code: 'STALE_STOCK_BALANCE' } });
  await expect(manager.query(stock.listActivity, { branchId, kind: 'sale', paginationOpts })).resolves.toMatchObject({
    page: [{ _id: first.movementId, before: 5, after: 2, itemLabel: 'Handwoven Robe · Medium' }],
  });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: managerId, roles: emptyStockRoles, expectedRevision: 1 });
  await expect(manager.mutation(stock.postOperation, opening)).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
});

it('preserves a blocked correction as a report, bounds reversals, and clears recount with a zero-change verified count', async () => {
  const { t, manager, branchId, variantId } = await fixture();
  const op = await manager.mutation(stock.postOperation, { branchId, kind: 'opening', operationKey: 'opening',
    lines: [{ variantId, quantity: 5, expectedRevision: 0 }] });
  const operation = await manager.query(stock.getOperation, { branchId, operationId: op });
  const linked = await manager.query(stock.getMovement, { branchId, movementId: operation.lines[0].movementId });
  expect(linked).toMatchObject({ operationId: op });
  expect(linked.receiptId).toBeUndefined();
  const movementId = operation.lines[0].movementId;
  await t.run(async ctx => await writeStockMovement(ctx, {
    branchId, variantId, kind: 'sale', delta: -4, sourceKey: 'sale:correction-example:robe', actor: 'desk',
  }));
  const correction = { branchId, movementId, quantity: 3, expectedRevision: 2, reason: 'Wrong opening units' };
  await expect(manager.query(stock.previewCorrection, { branchId, movementId, quantity: 3 })).resolves.toMatchObject({
    requiresReconciliation: true, available: 5, line: { before: 1, after: -2 },
  });
  const { reportId, operationId } = await manager.mutation(stock.postCorrection, { ...correction, operationKey: 'blocked' });
  expect(operationId).toBeNull();
  expect(reportId).not.toBeNull();
  await expect(manager.query(stock.listReports, { branchId, paginationOpts })).resolves.toMatchObject({
    page: [{ _id: reportId, requestedQuantity: 3, reviewedRevision: 2 }],
  });
  await expect(manager.mutation(stock.postCorrection, { ...correction, confirmNegative: true, operationKey: 'invalid' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_RECONCILIATION_REQUIRED' } });
  const result = await manager.mutation(stock.postCorrection, {
    ...correction, reportId: reportId!, physicalCount: 0, confirmNegative: true, operationKey: 'confirmed',
  });
  expect(result.operationId).not.toBeNull();
  await expect(manager.query(stock.listBalances, { branchId, recountOnly: true, paginationOpts })).resolves.toMatchObject({
    page: [{ onHand: -2, needsRecount: true }],
  });
  await expect(manager.query(stock.previewCorrection, { branchId, movementId, quantity: 3 })).rejects.toMatchObject({ data: { code: 'STOCK_CORRECTION_LIMIT' } });

  await t.run(async ctx => await writeStockMovement(ctx, {
    branchId, variantId, kind: 'direct_receipt', delta: 2, sourceKey: 'direct:recount-example:robe', actor: 'desk',
  }));
  await manager.mutation(stock.postOperation, { branchId, kind: 'count', operationKey: 'verify',
    lines: [{ variantId, quantity: 0, expectedRevision: 4 }] });
  await expect(manager.query(stock.listBalances, { branchId, recountOnly: true, paginationOpts })).resolves.toMatchObject({ page: [] });
  await expect(manager.query(stock.listActivity, { branchId, kind: 'count', paginationOpts })).resolves.toMatchObject({
    page: [{ delta: 0, before: 0, after: 0 }],
  });
});

it('requires a lead and an adjustment reason valid for the direction', async () => {
  const { owner, manager, cashier, cashierId, branchId, variantId } = await fixture();
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: cashierId, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  const input = { branchId, kind: 'adjust' as const, operationKey: 'found', lines: [{ variantId, quantity: 5, expectedRevision: 0 }] };
  await expect(cashier.mutation(stock.postOperation, { ...input, reasonCode: 'found' })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(manager.mutation(stock.postOperation, { ...input, reasonCode: 'damaged' })).rejects.toMatchObject({ data: { code: 'INVALID_STOCK_ADJUSTMENT_REASON' } });
  await expect(manager.mutation(stock.postOperation, { ...input, reasonCode: 'other', reason: 'Other:' })).rejects.toMatchObject({ data: { code: 'STOCK_REASON_REQUIRED' } });
  await manager.mutation(stock.postOperation, { ...input, reasonCode: '  ＦＯＵＮＤ ' });
  const removal = { ...input, operationKey: 'damage', lines: [{ variantId, quantity: -2, expectedRevision: 1 }] };
  await expect(manager.mutation(stock.postOperation, { ...removal, reasonCode: 'found' })).rejects.toMatchObject({ data: { code: 'INVALID_STOCK_ADJUSTMENT_REASON' } });
  await manager.mutation(stock.postOperation, { ...removal, reasonCode: 'damaged' });
  await expect(manager.query(stock.listActivity, { branchId, kind: 'write_off', paginationOpts })).resolves.toMatchObject({
    page: [{ before: 5, after: 3, reasonCode: 'damaged' }],
  });
});

it('rejects an oversized batch and rolls back all lines when posting fails after the first write', async () => {
  const { t, manager, branchId, variantId, productId } = await fixture();
  const second = await t.run(ctx => ctx.db.insert('productVariants', {
    productId, optionValueIds: [], label: 'Large', price: 450, status: 'active', revision: 0,
  }));
  const first = { variantId, quantity: 1, expectedRevision: 0 };
  const input = { branchId, kind: 'opening' as const, operationKey: 'batch' };
  await expect(manager.mutation(stock.postOperation, { ...input, lines: Array.from({ length: 51 }, () => first) }))
    .rejects.toMatchObject({ data: { code: 'INVALID_STOCK_LINES' } });
  await expect(manager.mutation(stock.postOperation, { ...input, lines: [first, {
    ...first, variantId: second, lotReceipt: { code: 'LOT', expiresAt: Date.now() + 86_400_000 },
  }] })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_TRACKING_REQUIRED' } });
  await t.run(async ctx => {
    for (const table of ['stockLevels', 'stockMovements', 'stockOperations', 'stockOperationKeys'] as const) {
      expect(await ctx.db.query(table).first()).toBeNull();
    }
  });
  await manager.mutation(stock.postOperation, { ...input, lines: [first, { ...first, variantId: second }] });
  await expect(manager.query(stock.listActivity, { branchId, paginationOpts })).resolves.toMatchObject({ page: [
    expect.objectContaining({ itemLabel: 'Handwoven Robe · Large' }), expect.objectContaining({ itemLabel: 'Handwoven Robe · Medium' }),
  ] });
});

it('rejects movement, operation, and report IDs from another authorized branch', async () => {
  const { owner, manager, managerId, branchId, otherBranchId, variantId } = await fixture();
  await owner.mutation(stock.setGrant, { branchId: otherBranchId, staffGrantId: managerId,
    roles: { ...emptyStockRoles, lead: true, receiver: true }, expectedRevision: 0 });
  const operationId = await manager.mutation(stock.postOperation, {
    branchId, operationKey: 'main', kind: 'opening', lines: [{ variantId, quantity: 1, expectedRevision: 0 }],
  });
  const move = await manager.query(stock.getOperation, { branchId, operationId });
  const movementId = move.lines[0].movementId;
  const reportId = await manager.mutation(stock.reportProblem, { branchId, movementId, reason: 'Wrong shelf', operationKey: 'report' });
  await expect(manager.mutation(stock.reportProblem, { branchId, movementId, reason: 'Wrong item', operationKey: 'report' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
  const rejected = { branchId: otherBranchId, movementId };
  await expect(manager.query(stock.getMovement, rejected)).rejects.toMatchObject({ data: { code: 'STOCK_MOVEMENT_NOT_FOUND' } });
  await expect(manager.query(stock.getOperation, { branchId: otherBranchId, operationId })).rejects.toMatchObject({ data: { code: 'STOCK_OPERATION_NOT_FOUND' } });
  await expect(manager.mutation(stock.reportProblem, { ...rejected, reason: 'Wrong branch', operationKey: 'report' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_MOVEMENT_NOT_FOUND' } });
  await expect(manager.mutation(stock.resolveReport, { branchId: otherBranchId, reportId, expectedRevision: 1, reason: 'Resolved', operationKey: 'resolve' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_REPORT_NOT_FOUND' } });
  await expect(manager.query(stock.getMovement, { branchId, movementId })).resolves.toMatchObject({ reports: [{ _id: reportId, status: 'open' }] });
});

it('filters human actor labels and reason codes without exposing legacy tokens', async () => {
  const { t, manager, branchId, variantId } = await fixture();
  const token = 'https://clerk.example.com|user_opaque';
  const rows = await t.run(async ctx => {
    const current = await writeStockMovement(ctx, {
      branchId, variantId, kind: 'opening', delta: 2, sourceKey: 'fixture:current', actor: token,
      actorLabel: 'Kamon@example.com', reasonCode: '  Found ', createdAt: 3,
    });
    const legacyActor = await ctx.db.insert('stockMovements', {
      branchId, variantId, kind: 'sale', delta: -1, before: 2, after: 1, sourceKey: 'sale:legacy-filter:robe',
      actor: ' KAMON@example.com ', reasonCode: '  ＦＯＵＮＤ ', createdAt: 2,
    });
    const legacyToken = await ctx.db.insert('stockMovements', {
      branchId, variantId, kind: 'write_off', delta: -1, before: 1, after: 0, sourceKey: 'legacy:token',
      actor: token, createdAt: 1,
    });
    return { current, legacyActor, legacyToken, level: (await ctx.db.query('stockLevels').first())!._id };
  });
  const byActor = await manager.query(stock.listActivity, { branchId, actor: ' ＫＡＭＯＮ@EXAMPLE.COM ', reasonCode: '   ', paginationOpts });
  expect(byActor.page.map(row => row._id)).toEqual([rows.current.movementId, rows.legacyActor]);
  await expect(manager.query(stock.listActivity, { branchId, reasonCode: ' FOUND ', paginationOpts })).resolves.toMatchObject({
    page: [{ _id: rows.current.movementId }, { _id: rows.legacyActor, reasonCode: '  ＦＯＵＮＤ ' }],
  });
  const matched = { branchId, actor: 'kamon@example.com', reasonCode: 'found', kind: 'sale' as const };
  await expect(manager.query(stock.listActivity, { ...matched, paginationOpts })).resolves.toMatchObject({
    page: [{ _id: rows.legacyActor }],
  });
  const firstPage = await manager.query(stock.listActivity, {
    variantId, ...matched, paginationOpts: { numItems: 1, cursor: null },
  });
  expect(firstPage).toMatchObject({ page: [{ _id: rows.legacyActor }] });
  await expect(manager.query(stock.listActivity, {
    variantId, ...matched, paginationOpts: { numItems: 1, cursor: firstPage.continueCursor },
  })).resolves.toMatchObject({ page: [], isDone: true });
  const blank = await manager.query(stock.listActivity, { branchId, actor: ' ', reasonCode: '', paginationOpts });
  expect(blank.page.map(row => row.actorLabel)).toEqual(['Kamon@example.com', 'KAMON@example.com', 'Staff member']);
  expect(JSON.stringify(blank)).not.toContain(token);
  const history = await manager.query(api.commerce.history.staffPage, {
    target: { targetType: 'stock', targetId: rows.level }, paginationOpts: { numItems: 10, cursor: null },
  });
  expect(history.page.map(row => row.staff?.actorName)).toContain('Staff member');
  expect(JSON.stringify(history)).not.toContain(token);
});

it('intersects movement facets and records a one-submit negative correction in the branch review history', async () => {
  const { t, owner, manager, cashier, cashierId, branchId, otherBranchId, variantId } = await fixture();
  const opening = await manager.mutation(stock.postOperation, {
    branchId, kind: 'opening', reasonCode: 'opening_stock', operationKey: 'opening-once',
    lines: [{ variantId, quantity: 24, expectedRevision: 0 }],
  });
  const operation = await manager.query(stock.getOperation, { branchId, operationId: opening });
  const movementId = operation.lines[0].movementId;
  await t.run(async ctx => await writeStockMovement(ctx, {
    branchId, variantId, kind: 'sale', delta: -6, sourceKey: 'sale:negative-once:robe', actor: 'desk',
  }));
  const filters = { branchId, variantId, kind: 'opening' as const, reasonCode: 'opening_stock', paginationOpts };
  await expect(manager.query(stock.listActivity, filters)).resolves.toMatchObject({ page: [{ _id: movementId }] });
  await expect(manager.query(stock.listActivity, { ...filters, kind: 'sale' })).resolves.toMatchObject({ page: [] });
  await expect(manager.query(stock.openReportCount, { branchId })).resolves.toBe(0);
  // Only the branch's stock leads are told how many reports wait.
  await expect(manager.query(stock.access, { branchId: otherBranchId })).resolves.toMatchObject({ lead: false });
  await expect(manager.query(stock.openReportCount, { branchId: otherBranchId })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  // Activity asks before it knows the role, so someone with another stock role there gets no number, not a refusal.
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: cashierId, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  await expect(cashier.query(stock.openReportCount, { branchId })).resolves.toBeNull();
  const problemId = await manager.mutation(stock.reportProblem, { branchId, movementId, reason: 'Opening quantity differs', operationKey: 'one-report' });
  await expect(manager.query(stock.openReportCount, { branchId })).resolves.toBe(1);
  await expect(manager.query(stock.listReports, { branchId, paginationOpts })).resolves.toMatchObject({
    page: [{ _id: problemId, movement: { itemLabel: 'Handwoven Robe · Medium', kind: 'opening', delta: 24 } }],
  });
  const input = { branchId, movementId, quantity: 24, expectedRevision: 2, reason: 'Overstated opening stock',
    confirmNegative: true, physicalCount: 0, operationKey: 'one-submit' };
  await expect(cashier.mutation(stock.postCorrection, input)).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  await expect(manager.query(stock.previewCorrection, { branchId, movementId, quantity: 24 })).resolves.toMatchObject({
    requiresReconciliation: true, line: { before: 18, after: -6 },
  });
  const result = await manager.mutation(stock.postCorrection, input);
  expect(result.operationId).not.toBeNull();
  await expect(manager.mutation(stock.postCorrection, input)).resolves.toEqual(result);
  const corrected = await manager.query(stock.getOperation, { branchId, operationId: result.operationId! });
  expect(corrected).toMatchObject({ physicalCount: 0, lines: [{ after: -6 }] });
  const reconciliations = await manager.query(stock.listReports, { branchId, status: 'resolved', paginationOpts });
  expect(reconciliations.page).toMatchObject([{ movementId, requestedQuantity: 24, correctionId: result.operationId }]);
  await expect(manager.query(stock.openReportCount, { branchId })).resolves.toBe(1);
});

it('detects a normalized duplicate active label when an existing variant was omitted', async () => {
  const { manager, branchId, productId } = await fixture();
  await expect(manager.mutation(stock.saveProduct, {
    branchId, productId, expectedRevision: 1, name: 'Handwoven Robe', vatProfile: 'standard',
    variants: [{ label: ' Ｍｅｄｉｕｍ ', price: 120, sku: 'ROB-020' }],
  })).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_VARIANT' } });
});

it.each([
  ['sale', 'sale:legacy-order:robe', 'legacy-order'],
  ['return', 'return:legacy-return:robe', 'legacy-return'],
  ['taken_back', 'approval:legacy-take-back', undefined],
  ['direct_receipt', 'purchasing:receipt:legacy-delivery', 'legacy-receipt'],
] as const)('replays a pre-migration %s with new source evidence and rejects mismatching facts', async (kind, sourceKey, sourceId) => {
  const { t, branchId, otherBranchId, variantId } = await fixture();
  const originalMovementId = await t.run(ctx => ctx.db.insert('stockMovements', {
    branchId, variantId, kind: 'opening', delta: 5, before: 0, after: 5, sourceKey: 'legacy:original', actor: 'manager', createdAt: 1,
  }));
  const delta = kind === 'sale' ? -1 : 1;
  const input = { branchId, variantId, kind, delta, sourceKey, actor: 'manager', reason: 'Legacy reason' };
  const old = await t.run(ctx => ctx.db.insert('stockMovements', { ...input, before: 5, after: 5 + delta, createdAt: 2 }));
  const replay = { ...input, originalMovementId, actorLabel: 'Manager', sourceId, reasonCode: 'fixture' };
  await expect(t.run(ctx => writeStockMovement(ctx, replay))).resolves.toEqual({ movementId: old, before: 5, after: 5 + delta });
  for (const changed of [
    { branchId: otherBranchId }, { delta: 2 }, { reason: 'Wrong reason' }, { actor: 'wrong' },
    ...(kind === 'sale' || kind === 'return' ? [{ sourceId: 'different-document' }] : []),
  ]) {
    await expect(t.run(ctx => writeStockMovement(ctx, { ...replay, ...changed })))
      .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
  }
  await t.run(ctx => ctx.db.patch(old, { originalMovementId }));
  await expect(t.run(ctx => writeStockMovement(ctx, { ...replay, originalMovementId: old })))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
  expect(await t.run(ctx => ctx.db.query('stockLevels').first())).toBeNull();
});

it('opts a branch into bin custody and relocates three units without changing legacy branch stock', async () => {
  const { t, manager, managerId, cashier, branchId, otherBranchId, variantId } = await fixture();
  const scope = { branchId, variantId };
  await t.run(ctx => writeStockMovement(ctx, {
    ...scope, sourceKey: 'legacy-bin-opening', kind: 'opening', delta: 8, actor: 'seed',
  }));
  await expect(manager.query(stock.binBalances, scope)).resolves.toMatchObject({ onHand: 8, unassigned: 8, bins: [] });
  await expect(cashier.mutation(stock.addBin, { branchId, name: 'Shelf A' })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });
  const a = await manager.mutation(stock.addBin, { branchId, name: 'Shelf A' });
  const b = await manager.mutation(stock.addBin, { branchId, name: 'Shelf B' });
  const foreign = await t.run(ctx => ctx.db.insert('stockBins', { branchId: otherBranchId, name: 'Shelf A', normalizedName: 'shelf a' }));
  await expect(manager.mutation(stock.addBin, { branchId, name: ' shelf a ' })).resolves.toBe(a);
  const initial = { ...scope, from: null, to: a, quantity: 5, requestKey: 'assign-legacy-stock' };
  const legacyMove = await manager.mutation(stock.relocateBinStock, initial);
  await t.run(ctx => ctx.db.patch(legacyMove, { actorTokenIdentifier: undefined }));
  await expect(manager.mutation(stock.relocateBinStock, initial)).resolves.toBe(legacyMove);
  await expect(manager.mutation(stock.relocateBinStock, { ...initial, to: foreign, requestKey: 'foreign' }))
    .rejects.toMatchObject({ data: { code: 'STOCK_BIN_LOCATION' } });
  const move = { ...scope, from: a, to: b, quantity: 3, requestKey: 'relocate-three' };
  const id = await manager.mutation(stock.relocateBinStock, move);
  await expect(manager.mutation(stock.relocateBinStock, move)).resolves.toBe(id);
  await t.run(ctx => ctx.db.patch(managerId, { email: 'renamed@example.com' }));
  const renamed = t.withIdentity({ email: 'renamed@example.com', emailVerified: true, tokenIdentifier: 'manager' });
  await expect(renamed.mutation(stock.relocateBinStock, move)).resolves.toBe(id);
  expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ actor: 'manager@example.com', actorTokenIdentifier: 'manager' });
  expect((await renamed.query(stock.binBalances, scope)).recent.find(row => row._id === id)).not.toHaveProperty('actorTokenIdentifier');
  await expect(renamed.query(stock.binBalances, scope)).resolves.toMatchObject({
    onHand: 8, unassigned: 3, bins: [{ id: a, quantity: 2 }, { id: b, quantity: 3 }],
    recent: expect.arrayContaining([{ _id: id, ...move, fromBefore: 5, fromAfter: 2, toBefore: 0, toAfter: 3,
      actor: 'manager@example.com', _creationTime: expect.any(Number), createdAt: expect.any(Number) }]),
  });
  await expect(t.run(ctx => writeStockMovement(ctx, {
    ...scope, sourceKey: 'cannot-sell-assigned', kind: 'sale', delta: -4, actor: 'seed',
  }))).rejects.toMatchObject({ data: { code: 'STOCK_BIN_SHORTAGE' } });
  await expect(renamed.query(stock.selectedBalances, { branchId, variantIds: [variantId] }))
    .resolves.toMatchObject([{ onHand: 8, revision: 1 }]);
});

it('relocates tracked lots independently and protects their assigned quantities from sales', async () => {
  const { t, manager, branchId, variantId } = await fixture();
  const scope = { branchId, variantId };
  const [early, late] = await t.run(async ctx => {
    await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    const expiresAt = Date.now() + 3_600_000;
    for (const [code, quantity] of [['A', 4], ['B', 2]] as const) {
      await writeStockMovement(ctx, {
        ...scope, sourceKey: `bin-tracked-${code}`, kind: 'opening', delta: quantity, actor: 'seed',
        lotReceipt: { code, expiresAt },
      });
    }
    return await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId)).take(2);
  });
  const a = await manager.mutation(stock.addBin, { branchId, name: 'Shelf A' });
  const b = await manager.mutation(stock.addBin, { branchId, name: 'Shelf B' });
  const move = { ...scope, from: null, to: a, quantity: 4, requestKey: 'assign-lot-a' };
  await expect(manager.mutation(stock.relocateBinStock, move)).rejects.toMatchObject({ data: { code: 'STOCK_BIN_LOT' } });
  await manager.mutation(stock.relocateBinStock, { ...move, lotId: early._id });
  await manager.mutation(stock.relocateBinStock, { ...scope, from: a, to: b, lotId: early._id, quantity: 3, requestKey: 'move-lot-a' });
  await expect(manager.query(stock.binBalances, scope)).resolves.toMatchObject({
    onHand: 6, unassigned: 2, bins: [{ id: a, quantity: 1 }, { id: b, quantity: 3 }],
    lots: expect.arrayContaining([{ id: early._id, code: 'A', unassigned: 0, bins: [{ id: a, quantity: 1 }, { id: b, quantity: 3 }] }]),
  });
  const sale = { ...scope, sourceKey: 'bin-tracked-sale', kind: 'sale', delta: -1, actor: 'seed' } as const;
  await expect(t.run(ctx => writeStockMovement(ctx, { ...sale, lotAllocations: [{ lotId: early._id, quantity: 1 }] })))
    .rejects.toMatchObject({ data: { code: 'INSUFFICIENT_STOCK' } });
  const { movementId } = await t.run(ctx => writeStockMovement(ctx, sale));
  await expect(t.run(ctx => ctx.db.query('stockLotMovements').withIndex('by_movementId', q => q.eq('movementId', movementId)).unique()))
    .resolves.toMatchObject({ allocations: [{ lotId: late._id, quantity: 1 }] });

  const receipt = await t.run(ctx => writeStockMovement(ctx, {
    ...scope, sourceKey: 'bin-tracked-receipt', kind: 'direct_receipt', delta: 2, actor: 'seed',
    lotReceipt: { code: early.code, expiresAt: early.expiresAt },
  }));
  await expect(manager.query(stock.binBalances, scope)).resolves.toMatchObject({
    onHand: 7, unassigned: 3, bins: [{ id: a, quantity: 1 }, { id: b, quantity: 3 }],
    lots: [
      { id: early._id, code: 'A', unassigned: 2, bins: [{ id: a, quantity: 1 }, { id: b, quantity: 3 }] },
      { id: late._id, code: 'B', unassigned: 1, bins: [] },
    ],
  });
  await expect(t.run(ctx => ctx.db.query('stockLotMovements').withIndex('by_movementId', q => q.eq('movementId', receipt.movementId)).unique()))
    .resolves.toMatchObject({ allocations: [{ lotId: early._id, quantity: 2 }] });
});

it('summarizes active fixed and ranged variants and replaces terms only after a valid save', async () => {
  const { manager, branchId } = await fixture();
  const range = { minimum: 35000, maximum: 50000, deposit: 10000, conditions: 'Hand finishing costs more.' };
  const input = { branchId, name: 'Two finishes', vatProfile: 'standard' as const };
  const variants = [{ label: 'Plain', price: 25000 }, { label: 'Finished', price: 35000, rangedPrice: range }];
  const productId = await manager.mutation(stock.saveProduct, { ...input, variants });
  const read = async () => (await manager.query(stock.getProduct, { branchId, productId }))!;
  const saved = await read();
  expect(saved.product).toMatchObject({ minPrice: 25000, maxPrice: 50000 });
  const fixed = saved.variants.find(variant => variant.label === 'Plain')!;
  const ranged = saved.variants.find(variant => variant.label === 'Finished')!;
  expect(ranged.rangedPrice).toEqual(range);
  const edit = { ...input, productId, expectedRevision: saved.product.revision };
  const rows = [{ ...variants[0], variantId: fixed._id }, { ...variants[1], variantId: ranged._id }];
  await expect(manager.mutation(stock.saveProduct, { ...edit, variants: [rows[0], { ...rows[1], rangedPrice: { ...range, conditions: '  ' } }] }))
    .rejects.toThrow('Explain how');
  expect((await read()).product.revision).toBe(saved.product.revision);
  await manager.mutation(stock.saveProduct, { ...edit, variants: [rows[0], { label: 'Finished', variantId: ranged._id, price: 42000 }] });
  const reset = await read();
  expect(reset.product).toMatchObject({ minPrice: 25000, maxPrice: 42000 });
  expect(reset.variants.find(row => row._id === ranged._id)?.rangedPrice).toBeUndefined();
});

it('validates, exposes and clears purchase packs on individual stock variants', async () => {
  const { manager, branchId, productId, variantId } = await fixture();
  const save = async (purchasePack: { label: string; size: number } | null) => {
    const product = await manager.query(stock.getProduct, { branchId, productId });
    return manager.mutation(stock.saveProduct, {
      branchId, productId, expectedRevision: product!.product.revision, name: 'Handwoven Robe', vatProfile: 'standard',
      variants: [{ variantId, label: 'Medium', sku: 'ROB-019', price: 74_900, stockUnit: ' piece ', purchasePack }],
    });
  };
  for (const size of [1, 2.5, 1_000_001]) await expect(save({ label: 'Box', size })).rejects.toMatchObject({ data: { code: 'INVALID_STOCK_QUANTITY' } });
  await expect(save({ label: ' ', size: 3 })).rejects.toMatchObject({ data: { code: 'INVALID_STOCK_TEXT' } });
  await save({ label: ' Box ', size: 3 });
  const balances = () => manager.query(stock.selectedBalances, { branchId, variantIds: [variantId] });
  expect((await balances())[0]).toMatchObject({ stockUnit: 'piece', purchasePack: { label: 'Box', size: 3 } });
  await save(null);
  expect((await balances())[0].purchasePack).toBeUndefined();
});
