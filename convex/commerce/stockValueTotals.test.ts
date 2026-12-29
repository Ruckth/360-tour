// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { resortMidnight } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { countBase, seedCountItem } from '../testing/stockCount.test-support';
import { writeStockMovement } from './private/stockLedger';
import { memoryStore, valueMovement } from './private/stockValuation';

/*
 * Stock value at any size. The screens add the per-item running totals page by page; here each total is checked
 * against one worked out row by row from the stock movements, with a FIFO queue of the test's own, at a handful of
 * items and at more than 4,000 item and branch rows. All money is satang.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const sv = api.commerce.stockValuation;
const OWNER = 'totals-owner@example.com';
const DECEMBER = '2026-12';
/** The first moment of January, resort time. */
const NEW_YEAR = resortMidnight('2027-01-01');

vi.setConfig({ testTimeout: 180_000 });
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(resortMidnight('2027-01-02') + 9 * 3_600_000);
});
afterEach(() => { vi.useRealTimers(); });

type Move = { branch: number; delta: number; at: number; unitCost?: number };
/** What happens to item `index`: a delivery at Beach, sales before and after the month ends, and stock at Town. */
function history(index: number): Move[] {
  const cost = 100 + (index % 37) * 3;
  const december = resortMidnight('2026-12-10') + index;
  const january = NEW_YEAR + index;
  const moves: Move[] = [
    { branch: 0, delta: 10, at: december, unitCost: cost },
    { branch: 1, delta: 5, at: december + 1, unitCost: cost + 7 },
    { branch: 0, delta: -(index % 4), at: december + 2 },
  ];
  if (index % 3 === 0) moves.push({ branch: 0, delta: 6, at: january, unitCost: cost + 11 }, { branch: 0, delta: -8, at: january + 1 });
  // Sold past what is there: below zero, at an estimate.
  if (index % 11 === 0) moves.push({ branch: 1, delta: -9, at: january + 2 });
  // Stock that arrives with no price: it needs a cost and is worth nothing until someone enters one.
  if (index % 13 === 0) moves.push({ branch: 1, delta: 4, at: december + 3 });
  return moves.filter(move => move.delta !== 0).sort((a, b) => a.at - b.at);
}

async function setup(items: number) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'totals-owner' });
  const branches = await t.run(async ctx => [await seedTestBranch(ctx, 'beach-shop'), await seedTestBranch(ctx, 'town-shop')]);
  const productId = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
    return ctx.db.insert('products', {
      categoryId, name: 'Spa stock', status: 'active', vatProfile: 'standard', options: [], minPrice: 1, maxPrice: 1, variantCount: items, sort: 0, revision: 0,
    });
  });
  let sequence = 0;
  for (let from = 0; from < items; from += 500) {
    await t.run(async ctx => {
      for (let index = from; index < Math.min(items, from + 500); index++) {
        const label = index < 30 ? `Towel ${String(index).padStart(2, '0')}` : `Item ${index}`;
        const variantId = await ctx.db.insert('productVariants', {
          productId, optionValueIds: [], label, sku: `S-${index}`, normalizedSku: `s-${index}`, productName: label, productStatus: 'active',
          searchText: `${label} S-${index}`, price: 1, status: 'active', revision: 0, stockUnit: 'piece',
        });
        const moves = [];
        const onHand = [0, 0];
        for (const move of history(index)) {
          const before = onHand[move.branch];
          onHand[move.branch] += move.delta;
          const id = await ctx.db.insert('stockMovements', {
            branchId: branches[move.branch], variantId, delta: move.delta, before, after: onHand[move.branch],
            kind: move.delta > 0 ? (move.unitCost === undefined ? 'opening' : 'purchase_receipt') : 'sale',
            sourceKey: `test:${sequence++}`, actor: 'test', createdAt: move.at, fingerprint: 'test',
          });
          moves.push({ movement: (await ctx.db.get(id))!, unitCost: move.unitCost });
        }
        const store = memoryStore(ctx, variantId, 'fifo', moves.map(row => row.movement));
        for (const { movement, unitCost } of moves) {
          await valueMovement(store, 'fifo', movement, unitCost === undefined ? {} : { cost: { value: unitCost * movement.delta } });
        }
        await store.flush();
      }
    });
  }
  return { t, owner, branches, beach: branches[0], town: branches[1] };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

/**
 * The same histories worked out by hand, from the movements alone: per item and branch a FIFO queue of lots. Units sold
 * past the queue are owed at the last known cost, and the next delivery settles them at its own.
 */
