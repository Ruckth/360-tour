// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import type { Id } from '../_generated/dataModel';
import { api, internal } from '../_generated/api';
import { readStockAvailability, releaseStock, reserveStock, resolveCommerceSettings, writeStockMovement } from '../commerce/model';
import { readLotMovement } from '../commerce/private/stockExpansionLedger';
import schema from '../schema';
import type { StockSellMode } from '../shared/commerce/stock';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';

/*
 * Seeded randomized invariant test for the checkout stock modes. Each run gets a fresh product (lot-
 * tracked or not) and takes random steps: receive, sell through the real payment commands (with a mode
 * change before arming or after the money is taken), hold, release, change the mode, lot losses, and a
 * stocktake of the product (counted at random, sometimes with a sale before it posts, approved by the owner and posted).
 * The test keeps its own expected balance and holds (it never asks the production availability code
 * what to expect). After every step: on hand matches the expected balance and the sum of movements,
 * sellable matches the expected one, lots add up to on hand, a protected item and Block never sell past
 * sellable, a short Warn sale always asks first, and every sale past sellable has exactly one exception.
 *
 * Replay one failing run with STOCK_INVARIANT_SEED=<seed>; STOCK_INVARIANT_RUNS sets the run count.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const RUNS = Number(process.env.STOCK_INVARIANT_RUNS ?? 500);
const ONLY_SEED = process.env.STOCK_INVARIANT_SEED;
const STEPS = 6;
const MODES: StockSellMode[] = ['off', 'warn', 'block'];
const deviceKey = 'stock-invariant-device-01';
const tabKey = 'stock-invariant-tab-position';
const DAY = 86_400_000;
const RUNS_PER_WORLD = 50;
/** The only refusals a lot loss may meet: the chosen lot's units are held. */
const HELD_LOT_REFUSALS = ['INSUFFICIENT_STOCK', 'STOCK_RESERVED'];
/** Outcomes seen across all runs, so the generator provably reaches every cell of the rules table. */
const seen = new Map<string, number>();
const saw = (outcome: string) => seen.set(outcome, (seen.get(outcome) ?? 0) + 1);

afterEach(() => vi.useRealTimers());

/** mulberry32: a tiny seeded generator, so a failure replays exactly. */
function generator(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)), pick: <T,>(items: T[]) => items[Math.floor(next() * items.length)] };
}

async function world() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'invariant@example.com', emailVerified: true, tokenIdentifier: 'stock-invariant-owner' });
  const { categoryId, branchId } = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'beach-shop');
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, paymentsMode: 'attempts', saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    return { branchId, categoryId: await ctx.db.insert('productCategories', { name: 'Retail', sort: 0 }) };
  });
  const { tillId } = await owner.mutation(api.commerce.paymentCutover.acknowledge, { deviceKey, loadedMode: 'attempts', loadedRevision: 0 });
  return { t, owner, categoryId, branchId, tillId, load: { tillId, deviceKey, loadedMode: 'attempts' as const, loadedRevision: 0 } };
}
type World = Awaited<ReturnType<typeof world>>;

