// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { READ_BUDGET_DOCUMENTS, readBudget } from '../lib/readBudget';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { writeStockMovement } from './private/stockLedger';
import { resolveCommerceSettings } from './validators';

/*
 * Stock valuation under load: the backfill's pages, its Resume after a failed run, and deficit fills all stay inside
 * one transaction. Histories are written straight to the ledger tables (the engine reads only those).
 */

// A failure injected into the FIFO drain: a drain of `throwAt` units throws, and one of `skewAt` units is off by a
// satang (a replay that no longer matches the ledger). Zero leaves the drain as it is.
const bug = vi.hoisted(() => ({ throwAt: 0, skewAt: 0 }));
vi.mock('../shared/commerce/stockCost', async importOriginal => {
  const actual = await importOriginal<typeof import('../shared/commerce/stockCost')>();
  return {
    ...actual,
    drainPlan: (rows: Parameters<typeof actual.drainPlan>[0], quantity: number) => {
      if (quantity === bug.throwAt) throw new Error('Injected valuation failure');
      const plan = actual.drainPlan(rows, quantity);
      return quantity === bug.skewAt ? { ...plan, value: plan.value + 1 } : plan;
    },
  };
});

// In production the lines a command posts together interleave at every read. Here the edge runtime resolves a digest
// on a macrotask, which lets each line run to the end alone before the next starts. A microtask fingerprint (FNV-1a,
// four lanes) lets them interleave as they would deployed.
vi.mock('../shared/displayTokens', async importOriginal => {
  const actual = await importOriginal<typeof import('../shared/displayTokens')>();
  const fnv = (value: string, seed: number) => {
    let hash = 0x811c9dc5 ^ seed;
    for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193);
    return (hash >>> 0).toString(16).padStart(8, '0');
  };
  return { ...actual, sha256: async (value: string) => [1, 2, 3, 4].map(seed => fnv(value, seed)).join('') };
});

const modules = import.meta.glob('/convex/**/*.ts');
const sv = api.commerce.stockValuation;
const OWNER = 'limits-owner@example.com';

vi.setConfig({ testTimeout: 120_000 });
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => {
  vi.useRealTimers();
  bug.throwAt = 0;
  bug.skewAt = 0;
});

async function code(promise: Promise<unknown>) {
  try { await promise; } catch (error) {
    if (error instanceof ConvexError) return (error.data as { code: string }).code;
    throw error;
  }
  throw new Error('Expected a ConvexError');
}

