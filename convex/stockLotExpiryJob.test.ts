// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import schema from './schema';
import { DAY_MS, resortMidnight } from './shared/time';

/** Lots received before "good through its printed day" have a job planned for 00:00 of that day. */
const modules = import.meta.glob('./**/*.ts');
const printed = resortMidnight('2026-12-31'), dayAfter = printed + DAY_MS;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(printed - DAY_MS); });
afterEach(() => { vi.useRealTimers(); });

async function lot() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    const categoryId = await ctx.db.insert('productCategories', { name: 'Care', sort: 1 });
    const productId = await ctx.db.insert('products', { categoryId, name: 'Cream', status: 'active', vatProfile: 'standard', options: [], minPrice: 1, maxPrice: 1, variantCount: 1, sort: 1, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', { productId, optionValueIds: [], label: 'Cream', price: 1, status: 'active', revision: 0 });
    const configId = await ctx.db.insert('stockTracking', { variantId, enabledBy: 'staff', enabledAt: 1 });
    return { configId, lotId: await ctx.db.insert('stockLots', { variantId, code: 'LOT-1', expiresAt: printed }) };
  });
  const plan = (at: number) => t.run(ctx => ctx.scheduler.runAt(at, internal.commerce.stockExpansion.notifyLotExpiry, { lotId: ids.lotId }));
  const run = async (at: number) => { await vi.advanceTimersByTimeAsync(at - Date.now()); await t.finishInProgressScheduledFunctions(); };
  const pending = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').map(job => job.scheduledTime));
  const told = () => t.run(async ctx => (await ctx.db.get(ids.configId))!.lastExpiryAt);
  return { plan, run, pending, told };
}

it('plans the real moment when the old job runs a day early, and open screens hear of it then', async () => {
  const s = await lot();
  await s.plan(printed);
  await s.run(printed + 10);
  // Still good: nothing to tell yet, and one job for 00:00 the day after.
  expect(await s.told()).toBeNull();
  expect(await s.pending()).toEqual([dayAfter]);
  await s.run(dayAfter + 10);
  expect(await s.told()).toBe(printed);
  expect(await s.pending()).toEqual([]);
});

it('leaves a job run before the printed day alone: the change that moved the date planned its own', async () => {
  const s = await lot();
  await s.plan(printed - DAY_MS + 1000);
  await s.run(printed - DAY_MS + 2000);
  expect(await s.pending()).toEqual([]);
});
