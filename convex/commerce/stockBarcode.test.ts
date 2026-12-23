// @vitest-environment edge-runtime
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { addCountStaff, countBase, fakeCountTimers, refusal, seedCountItem } from '../testing/stockCount.test-support';

const stock = api.commerce.stock;
const scan = api.commerce.stockScan;
const count = api.commerce.stockCount;
const paginationOpts = { numItems: 25, cursor: null };

fakeCountTimers();

async function fixture() {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  const ids = await t.run(async ctx => {
    const staff = (email: string, tokenIdentifier: string, role: 'manager' | 'cashier', roles: Parameters<typeof addCountStaff>[1]['roles']) =>
      addCountStaff(ctx, { email, tokenIdentifier, role, branchIds: [branchId, otherBranchId], roles });
    await staff('ploy@example.com', 'lead', 'manager', { lead: true, receiver: true });
    await staff('nok@example.com', 'receiver', 'cashier', { receiver: true });
    // Operations access without the stock lead role, and the stock lead role without operations access.
    await staff('mai@example.com', 'buyer', 'manager', { buyer: true });
    await staff('aom@example.com', 'second', 'cashier', { lead: true });
    await ctx.db.insert('staffGrants', { role: 'cashier', branchIds: [branchId], email: 'new@example.com', tokenIdentifier: 'plain', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa shop', sort: 0 });
    const robe = await seedCountItem(ctx, branchId, categoryId, { name: 'Robe', sku: 'ROB-1', barcode: '8850000000017', onHand: 10 });
    // Imported with stray spaces, and twice.
    const soap = await seedCountItem(ctx, branchId, categoryId, { name: 'Soap', sku: 'SOAP-1', barcode: ' 8850000000024 ', onHand: 4 });
    const bar = await seedCountItem(ctx, branchId, categoryId, { name: 'Soap bar', sku: 'BAR-1', barcode: '8850000000031', onHand: 2 });
    const twin = await seedCountItem(ctx, branchId, categoryId, { name: 'Soap bar twin', sku: 'BAR-2', barcode: '8850000000031', onHand: 1 });
    const old = await seedCountItem(ctx, branchId, categoryId, { name: 'Old soap', sku: 'OLD-1', barcode: '8850000000048', status: 'archived' });
    const plain = await seedCountItem(ctx, branchId, categoryId, { name: 'Candle', sku: 'CAN-1' });
    const upc = await seedCountItem(ctx, branchId, categoryId, { name: 'Tea', barcode: '036000291452' });
    return { categoryId, robe, soap, bar, twin, old, plain, upc };
  });
  const lead = base.lead;
  const buyer = base.as('mai@example.com', 'buyer');
  const leadWithoutOperations = base.as('aom@example.com', 'second');
  const noStock = base.as('new@example.com', 'plain');
  const productOf = async (variantId: Id<'productVariants'>) => {
    const variant = await t.run(ctx => ctx.db.get(variantId));
    return (await lead.query(stock.getProduct, { branchId, productId: variant!.productId }))!;
  };
  /** Saves a one-variant product as the editor does, with `change` on the variant. */
  const save = async (variantId: Id<'productVariants'>, change: { barcode?: string | null; price?: number }, by = lead) => {
    const { product, variants } = await productOf(variantId);
    const [variant] = variants;
    return by.mutation(stock.saveProduct, {
      branchId, productId: product._id, expectedRevision: product.revision, name: product.name, vatProfile: 'standard',
      variants: [{ variantId, label: variant.label, ...(variant.sku ? { sku: variant.sku } : {}), price: variant.price, ...change }],
    });
  };
  const codeOf = (variantId: Id<'productVariants'>) => t.run(async ctx => (await ctx.db.get(variantId))!.barcode);
  return { ...base, ...ids, buyer, leadWithoutOperations, noStock, productOf, save, codeOf };
}

it('finds items in use by barcode, then by SKU, and every item that shares a code', async () => {
  const f = await fixture();
  const find = (code: string) => f.receiver.query(scan.find, { branchId: f.branchId, code });
  await expect(find(' 8850000000017 ')).resolves.toEqual([{ variantId: f.robe, productName: 'Robe', label: 'Standard' }]);
  await expect(find('8850000000024')).resolves.toMatchObject([{ variantId: f.soap }]);
  // A 12-digit UPC-A is read as 13 digits with a leading zero.
  await expect(find('0036000291452')).resolves.toMatchObject([{ variantId: f.upc }]);
  await expect(find('can-1')).resolves.toMatchObject([{ variantId: f.plain }]);
  const shared = await find('8850000000031');
  expect(shared.map(row => row.variantId).sort()).toEqual([f.bar, f.twin].sort());
  await expect(find('8850000000048')).resolves.toEqual([]);
  await expect(find('nothing')).resolves.toEqual([]);
  await expect(find('  ')).rejects.toMatchObject(refusal('INVALID_STOCK_TEXT'));
  await expect(f.noStock.query(scan.find, { branchId: f.branchId, code: '8850000000017' })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
});

it('reads a printed number as a barcode first, and any other code as a SKU first', async () => {
  const f = await fixture();
  const set = (variantId: Id<'productVariants'>, barcode: string) =>
    f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId, barcode, expected: null });
  await set(f.plain, 'ROB-1');
  const skuOf = await f.t.run(ctx => ctx.db.get(f.robe));
  await f.t.run(ctx => ctx.db.patch(f.upc, { sku: '8850000000017', normalizedSku: '8850000000017' }));
  const first = async (code: string) => (await f.receiver.query(scan.find, { branchId: f.branchId, code }))[0]?.variantId;
  const listed = async (search: string) => (await f.lead.query(stock.listBalances, { branchId: f.branchId, search, paginationOpts })).page[0]?.variantId;
  expect(skuOf?.sku).toBe('ROB-1');
  for (const [code, variantId] of [['ROB-1', f.robe], ['8850000000017', f.robe]] as const) {
    expect(await first(code), code).toBe(variantId);
    expect(await listed(code), code).toBe(variantId);
  }
});

it('lets only a stock lead with product access give an item a barcode', async () => {
  const f = await fixture();
  const set = { branchId: f.branchId, variantId: f.plain, barcode: '8850000000055', expected: null };
  for (const who of [f.receiver, f.buyer, f.leadWithoutOperations, f.noStock]) {
    await expect(who.mutation(scan.setBarcode, set)).rejects.toThrow();
    await expect(who.query(scan.barcodeOf, { branchId: f.branchId, variantId: f.plain })).rejects.toThrow();
  }
  expect(await f.codeOf(f.plain)).toBeNull();
  await f.lead.mutation(scan.setBarcode, set);
  expect(await f.codeOf(f.plain)).toBe('8850000000055');
  await expect(f.lead.query(scan.barcodeOf, { branchId: f.branchId, variantId: f.plain })).resolves.toMatchObject({ barcode: '8850000000055' });
});

it('adds a barcode from a scan with the duplicate rule, a stale guard and product history', async () => {
  const f = await fixture();
  const set = (variantId: Id<'productVariants'>, barcode: string, expected: string | null) =>
    f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId, barcode, expected });
  await expect(set(f.plain, '8850000000017', null)).rejects.toMatchObject({
    data: { code: 'DUPLICATE_STOCK_BARCODE', item: 'Robe · Standard' },
  });
  await expect(set(f.plain, ' 8850000000024', null)).rejects.toMatchObject(refusal('DUPLICATE_STOCK_BARCODE'));
  await expect(set(f.plain, '', null)).rejects.toMatchObject(refusal('INVALID_STOCK_TEXT'));
  await expect(set(f.plain, '1'.repeat(65), null)).rejects.toMatchObject(refusal('INVALID_STOCK_TEXT'));
  await expect(set(f.old, '8850000000055', '8850000000048')).rejects.toMatchObject(refusal('STOCK_PRODUCT_ARCHIVED'));
  // Changed since the screen showed it.
  await expect(set(f.robe, '8850000000055', null)).rejects.toMatchObject(refusal('STALE_STOCK_PRODUCT'));
  const before = await f.productOf(f.plain);
  // An archived item's barcode is free again.
  await set(f.plain, ' 8850000000048 ', null);
  expect(await f.codeOf(f.plain)).toBe('8850000000048');
  const after = await f.productOf(f.plain);
  expect(after.product.revision).toBe(before.product.revision + 1);
  const history = await f.lead.query(stock.productHistory, { branchId: f.branchId, productId: after.product._id, allTargets: true, paginationOpts });
  expect(history.page).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetType: 'variant', targetId: f.plain, after: expect.objectContaining({ barcode: '8850000000048' }) as unknown }),
  ]));
  // Both stock lists find it by the new barcode.
  await expect(f.lead.query(stock.listBalances, { branchId: f.branchId, search: '8850000000048', paginationOpts }))
    .resolves.toMatchObject({ page: [{ variantId: f.plain }] });
  await expect(f.lead.query(stock.listProducts, { branchId: f.branchId, search: '8850000000048', paginationOpts }))
    .resolves.toMatchObject({ page: [{ _id: after.product._id }] });
});