async function byHand(fx: Fixture, before = Number.POSITIVE_INFINITY) {
  const movements = await fx.t.run(ctx => ctx.db.query('stockMovements').collect());
  const costs = new Map<string, number | undefined>();
  const variants = await fx.t.run(ctx => ctx.db.query('productVariants').collect());
  const moves = new Map(variants.map((variant, index) => [variant._id, history(index)]));
  for (const movement of movements) {
    const move = moves.get(movement.variantId)!.find(row => fx.branches[row.branch] === movement.branchId && row.at === movement.createdAt)!;
    costs.set(movement._id, move.unitCost);
  }
  const items = new Map<string, { branchId: Id<'branches'>; variantId: Id<'productVariants'>; lots: { units: number; cost: number }[]; owed: number; owedValue: number; last: number; unpriced: number }>();
  for (const movement of movements.filter(row => row.createdAt < before).sort((a, b) => a.createdAt - b.createdAt)) {
    const key = `${movement.branchId}:${movement.variantId}`;
    const item = items.get(key) ?? { branchId: movement.branchId, variantId: movement.variantId, lots: [], owed: 0, owedValue: 0, last: 0, unpriced: 0 };
    items.set(key, item);
    if (movement.delta > 0) {
      const cost = costs.get(movement._id);
      let units = movement.delta;
      const settled = Math.min(units, item.owed);
      if (settled > 0) {
        item.owedValue -= (item.owedValue / item.owed) * settled;
        item.owed -= settled;
        units -= settled;
      }
      if (units > 0) item.lots.push({ units, cost: cost ?? 0 });
      if (cost === undefined) item.unpriced += units;
      else item.last = cost;
      continue;
    }
    let units = -movement.delta;
    for (const lot of item.lots) {
      const taken = Math.min(lot.units, units);
      lot.units -= taken;
      units -= taken;
    }
    item.lots = item.lots.filter(lot => lot.units > 0);
    item.owed += units;
    item.owedValue += units * item.last;
  }
  return [...items.values()].map(item => ({
    branchId: item.branchId, variantId: item.variantId,
    quantity: item.lots.reduce((sum, lot) => sum + lot.units, 0) - item.owed,
    value: item.lots.reduce((sum, lot) => sum + lot.units * lot.cost, 0) - item.owedValue,
    needsCost: item.lots.some(lot => lot.cost === 0) || item.owed > 0,
  }));
}

/** Every page of a paged query, as the screen loads them. */
async function all<T>(load: (cursor: string | null) => Promise<{ page: T[]; isDone: boolean; continueCursor: string }>) {
  const rows: T[] = [];
  let pages = 0;
  for (let cursor: string | null = null; ;) {
    const result = await load(cursor);
    rows.push(...result.page);
    pages++;
    if (result.isDone) return { rows, pages };
    cursor = result.continueCursor;
  }
}

async function totals(fx: Fixture, branchId: Id<'branches'>, allBranches = false) {
  const { rows, pages } = await all(cursor => fx.owner.query(sv.totalsPage, { branchId, allBranches, paginationOpts: { numItems: 500, cursor } }));
  return rows.reduce((sum, row) => ({
    value: sum.value + row.value, items: sum.items + row.items, needsCost: sum.needsCost + row.needsCost,
    belowZero: sum.belowZero + row.belowZero, rows: sum.rows + row.rows, pages,
  }), { value: 0, items: 0, needsCost: 0, belowZero: 0, rows: 0, pages });
}

function expected(items: Awaited<ReturnType<typeof byHand>>) {
  return {
    value: items.reduce((sum, item) => sum + item.value, 0), items: items.filter(item => item.quantity > 0).length,
    belowZero: items.filter(item => item.quantity < 0).length, rows: items.length,
  };
}

/** The value at the end of December as the screen works it out: what each item holds now less what was written since. */
async function monthEnd(fx: Fixture, branchId: Id<'branches'>, allBranches = false) {
  const now = await all(cursor => fx.owner.query(sv.monthEndItemsPage, { branchId, allBranches, paginationOpts: { numItems: 200, cursor } }));
  const since = await all(cursor => fx.owner.query(sv.sinceMonthPage, { branchId, allBranches, month: DECEMBER, paginationOpts: { numItems: 500, cursor } }));
  const items = new Map(now.rows.map(row => [`${row.branchId}:${row.variantId}`, { quantity: row.quantity, value: row.value }]));
  for (const row of since.rows) {
    const item = items.get(`${row.branchId}:${row.variantId}`)!;
    item.quantity -= row.quantity;
    item.value -= row.value;
  }
  return items;
}