async function setup(items: number) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'limits-owner' });
  const ids = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'limits-shop');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', OWNER)).unique())!;
    const now = Date.now();
    const roles = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
    await ctx.db.insert('stockGrants', { staffGrantId: ownerGrant._id, branchId, roles, revision: 1, changedBy: 'seed', changedAt: now });
    await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: 'seed', changedAt: now });
    await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null) });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Spa stock', status: 'active', vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: items, sort: 0, revision: 0,
    });
    const variantIds: Id<'productVariants'>[] = [];
    for (let index = 0; index < items; index++) {
      variantIds.push(await ctx.db.insert('productVariants', {
        productId, optionValueIds: [], label: `Item ${index}`, sku: `ITEM-${index}`, normalizedSku: `item-${index}`, productName: `Item ${index}`,
        productStatus: 'active', searchText: `Item ${index} ITEM-${index}`, price: 100, status: 'active', revision: 0,
      }));
    }
    return { branchId, productId, variantIds };
  });
  let at = Date.now() - 10_000_000;

  /** Ledger history for one item: each delta in order, and its balance. Returns the movement ids. */
  async function history(variantId: Id<'productVariants'>, deltas: number[]) {
    return t.run(async ctx => {
      let onHand = 0;
      const movementIds: Id<'stockMovements'>[] = [];
      for (const delta of deltas) {
        movementIds.push(await ctx.db.insert('stockMovements', { fingerprint: 'seed',
          branchId: ids.branchId, variantId, delta, before: onHand, after: onHand + delta, kind: delta > 0 ? 'adjust' : 'sale',
          sourceKey: `history:${variantId}:${movementIds.length}`, actor: 'seed', createdAt: at++,
        }));
        onHand += delta;
      }
      await ctx.db.insert('stockLevels', { branchId: ids.branchId, productId: ids.productId, variantId, onHand, revision: deltas.length });
      return movementIds;
    });
  }
  /** `units` in, then sold one at a time down to one: a history of `units` movements. */
  const longHistory = (variantId: Id<'productVariants'>, units: number) => history(variantId, [units, ...Array<number>(units - 1).fill(-1)]);

  async function start(method: 'fifo' | 'average' = 'fifo') {
    const view = await owner.query(sv.overview, { branchId: ids.branchId });
    if (!view.canRead) throw new Error('The owner reads costs');
    await owner.mutation(sv.start, { method, reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'limits-start' });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  const progress = () => t.run(async ctx => (await ctx.db.query('stockValuationBackfill').first())!);
  const values = (variantId: Id<'productVariants'>) => t.run(ctx => ctx.db.query('stockValues')
    .withIndex('by_branchId_and_variantId', q => q.eq('branchId', ids.branchId).eq('variantId', variantId)).unique());
  const backfillRuns = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
    .filter(job => job.name.includes('stockValuation') && job.name.includes('backfill')).map(job => job.state.kind));
  const setAside = () => t.run(async ctx => (await ctx.db.query('stockValuationOversized').collect()).map(row => [row.variantId, row.reason]));
  return { t, owner, ...ids, history, longHistory, start, progress, values, backfillRuns, setAside };
}

it.each([[9, 1_400], [50, 250]])('values %i items of %i movements each over several runs, none set aside', async (items, units) => {
  const fx = await setup(items);
  for (const variantId of fx.variantIds) await fx.longHistory(variantId, units);
  await fx.start();
  expect(await fx.progress()).toMatchObject({ state: 'done', variantsDone: items, oversizedCount: 0 });
  // About 12,600 row writes in all: more than one transaction may write, so the pages stopped early and ran again.
  const runs = await fx.backfillRuns();
  expect(runs.length).toBeGreaterThan(1);
  expect(runs.every(state => state === 'success')).toBe(true);
  for (const variantId of fx.variantIds) expect(await fx.values(variantId)).toMatchObject({ quantity: 1 });
  expect(await fx.t.run(async ctx => (await ctx.db.query('stockValuationLayers').collect()).length)).toBe(items * units);
});

it('sets aside an item whose replay does not match the ledger, starting it from its on-hand at no cost', async () => {
  const fx = await setup(3);
  const [first, broken, last] = fx.variantIds;
  await fx.history(first, [10, -4]);
  await fx.history(broken, [20, -9]);
  await fx.history(last, [6, -1]);
  bug.skewAt = 9;
  await fx.start();
  expect(await fx.progress()).toMatchObject({ state: 'done', variantsDone: 3, oversizedCount: 1 });
  expect(await fx.setAside()).toEqual([[broken, 'mismatch']]);
  expect(await fx.values(broken)).toMatchObject({ quantity: 11, value: 0, missingQty: 11, needsCost: true });
  expect(await fx.values(first)).toMatchObject({ quantity: 6 });
  expect(await fx.values(last)).toMatchObject({ quantity: 5 });
});

/** Before Start: a direct receipt of the one item (no price: to be confirmed), and its movement. */
async function receiveBefore(fx: Awaited<ReturnType<typeof setup>>, accepted: number, unitCost?: number) {
  const posted = await fx.owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
    branchId: fx.branchId, reason: 'Delivery', operationKey: `before-${Math.random()}`,
    lines: [{ variantId: fx.variantIds[0], accepted, ...(unitCost === undefined ? {} : { unitCost }) }],
  });
  const line = await fx.t.run(ctx => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', posted.id as Id<'supplierReceipts'>)).first());
  return line!.movementId!;
}
const moveBefore = (fx: Awaited<ReturnType<typeof setup>>, delta: number, kind: 'sale' | 'supplier_return', originalMovementId?: Id<'stockMovements'>) =>
  fx.t.run(ctx => writeStockMovement(ctx, {
    branchId: fx.branchId, variantId: fx.variantIds[0], delta, kind, actor: 'test', sourceKey: `before-${kind}-${Math.random()}`,
    ...(originalMovementId ? { originalMovementId } : {}),
  }));