async function runSeed(w: World, seed: number) {
  const { t, owner, branchId, tillId, load } = w;
  const rng = generator(seed);
  const tracked = rng.int(0, 1) === 1;
  // Each run sells one new product, so runs never share stock or holds; it sets the branch's mode first.
  const variantId = await t.run(async ctx => {
    const productId = await ctx.db.insert('products', { categoryId: w.categoryId, name: `Hat ${seed}`, status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 0, revision: 0 });
    const variantId = await ctx.db.insert('productVariants', {
      productId, label: `Seed ${seed}`, sku: `INV-${seed}`, normalizedSku: `inv-${seed}`, productName: `Hat ${seed}`, productStatus: 'active',
      searchText: `Hat ${seed}`, price: 1000, status: 'active', optionValueIds: [], revision: 0,
    });
    if (tracked) await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: Date.now() });
    return variantId;
  });
  let mode: StockSellMode = 'warn';
  const setMode = async (next: StockSellMode) => {
    mode = next;
    await t.run(async ctx => {
      const policy = await ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique();
      const fields = { sellMode: next, blockUnlockedAt: 1, revision: (policy?.revision ?? 0) + 1, changedBy: 'seed', changedAt: Date.now() };
      if (policy) await ctx.db.patch(policy._id, fields);
      else await ctx.db.insert('stockBranchPolicies', { ...fields, branchId, directOrder: false, directReceipt: false });
    });
  };
  await setMode(rng.pick(MODES));
  const holds: Array<{ id: Id<'stockReservations'>; quantity: number }> = [];
  // The independent model: what on hand and sellable must be after the steps so far.
  let expectedOnHand = 0;
  const heldUnits = () => holds.reduce((sum, hold) => sum + hold.quantity, 0);
  const expected = () => ({ onHand: expectedOnHand, sellable: Math.max(0, expectedOnHand - heldUnits()), protected: tracked || heldUnits() > 0 });
  const sales: Array<{ orderId: Id<'orders'>; quantity: number; sellable: number }> = [];
  let receipts = 0;
  let step = 0;
  const log: string[] = [];

  const check = async () => {
    const state = await t.run(async ctx => ({
      stock: await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique(),
      movements: await ctx.db.query('stockMovements').withIndex('by_variantId_and_branchId_and_createdAt', q => q.eq('variantId', variantId).eq('branchId', branchId)).collect(),
      lots: [
        ...await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', q => q.eq('branchId', branchId).eq('variantId', variantId).eq('inStock', true)).collect(),
        ...await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', q => q.eq('branchId', branchId).eq('variantId', variantId).eq('inStock', false)).collect(),
      ],
      sellable: (await readStockAvailability(ctx, { branchId, variantId, onHand: (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique())?.onHand ?? 0 })).sellable,
      exceptions: (await ctx.db.query('stockExceptions').withIndex('by_branchId_and_status', q => q.eq('branchId', branchId).eq('status', 'open')).collect())
        .filter(row => row.variantId === variantId),
    }));
    const onHand = state.stock?.onHand ?? 0;
    expect(onHand, 'on hand = the expected balance').toBe(expectedOnHand);
    expect(onHand, 'on hand = sum of movements').toBe(state.movements.reduce((sum, row) => sum + row.delta, 0));
    expect(state.sellable, 'sellable = expected balance less live holds').toBe(expected().sellable);
    if (tracked) expect(state.lots.reduce((sum, row) => sum + row.onHand, 0), 'lots add up to on hand').toBe(onHand);
    for (const sale of sales) {
      expect(state.exceptions.filter(row => row.orderId === sale.orderId), 'one exception per sale past sellable')
        .toHaveLength(sale.quantity > sale.sellable ? 1 : 0);
    }
    expect(state.exceptions.every(row => sales.some(sale => sale.orderId === row.orderId)), 'no exception without a sale').toBe(true);
  };

  async function sell() {
    const quantity = rng.int(1, 4);
    const addMode = mode;
    const atAdd = expected();
    const added = await owner.mutation(api.pos.retail.add, {
      branchId, variantId, quantity, expectedPrice: 1000, clientKey: `invariant-${seed}-${step}-add`,
    }).then(result => ({ ok: true as const, result }), (error: { data?: { code?: string } }) => ({ ok: false as const, code: error.data?.code }));
    const shortAtAdd = quantity > atAdd.sellable;
    if (!added.ok) {
      log.push(`add ${quantity} refused ${added.code}`);
      saw(`add refused ${added.code}`);
      expect(shortAtAdd, 'only a short line is refused when added').toBe(true);
      expect(added.code).toBe(atAdd.protected ? 'stock_unavailable' : 'stock_short');
      expect(atAdd.protected || addMode === 'block', 'Off and Warn add any unprotected line').toBe(true);
      return;
    }
    expect(!shortAtAdd || (!atAdd.protected && addMode !== 'block'), 'a line past sellable is added only in Off or Warn').toBe(true);
    const { orderId } = added.result;
    // Sometimes the owner changes the mode, or another guest's hold lands, before the first payment part.
    if (rng.int(0, 3) === 0) await setMode(rng.pick(MODES));
    if (rng.int(0, 4) === 0) await actions.hold();
    const before = expected();
    const short = quantity > before.sellable;
    const armMode = mode;
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    const opened = await owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: `invariant-${seed}-${step}-pay`, expectedRevision: order.revision, expectedDue: order.due,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: order.due }],
    });
    if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
    const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
    let armed = await owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' });
    expect(armed.status === 'confirm_stock', 'a short unprotected Warn sale asks before arming, and nothing else asks')
      .toBe(armMode === 'warn' && short && !before.protected);
    if (armed.status === 'confirm_stock') {
      armed = await owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, {
        ...attempt, load, legKey: 'card', stockReview: armed.shortages.map(row => ({ variantId: row.variantId, quantity: row.quantity, onHandSeen: row.onHand })),
      });
    }
    if (armed.status !== 'instruct') {
      log.push(`sell ${quantity} (${armMode}) refused ${'code' in armed ? armed.code : armed.status}`);
      saw(`arm refused ${'code' in armed ? armed.code : armed.status}`);
      expect(armed).toMatchObject({ status: 'refused', code: before.protected ? 'stock_unavailable' : 'stock_short' });
      expect(short && (before.protected || armMode === 'block'), 'only protected or Block short lines are refused at payment').toBe(true);
      await owner.mutation(api.pos.commands.cancelPaymentAttempt.cancelPaymentAttempt, attempt);
      return;
    }
    expect(!short || (!before.protected && armMode !== 'block'), 'a protected item and Block never sell past sellable').toBe(true);
    await owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
    // Sometimes the mode changes after the money was taken: the sale still finishes.
    if (rng.int(0, 3) === 0) await setMode(rng.pick(MODES));
    await expect(owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled' });
    await expect(owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled', replayed: true });
    sales.push({ orderId, quantity, sellable: before.sellable });
    expectedOnHand -= quantity;
    saw(short ? `sold short (${armMode} at arm${armMode === mode ? '' : `, ${mode} at settle`})` : 'sold in stock');
    log.push(`sell ${quantity} (${armMode}→${mode}) of ${before.sellable} sellable`);
  }

  const actions = {
    receive: async () => {
      const quantity = rng.int(1, 5);
      receipts += 1;
      const lotReceipt = tracked ? { code: `L${receipts}`, expiresAt: Date.now() + rng.pick([2, 30, 90]) * DAY } : undefined;
      await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: quantity, kind: 'direct_receipt', actor: 'stock', sourceKey: `inv-${seed}-${step}`, lotReceipt }));
      expectedOnHand += quantity;
      log.push(`receive ${quantity}`);
    },
    sell,
    hold: async () => {
      const { sellable } = expected();
      if (sellable < 1) return;
      const quantity = rng.int(1, sellable);
      holds.push({ quantity, id: await t.run(ctx => reserveStock(ctx, { branchId, variantId, sourceKey: `inv-hold-${seed}-${step}`, actor: 'stock', quantity, expiresAt: Date.now() + 3_600_000 })) });
      log.push(`hold ${quantity}`);
    },
    release: async () => {
      const hold = holds.pop();
      if (hold) await t.run(ctx => releaseStock(ctx, hold.id, 'stock'));
      log.push('release');
    },
    mode: async () => {
      await setMode(rng.pick(MODES));
      log.push(`mode ${mode}`);
    },
    lotLoss: async () => {
      if (!tracked) return;
      const lot = await t.run(ctx => ctx.db.query('stockLotBalances')
        .withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', q => q.eq('branchId', branchId).eq('variantId', variantId).eq('inStock', true)).first());
      if (!lot) return;
      // A held unit can't be written off: the ledger refuses (the lot's unheld units are too few, or the
      // units are held) and nothing changes. Any other error, or a refusal with nothing held, fails the run.
      const written = await t.run(ctx => writeStockMovement(ctx, {
        branchId, variantId, delta: -1, kind: 'write_off', actor: 'stock', sourceKey: `inv-loss-${seed}-${step}`, lotAllocations: [{ lotId: lot.lotId, quantity: 1 }],
      })).then(() => true, (error: { data?: { code?: string } }) => {
        if (!HELD_LOT_REFUSALS.includes(error.data?.code ?? '') || !heldUnits()) throw error;
        return false;
      });
      if (written) expectedOnHand -= 1;
      saw(written ? 'lot loss' : 'lot loss refused');
      log.push(written ? 'lot loss' : 'lot loss refused');
    },
    count: async () => {
      // An Items round of this product, run through the real endpoints; its pages are run by hand, not by draining timers.
      const count = api.commerce.stockCount;
      const round = { branchId, sessionId: await owner.mutation(count.startCount, { branchId, operationKey: `inv-count-${seed}-${step}`, scope: { kind: 'items', variantIds: [variantId] } }) };
      await t.mutation(internal.commerce.stockCount.prepareCountPage, { sessionId: round.sessionId, cursor: '' });
      const page = { numItems: 25, cursor: null };
      const { page: rows } = await owner.query(count.countLines, { ...round, paginationOpts: page });
      if (!rows.length) {
        // A tracked item with no lot in stock has nothing to count.
        await owner.mutation(count.cancelCount, { ...round, reason: 'Nothing to count' });
        log.push('count nothing');
        return;
      }
      // Each lot (or the item) is counted at random; a tracked item with no lot left has only stock to count as 0.
      const quantities = rows.map(row => !tracked || row.lotId ? rng.int(0, 6) : 0);
      await owner.mutation(count.saveCounts, {
        ...round, entries: rows.map((row, index) => ({ lineId: row._id, quantity: quantities[index], mode: 'replace' as const, clientKey: `inv-c-${seed}-${step}-${index}`, expectedRevision: row.revision })),
      });
      // Sometimes a unit sells between the count and posting: posting keeps the sale, and a lot (or held stock) stops at 0.
      let sold: Map<string, number> | null = null;
      if (expected().sellable >= 1 && rng.int(0, 1) === 0) {
        const { movementId } = await t.run(ctx => writeStockMovement(ctx, { branchId, variantId, delta: -1, kind: 'sale', actor: 'till', sourceKey: `inv-count-sale-${seed}-${step}` }));
        const lots = tracked ? (await t.run(ctx => readLotMovement(ctx, movementId)))!.allocations : [];
        sold = new Map(lots.map(row => [row.lotId as string, row.quantity]));
      }
      const heldAtPosting = heldUnits();
      await owner.mutation(count.sendCountForReview, round);
      const { page: changed } = await owner.query(count.countReviewLines, { ...round, paginationOpts: page });
      if (changed.length) {
        await owner.mutation(count.setCountReasons, { ...round, entries: changed.map(row => ({ lineId: row._id, reasonCode: 'entry_error', expectedRevision: row.revision })) });
      }
      const { revision } = await owner.query(count.countReview, round);
      await owner.mutation(count.approveCount, { ...round, operationKey: `inv-approve-${seed}-${step}`, expectedRevision: revision });
      await t.mutation(internal.commerce.stockCount.postCountPage, { sessionId: round.sessionId, cursor: '' });
      const posted = await t.run(async ctx => ({
        session: (await ctx.db.get(round.sessionId))!,
        holds: await Promise.all(holds.map(hold => ctx.db.get(hold.id))),
      }));
      expect(posted.session, 'a count posts in one page, nothing skipped').toMatchObject({ state: 'posted', skippedLines: 0 });
      // Holds the counted stock can't cover are released, newest first; the model drops them.
      for (let index = holds.length - 1; index >= 0; index--) {
        const hold = posted.holds[index]!;
        if (hold.state === 'active') continue;
        expect(hold.closedReason, 'only a verified count releases a hold here').toBe('verified_count');
        holds.splice(index, 1);
      }
      // Each lot ends at its count less what sold from it, never below 0; untracked stock goes below 0 unless units are held.
      let clamped = false;
      const left = rows.map((row, index) => quantities[index] - (!sold ? 0 : tracked ? sold.get(row.lotId ?? '') ?? 0 : 1));
      if (tracked) {
        clamped = left.some(units => units < 0);
        expectedOnHand = left.reduce((sum, units) => sum + Math.max(0, units), 0);
      } else {
        clamped = left[0] < 0 && heldAtPosting > 0;
        expectedOnHand = clamped ? 0 : left[0];
      }
      saw(posted.holds.some(hold => hold?.state !== 'active') ? 'count released holds' : 'count posted');
      if (sold) saw(clamped ? 'count clamped after a sale' : 'count after a sale');
      log.push(`count ${quantities.join('+')}${sold ? ' after a sale' : ''}`);
    },
  };
  const weighted: Array<keyof typeof actions> = ['receive', 'receive', 'sell', 'sell', 'sell', 'hold', 'release', 'mode', 'lotLoss', 'count'];
  try {
    for (step = 0; step < STEPS; step++) {
      await actions[rng.pick(weighted)]();
      await check();
    }
  } catch (error) {
    throw new Error(`Stock invariant failed for seed ${seed} (${tracked ? 'lots' : 'no lots'}) after: ${log.join(' · ')}\nReplay: STOCK_INVARIANT_SEED=${seed}\n${String(error)}`);
  }
}

