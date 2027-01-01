// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { reorderPointFarOff, suggestReorderPoint } from '../shared/commerce/reorderUse';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { emptyStockRoles } from './private/stockAccess';

/** Several products at once, a pasted list, what an item really uses, and the value list in order of money. */
const modules = import.meta.glob('/convex/**/*.ts');
const stock = api.commerce.stock;
const valuation = api.commerce.stockValuation;
const paginationOpts = { numItems: 25, cursor: null };
const DAY = 86_400_000;
type Kind = 'opening' | 'sale' | 'service_use' | 'room_bill' | 'taken_back' | 'return' | 'write_off' | 'count' | 'purchase_receipt' | 'transfer_out';

async function fixture() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const as = (name: string) => t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: name });
  const { branchId, grants } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const grant = (name: string, role: 'manager' | 'cashier') => ctx.db.insert('staffGrants', {
      role, branchIds: [branchId], email: `${name}@example.com`, tokenIdentifier: name, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    return { branchId, grants: { lead: await grant('lead', 'manager'), receiver: await grant('receiver', 'manager'), till: await grant('till', 'cashier') } };
  });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: grants.lead, roles: { ...emptyStockRoles, lead: true }, expectedRevision: 0 });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: grants.receiver, roles: { ...emptyStockRoles, receiver: true }, expectedRevision: 0 });
  await owner.mutation(stock.setGrant, { branchId, staffGrantId: grants.till, roles: { ...emptyStockRoles, lead: true }, expectedRevision: 0 });
  const lead = as('lead');
  const add = async (name: string, more: { barcode?: string } = {}) => {
    const productId = await lead.mutation(stock.saveProduct, { branchId, name, vatProfile: 'standard', variants: [{ label: 'Standard', price: 10_000, ...more }] });
    const detail = (await lead.query(stock.getProduct, { branchId, productId }))!;
    return { productId, variantId: detail.variants[0]._id, expectedRevision: detail.product.revision };
  };
  const move = (variantId: Id<'productVariants'>, rows: [kind: Kind, delta: number, daysAgo: number][]) => t.run(async ctx => {
    for (const [index, [kind, delta, daysAgo]] of rows.entries()) {
      await ctx.db.insert('stockMovements', { branchId, variantId, kind, delta, before: 0, after: 0, sourceKey: `${variantId}:${kind}:${index}`, actor: 'x', fingerprint: 'seed', createdAt: Date.now() - daysAgo * DAY });
    }
  });
  const list = (status: 'active' | 'archived' | 'draft') => lead.query(stock.listProducts, { branchId, status, paginationOpts });
  return { t, owner, lead, receiver: as('receiver'), till: as('till'), branchId, add, move, list };
}

it('archives, restores and moves several products, all or none, for who may edit products', async () => {
  const { lead, receiver, till, branchId, add, list, t } = await fixture();
  const [a, b, c] = [await add('Postcard'), await add('Magnet'), await add('Tote')];
  const rows = (...picked: typeof a[]) => picked.map(({ productId, expectedRevision }) => ({ productId, expectedRevision }));
  for (const person of [receiver, till]) {
    await expect(person.mutation(stock.updateProducts, { branchId, products: rows(a), change: { kind: 'archive' } })).rejects.toThrow();
  }
  // One of them changed meanwhile: nothing of the lot is archived.
  await expect(lead.mutation(stock.updateProducts, { branchId, products: [...rows(a), { ...rows(b)[0], expectedRevision: 9 }], change: { kind: 'archive' } }))
    .rejects.toMatchObject({ data: { code: 'STALE_STOCK_PRODUCT' } });
  expect((await list('active')).page).toHaveLength(3);
  await lead.mutation(stock.updateProducts, { branchId, products: rows(a, b), change: { kind: 'archive' } });
  expect((await list('active')).page.map(row => row.name)).toEqual(['Tote']);
  await lead.mutation(stock.updateProducts, { branchId, products: rows(a, b).map(row => ({ ...row, expectedRevision: row.expectedRevision + 1 })), change: { kind: 'restore' } });
  expect((await list('active')).page).toHaveLength(3);

  const categoryId = await t.run(ctx => ctx.db.insert('productCategories', { name: 'Gifts', sort: 1 }));
  await lead.mutation(stock.updateProducts, { branchId, products: rows(c), change: { kind: 'category', categoryId } });
  const moved = (await list('active')).page.find(row => row.name === 'Tote')!;
  expect(moved).toMatchObject({ categoryName: 'Gifts', revision: c.expectedRevision + 1 });
  // It is in the product's history like any other edit.
  const history = await lead.query(stock.productHistory, { branchId, productId: c.productId, paginationOpts });
  expect(history.page[0]).toMatchObject({ after: { categoryId } });
  await expect(lead.mutation(stock.updateProducts, { branchId, products: Array.from({ length: 11 }, () => rows(a)[0]), change: { kind: 'archive' } })).rejects.toMatchObject({ data: { code: 'INVALID_STOCK_LINES' } });
});