// Under moving average an estimate is listed by its share of the value, so the backfill's check must not ask for
// every estimate holding units to be listed: X holds 5 units here with no share (case 1), or a faded one (case 2).
it.each([
  ['5 of X back take its share', async (fx: Awaited<ReturnType<typeof setup>>, x: Id<'stockMovements'>) => {
    await moveBefore(fx, -10, 'sale');
    await moveBefore(fx, -5, 'supplier_return', x);
  }],
  ['40 receipts sold through fade its share', async (fx: Awaited<ReturnType<typeof setup>>) => {
    await moveBefore(fx, -10, 'sale');
    for (let round = 0; round < 40; round++) {
      await receiveBefore(fx, 10, 100);
      await moveBefore(fx, -10, 'sale');
    }
    await moveBefore(fx, -5, 'sale');
  }],
] as const)('average backfill: A 10 at 100, X 10 to be confirmed, then %s: valued at 5 worth 500, none set aside', async (_case, then) => {
  const fx = await setup(1);
  await receiveBefore(fx, 10, 100);
  const x = await receiveBefore(fx, 10);
  await then(fx, x);
  await fx.start('average');
  expect(await fx.progress()).toMatchObject({ state: 'done', variantsDone: 1, oversizedCount: 0 });
  expect(await fx.setAside()).toEqual([]);
  expect(await fx.values(fx.variantIds[0])).toMatchObject({ quantity: 5, value: 500, needsCost: false });
  const [xRow] = (await layers(fx)).filter(row => row.movementId === x);
  expect([xRow.cost, xRow.remainingQty, xRow.listed]).toEqual(['estimated', 5, false]);
});

it('stops when a run fails, resumes one item per run, and sets aside an item that fails again', async () => {
  const fx = await setup(5);
  const deltas = [[10, -2], [10, -3], [10, -7], [10, -4], [10, -5]];
  for (const [index, variantId] of fx.variantIds.entries()) await fx.history(variantId, deltas[index]);
  bug.throwAt = 7;
  await fx.start();
  // The failed page wrote nothing; the Valuation view shows the stop.
  expect(await fx.progress()).toMatchObject({ state: 'running', variantsDone: 0 });
  expect(await fx.owner.query(sv.overview, { branchId: fx.branchId })).toMatchObject({ backfill: { state: 'running', variantsDone: 0, stopped: true } });

  // Resume: one item per run, so the two before the failing item are valued and the run stops at it.
  await fx.owner.mutation(sv.resume, {});
  expect(await code(fx.owner.mutation(sv.resume, {}))).toBe('STOCK_VALUATION_RUNNING');
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await fx.progress()).toMatchObject({ state: 'running', variantsDone: 2, single: 48 });
  expect(await fx.owner.query(sv.overview, { branchId: fx.branchId })).toMatchObject({ backfill: { stopped: true, variantsDone: 2 } });

  // Resume again: the item that failed on its own is set aside, and full pages finish the rest.
  await fx.owner.mutation(sv.resume, {});
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  const done = await fx.progress();
  expect(done).toMatchObject({ state: 'done', variantsDone: 5, oversizedCount: 1 });
  expect(done.single).toBeUndefined();
  expect(await fx.setAside()).toEqual([[fx.variantIds[2], 'failed']]);
  expect(await fx.values(fx.variantIds[2])).toMatchObject({ quantity: 3, missingQty: 3, needsCost: true });
  for (const [index, quantity] of [[0, 8], [1, 7], [3, 6], [4, 5]]) expect(await fx.values(fx.variantIds[index])).toMatchObject({ quantity });
  expect(await fx.owner.query(sv.overview, { branchId: fx.branchId })).toMatchObject({ backfill: { state: 'done', oversized: 1, stopped: false } });
  expect(await code(fx.owner.mutation(sv.resume, {}))).toBe('STOCK_VALUATION_RUNNING');
});