it('refuses a product save that would put one barcode on two items', async () => {
  const f = await fixture();
  await expect(f.save(f.plain, { barcode: '8850000000017' })).rejects.toMatchObject({
    data: { code: 'DUPLICATE_STOCK_BARCODE', item: 'Robe · Standard' },
  });
  await expect(f.lead.mutation(stock.saveProduct, {
    branchId: f.branchId, name: 'Mug', vatProfile: 'standard',
    variants: [{ label: 'Small', price: 100, barcode: '8850000000062' }, { label: 'Large', price: 100, barcode: ' 8850000000062' }],
  })).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_BARCODE', item: expect.stringContaining('Mug') as unknown } });
  await f.save(f.plain, { barcode: ' 8850000000062 ' });
  expect(await f.codeOf(f.plain)).toBe('8850000000062');
  await f.save(f.plain, { barcode: null });
  expect(await f.codeOf(f.plain)).toBeNull();
  const { product } = await f.productOf(f.plain);
  const history = await f.lead.query(stock.productHistory, { branchId: f.branchId, productId: product._id, allTargets: true, paginationOpts });
  expect(history.page).toEqual(expect.arrayContaining([
    expect.objectContaining({ targetType: 'variant', after: expect.objectContaining({ barcode: '8850000000062' }) as unknown }),
    expect.objectContaining({ targetType: 'variant', before: expect.objectContaining({ barcode: '8850000000062' }) as unknown }),
  ]));
  await expect(f.save(f.plain, { barcode: '8850000000079' }, f.receiver)).rejects.toThrow();
});