it('makes a pasted list drafts, once, and puts them on sale only when somebody does', async () => {
  const { lead, receiver, till, branchId, add, list, t } = await fixture();
  await add('Beach towel', { barcode: '8850000000017' });
  const rows = [{ name: 'Lemongrass balm', price: 29_000, category: 'Spa' }, { name: 'Clay mug', price: 45_000, category: 'spa', barcode: '8850000000024' }];
  expect(await lead.query(stock.pastedProducts, { branchId, rows: [{ name: ' beach TOWEL ' }, { name: 'New', barcode: '8850000000017' }, { name: 'Clay mug', barcode: '8850000000024' }] }))
    .toEqual([{ nameTaken: true, barcodeOn: null }, { nameTaken: false, barcodeOn: 'Beach towel · Standard' }, { nameTaken: false, barcodeOn: null }]);
  for (const person of [receiver, till]) await expect(person.mutation(stock.addProductDrafts, { branchId, operationKey: 'k-other', rows })).rejects.toThrow();
  await expect(receiver.query(stock.pastedProducts, { branchId, rows: [{ name: 'New' }] })).rejects.toThrow();
  // A barcode somebody took meanwhile refuses the whole list.
  await expect(lead.mutation(stock.addProductDrafts, { branchId, operationKey: 'k-clash', rows: [rows[0], { name: 'Copy', price: 1, barcode: '8850000000017' }] })).rejects.toThrow();
  expect((await list('draft')).page).toEqual([]);

  await lead.mutation(stock.addProductDrafts, { branchId, operationKey: 'k-1', rows });
  await lead.mutation(stock.addProductDrafts, { branchId, operationKey: 'k-1', rows });
  const drafts = (await list('draft')).page;
  expect(drafts.map(row => [row.name, row.minPrice, row.categoryName, row.vatProfile])).toEqual(expect.arrayContaining([['Lemongrass balm', 29_000, 'Spa', 'standard'], ['Clay mug', 45_000, 'Spa', 'standard']]));
  expect(drafts).toHaveLength(2);
  // Off sale: no stock list has them until they are put on sale.
  const names = async () => (await lead.query(stock.listBalances, { branchId, paginationOpts })).page.map(row => row.productName);
  expect(await names()).toEqual(['Beach towel']);
  // Restore is for what was archived, not a way round the draft.
  const products = drafts.map(row => ({ productId: row._id, expectedRevision: row.revision }));
  await expect(lead.mutation(stock.updateProducts, { branchId, products, change: { kind: 'restore' } })).rejects.toThrow();
  await lead.mutation(stock.updateProducts, { branchId, products, change: { kind: 'sell' } });
  expect((await names()).sort()).toEqual(['Beach towel', 'Clay mug', 'Lemongrass balm']);
  expect(await t.run(async ctx => (await ctx.db.query('productCategories').collect()).filter(row => row.name.toLowerCase() === 'spa').length)).toBe(1);
});