it(`keeps the stock invariants over ${ONLY_SEED ? 1 : RUNS} seeded random runs`, { timeout: 120_000 }, async () => {
  // Lot expiry timers lie months ahead; fake timers keep them from firing during the run.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  const base = 20_261_213;
  const seeds = ONLY_SEED ? [Number(ONLY_SEED)] : Array.from({ length: RUNS }, (_, index) => base + index);
  // The in-memory test database scans whole tables, so a fresh one every few runs keeps the cost linear.
  let w = await world();
  for (const [index, seed] of seeds.entries()) {
    if (index && index % RUNS_PER_WORLD === 0) w = await world();
    await runSeed(w, seed);
  }
  if (ONLY_SEED) return;
  for (const outcome of ['sold in stock', 'sold short (off at arm)', 'sold short (warn at arm)', 'add refused stock_short',
    'add refused stock_unavailable', 'arm refused stock_short', 'arm refused stock_unavailable', 'count posted', 'count released holds',
    'count after a sale', 'count clamped after a sale']) {
    expect(seen.get(outcome) ?? 0, `runs reached "${outcome}"`).toBeGreaterThan(0);
  }
  expect([...seen.keys()].some(key => /sold short \(\w+ at arm, block at settle\)/.test(key)), 'a paid sale finished after Block was switched on').toBe(true);
});