it('still saves other changes to an item whose barcode is already shared or untidy', async () => {
  const f = await fixture();
  // As the editor sends it (no barcode unless changed), and as a client that sends it back unchanged.
  await f.save(f.bar, { price: 1200 });
  await f.save(f.twin, { price: 1300, barcode: '8850000000031' });
  await f.save(f.soap, { price: 1400, barcode: '8850000000024' });
  expect(await f.codeOf(f.bar)).toBe('8850000000031');
  expect(await f.codeOf(f.twin)).toBe('8850000000031');
  expect(await f.codeOf(f.soap)).toBe(' 8850000000024 ');
});

it('finds a count item by a barcode given to it after the round started, without quantities', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.plain] } });
  const find = (code: string) => f.receiver.query(count.findCountItem, { branchId: f.branchId, sessionId, code });
  await expect(find('8850000000055')).resolves.toEqual({ kind: 'none' });
  await f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId: f.plain, barcode: '8850000000055', expected: null });
  const found = await find('8850000000055');
  expect(found).toMatchObject({ kind: 'match', variantId: f.plain });
  expect(Object.keys(found).sort()).toEqual(['kind', 'label', 'lineIds', 'lots', 'variantId']);
  await expect(find('8850000000024')).resolves.toMatchObject({ kind: 'notInCount', variantId: f.soap });
  const shared = await find('8850000000031');
  expect(shared).toMatchObject({ kind: 'choose' });
  expect(JSON.stringify(shared)).not.toMatch(/onHand|snapshot/i);
});