it('says what an item really uses, for a stock lead, and suggests two weeks of it', async () => {
  const { lead, receiver, branchId, add, move } = await fixture();
  const oil = await add('Oil'), fresh = await add('Fresh'), still = await add('Still');
  await move(oil.variantId, [['opening', 200, 60], ['sale', -30, 40], ['sale', -20, 20], ['service_use', -15, 10], ['room_bill', -10, 5], ['taken_back', 3, 4],
    ['write_off', -50, 3], ['count', -8, 2], ['transfer_out', -40, 1]]);
  await move(fresh.variantId, [['opening', 20, 3], ['sale', -9, 1]]);
  await move(still.variantId, [['opening', 20, 60]]);
  const use = (variantId: Id<'productVariants'>) => lead.query(stock.itemUse, { branchId, variantId });
  // Sold, used and billed, less what came back; not written off, recounted or sent to another branch.
  expect(await use(oil.variantId)).toEqual({ used: 42, days: 30 });
  expect(await use(fresh.variantId)).toEqual({ used: 9, days: 3 });
  expect(await use(still.variantId)).toEqual({ used: 0, days: 30 });
  const rows = (await lead.query(stock.listBalances, { branchId, paginationOpts, includeReorderPoint: true, includeUse: true })).page;
  expect(rows.find(row => row.productName === 'Oil')?.use).toEqual({ used: 42, days: 30 });
  await expect(receiver.query(stock.itemUse, { branchId, variantId: oil.variantId })).rejects.toThrow();
  await expect(receiver.query(stock.listBalances, { branchId, paginationOpts, includeUse: true })).rejects.toThrow();
  expect((await receiver.query(stock.listBalances, { branchId, paginationOpts })).page.every(row => !('use' in row))).toBe(true);

  expect(suggestReorderPoint({ used: 42, days: 30 })).toBe(20);
  expect(suggestReorderPoint({ used: 9, days: 3 })).toBeNull();
  expect(suggestReorderPoint({ used: 0, days: 30 })).toBeNull();
  const off = (point: number | undefined) => reorderPointFarOff(point, { used: 42, days: 30 });
  expect([undefined, 0, 9, 10, 20, 40, 41].map(off)).toEqual([true, true, true, false, false, false, true]);
  expect(reorderPointFarOff(500, { used: 0, days: 30 })).toBe(false);
});

it('takes a very busy item’s pace from its newest movements', async () => {
  const { lead, branchId, add, move } = await fixture();
  const water = await add('Water');
  await move(water.variantId, [['opening', 9_000, 90], ...Array.from({ length: 400 }, (_, index) => ['sale', -2, index / 20] as [Kind, number, number])]);
  // 20 sales of 2 a day: 200 rows reach back 10 days.
  expect(await lead.query(stock.itemUse, { branchId, variantId: water.variantId })).toEqual({ used: 400, days: 10, busy: true });
  // 40 sales a day reach back only 5 days. That is no new item: it gets its suggestion too.
  const ice = await add('Ice');
  await move(ice.variantId, [['opening', 9_000, 90], ...Array.from({ length: 400 }, (_, index) => ['sale', -1, index / 40] as [Kind, number, number])]);
  const use = await lead.query(stock.itemUse, { branchId, variantId: ice.variantId });
  expect(use).toEqual({ used: 200, days: 5, busy: true });
  expect(suggestReorderPoint(use)).toBe(560);
  expect(reorderPointFarOff(5, use)).toBe(true);
});