/** Valuation on, and `count` one-unit deficits per item at 100 a unit (what sales beyond on-hand leave). */
async function deficits(fx: Awaited<ReturnType<typeof setup>>, count: number, method: 'fifo' | 'average' = 'fifo') {
  await fx.t.run(async ctx => {
    const now = Date.now();
    const settings = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(settings._id, { stockCosting: { method, startedAt: now, startedBy: OWNER } });
    await ctx.db.insert('stockValuationBackfill', { state: 'done', throughCreationTime: now, variantsDone: fx.variantIds.length, oversizedCount: 0, startedAt: now, doneAt: now });
  });
  for (const variantId of fx.variantIds) {
    const movementIds = await fx.history(variantId, Array<number>(count).fill(-1));
    await fx.t.run(async ctx => {
      for (const [index, movementId] of movementIds.entries()) {
        await ctx.db.insert('stockValuationLayers', {
          scope: 'branch', branchId: fx.branchId, variantId, movementId, kind: 'sale', createdAt: index, quantity: -1, value: -100,
          remainingQty: -1, remainingValue: -100, open: true, cost: 'estimated', source: 'deficit', listed: false,
        });
      }
      await ctx.db.insert('stockValues', {
        branchId: fx.branchId, variantId, quantity: -count, value: -100 * count, estimatedQty: 0, missingQty: 0, estimatedRows: 0, missingRows: 0, needsCost: false,
        lastCost: { value: 100, quantity: 1 }, method, revision: 1,
      });
    });
  }
}

const openDeficits = (fx: Awaited<ReturnType<typeof setup>>) => fx.t.run(async ctx =>
  (await ctx.db.query('stockValuationLayers').collect()).filter(row => row.open && row.remainingQty < 0).length);
const layers = (fx: Awaited<ReturnType<typeof setup>>) => fx.t.run(ctx => ctx.db.query('stockValuationLayers').collect());
const receiptsOf = (fx: Awaited<ReturnType<typeof setup>>) => fx.t.run(async ctx =>
  (await ctx.db.query('stockMovements').collect()).filter(row => row.kind === 'direct_receipt'));
/** A direct receipt of one line per item at `unitCost` a unit. */
const receive = (fx: Awaited<ReturnType<typeof setup>>, accepted: number, unitCost: number, operationKey: string) =>
  fx.owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
    branchId: fx.branchId, reason: 'Delivery', operationKey, lines: fx.variantIds.map(variantId => ({ variantId, accepted, unitCost })),
  });

it.each([[1, 1_000], [50, 100]])('a receipt of %i lines filling %i deficits each fills 500 at once and the rest in scheduled runs', async (items, count) => {
  const fx = await setup(items);
  await deficits(fx, count);
  await receive(fx, count, 120, 'limits-receipt');
  expect(await openDeficits(fx)).toBe(items * count - 500);
  // The 500 sales corrected wait for one margin refresh per line at most, never one per deficit.
  const marginRefreshes = await fx.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
    .filter(job => job.name.includes('stockMargins')).length);
  expect(marginRefreshes).toBeGreaterThan(0);
  expect(marginRefreshes).toBeLessThanOrEqual(items);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await openDeficits(fx)).toBe(0);
  // Each deficit is corrected by 20 on its own sale, and nothing is left on hand: every item ends at zero.
  for (const variantId of fx.variantIds) expect(await fx.values(variantId)).toMatchObject({ quantity: 0, value: 0 });
  const corrections = (await layers(fx)).filter(row => row.source === 'correction');
  expect(corrections).toHaveLength(items * count);
  expect(new Set(corrections.map((row: Doc<'stockValuationLayers'>) => row.value))).toEqual(new Set([-20]));
  // Scheduled or not, each correction is dated when its item's receipt made the cost known.
  const receivedAt = new Map((await receiptsOf(fx)).map(row => [row.variantId, row.createdAt]));
  expect(corrections.filter(row => row.createdAt !== receivedAt.get(row.variantId))).toEqual([]);
});

