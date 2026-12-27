// @vitest-environment edge-runtime
import { expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { reorderAlert } from '../shared/commerce/stock';
import { addCountStaff, allPages, countBase, fakeCountTimers, seedCountItem } from '../testing/stockCount.test-support';
import { writeStockMovement } from './private/stockLedger';

fakeCountTimers();

async function setup() {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  await t.run(ctx => addCountStaff(ctx, { email: 'boss@example.com', tokenIdentifier: 'boss', role: 'manager', branchIds: [branchId, otherBranchId], roles: { lead: true, requester: true } }));
  const boss = base.as('boss@example.com', 'boss');
  const variants = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 0 });
    const out: Id<'productVariants'>[] = [];
    // Every third item has never had stock here, so a write makes its first balance.
    for (let i = 0; i < 36; i++) out.push(await seedCountItem(ctx, branchId, categoryId, { name: `Item ${i}`, onHand: i % 3 ? 6 : undefined }));
    return out;
  });
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
  let key = 0;
  const setPoint = (variantId: Id<'productVariants'>, quantity: number | null) => t.run(async ctx => (await ctx.db.query('stockReorderPoints')
    .withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId).eq('variantId', variantId)).unique())?.revision ?? 0)
    .then(expectedRevision => boss.mutation(api.commerce.stock.setReorderPoint, { branchId, variantId, quantity, expectedRevision }));
  const move = (variantId: Id<'productVariants'>, delta: number) => t.run(ctx => writeStockMovement(ctx, {
    branchId, variantId, delta, kind: 'adjust', sourceKey: `r:${key++}`, actor: 'till', allowNegative: true,
  }));
  const randomWrites = async (count: number) => {
    for (let i = 0; i < count; i++) {
      if (random() < 0.4) await setPoint(pick(variants), pick([null, 0, 2, 5, 9]));
      else await move(pick(variants), pick([-7, -3, -1, 1, 4, 8]));
    }
  };
  /** The list and Today's number against every point and balance read one by one. */
  const check = async (label: string) => {
    const expected = await t.run(async ctx => {
      const out: string[] = [];
      for (const point of await ctx.db.query('stockReorderPoints').collect()) {
        if (point.branchId !== branchId || point.quantity === undefined) continue;
        const level = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q =>
          q.eq('variantId', point.variantId).eq('branchId', branchId)).unique();
        const variant = await ctx.db.get(point.variantId);
        if (level && reorderAlert(level.onHand, point.quantity) !== null && variant?.status === 'active') out.push(point.variantId);
      }
      return out.sort();
    });
    const rows = await allPages(paginationOpts => boss.query(api.commerce.stock.listBalances, { branchId, lowOnly: true, paginationOpts }));
    expect(rows.map(row => row.variantId).sort(), label).toEqual(expected);
    const card = await boss.query(api.commerce.stockToday.lowStock, { branchId });
    expect(card, label).toEqual(expected.length ? { count: Math.min(expected.length, 9), more: expected.length > 9 } : null);
    return expected.length;
  };
  const backfill = async () => {
    const result = await t.mutation(internal.commerce.stockLowMarks.backfill, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return result;
  };
  return { ...base, variants, setPoint, move, randomWrites, check, backfill };
}

it('keeps the low list and the Today number true through random writes', { timeout: 60_000 }, async () => {
  const f = await setup();
  let most = 0;
  for (let round = 0; round < 12; round++) {
    await f.randomWrites(25);
    most = Math.max(most, await f.check(`round ${round}`));
  }
  expect(most).toBeGreaterThan(0);
});

it('lists an item whose first stock record here is a count of none', async () => {
  const f = await setup();
  await f.setPoint(f.variants[0], 5);
  expect(await f.check('never stocked')).toBe(0);
  await f.move(f.variants[0], 0);
  expect(await f.check('counted none')).toBe(1);
});

it('is never wrongly empty before or during the backfill, and a second run changes nothing', { timeout: 60_000 }, async () => {
  const f = await setup();
  await f.randomWrites(150);
  const unmark = (every: number) => f.t.run(async ctx => {
    for (const [index, point] of (await ctx.db.query('stockReorderPoints').collect()).entries()) {
      if (index % every === 0) await ctx.db.patch(point._id, { low: undefined });
    }
  });
  await unmark(1);
  expect(await f.check('before')).toBeGreaterThan(0);
  await f.randomWrites(40);
  await f.check('writes before the backfill');
  await unmark(2);
  await f.check('half marked');
  expect((await f.backfill()).marked).toBeGreaterThan(0);
  await f.check('after');
  await f.randomWrites(40);
  await f.check('writes after');
  expect(await f.backfill()).toEqual({ marked: 0, isDone: true });
  // It also puts a wrong mark right.
  await f.t.run(async ctx => {
    const point = (await ctx.db.query('stockReorderPoints').collect()).find(row => row.low)!;
    await ctx.db.patch(point._id, { low: false });
  });
  expect((await f.backfill()).marked).toBe(1);
  await f.check('repaired');
});