it('lists the value most money first, and what has not been used for 90 days', async () => {
  const { t, lead, receiver, branchId, add, move } = await fixture();
  const items = { oil: await add('Oil'), robe: await add('Robe'), soap: await add('Soap'), mug: await add('Mug'), gone: await add('Gone') };
  const values: Record<keyof typeof items, [quantity: number, value: number]> = { oil: [4, 90_000], robe: [2, 400_000], soap: [9, 1_000], mug: [1, 50_000], gone: [-2, -5_000] };
  await t.run(async ctx => {
    for (const [key, [quantity, value]] of Object.entries(values)) {
      await ctx.db.insert('stockValues', { branchId, variantId: items[key as keyof typeof items].variantId, quantity, value, estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0, needsCost: key === 'soap' || key === 'mug', method: 'fifo', revision: 1 });
    }
  });
  await move(items.oil.variantId, [['opening', 9, 200], ['sale', -5, 10]]);
  await move(items.robe.variantId, [['opening', 3, 200], ['sale', -1, 120], ['count', 0, 5]]);
  await move(items.soap.variantId, [['opening', 9, 20]]);
  await move(items.mug.variantId, [['opening', 1, 150]]);
  const list = async (flag?: 'needsCost' | 'belowZero' | 'idle') => (await lead.query(valuation.listItems, { branchId, paginationOpts, ...(flag ? { flag } : {}) })).page;
  const names = (rows: Awaited<ReturnType<typeof list>>) => rows.map(row => row.itemLabel.split(' · ')[0]);
  expect(names(await list())).toEqual(['Robe', 'Oil', 'Mug', 'Soap', 'Gone']);
  expect(names(await list('needsCost'))).toEqual(['Mug', 'Soap']);
  expect(names(await list('belowZero'))).toEqual(['Gone']);
  // Oil sold 10 days ago and soap came 20 days ago; a recount is not use.
  const idle = await list('idle');
  expect(names(idle)).toEqual(['Robe', 'Mug']);
  expect(idle.map(row => row.lastUsedAt === null ? null : Math.round((Date.now() - row.lastUsedAt!) / DAY))).toEqual([120, null]);
  await expect(receiver.query(valuation.listItems, { branchId, paginationOpts, flag: 'idle' })).rejects.toThrow();
});

it('offers an item’s own last two prices for the picture of the two cost methods', async () => {
  const { t, lead, receiver, branchId, add } = await fixture();
  expect(await lead.query(valuation.methodExample, { branchId })).toBeNull();
  const [oil, soap] = [await add('Oil'), await add('Soap')];
  await t.run(async ctx => {
    const receive = async (variantId: Id<'productVariants'>, name: string, accepted: number, unitCost: number, createdAt: number, pack?: { label: string; size: number }, onto?: Id<'supplierReceipts'>) => {
      const receiptId = onto ?? await ctx.db.insert('supplierReceipts', { branchId, reference: `GR-${createdAt}`, kind: 'direct', acceptedUnits: accepted, rejectedUnits: 0, heldUnits: 0, hasExceptions: false, lineCount: 1, createdAt, revision: 1, actorKey: 'x', actorLabel: 'x' });
      await ctx.db.insert('supplierReceiptLines', { receiptId, branchId, variantId, item: { productName: name, variantLabel: 'Standard' }, accepted, rejected: 0, corrected: 0, returned: 0, unitCost, ...(pack ? { pack } : {}) });
      return receiptId;
    };
    await receive(oil.variantId, 'Oil', 12, 60_000, 1, { label: 'Box', size: 6 });
    await receive(soap.variantId, 'Soap', 9, 2_000, 2);
    await receive(oil.variantId, 'Oil', 6, 12_000, 3);
    // Too few to sell three from, and the same price again: neither makes a picture.
    await receive(soap.variantId, 'Soap', 2, 9_000, 4);
    // Nor does one delivery with the item on two lines.
    const together = await receive(soap.variantId, 'Soap', 9, 2_000, 5);
    await receive(soap.variantId, 'Soap', 9, 2_500, 5, undefined, together);
  });
  expect(await lead.query(valuation.methodExample, { branchId })).toEqual({ item: 'Oil', label: 'Standard', deliveries: [{ units: 12, cost: 10_000 }, { units: 6, cost: 12_000 }] });
  await expect(receiver.query(valuation.methodExample, { branchId })).rejects.toThrow();
});