// A receipt posts its lines under one Promise.all, so their reads interleave: each line must claim its fills before it
// reads, or every line sees the whole budget. Posted together here, whatever order the runtime resolves reads in.
it.each(['fifo', 'average'] as const)('%s: lines posted together share one fill budget, and the rest fill in scheduled runs', async method => {
  const fx = await setup(2);
  await deficits(fx, 400, method);
  await fx.t.run(ctx => Promise.all(fx.variantIds.map((variantId, index) => writeStockMovement(ctx, {
    branchId: fx.branchId, variantId, delta: 400, kind: 'direct_receipt', actor: 'receiver', sourceKey: `together-${index}`, cost: { value: 400 * 120 },
  }))));
  const corrections = (await layers(fx)).filter(row => row.source === 'correction');
  expect(corrections.length).toBeGreaterThan(0);
  expect(corrections.length).toBeLessThanOrEqual(500);
  expect(await openDeficits(fx)).toBe(800 - corrections.length);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await openDeficits(fx)).toBe(0);
  for (const variantId of fx.variantIds) expect(await fx.values(variantId)).toMatchObject({ quantity: 0, value: 0 });
  expect(new Set((await layers(fx)).filter(row => row.source === 'correction').map(row => row.value))).toEqual(new Set([-20]));
});

it('a line claims no more fills than its item is short, so a 50-line delivery to items 1 short fills every line at once', async () => {
  const fx = await setup(50);
  await deficits(fx, 1);
  await receive(fx, 100, 120, 'short-by-one');
  expect(await openDeficits(fx)).toBe(0);
  for (const variantId of fx.variantIds) {
    const values = await fx.values(variantId);
    expect(values).toMatchObject({ quantity: 99, value: 99 * 120 });
    expect(values?.pending).toBeUndefined();
  }
});

it.each(['fifo', 'average'] as const)('%s: a sale beside deficits still waiting for the fill takes the stock\'s own cost', async method => {
  const fx = await setup(1);
  const [variantId] = fx.variantIds;
  await deficits(fx, 600, method);
  // 1,000 at 120 fill 500 deficits at once; 100 wait for the scheduled fill beside 500 units worth 60,000.
  await receive(fx, 1_000, 120, 'beside-receipt');
  expect(await fx.values(variantId)).toMatchObject({ quantity: 400, value: 50_000, pending: { quantity: -100, value: -10_000 } });
  const { movementId } = await fx.t.run(ctx => writeStockMovement(ctx, {
    branchId: fx.branchId, variantId, delta: -200, kind: 'sale', actor: 'till', sourceKey: 'beside-sale',
  }));
  const sale = (await layers(fx)).filter(row => row.movementId === movementId);
  expect(sale.map(row => [row.quantity, row.value])).toEqual([[-200, -24_000]]);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await openDeficits(fx)).toBe(0);
  const done = await fx.values(variantId);
  expect(done).toMatchObject({ quantity: 200, value: 24_000 });
  expect(done?.pending).toBeUndefined();
  const corrections = (await layers(fx)).filter(row => row.source === 'correction');
  expect([corrections.length, new Set(corrections.map(row => row.value))]).toEqual([600, new Set([-20])]);
});