async function expectMonthEnd(fx: Fixture) {
  const end = await monthEnd(fx, fx.beach, true);
  const hand = await byHand(fx, NEW_YEAR);
  expect([...end.values()].reduce((sum, item) => sum + item.value, 0)).toBe(hand.reduce((sum, item) => sum + item.value, 0));
  for (const item of hand) expect(end.get(`${item.branchId}:${item.variantId}`)).toEqual({ quantity: item.quantity, value: item.value });
  const beach = await monthEnd(fx, fx.beach);
  expect([...beach.values()].reduce((sum, item) => sum + item.value, 0))
    .toBe(hand.filter(item => item.branchId === fx.beach).reduce((sum, item) => sum + item.value, 0));
}

it('adds up a small shop to the satang, now and at the end of December', async () => {
  const fx = await setup(40);
  const hand = await byHand(fx);
  expect(await totals(fx, fx.beach, true)).toMatchObject(expected(hand));
  expect(await totals(fx, fx.town)).toMatchObject(expected(hand.filter(item => item.branchId === fx.town)));
  await expectMonthEnd(fx);
});

it('stays exact past 4,000 item and branch rows, a page at a time', async () => {
  const fx = await setup(2_100);
  const hand = await byHand(fx);
  expect(hand.length).toBeGreaterThan(4_000);
  const everywhere = await totals(fx, fx.beach, true);
  expect(everywhere).toMatchObject(expected(hand));
  expect(everywhere.pages).toBeGreaterThan(8);
  expect(everywhere.needsCost).toBeGreaterThan(0);
  expect(await totals(fx, fx.beach)).toMatchObject(expected(hand.filter(item => item.branchId === fx.beach)));
  await expectMonthEnd(fx);
});

it('pages a search instead of stopping at its first matches', async () => {
  const fx = await setup(30);
  const found = await all(cursor => fx.owner.query(sv.listItems, { branchId: fx.beach, search: 'towel', paginationOpts: { numItems: 25, cursor } }));
  expect(found.rows).toHaveLength(30);
  expect(found.pages).toBeGreaterThan(1);
});

/*
 * A month-end figure is what each item holds now less the rows written since. Once units without a confirmed cost have
 * gone, nothing about them shows today, so those rows have to say it.
 */

it.each(['fifo', 'average'] as const)('says which items gave up stock since December at a cost nobody had confirmed (%s)', async method => {
  const { t, owner, branchId, drain } = await countBase();
  const [unpriced, priced, costed, oversold] = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa shop', sort: 0 });
    return Promise.all(['Balm', 'Oil', 'Salt', 'Soap'].map(name => seedCountItem(ctx, branchId, categoryId, { name, sku: name })));
  });
  vi.setSystemTime(resortMidnight('2026-12-01'));
  await owner.mutation(sv.start, { method, reason: 'Start valuation', settingsRevision: 0, key: 'start-valuation' });
  await drain();
  let keys = 0;
  const move = (variantId: Id<'productVariants'>, delta: number, unitCost?: number) => t.run(ctx => writeStockMovement(ctx, {
    branchId, variantId, delta, kind: delta > 0 ? 'purchase_receipt' : 'sale', sourceKey: `n${++keys}`, actor: 'till', allowNegative: true,
    ...(unitCost === undefined ? {} : { cost: { value: delta * unitCost } }),
  }));
  vi.setSystemTime(resortMidnight('2026-12-10'));
  await move(unpriced, 5);
  await move(priced, 5, 100);
  await move(costed, 5);
  await move(oversold, 1, 100);

  vi.setSystemTime(resortMidnight('2027-01-03'));
  const row = await t.run(async ctx => (await ctx.db.query('stockValuationLayers').collect()).find(layer => layer.variantId === costed)!);
  await owner.mutation(sv.enterCost, { branchId, layerId: row._id, unitCost: 100, per: 'unit', reason: 'The bill came' });
  await move(unpriced, -5);
  await move(priced, -2);
  // Sold past what was there: the estimate for the missing unit says nothing about December.
  await move(oversold, -3);

  const since = await all(cursor => owner.query(sv.sinceMonthPage, { branchId, month: DECEMBER, paginationOpts: { numItems: 500, cursor } }));
  const unsure = new Map(since.rows.map(item => [item.variantId, item.unsure]));
  expect([unpriced, priced, costed, oversold].map(variantId => unsure.get(variantId))).toEqual([true, false, true, false]);
});