it('shows both items when one code is a SKU of one and a barcode of another', async () => {
  const f = await fixture();
  await f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId: f.plain, barcode: 'ROB-1', expected: null });
  await f.t.run(ctx => ctx.db.patch(f.upc, { sku: '8850000000017', normalizedSku: '8850000000017' }));
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.plain, f.upc] } });
  // The SKU one first for a typed code, the barcode one first for a printed number.
  for (const [code, order] of [['ROB-1', [f.robe, f.plain]], ['8850000000017', [f.robe, f.upc]]] as const) {
    const found = await f.receiver.query(scan.find, { branchId: f.branchId, code });
    expect(found.map(row => row.variantId), code).toEqual(order);
    const counted = await f.receiver.query(count.findCountItem, { branchId: f.branchId, sessionId, code });
    expect(counted.kind === 'choose' && counted.options.map(row => row.variantId), code).toEqual(order);
    const listed = await f.lead.query(stock.listBalances, { branchId: f.branchId, search: code, paginationOpts });
    expect(listed.page.slice(0, 2).map(row => row.variantId), code).toEqual(order);
  }
});

it('lists a barcode match first without hiding what matches by name', async () => {
  const f = await fixture();
  const categoryId = f.categoryId;
  const calendar = await f.t.run(ctx => seedCountItem(ctx, f.branchId, categoryId, { name: 'Calendar 2024', sku: 'CAL-1' }));
  const products = async (search: string) =>
    (await f.lead.query(stock.listProducts, { branchId: f.branchId, search, paginationOpts })).page.map(row => row.name);
  const items = async (search: string) =>
    (await f.lead.query(stock.listBalances, { branchId: f.branchId, search, paginationOpts })).page.map(row => row.variantId);
  await expect(products('2024')).resolves.toEqual(['Calendar 2024']);
  await f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId: f.plain, barcode: '2024', expected: null });
  await expect(products('2024')).resolves.toEqual(['Candle', 'Calendar 2024']);
  await expect(items('2024')).resolves.toEqual([f.plain, calendar]);
  // An archived size's barcode doesn't bring its product up.
  await f.t.run(ctx => ctx.db.patch(f.plain, { status: 'archived' }));
  await expect(products('2024')).resolves.toEqual(['Calendar 2024']);
});

it('refuses to restore a product whose barcode is now on another item', async () => {
  const f = await fixture();
  // Archiving a product leaves its sizes as they were.
  await f.t.run(ctx => ctx.db.patch(f.old, { barcode: '8850000000017', status: 'active' }));
  const { product } = await f.productOf(f.old);
  const restore = () => f.lead.mutation(stock.restoreProduct, { branchId: f.branchId, productId: product._id, expectedRevision: product.revision });
  await expect(restore()).rejects.toMatchObject({ data: { code: 'DUPLICATE_STOCK_BARCODE', item: 'Robe · Standard' } });
  expect((await f.productOf(f.old)).product.status).toBe('archived');
  await f.t.run(ctx => ctx.db.patch(f.old, { barcode: '8850000000048' }));
  await restore();
  expect((await f.productOf(f.old)).product.status).toBe('active');
});

it('finds a stored barcode that lost its leading zero, past any number of archived holders', async () => {
  const f = await fixture();
  await f.t.run(ctx => ctx.db.patch(f.upc, { barcode: '36000291452' }));
  await expect(f.receiver.query(scan.find, { branchId: f.branchId, code: '036000291452' })).resolves.toMatchObject([{ variantId: f.upc }]);
  await expect(f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId: f.plain, barcode: '036000291452', expected: null }))
    .rejects.toMatchObject(refusal('DUPLICATE_STOCK_BARCODE'));
  const live = await f.t.run(async ctx => {
    for (let index = 0; index < 25; index += 1) {
      await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Retired ${index}`, barcode: '8850000000086', status: 'archived' });
    }
    return seedCountItem(ctx, f.branchId, f.categoryId, { name: 'New line', barcode: '8850000000086' });
  });
  await expect(f.receiver.query(scan.find, { branchId: f.branchId, code: '8850000000086' })).resolves.toMatchObject([{ variantId: live }]);
});

it('writes history for the item only, not an empty entry for its product', async () => {
  const f = await fixture();
  await f.lead.mutation(scan.setBarcode, { branchId: f.branchId, variantId: f.plain, barcode: '8850000000055', expected: null });
  const { product } = await f.productOf(f.plain);
  const history = await f.lead.query(stock.productHistory, { branchId: f.branchId, productId: product._id, allTargets: true, paginationOpts });
  expect(history.page.map(row => row.targetType)).toEqual(['variant']);
});