it.each(['fifo', 'average'] as const)('%s: a second receipt while deficits still wait fills nothing itself, so they fill oldest first, each at its receipt\'s cost', async method => {
  const fx = await setup(1);
  const [variantId] = fx.variantIds;
  await deficits(fx, 1_200, method);
  await receive(fx, 1_000, 120, 'first-receipt');
  await receive(fx, 100, 150, 'second-receipt');
  expect(await openDeficits(fx)).toBe(700);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  const rows = await layers(fx);
  const deficitAt = new Map(rows.filter(row => row.source === 'deficit').map(row => [row._id, row.createdAt]));
  const corrections = rows.filter(row => row.source === 'correction').sort((a, b) => deficitAt.get(a.linkedLayerId!)! - deficitAt.get(b.linkedLayerId!)!);
  // The first 1,000 deficits take the first receipt's 120 (20 more each), the next 100 the second's 150; 100 still wait.
  // Under average too: the fill runs after the second receipt, but each receipt set its units aside at its own cost.
  expect(corrections.map(row => row.value)).toEqual([...Array<number>(1_000).fill(-20), ...Array<number>(100).fill(-50)]);
  const [first, second] = (await receiptsOf(fx)).sort((a, b) => a.createdAt - b.createdAt);
  expect(corrections.slice(1_000).every(row => row.createdAt === second.createdAt)).toBe(true);
  expect(corrections.slice(0, 1_000).every(row => row.createdAt === first.createdAt)).toBe(true);
  expect(await openDeficits(fx)).toBe(100);
  const done = await fx.values(variantId);
  expect(done).toMatchObject({ quantity: -100, value: -10_000 });
  expect(done?.pending).toBeUndefined();
});

it.each(['fifo', 'average'] as const)('%s: a customer return while its sale\'s deficit waits for the fill gets what the uncapped fill would have left', async method => {
  const fx = await setup(1);
  const [variantId] = fx.variantIds;
  await deficits(fx, 500, method);
  const post = (delta: number, kind: 'sale' | 'return' | 'direct_receipt', sourceKey: string, extra: { originalMovementId?: Id<'stockMovements'>; cost?: { value: number } } = {}) =>
    fx.t.run(async ctx => (await writeStockMovement(ctx, { branchId: fx.branchId, variantId, delta, kind, actor: 'till', sourceKey, allowNegative: delta < 0, ...extra })).movementId);
  const rowsOf = async (movementId: Id<'stockMovements'>) => (await layers(fx)).filter(row => row.movementId === movementId);
  // The sale's 3 units go into a deficit at 100 each behind 500 others. 501 at 10 fill the 500 at once and set 1 aside
  // for it; 1 at 70 sets another aside while the fill waits. So 2 of its 3 units have stock waiting for them.
  const sale = await post(-3, 'sale', 'waiting-sale');
  await post(501, 'direct_receipt', 'waiting-first', { cost: { value: 5_010 } });
  await post(1, 'direct_receipt', 'waiting-second', { cost: { value: 70 } });
  expect(await fx.values(variantId)).toMatchObject({ quantity: -1, pending: { quantity: -3, value: -300 } });
  // Uncapped, the receipts would have filled 2 of its units (at 10 and 70) before the return: the return cancels the
  // third at its estimate, and its other unit comes back at its share of the 80 those 2 cost.
  const back = await post(2, 'return', 'waiting-return', { originalMovementId: sale });
  expect((await rowsOf(sale)).map(row => [row.source, row.value, row.remainingQty])).toEqual([['deficit', -300, 0], ['correction', 120, 0]]);
  expect((await rowsOf(back)).map(row => [row.source, row.cost, row.quantity, row.value, row.remainingQty])).toEqual([
    ['cancel', 'estimated', 1, 100, 0], ['original', 'actual', 1, 40, 1],
  ]);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  const done = await fx.values(variantId);
  expect(done).toMatchObject({ quantity: 1, value: 40 });
  expect(done?.pending).toBeUndefined();
  expect(await openDeficits(fx)).toBe(0);
});

it.each([
  ['fifo', 'reads'], ['average', 'reads'], ['fifo', 'fills'], ['average', 'fills'],
] as const)('%s: a customer return with too few %s left to fill its units out of turn just cancels its own deficit, and frees what was set aside', async (method, short) => {
  const fx = await setup(2);
  const [variantId, other] = fx.variantIds;
  await deficits(fx, 800, method);
  const post = (ctx: MutationCtx, item: Id<'productVariants'>, delta: number, kind: 'sale' | 'return' | 'direct_receipt', sourceKey: string, extra: { originalMovementId?: Id<'stockMovements'>; cost?: { value: number } } = {}) =>
    writeStockMovement(ctx, { branchId: fx.branchId, variantId: item, delta, kind, actor: 'till', sourceKey, allowNegative: delta < 0, ...extra }).then(result => result.movementId);
  const rowsOf = async (movementId: Id<'stockMovements'>) => (await layers(fx)).filter(row => row.movementId === movementId);
  // The sale's 3 units wait behind 300 others: 501 at 10 fill 500 at once and set 1 aside, 400 at 30 set 302 aside.
  const sale = await fx.t.run(ctx => post(ctx, variantId, -3, 'sale', 'far-sale'));
  await fx.t.run(ctx => post(ctx, variantId, 501, 'direct_receipt', 'far-first', { cost: { value: 5_010 } }));
  await fx.t.run(ctx => post(ctx, variantId, 400, 'direct_receipt', 'far-second', { cost: { value: 12_000 } }));
  expect(await fx.values(variantId)).toMatchObject({ quantity: 98, pending: { quantity: -303 } });
  const back = await fx.t.run(async ctx => {
    // Nearly out of reads, so the deficits ahead of the sale's can't all be read; or another item's delivery in the
    // same call took every fill.
    if (short === 'reads') readBudget(ctx).documents = READ_BUDGET_DOCUMENTS - 200;
    else await post(ctx, other, 500, 'direct_receipt', 'other-delivery', { cost: { value: 5_000 } });
    return post(ctx, variantId, 2, 'return', 'far-return', { originalMovementId: sale });
  });
  expect((await rowsOf(back)).map(row => [row.source, row.quantity, row.value])).toEqual([['cancel', 2, 200]]);
  expect((await rowsOf(sale)).filter(row => row.source === 'correction')).toEqual([]);
  // 301 units still wait (300 ahead and the sale's last), and no more than that stays set aside.
  const waiting = (await fx.values(variantId))!.pending!;
  expect([waiting.quantity, waiting.reserved.reduce((sum, part) => sum + part.quantity, 0)]).toEqual([-301, 301]);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  // The fill takes the first delivery's last unit and 300 at 30: 100 at 30 are left.
  const done = await fx.values(variantId);
  expect(done).toMatchObject({ quantity: 100, value: 3_000 });
  expect(done?.pending).toBeUndefined();
});

it('average: an estimate set aside whole fills the deficits from its own units, so it leaves the list and later sales are actual', async () => {
  const fx = await setup(1);
  const [variantId] = fx.variantIds;
  await deficits(fx, 600, 'average');
  // To be confirmed, at the last cost (100): 500 fill at once, the other 100 are set aside; none share in the average.
  await fx.owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
    branchId: fx.branchId, reason: 'Delivery', operationKey: 'tbc-receipt', lines: [{ variantId, accepted: 600 }],
  });
  await receive(fx, 300, 120, 'priced-receipt');
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await openDeficits(fx)).toBe(0);
  // Uncapped, all 600 would have filled deficits: the 300 on hand are the priced receipt's alone.
  const [tbc] = (await layers(fx)).filter(row => row.kind === 'direct_receipt' && row.cost === 'estimated');
  expect([tbc.remainingQty, tbc.open, tbc.listed]).toEqual([0, false, false]);
  expect(await fx.values(variantId)).toMatchObject({ quantity: 300, value: 36_000, needsCost: false, estimatedRows: 0 });
  const { movementId } = await fx.t.run(ctx => writeStockMovement(ctx, {
    branchId: fx.branchId, variantId, delta: -10, kind: 'sale', actor: 'till', sourceKey: 'after-fill-sale',
  }));
  expect((await layers(fx)).filter(row => row.movementId === movementId).map(row => [row.value, row.cost])).toEqual([[-1_200, 'actual']]);
});

it('average: past 1,000 parts set aside while one fill waits, a new part folds into the last, and the fill still corrects every deficit', async () => {
  const fx = await setup(1);
  const [variantId] = fx.variantIds;
  await deficits(fx, 1_600, 'average');
  // 600 at 120 fill 500 at once and set 100 aside; then 1,000 found units (at the last cost, 120) set one aside each.
  await receive(fx, 600, 120, 'first-receipt');
  // A few per transaction: each one reads the item's running total, which now carries up to 1,000 parts.
  for (let batch = 0; batch < 100; batch++) {
    await fx.t.run(async ctx => {
      for (let index = 0; index < 10; index++) {
        await writeStockMovement(ctx, { branchId: fx.branchId, variantId, delta: 1, kind: 'count', actor: 'count', sourceKey: `found-${batch}-${index}` });
      }
    });
  }
  const waiting = (await fx.values(variantId))!.pending!;
  expect([waiting.quantity, waiting.reserved.length]).toEqual([-1_100, 1_000]);
  expect(waiting.reserved[999]).toMatchObject({ quantity: 2, value: 240, cost: 'actual' });
  expect(waiting.reserved[999].layerIds).toHaveLength(2);
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await openDeficits(fx)).toBe(0);
  const done = await fx.values(variantId);
  expect(done).toMatchObject({ quantity: 0, value: 0 });
  expect(done?.pending).toBeUndefined();
  const corrections = (await layers(fx)).filter(row => row.source === 'correction');
  expect([corrections.length, new Set(corrections.map(row => row.value))]).toEqual([1_600, new Set([-20])]);
});

it('stops a page before an item whose receipt lines would read past the budget, and values it in the next run', async () => {
  const fx = await setup(3);
  // 900 one-unit receipts per item, each with its own receipt line: the backfill reads every line for its cost.
  await fx.t.run(async ctx => {
    const receiptId = await ctx.db.insert('supplierReceipts', {
      branchId: fx.branchId, reference: 'RCV-1', kind: 'direct', lineCount: 2_700, acceptedUnits: 2_700, rejectedUnits: 0, heldUnits: 0,
      hasExceptions: false, actorKey: 'seed', actorLabel: 'Seed', createdAt: Date.now(), revision: 0,
    });
    for (const [index, variantId] of fx.variantIds.entries()) {
      for (let unit = 0; unit < 900; unit++) {
        const lineId = await ctx.db.insert('supplierReceiptLines', {
          receiptId, branchId: fx.branchId, variantId, item: { productName: `Item ${index}`, variantLabel: `Item ${index}` },
          accepted: 1, rejected: 0, corrected: 0, returned: 0, unitCost: 100 + index,
        });
        await ctx.db.insert('stockMovements', { fingerprint: 'seed',
          branchId: fx.branchId, variantId, delta: 1, before: unit, after: unit + 1, kind: 'direct_receipt',
          sourceKey: `purchasing:receipt:${lineId}`, actor: 'seed', createdAt: Date.now() - 10_000 + unit,
        });
      }
      await ctx.db.insert('stockLevels', { branchId: fx.branchId, productId: fx.productId, variantId, onHand: 900, revision: 900 });
    }
  });
  await fx.start();
  expect(await fx.progress()).toMatchObject({ state: 'done', variantsDone: 3, oversizedCount: 0 });
  const runs = await fx.backfillRuns();
  expect(runs.length).toBeGreaterThan(1);
  expect(runs.every(state => state === 'success')).toBe(true);
  for (const [index, variantId] of fx.variantIds.entries()) {
    expect(await fx.values(variantId)).toMatchObject({ quantity: 900, value: 900 * (100 + index), needsCost: false });
  }
});
