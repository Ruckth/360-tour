// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allocation, snapshot } from '../../tests/support/return-items-fixture';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import { resortMonth, resortMonthWindow } from '../shared/commerce/stockMargins';
import { shiftMonth } from '../shared/calendar';
import { resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { writeStockMovement, type StockMovementInput } from './private/stockLedger';
import { MOVEMENT_ROWS_MAX } from './private/stockMargins';
import { resolveCommerceSettings } from './validators';

/*
 * B2 retail margins and losses, in satang. Shampoo sells at ฿300.00 a piece, VAT included: three pieces are ฿900.00
 * paid, ฿58.88 of it the receipt's VAT, so ฿841.12 of revenue. Sales and returns go through the real checkout and
 * Return items commands where the case is about the flow; receipts are written directly where the case is about
 * what the margin reads (package contents, voids, earlier months, deficits).
 */

const modules = import.meta.glob('/convex/**/*.ts');
const sv = api.commerce.stockValuation;
const sm = api.commerce.stockMargins;
const returnItems = api.pos.commands.returnItems;
const OWNER = 'margins-owner@example.com';
const methods = ['fifo', 'average'] as const;
type Method = typeof methods[number];
const all = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
const none = { requester: false, approver: false, buyer: false, receiver: false, lead: false };
/** Three shampoos: paid, the receipt's VAT, revenue excluding VAT. */
const PAID = 90_000;
const VAT = 5_888;
const REVENUE = PAID - VAT;

vi.setConfig({ testTimeout: 120_000 });
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

async function code(promise: Promise<unknown>) {
  try { await promise; } catch (error) {
    if (error instanceof ConvexError) return (error.data as { code: string }).code;
    throw error;
  }
  throw new Error('Expected a ConvexError');
}

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'margins-owner' });
  const ids = await t.run(async ctx => {
    const beach = await seedTestBranch(ctx, 'beach-shop');
    const town = await seedTestBranch(ctx, 'town-shop');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', OWNER)).unique())!;
    const now = Date.now();
    const grant = (email: string, role: 'manager' | 'cashier', branchIds: Id<'branches'>[]) => ctx.db.insert('staffGrants', {
      email, role, tokenIdentifier: email.split('@')[0], branchIds, createdAt: now, updatedAt: now, updatedByEmail: OWNER,
    });
    const cashier = await grant('cashier@example.com', 'cashier', [beach]);
    const lead = await grant('lead@example.com', 'manager', [beach, town]);
    for (const [staffGrantId, branchId, roles] of [
      [ownerGrant._id, beach, all], [ownerGrant._id, town, all], [lead, town, { ...none, lead: true }], [cashier, beach, none],
    ] as const) {
      await ctx.db.insert('stockGrants', { staffGrantId, branchId, roles, revision: 1, changedBy: 'seed', changedAt: now });
    }
    for (const branchId of [beach, town]) {
      await ctx.db.insert('stockBranchPolicies', { branchId, directOrder: true, directReceipt: true, revision: 1, changedBy: 'seed', changedAt: now });
    }
    const settings = resolveCommerceSettings(null);
    await ctx.db.insert('commerceSettings', { key: 'default', ...settings, saleSwitches: { ...settings.saleSwitches, products: 'everyone' } });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 0 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Spa stock', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 2, sort: 0, revision: 0,
    });
    const variant = (label: string, sku: string) => ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku, normalizedSku: sku.toLowerCase(), productName: label, productStatus: 'active',
      searchText: `${label} ${sku}`, price: 30000, status: 'active', revision: 0, stockUnit: 'piece',
    });
    return { beach, town, shampoo: await variant('Shampoo', 'SHA-1'), mask: await variant('Face mask', 'MASK-1') };
  });
  const as = (name: string) => t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: name });
  let seq = 0;
  const key = (prefix: string) => `${prefix}-margins-key-${String(++seq).padStart(6, '0')}`;
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);

  async function receive(branchId: Id<'branches'>, variantId: Id<'productVariants'>, accepted: number, unitCost?: number) {
    await owner.mutation(api.commerce.purchasing.receiveWithoutOrder, {
      branchId, reason: 'Delivery', lines: [{ variantId, accepted, ...(unitCost === undefined ? {} : { unitCost }) }], operationKey: key('receipt'),
    });
    await settle();
  }
  async function move(branchId: Id<'branches'>, variantId: Id<'productVariants'>, delta: number, kind: StockMovementInput['kind'], extra: Partial<StockMovementInput> = {}) {
    const { movementId } = await t.run(ctx => writeStockMovement(ctx, {
      branchId, variantId, delta, kind, actor: 'test', sourceKey: key(kind), allowNegative: delta < 0, ...extra,
    }));
    return movementId;
  }
  async function start(method: Method) {
    const view = await owner.query(sv.overview, { branchId: ids.beach });
    if (!view.canRead) throw new Error('The owner reads costs');
    await owner.mutation(sv.start, { method, reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: `start-${method}` });
    await settle();
  }

  /** A real card payment of an order at Beach: the till, the attempt, the leg and the settle. */
  let till: { tillId: Id<'tills'>; load: { tillId: Id<'tills'>; deviceKey: string } } | undefined;
  async function pay(orderId: Id<'orders'>) {
    if (!till) {
      const deviceKey = key('device');
      const { tillId } = await owner.mutation(api.commerce.tills.acknowledge, { deviceKey });
      till = { tillId, load: { tillId, deviceKey } };
    }
    const { tillId, load } = till;
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    const tabKey = key('tab');
    const opened = await owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: key('pay'), expectedRevision: order.revision, expectedDue: order.due,
      businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: order.due }],
    });
    if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
    const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey };
    await owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' });
    await owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
    await owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt);
    await settle();
  }
  /** A real checkout at Beach: a retail line at ฿300.00 a piece, paid by card. */
  async function checkout(variantId: Id<'productVariants'>, quantity: number) {
    const added = await owner.mutation(api.pos.retail.add, { branchId: ids.beach, variantId, quantity, expectedPrice: 30000, clientKey: key('line') });
    await pay(added.orderId);
    return added;
  }
  /** A real Return items of `units` from a receipt's line, refunded to the card. */
  async function giveBack(orderId: Id<'orders'>, lineId: Id<'orderLines'>, units: number, disposition: 'sellable' | 'damaged' = 'sellable') {
    const order = (await t.run(ctx => ctx.db.get(orderId)))!;
    const result = await owner.mutation(returnItems.authorize, {
      orderId, parts: [{ kind: 'line', lineId, units, disposition }], clientKey: key('return'), reason: 'Guest return', tillId: 'desk-a',
      expectedRevision: order.revision, expectedCorrectionRevision: order.correctionRevision ?? 0,
    });
    await owner.mutation(returnItems.recordPayout, {
      returnId: result.returnId, operatorRevision: result.operatorRevision, tillId: 'desk-a', destinationKey: 'external:1', outcome: 'given',
    });
    await settle();
  }

  /**
   * A paid receipt written directly: one product line per entry (or a package whose content shares the sale), the
   * sale movement keyed as checkout keys it (`sale:<order>:<item>`), its paid share VAT included.
   */
  async function receipt(lines: { variantId: Id<'productVariants'>; units: number; paid: number; kind?: 'product' | 'package' }[], fields: Partial<Doc<'orders'>> = {}) {
    return t.run(async ctx => {
      const now = Date.now();
      const total = lines.reduce((sum, line) => sum + line.paid, 0);
      const orderId = await ctx.db.insert('orders', {
        orderNumber: ++seq, receiptNumber: seq, currency: 'THB', status: 'paid', itemCount: lines.length, hasItems: true, stockBranchId: ids.beach,
        total, due: 0, revision: 1, paidAt: now, createdBy: 'cashier', createdAt: now, updatedAt: now, vatVersion: 2, ...fields,
      });
      const movements = new Map<Id<'productVariants'>, Id<'stockMovements'>>();
      for (const variantId of new Set(lines.map(line => line.variantId))) {
        const units = lines.filter(line => line.variantId === variantId).reduce((sum, line) => sum + line.units, 0);
        const { movementId } = await writeStockMovement(ctx, {
          branchId: ids.beach, variantId, delta: -units, kind: 'sale', actor: 'cashier', sourceKey: `sale:${orderId}:${variantId}`, sourceId: orderId, allowNegative: true,
        });
        movements.set(variantId, movementId);
      }
      const lineIds: Id<'orderLines'>[] = [];
      for (const line of lines) {
        const content = { contentKey: 'product', label: 'Shampoo', units: line.units, ...allocation(line.paid), vatProfile: 'standard' as const, stockMovementId: movements.get(line.variantId)! };
        lineIds.push(await ctx.db.insert('orderLines', {
          orderId, kind: line.kind ?? 'product', name: 'Shampoo', currency: 'THB', qty: line.units, unitPrice: line.paid / line.units,
          catalogUnitPrice: line.paid / line.units, createdAt: now, variantId: line.variantId, saleSnapshot: snapshot('Shampoo', line.paid, [content]),
        }));
      }
      return { orderId, lineIds, movementId: movements.get(lines[0].variantId)! };
    });
  }
  const refresh = async (...orderIds: Id<'orders'>[]) => {
    await t.mutation(internal.commerce.stockMargins.refreshOrders, { orderIds });
    await settle();
  };

  const month = () => resortMonth(Date.now());
  const margins = (args: { branchId?: Id<'branches'>; allBranches?: boolean; from?: string; to?: string } = {}, who = owner) =>
    who.query(sm.margins, { branchId: args.branchId ?? ids.beach, from: args.from ?? month(), to: args.to ?? month(), ...(args.allBranches ? { allBranches: true } : {}) });
  const started = async (...args: Parameters<typeof margins>) => {
    const result = await margins(...args);
    if (!result.started) throw new Error('Valuation has not started');
    return result;
  };
  const losses = async (branchId: Id<'branches'>, allBranches = false) => {
    const result = await owner.query(sm.losses, { branchId, month: month(), ...(allBranches ? { allBranches: true } : {}) });
    if (!result.started) throw new Error('Valuation has not started');
    return result;
  };
  const saleCost = async (movementId: Id<'stockMovements'>) => (await t.run(ctx => ctx.db.query('stockValuationLayers')
    .withIndex('by_movementId', q => q.eq('movementId', movementId)).collect())).reduce((sum, row) => sum - row.value, 0);

  return { t, owner, as, key, settle, ...ids, receive, move, start, pay, checkout, giveBack, receipt, refresh, month, margins, started, losses, saleCost };
}

describe.each(methods)('%s', method => {
  it('follows a real sale and its returns, and the sale with all of it returned nets to zero cost and margin', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 5, 10_000);
    await fx.receive(fx.beach, fx.shampoo, 5, 14_000);
    // FIFO takes the three oldest at ฿100.00; the average is ฿120.00.
    const saleCost = method === 'fifo' ? 30_000 : 36_000;
    const { orderId, lineId } = await fx.checkout(fx.shampoo, 3);
    let report = await fx.started();
    expect(report.rows).toEqual([expect.objectContaining({
      variantId: fx.shampoo, itemLabel: expect.stringContaining('Shampoo'), units: 3, revenue: REVENUE, cost: saleCost,
      margin: REVENUE - saleCost, estimated: 0, missing: 0, incomplete: false,
    })]);
    expect(report.totals).toMatchObject({ revenue: REVENUE, cost: saleCost, margin: REVENUE - saleCost, incomplete: false, incompleteItems: 0 });

    // One back on the shelf: ฿300.00 refunded, of which ฿39.25 was VAT; its cost comes back at the sale's own.
    await fx.giveBack(orderId, lineId, 1);
    report = await fx.started();
    expect(report.rows).toEqual([expect.objectContaining({ units: 2, revenue: 56_075, cost: saleCost * 2 / 3, incomplete: false })]);

    await fx.giveBack(orderId, lineId, 2);
    report = await fx.started();
    expect(report.rows).toEqual([]);
    expect(report.totals).toMatchObject({ revenue: 0, cost: 0, margin: 0, marginBp: null, incomplete: false });
    expect(await fx.t.run(ctx => ctx.db.query('stockMarginMonths').collect())).toEqual([]);
  });

  it('keeps the cost of a unit returned damaged: its revenue goes, the goods are gone', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 3, 10_000);
    const { orderId, lineId } = await fx.checkout(fx.shampoo, 3);
    await fx.giveBack(orderId, lineId, 1, 'damaged');
    expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 2, revenue: 56_075, cost: 30_000, incomplete: false })]);
  });
});

it('says valuation has not started, and margins backfill the receipts sold before it started', async () => {
  const fx = await setup();
  await fx.receive(fx.beach, fx.shampoo, 5, 10_000);
  expect(await fx.margins()).toEqual({ started: false });
  expect(await fx.owner.query(sm.losses, { branchId: fx.beach, month: fx.month() })).toEqual({ started: false });
  // Before valuation, a sale queues nothing and keeps no margin.
  await fx.checkout(fx.shampoo, 3);
  expect(await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toEqual([]);
  // Starting values the history, then the margins backfill picks up the receipt.
  await fx.start('fifo');
  const report = await fx.started();
  expect(report.rows).toEqual([expect.objectContaining({ units: 3, revenue: REVENUE, cost: 30_000, incomplete: false })]);
  expect(report).toMatchObject({ filling: false, valuing: false });
  expect(await fx.t.run(ctx => ctx.db.query('stockMarginBackfill').collect())).toEqual([expect.objectContaining({ state: 'done', ordersDone: 1 })]);
  // Running it again changes nothing.
  await fx.t.mutation(internal.commerce.stockMargins.backfill, { restart: true });
  await fx.settle();
  expect((await fx.started()).rows).toEqual(report.rows);

  // Where valuation finished before margins existed, the next sale's refresh starts the backfill.
  await fx.t.run(async ctx => {
    for (const table of ['stockMarginBackfill', 'stockMarginLines', 'stockMarginMonths'] as const) {
      for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
    }
  });
  await fx.checkout(fx.shampoo, 1);
  expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 4, cost: 40_000 })]);
  expect(await fx.t.run(ctx => ctx.db.query('stockMarginBackfill').collect())).toEqual([expect.objectContaining({ state: 'done', ordersDone: 2 })]);
});

it('shows estimated and missing costs as incomplete, never as actual, and the margin turns actual when a delivery fills a deficit', async () => {
  const fx = await setup();
  await fx.start('fifo');
  // Opening stock entered without a cost: the sale has no cost to show.
  await fx.owner.mutation(api.commerce.stock.postOperation, {
    branchId: fx.beach, kind: 'opening', operationKey: fx.key('opening'), lines: [{ variantId: fx.mask, quantity: 5, expectedRevision: 0 }],
  });
  await fx.settle();
  await fx.checkout(fx.mask, 2);
  // One shampoo in stock at ฿100.00 and three sold: two go below zero at an estimate of the last cost.
  await fx.receive(fx.beach, fx.shampoo, 1, 10_000);
  const sale = await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]);
  await fx.refresh(sale.orderId);
  let report = await fx.started();
  const byItem = (variantId: Id<'productVariants'>) => report.rows.find(row => row.variantId === variantId);
  expect(byItem(fx.mask)).toMatchObject({ units: 2, cost: 0, missing: 1, estimated: 0, incomplete: true });
  expect(byItem(fx.shampoo)).toMatchObject({ units: 3, revenue: REVENUE, cost: 30_000, estimated: 1, missing: 0, incomplete: true });
  expect(report.totals).toMatchObject({ incomplete: true, incompleteItems: 2, estimated: 1, missing: 1 });

  // A delivery at ฿120.00 fills the two below zero: the engine corrects the sale and queues its receipt.
  await fx.receive(fx.beach, fx.shampoo, 5, 12_000);
  expect(await fx.saleCost(sale.movementId)).toBe(34_000);
  report = await fx.started();
  expect(byItem(fx.shampoo)).toMatchObject({ units: 3, cost: 34_000, estimated: 0, missing: 0, incomplete: false });
  expect(report.totals).toMatchObject({ incompleteItems: 1, estimated: 0, missing: 1 });
});

it.each(methods)('%s: a sale partly into a deficit and its full return net to zero cost and margin, and a later delivery changes neither', async method => {
  const fx = await setup();
  await fx.start(method);
  // One shampoo at ฿100.00 and three sold: two go below zero at an estimate of the last cost.
  await fx.receive(fx.beach, fx.shampoo, 1, 10_000);
  const sold = await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]);
  const returned = await fx.t.run(async (ctx: MutationCtx) => {
    const returnId = await ctx.db.insert('orderReturns', {
      orderId: sold.orderId, key: 'return-all', fingerprint: 'return-all', parts: [{ kind: 'line', lineId: sold.lineIds[0], units: 3, disposition: 'sellable' }],
      effectsApplied: [], claims: [], voucherCredits: [], status: 'completed', operator: 'cashier', tillId: 'desk-a', operatorRevision: 1,
      reason: 'Guest return', createdAt: Date.now(), completedAt: Date.now(),
    });
    const { movementId } = await writeStockMovement(ctx, {
      branchId: fx.beach, variantId: fx.shampoo, delta: 3, kind: 'return', actor: 'cashier', sourceKey: `return:${returnId}:${fx.shampoo}`,
      sourceId: returnId, originalMovementId: sold.movementId,
    });
    await ctx.db.patch(returnId, { effectsApplied: [{ kind: 'stock', movementId }] });
    const line = (await ctx.db.get(sold.lineIds[0]))!;
    const snap = line.saleSnapshot!;
    await ctx.db.patch(line._id, { saleSnapshot: { ...snap, contents: [{ ...snap.contents[0], returnedUnits: 3, returnedAmount: PAID }] } });
    return movementId;
  });
  // The two below zero cancel their own deficit at its estimate; the third comes back at the ฿100.00 it left at.
  expect([await fx.saleCost(sold.movementId), await fx.saleCost(returned)]).toEqual([30_000, -30_000]);
  await fx.refresh(sold.orderId);
  expect((await fx.started()).totals).toMatchObject({ revenue: 0, cost: 0, margin: 0 });
  // Nothing is left below zero for a delivery to fill, so it corrects no cost of the sale.
  await fx.receive(fx.beach, fx.shampoo, 5, 12_000);
  expect([await fx.saleCost(sold.movementId), await fx.saleCost(returned)]).toEqual([30_000, -30_000]);
  await fx.refresh(sold.orderId);
  expect((await fx.started()).totals).toMatchObject({ revenue: 0, cost: 0, margin: 0 });
});

it('reads every cost row of a sale filled by 150 deliveries, so its margin is whole and actual', async () => {
  const fx = await setup();
  await fx.start('fifo');
  // One shampoo at ฿100.00 and 151 sold: 150 go below zero, then deliveries of one at ฿100.00, ฿100.01, … fill them.
  await fx.receive(fx.beach, fx.shampoo, 1, 10_000);
  const sale = await fx.receipt([{ variantId: fx.shampoo, units: 151, paid: PAID }]);
  for (let batch = 0; batch < 3; batch++) {
    await fx.t.run(async (ctx: MutationCtx) => {
      for (let index = 0; index < 50; index++) {
        const unit = 10_000 + batch * 50 + index;
        await writeStockMovement(ctx, {
          branchId: fx.beach, variantId: fx.shampoo, delta: 1, kind: 'direct_receipt', actor: 'test', sourceKey: `delivery-${unit}`, cost: { value: unit },
        });
      }
    });
  }
  // Its first 100 rows alone once showed it incomplete.
  expect(await fx.saleCost(sale.movementId)).toBe(1_521_175);
  await fx.refresh(sale.orderId);
  expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 151, cost: 1_521_175, estimated: 0, missing: 0, incomplete: false })]);
  // The inspect sheet adds up the same rows: it once showed the first 100 alone, unflagged.
  expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale.movementId })).toEqual({ value: -1_521_175, cost: 'actual', inTransit: false });
});

it('keeps an item whose month nets to nothing when a cost in it isn\'t known: sold at no cost and all of it back damaged', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.owner.mutation(api.commerce.stock.postOperation, {
    branchId: fx.beach, kind: 'opening', operationKey: fx.key('opening'), lines: [{ variantId: fx.mask, quantity: 5, expectedRevision: 0 }],
  });
  await fx.settle();
  const { orderId, lineId } = await fx.checkout(fx.mask, 1);
  await fx.giveBack(orderId, lineId, 1, 'damaged');
  const report = await fx.started();
  expect(report.rows).toEqual([expect.objectContaining({ variantId: fx.mask, units: 0, revenue: 0, cost: 0, missing: 1, incomplete: true })]);
  expect(report.totals).toMatchObject({ incomplete: true, incompleteItems: 1, missing: 1 });
});

it('reads retail product lines only: a package content sharing the sale is not retail, and the line takes its share of the cost', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.receive(fx.beach, fx.shampoo, 3, 10_000);
  const sale = await fx.receipt([{ variantId: fx.shampoo, units: 1, paid: 30_000 }, { variantId: fx.shampoo, units: 2, paid: 20_000, kind: 'package' }]);
  await fx.refresh(sale.orderId);
  // The receipt's VAT (฿32.71 on ฿500.00) splits over both rows: ฿19.63 is the product's share.
  expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 1, revenue: 30_000 - 1_963, cost: 10_000 })]);
  expect(await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toEqual([expect.objectContaining({ lineId: sale.lineIds[0] })]);
});

it('counts a return in its own month, reverses a void in the void\'s month, and drops a sale whose money was never received', async () => {
  const fx = await setup();
  await fx.start('average');
  await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
  const last = shiftMonth(fx.month(), -1);
  const earlier = resortMonthWindow(last).from + 86_400_000;
  // Sold last month, one returned this month.
  const sold = await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }], { paidAt: earlier });
  const returned = await fx.t.run(async (ctx: MutationCtx) => {
    const returnId = await ctx.db.insert('orderReturns', {
      orderId: sold.orderId, key: 'return-1', fingerprint: 'return-1', parts: [{ kind: 'line', lineId: sold.lineIds[0], units: 1, disposition: 'sellable' }],
      effectsApplied: [], claims: [], voucherCredits: [], status: 'completed', operator: 'cashier', tillId: 'desk-a', operatorRevision: 1,
      reason: 'Guest return', createdAt: Date.now(), completedAt: Date.now(),
    });
    const { movementId } = await writeStockMovement(ctx, {
      branchId: fx.beach, variantId: fx.shampoo, delta: 1, kind: 'return', actor: 'cashier', sourceKey: `return:${returnId}:${fx.shampoo}`,
      sourceId: returnId, originalMovementId: sold.movementId,
    });
    await ctx.db.patch(returnId, { effectsApplied: [{ kind: 'stock', movementId }] });
    const line = (await ctx.db.get(sold.lineIds[0]))!;
    const snap = line.saleSnapshot!;
    await ctx.db.patch(line._id, { saleSnapshot: { ...snap, contents: [{ ...snap.contents[0], returnedUnits: 1, returnedAmount: 30_000 }] } });
    return movementId;
  });
  expect(await fx.saleCost(returned)).toBe(-10_000);
  await fx.refresh(sold.orderId);
  expect((await fx.started({ from: last })).rows).toEqual([expect.objectContaining({ units: 2, revenue: 56_075, cost: 20_000 })]);
  expect((await fx.started({ from: last, to: last })).rows).toEqual([expect.objectContaining({ units: 3, revenue: REVENUE, cost: 30_000 })]);
  expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: -1, revenue: 56_075 - REVENUE, cost: -10_000 })]);

  // Voided this month: what is left goes back this month, so the two months together come to nothing.
  await fx.t.run(ctx => ctx.db.patch(sold.orderId, { status: 'void', voidedAt: Date.now() }));
  await fx.refresh(sold.orderId);
  expect((await fx.started({ from: last, to: last })).rows).toEqual([expect.objectContaining({ units: 3, revenue: REVENUE, cost: 30_000 })]);
  expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: -3, revenue: -REVENUE, cost: -30_000 })]);
  expect((await fx.started({ from: last })).totals).toMatchObject({ revenue: 0, cost: 0 });

  // A void recording that no money was ever received undoes the sale itself.
  await fx.t.run(ctx => ctx.db.patch(sold.orderId, { voidUnreceived: true }));
  await fx.refresh(sold.orderId);
  expect((await fx.started({ from: last })).rows).toEqual([]);
  expect(await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toEqual([]);
});

it('adds each item\'s branches together for the owner, and refuses a cashier, a non-owner\'s all branches and a bad period', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.receive(fx.beach, fx.shampoo, 3, 10_000);
  const sale = await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]);
  await fx.refresh(sale.orderId);
  expect((await fx.started({ allBranches: true })).rows).toEqual([expect.objectContaining({ units: 3, revenue: REVENUE, cost: 30_000 })]);
  expect((await fx.started({ branchId: fx.town })).rows).toEqual([]);

  const cashier = fx.as('cashier');
  expect(await code(fx.margins({}, cashier))).toBe('STOCK_FORBIDDEN');
  expect(await code(cashier.query(sm.losses, { branchId: fx.beach, month: fx.month() }))).toBe('STOCK_FORBIDDEN');
  const lead = fx.as('lead');
  await expect(fx.margins({ branchId: fx.town }, lead)).resolves.toMatchObject({ started: true, rows: [] });
  expect(await code(fx.margins({ branchId: fx.beach }, lead))).toBe('STOCK_FORBIDDEN');
  expect(await code(fx.margins({ branchId: fx.town, allBranches: true }, lead))).toBe('STOCK_FORBIDDEN');
  expect(await code(lead.query(sm.losses, { branchId: fx.town, month: fx.month(), allBranches: true }))).toBe('STOCK_FORBIDDEN');

  expect(await code(fx.margins({ from: fx.month(), to: shiftMonth(fx.month(), -1) }))).toBe('INVALID_PERIOD');
  expect(await code(fx.margins({ from: shiftMonth(fx.month(), -12) }))).toBe('INVALID_PERIOD');
  expect(await code(fx.margins({ from: '2026-13' }))).toBe('INVALID_PERIOD');
  await expect(fx.margins({ from: shiftMonth(fx.month(), -11) })).resolves.toMatchObject({ started: true });
});

it('totals whole months past its read limit, or part of the first month when even that is too many', async () => {
  const fx = await setup();
  await fx.start('fifo');
  const last = shiftMonth(fx.month(), -1);
  const rows = (month: string, count: number) => fx.t.run(async ctx => {
    for (let index = 0; index < count; index++) {
      await ctx.db.insert('stockMarginMonths', { branchId: fx.beach, month, variantId: fx.shampoo, units: 1, revenue: 100, cost: 50, estimated: 0, missing: 0 });
    }
  });
  await rows(fx.month(), 8001);
  expect(await fx.started()).toMatchObject({ partial: true, covered: null, limit: 8000, totals: { revenue: 800_000, cost: 400_000 }, rows: [expect.objectContaining({ units: 8000 })] });
  // Last month fits and this month doesn't: the totals cover last month only, whole.
  await rows(last, 10);
  expect(await fx.started({ from: last })).toMatchObject({
    partial: true, covered: { from: last, to: last }, totals: { revenue: 1_000, cost: 500 }, rows: [expect.objectContaining({ units: 10 })],
  });
  expect(await fx.started({ from: last, to: last })).toMatchObject({ partial: false, covered: null });
});

describe('used in treatments', () => {
  const usedIn = (fx: Awaited<ReturnType<typeof setup>>, branchId: Id<'branches'>, more: { month?: string; allBranches?: boolean } = {}) => fx.owner.query(sm.used, { branchId, month: fx.month(), ...more });

  it.each(methods)('totals each item by the cost rows Losses reads, less what a corrected visit gave back (%s)', async method => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
    await fx.receive(fx.beach, fx.shampoo, 10, 16_000);
    await fx.receive(fx.beach, fx.mask, 10, 5_000);
    const uses = [await fx.move(fx.beach, fx.shampoo, -12, 'service_use'), await fx.move(fx.beach, fx.mask, -3, 'service_use')];
    const wrong = await fx.move(fx.beach, fx.mask, -2, 'service_use');
    uses.push(wrong, await fx.move(fx.beach, fx.mask, 2, 'correction', { reasonCode: 'service_use', originalMovementId: wrong }));
    // Not use: a loss, a sale, and the corrections of both.
    const lost = await fx.move(fx.beach, fx.mask, -1, 'write_off', { reasonCode: 'damaged' }), sold = await fx.move(fx.beach, fx.shampoo, -1, 'sale');
    for (const [variantId, originalMovementId] of [[fx.mask, lost], [fx.shampoo, sold]] as const) await fx.move(fx.beach, variantId, 1, 'correction', { reasonCode: 'correction', originalMovementId });
    const losses = await fx.losses(fx.beach);
    await fx.settle();

    const report = await usedIn(fx, fx.beach);
    if (!report.started) throw new Error('started');
    expect(report.rows.map(row => [row.itemLabel, row.units])).toEqual([[expect.stringContaining('Shampoo'), 12], [expect.stringContaining('Face mask'), 3]]);
    expect(report.rows[1]!.value).toBe(15_000);
    const costs = await Promise.all(uses.map(movementId => fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId })));
    expect(report.total).toBe(0 - costs.reduce((sum, cost) => sum + (cost?.value ?? 0), 0));
    // First in, first out: ten at 100 and two at 160. Averaged: 130 each.
    expect(report.rows[0]!.value).toBe(method === 'fifo' ? 132_000 : 156_000);
    expect(report).toMatchObject({ noCost: [], estimated: false, hidden: 0, partial: false });
    // What was used is still no loss.
    expect((await fx.losses(fx.beach)).totals).toEqual(losses.totals);
    expect(await usedIn(fx, fx.beach, { month: shiftMonth(fx.month(), -1) })).toMatchObject({ rows: [], total: 0 });
  });

  it('names an item without a cost, and keeps it out of the total', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
    await fx.receive(fx.beach, fx.mask, 10);
    await fx.move(fx.beach, fx.shampoo, -1, 'service_use');
    await fx.move(fx.beach, fx.mask, -4, 'service_use');
    expect(await usedIn(fx, fx.beach)).toMatchObject({
      total: 10_000, noCost: [expect.stringContaining('Face mask')], rows: [expect.objectContaining({ units: 1, missing: 0 }), expect.objectContaining({ units: 4, value: 0, missing: 1 })],
    });
  });

  it('is for those who read costs there: the owner, and one branch at a time for its lead', async () => {
    const fx = await setup();
    const { beach, town } = fx, [cashier, lead] = ['cashier', 'lead'].map(fx.as);
    expect(await usedIn(fx, beach)).toEqual({ started: false });
    const ask = (who: typeof fx.owner, branchId: Id<'branches'>, allBranches?: boolean) => who.query(sm.used, { branchId, month: fx.month(), ...(allBranches ? { allBranches } : {}) });
    expect(await code(ask(cashier!, beach))).toBe('STOCK_FORBIDDEN');
    expect(await code(ask(lead!, beach))).toBe('STOCK_FORBIDDEN');
    expect(await ask(lead!, town)).toEqual({ started: false });
    expect(await code(ask(lead!, town, true))).toBe('STOCK_FORBIDDEN');
    expect(await code(usedIn(fx, beach, { month: '2026-13' }))).toBe('INVALID_PERIOD');
    await expect(fx.t.query(sm.used, { branchId: beach, month: fx.month() })).rejects.toThrow();
  });

  it('adds branches together for the owner', async () => {
    const fx = await setup();
    await fx.start('fifo');
    for (const [branchId, units] of [[fx.beach, 2], [fx.town, 3]] as const) {
      await fx.receive(branchId, fx.mask, 10, 5_000);
      await fx.move(branchId, fx.mask, 0 - units, 'service_use');
    }
    expect(await usedIn(fx, fx.beach, { allBranches: true })).toMatchObject({ total: 25_000, rows: [expect.objectContaining({ units: 5 })] });
    expect(await usedIn(fx, fx.beach)).toMatchObject({ total: 10_000 });
  });
});

describe('losses', () => {
  it('totals each branch, type and reason exactly as the movement log lists it for the same month, apart from what was found', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
    await fx.receive(fx.beach, fx.mask, 10, 5_000);
    const writeOff = await fx.move(fx.beach, fx.shampoo, -2, 'write_off', { reasonCode: 'damaged' });
    await fx.move(fx.beach, fx.shampoo, 1, 'correction', { reasonCode: 'correction', originalMovementId: writeOff });
    await fx.move(fx.beach, fx.mask, -1, 'adjust', { reasonCode: 'lost' });
    await fx.move(fx.beach, fx.shampoo, 1, 'adjust', { reasonCode: 'found' });
    await fx.move(fx.beach, fx.mask, -1, 'count', { reasonCode: 'damaged' });
    await fx.move(fx.beach, fx.mask, 2, 'count', { reasonCode: 'found' });
    // Not losses: using stock in a service, selling it, and correcting a sale.
    await fx.move(fx.beach, fx.mask, -1, 'service_use');
    const sold = await fx.move(fx.beach, fx.shampoo, -1, 'sale');
    await fx.move(fx.beach, fx.shampoo, 1, 'correction', { reasonCode: 'correction', originalMovementId: sold });
    // Three sent to Town, two arrive, the third is closed as short: lost in transit, at Town.
    const transferId = await fx.owner.mutation(api.commerce.stockExpansion.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'shampoo-to-town', lines: [{ variantId: fx.shampoo, quantity: 3 }],
    });
    await fx.owner.mutation(api.commerce.stockExpansion.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    await fx.owner.mutation(api.commerce.stockExpansion.receiveTransfer, { transferId, requestId: 'town-receives', lines: [{ lineId: line._id, quantity: 2 }] });
    await fx.owner.mutation(api.commerce.stockExpansion.closeTransferShort, { transferId, requestId: 'close-short', reason: 'Broken in the van', reviewed: [{ lineId: line._id, quantity: 1 }] });
    await fx.settle();

    const beach = await fx.losses(fx.beach);
    const row = (kind: string, reasonCode: string | null) => beach.rows.find(item => item.kind === kind && item.reasonCode === reasonCode);
    expect(row('write_off', 'damaged')).toMatchObject({ lostUnits: 2, lostValue: 20_000, foundUnits: 0, foundValue: 0, movements: 1, net: 20_000, incomplete: false });
    expect(row('correction', 'correction')).toMatchObject({ lostUnits: 0, foundUnits: 1, foundValue: 10_000, movements: 1, net: -10_000 });
    expect(row('adjust', 'lost')).toMatchObject({ lostUnits: 1, lostValue: 5_000 });
    expect(row('adjust', 'found')).toMatchObject({ foundUnits: 1, foundValue: expect.any(Number) });
    expect(row('count', 'damaged')).toMatchObject({ lostUnits: 1, lostValue: 5_000 });
    expect(row('count', 'found')).toMatchObject({ foundUnits: 2 });
    expect(beach.rows.map(item => item.kind).sort()).toEqual(['adjust', 'adjust', 'correction', 'count', 'count', 'write_off']);
    expect(beach.totals.net).toBe(beach.totals.lostValue - beach.totals.foundValue);
    expect(beach.partial).toBe(false);

    const town = await fx.losses(fx.town);
    expect(town.rows).toEqual([expect.objectContaining({ kind: 'transfer_short', reasonCode: null, lostUnits: 1, lostValue: 10_000, movements: 1, net: 10_000 })]);
    // All branches lists both.
    expect((await fx.losses(fx.beach, true)).totals).toMatchObject({ lostValue: beach.totals.lostValue + 10_000, foundValue: beach.totals.foundValue });

    // Every row matches Activity filtered by its branch, type, reason and month: units by the log's deltas, value by each
    // movement's cost.
    const window = resortMonthWindow(fx.month());
    for (const item of [...beach.rows, ...town.rows]) {
      const listed = await fx.owner.query(api.commerce.stock.listActivity, {
        branchId: item.branchId, kind: item.kind, ...(item.reasonCode ? { reasonCode: item.reasonCode } : {}), from: window.from, to: window.to - 1,
        paginationOpts: { numItems: 25, cursor: null },
      });
      const movements = listed.page.filter(movement => movement.kind !== 'correction' || movement.originalMovementId === writeOff);
      expect(movements, `${item.kind}:${item.reasonCode}`).toHaveLength(item.movements);
      // A shortfall moves no units at the branch: its units are what was left in transit.
      expect(movements.reduce((sum, movement) => sum + movement.delta, 0)).toBe(item.kind === 'transfer_short' ? 0 : item.foundUnits - item.lostUnits);
      const costs = await Promise.all(movements.map(movement => fx.owner.query(sv.movementCost, { branchId: item.branchId, movementId: movement._id })));
      expect(costs.reduce((sum, cost) => sum + (cost?.value ?? 0), 0)).toBe(item.foundValue - item.lostValue);
    }
  });

  it.each(methods)('moves a lot write-off to its reason without changing the total or the cost it uses (%s)', async method => {
    /** Two lots at two prices, then 6 units leave the first: the old way (a lot adjustment) or the new one. */
    async function run(remove: 'lot_adjustment' | 'write_off') {
      const fx = await setup();
      await fx.start(method);
      const scope = { branchId: fx.beach, variantId: fx.shampoo };
      await fx.owner.mutation(api.commerce.stockExpansion.enableLotTracking, scope);
      const expiresAt = Date.now() + 90 * 86_400_000;
      await fx.move(fx.beach, fx.shampoo, 4, 'direct_receipt', { cost: { value: 40_000 }, lotReceipt: { code: 'L-1', expiresAt } });
      await fx.move(fx.beach, fx.shampoo, 6, 'direct_receipt', { cost: { value: 90_000 }, lotReceipt: { code: 'L-2', expiresAt: expiresAt + 1 } });
      const lot = async () => (await fx.owner.query(api.commerce.stockExpansion.lotBalances, scope)).lots.find(row => row.code === 'L-2')!;
      const { lotId, revision } = await lot();
      if (remove === 'write_off') {
        await fx.owner.mutation(api.commerce.stockLots.writeOffLotUnits, { branchId: fx.beach, lotId, operationKey: 'off', expectedRevision: revision, quantity: 5, reasonCode: 'damaged' });
      } else {
        await fx.owner.mutation(api.commerce.stockExpansion.adjustLot, { ...scope, requestId: 'off', reason: 'Broken', quantity: 5, change: { kind: 'remove', lotId } });
      }
      await fx.settle();
      const layers = await fx.t.run(ctx => ctx.db.query('stockValuationLayers').collect());
      return {
        lot: (await lot()).onHand, report: await fx.losses(fx.beach),
        layers: layers.map(({ quantity, value, remainingQty, remainingValue, cost, source, open }) => ({ quantity, value, remainingQty, remainingValue, cost, source, open })),
      };
    }
    const before = await run('lot_adjustment');
    const after = await run('write_off');
    // An old lot adjustment still reads as it did: its own row, no reason.
    expect(before.report.rows).toEqual([expect.objectContaining({ kind: 'lot_adjustment', reasonCode: null, lostUnits: 5 })]);
    expect(after.report.rows).toEqual([expect.objectContaining({ kind: 'write_off', reasonCode: 'damaged', lostUnits: 5 })]);
    expect(before.report.totals.lostValue).toBeGreaterThan(0);
    expect(after.report.totals).toEqual(before.report.totals);
    expect(after.layers).toEqual(before.layers);
    expect(after.lot).toBe(before.lot);
  });

  it('loses the same for a transfer received short in one step as in two', async () => {
    async function run(oneStep: boolean) {
      const fx = await setup();
      await fx.start('fifo');
      await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
      const { createTransfer, sendTransfer, receiveTransfer, closeTransferShort, receiveTransferShort } = api.commerce.stockExpansion;
      const transferId = await fx.owner.mutation(createTransfer, { originId: fx.beach, destinationId: fx.town, requestId: 'to-town', lines: [{ variantId: fx.shampoo, quantity: 6 }] });
      await fx.owner.mutation(sendTransfer, { transferId, revision: 0 });
      const lineId = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!._id;
      const lines = [{ lineId, quantity: 4 }];
      const short = [{ lineId, quantity: 2 }];
      if (oneStep) await fx.owner.mutation(receiveTransferShort, { transferId, requestId: 'one', reason: 'Damaged in transit', lines, short });
      else {
        await fx.owner.mutation(receiveTransfer, { transferId, requestId: 'two', lines });
        await fx.owner.mutation(closeTransferShort, { transferId, requestId: 'three', reason: 'Broken in the van', reviewed: short });
      }
      await fx.settle();
      const { rows, totals } = await fx.losses(fx.town);
      return { rows: rows.map(row => ({ ...row, branchId: 'town' })), totals };
    }
    const twoSteps = await run(false);
    expect(twoSteps.rows).toEqual([expect.objectContaining({ kind: 'transfer_short', reasonCode: null, lostUnits: 2, lostValue: 20_000 })]);
    // The reason stays words on the transfer, so its row is still "lost in transit".
    expect(await run(true)).toEqual(twoSteps);
  });

  it('counts the units a transfer line never received when nothing is in transit to value them, at no known cost', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 10, 10_000);
    const transferId = await fx.owner.mutation(api.commerce.stockExpansion.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'untracked-to-town', lines: [{ variantId: fx.shampoo, quantity: 3 }],
    });
    await fx.owner.mutation(api.commerce.stockExpansion.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    await fx.owner.mutation(api.commerce.stockExpansion.receiveTransfer, { transferId, requestId: 'town-gets-two', lines: [{ lineId: line._id, quantity: 2 }] });
    // Nothing left in transit for the line to value: the shortfall writes no cost row.
    await fx.t.run(async ctx => {
      for (const row of await ctx.db.query('stockValuationLayers').withIndex('by_transferLineId', q => q.eq('transferLineId', line._id)).collect()) {
        if (row.scope === 'transit') await ctx.db.delete(row._id);
      }
    });
    await fx.owner.mutation(api.commerce.stockExpansion.closeTransferShort, { transferId, requestId: 'short-one', reason: 'Lost in the van', reviewed: [{ lineId: line._id, quantity: 1 }] });
    await fx.settle();
    expect((await fx.losses(fx.town)).rows).toEqual([
      expect.objectContaining({ kind: 'transfer_short', lostUnits: 1, lostValue: 0, movements: 1, missing: 1, incomplete: true }),
    ]);
  });

  it('values found stock as the movement log does once its cost is entered, and counts a corrected return as lost', async () => {
    const fx = await setup();
    await fx.start('fifo');
    // A count finds two face masks nobody had a cost for.
    const found = await fx.move(fx.beach, fx.mask, 2, 'count', { reasonCode: 'found' });
    let report = await fx.losses(fx.beach);
    expect(report.rows).toEqual([expect.objectContaining({ kind: 'count', reasonCode: 'found', foundUnits: 2, foundValue: 0, missing: 1, incomplete: true })]);
    // The owner enters ฿50.00 a unit: the log now shows ฿100.00 at an actual cost, and so do losses.
    const layer = (await fx.t.run(ctx => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', found)).first()))!;
    await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: layer._id, unitCost: 5_000, per: 'unit', reason: 'Supplier invoice found' });
    await fx.settle();
    const logged = await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: found });
    expect(logged).toMatchObject({ value: 10_000, cost: 'actual' });
    report = await fx.losses(fx.beach);
    expect(report.rows).toEqual([expect.objectContaining({ kind: 'count', foundUnits: 2, foundValue: logged!.value, estimated: 0, missing: 0, incomplete: false })]);

    // A return booked by mistake and corrected: the unit never came back to the shelf, so it is lost.
    await fx.receive(fx.beach, fx.shampoo, 2, 10_000);
    const sold = await fx.move(fx.beach, fx.shampoo, -1, 'sale');
    const returned = await fx.move(fx.beach, fx.shampoo, 1, 'return', { originalMovementId: sold });
    const corrected = await fx.move(fx.beach, fx.shampoo, -1, 'correction', { reasonCode: 'entry_error', originalMovementId: returned });
    report = await fx.losses(fx.beach);
    const correction = report.rows.find(row => row.kind === 'correction');
    expect(correction).toMatchObject({ reasonCode: 'entry_error', lostUnits: 1, lostValue: 10_000, foundUnits: 0, movements: 1 });
    expect((await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: corrected }))?.value).toBe(-10_000);
  });

  describe('a movement with more cost rows than one read takes', () => {
    /** One shampoo at ฿100.00 written off, with `count` more cost rows of ฿0.01 on it, each with a reason of `length` letters. */
    async function writtenOff(count: number, length = 0) {
      const fx = await setup();
      await fx.start('fifo');
      await fx.receive(fx.beach, fx.shampoo, 2, 10_000);
      const movementId = await fx.move(fx.beach, fx.shampoo, -1, 'write_off', { reasonCode: 'damaged' });
      await fx.t.run(async ctx => {
        const row = (await ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', movementId)).first())!;
        for (let index = 0; index < count; index++) {
          await ctx.db.insert('stockValuationLayers', {
            scope: row.scope, branchId: row.branchId, variantId: row.variantId, movementId, kind: row.kind, createdAt: row.createdAt, quantity: 0, value: -1,
            remainingQty: 0, remainingValue: 0, open: false, listed: false, cost: 'actual', source: 'correction', linkedLayerId: row._id,
            ...(length ? { reason: 'x'.repeat(length) } : {}),
          });
        }
      });
      return { ...fx, cost: () => fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId }) };
    }

    it('is whole at the limit', async () => {
      const fx = await writtenOff(MOVEMENT_ROWS_MAX - 1);
      const lost = 10_000 + MOVEMENT_ROWS_MAX - 1;
      expect(await fx.cost()).toEqual({ value: -lost, cost: 'actual', inTransit: false });
      expect(await fx.losses(fx.beach)).toMatchObject({ partial: false, totals: { lostValue: lost, missing: 0, incomplete: false } });
    });

    it('past it says so on the inspect sheet and in losses, at the same value', async () => {
      const fx = await writtenOff(MOVEMENT_ROWS_MAX);
      const lost = 10_000 + MOVEMENT_ROWS_MAX - 1;
      expect(await fx.cost()).toEqual({ value: -lost, cost: 'actual', inTransit: false, partial: true });
      // The report read everything it could: this one movement's cost is what isn't whole.
      expect(await fx.losses(fx.beach)).toMatchObject({ partial: false, totals: { lostValue: lost, missing: 1, incomplete: true } });
    });

    it('is left out of a report with no room for its rows, which says it is partial', async () => {
      // Ninety rows of 100 kB are past the bytes one call reads.
      const fx = await writtenOff(90, 100_000);
      expect(await fx.losses(fx.beach)).toMatchObject({ partial: true, counted: [], rows: [] });
      expect(await fx.cost()).toMatchObject({ partial: true });
    });
  });

  it('shows a loss with no cost as incomplete, and reports a partial total past its read limit', async () => {
    const fx = await setup();
    await fx.start('fifo');
    // Written off below zero with no cost known at all.
    await fx.move(fx.beach, fx.mask, -1, 'write_off', { reasonCode: 'expired' });
    const first = await fx.losses(fx.beach);
    expect(first.rows).toEqual([expect.objectContaining({ kind: 'write_off', reasonCode: 'expired', lostUnits: 1, incomplete: true })]);
    expect(first.totals.incomplete).toBe(true);
    expect(first.totals.estimated + first.totals.missing).toBe(1);

    await fx.t.run(async ctx => {
      const now = Date.now();
      for (let index = 0; index < 1501; index++) {
        await ctx.db.insert('stockMovements', { fingerprint: 'seed',
          branchId: fx.beach, variantId: fx.shampoo, delta: -1, before: 0, after: -1, kind: 'adjust', reasonCode: 'lost',
          sourceKey: `bulk-${index}`, actor: 'test', createdAt: now,
        });
      }
    });
    expect(await fx.losses(fx.beach)).toMatchObject({ partial: true });
  });
});

describe('pickups, the backfill and shared movements', () => {
  it('leaves a range-priced pickup out: its deposit and VAT were taken on another receipt', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 3, 10_000);
    // Two bottles on a ฿300.00–฿500.00 range with a ฿100.00 deposit each, collected at ฿400.00 each.
    const range = { minimum: 30000, maximum: 50000, deposit: 10000, conditions: 'Premium finish costs ฿400.' };
    await fx.t.run(ctx => ctx.db.patch(fx.shampoo, { rangedPrice: range }));
    const deposit = await fx.owner.mutation(api.pos.retail.add, {
      branchId: fx.beach, variantId: fx.shampoo, quantity: 2, expectedPrice: 30000, acceptedRange: range, pickupBy: Date.now() + 86_400_000, clientKey: fx.key('range'),
    });
    await fx.pay(deposit.orderId);
    const balanceId = await fx.owner.mutation(api.pos.retail.quotePickup, { branchId: fx.beach, lineId: deposit.lineId, unitPrice: 40000, reason: 'Premium finish' });
    await fx.pay(balanceId);
    const balance = (await fx.t.run(ctx => ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', balanceId)).first()))!;
    // The goods did leave stock on the balance receipt.
    expect(balance.saleSnapshot?.contents[0]).toMatchObject({ units: 2, stockMovementId: expect.any(String) });
    expect((await fx.t.run(ctx => ctx.db.get(deposit.lineId)))?.retailRangeState).toBe('fulfilled');
    await fx.refresh(deposit.orderId, balanceId);
    expect((await fx.started()).rows).toEqual([]);
    expect(await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toEqual([]);

    // An ordinary sale of the same item still counts.
    await fx.t.run(ctx => ctx.db.patch(fx.shampoo, { rangedPrice: undefined }));
    await fx.checkout(fx.shampoo, 1);
    expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 1, revenue: 28_037, cost: 10_000 })]);
  });

  it('splits one movement\'s cost over the receipt\'s lines of that item so they add up to the ledger', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 1, 10_000);
    await fx.receive(fx.beach, fx.shampoo, 2, 10_001);
    const sale = await fx.receipt([1, 1, 1].map(units => ({ variantId: fx.shampoo, units, paid: 30_000 })));
    await fx.refresh(sale.orderId);
    expect(await fx.saleCost(sale.movementId)).toBe(30_002);
    const lines = await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect());
    expect(lines.map(line => line.entries[0]?.cost).sort()).toEqual([10_000, 10_001, 10_001]);
    expect((await fx.started()).totals.cost).toBe(30_002);
  });

  it('does nothing until existing stock is valued, and says margins are filling when the backfill never started', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 3, 10_000);
    const sale = await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]);
    const clear = () => fx.t.run(async ctx => {
      for (const table of ['stockMarginBackfill', 'stockMarginLines', 'stockMarginMonths'] as const) {
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      }
    });
    // Valuation still running: a refresh leaves it to the backfill that starts when valuation finishes.
    await clear();
    const valuation = (await fx.t.run(ctx => ctx.db.query('stockValuationBackfill').first()))!;
    await fx.t.run(ctx => ctx.db.patch(valuation._id, { state: 'running' }));
    await fx.refresh(sale.orderId);
    expect(await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).toEqual([]);
    expect(await fx.started()).toMatchObject({ valuing: true, filling: true, stalled: false });

    // Valuation finished before margins existed and nothing has started the backfill: empty, but not shown as complete.
    await fx.t.run(ctx => ctx.db.patch(valuation._id, { state: 'done' }));
    expect(await fx.started()).toMatchObject({ rows: [], filling: true, stalled: true });
    // The owner starts it from the page; a stock lead can't.
    expect(await code(fx.as('lead').mutation(sm.resume, {}))).toBe('not_authorized');
    await fx.owner.mutation(sm.resume, {});
    await fx.settle();
    expect(await fx.started()).toMatchObject({ filling: false, stalled: false, rows: [expect.objectContaining({ units: 3, revenue: REVENUE })] });
    // Done: resuming again changes nothing.
    await fx.owner.mutation(sm.resume, {});
  });

  it('shows a backfill whose run failed as stalled, resumes it where it stopped, and runs one chain at a time', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 9, 10_000);
    const sales: Awaited<ReturnType<typeof fx.receipt>>[] = [];
    for (let index = 0; index < 3; index++) sales.push(await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]));
    const progress = async () => (await fx.t.run(ctx => ctx.db.query('stockMarginBackfill').first()))!;
    const lines = () => fx.t.run(ctx => ctx.db.query('stockMarginLines').collect());
    await fx.t.mutation(internal.commerce.stockMargins.backfill, { restart: true });
    await fx.settle();
    expect(await progress()).toMatchObject({ state: 'done', ordersDone: 3 });

    // A chain whose next run failed: running, two receipts of its page done, no run pending.
    await fx.t.run(async ctx => {
      for (const table of ['stockMarginLines', 'stockMarginMonths'] as const) {
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      }
      const row = (await ctx.db.query('stockMarginBackfill').first())!;
      await ctx.db.patch(row._id, { state: 'running', status: 'paid', cursor: null, lastOrderId: sales[1].orderId, ordersDone: 2, doneAt: undefined, jobId: undefined });
    });
    expect(await fx.started()).toMatchObject({ filling: true, stalled: true });
    expect(await code(fx.as('lead').mutation(sm.resume, {}))).toBe('not_authorized');
    await fx.owner.mutation(sm.resume, {});
    expect(await fx.started()).toMatchObject({ filling: true, stalled: false });
    expect(await code(fx.owner.mutation(sm.resume, {}))).toBe('STOCK_MARGINS_RUNNING');
    await fx.settle();
    // It went on from the third receipt of the page: the first two were done before it stopped.
    expect((await lines()).map(line => line.orderId)).toEqual([sales[2].orderId]);
    expect(await progress()).toMatchObject({ state: 'done', ordersDone: 3 });
    expect(await fx.started()).toMatchObject({ filling: false, stalled: false });

    // A restart while a chain runs replaces it: the old chain's pending run is cancelled, and a run of it that still
    // arrives finds the chain renamed and does nothing.
    await fx.t.mutation(internal.commerce.stockMargins.backfill, { restart: true });
    const first = await progress();
    await fx.t.mutation(internal.commerce.stockMargins.backfill, { restart: true });
    const second = await progress();
    expect(second.startedAt).toBeGreaterThan(first.startedAt);
    expect((await fx.t.run(ctx => ctx.db.system.get(first.jobId!)))?.state.kind).toBe('canceled');
    await fx.t.mutation(internal.commerce.stockMargins.backfill, { run: first.startedAt });
    expect(await progress()).toMatchObject({ startedAt: second.startedAt, ordersDone: 0 });
    expect((await progress()).lastOrderId).toBeUndefined();
    await fx.settle();
    expect(await progress()).toMatchObject({ state: 'done', ordersDone: 3 });
    expect(await lines()).toHaveLength(3);
  });

  it('resumes after the last receipt it did, and redoes the page when that receipt has left it, so none is skipped', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 12, 10_000);
    const [a, b, c] = [
      await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]),
      await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]),
      await fx.receipt([{ variantId: fx.shampoo, units: 3, paid: PAID }]),
    ];
    await fx.t.mutation(internal.commerce.stockMargins.backfill, { restart: true });
    await fx.settle();
    const lines = async () => (await fx.t.run(ctx => ctx.db.query('stockMarginLines').collect())).map(line => line.orderId).sort();
    // Stopped after A and B of the page [A, B, C]; then A is voided (written directly, so nothing else refreshes C).
    // The page read again is [B, C]: counting two done would skip C for good.
    await fx.t.run(async ctx => {
      for (const table of ['stockMarginLines', 'stockMarginMonths'] as const) {
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      }
      const row = (await ctx.db.query('stockMarginBackfill').first())!;
      await ctx.db.patch(row._id, { state: 'running', status: 'paid', cursor: null, lastOrderId: b.orderId, ordersDone: 2, doneAt: undefined, jobId: undefined });
      await ctx.db.patch(a.orderId, { status: 'void', voidedAt: Date.now() });
    });
    await fx.owner.mutation(sm.resume, {});
    await fx.settle();
    // It went on after B (done before it stopped); A, sold and voided in the same month, nets to nothing.
    expect(await lines()).toEqual([c.orderId]);
    expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 3, revenue: REVENUE, cost: 30_000 })]);

    // B voided as well: the last receipt done has left the page, now [C], so the run redoes the page from its cursor.
    await fx.t.run(async ctx => {
      for (const table of ['stockMarginLines', 'stockMarginMonths'] as const) {
        for (const row of await ctx.db.query(table).collect()) await ctx.db.delete(row._id);
      }
      const row = (await ctx.db.query('stockMarginBackfill').first())!;
      await ctx.db.patch(row._id, { state: 'running', status: 'paid', cursor: null, lastOrderId: b.orderId, ordersDone: 2, doneAt: undefined, jobId: undefined });
      await ctx.db.patch(b.orderId, { status: 'void', voidedAt: Date.now() });
    });
    await fx.owner.mutation(sm.resume, {});
    await fx.settle();
    expect(await lines()).toEqual([c.orderId]);
  });

  it('queues one margin refresh for every sale a delivery\'s fill corrected, and each receipt turns actual', async () => {
    const fx = await setup();
    await fx.start('fifo');
    // Three receipts sell shampoo that isn't there, with no cost known: three deficits at no cost.
    const sales: Awaited<ReturnType<typeof fx.receipt>>[] = [];
    for (let index = 0; index < 3; index++) sales.push(await fx.receipt([{ variantId: fx.shampoo, units: 1, paid: 30_000 }]));
    await fx.refresh(...sales.map(sale => sale.orderId));
    expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 3, cost: 0, missing: 3, incomplete: true })]);
    const refreshes = () => fx.t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
      .filter(job => job.name.includes('stockMargins') && job.name.includes('refreshSales')));
    expect(await refreshes()).toEqual([]);
    // One delivery fills all three: the fill notes each sale and queues them together once it ends.
    await fx.receive(fx.beach, fx.shampoo, 5, 12_000);
    const jobs = await refreshes();
    expect(jobs).toHaveLength(1);
    expect([...(jobs[0]!.args[0] as { movementIds: string[] }).movementIds].sort()).toEqual(sales.map(sale => sale.movementId).sort());
    expect((await fx.started()).rows).toEqual([expect.objectContaining({ units: 3, cost: 36_000, estimated: 0, missing: 0, incomplete: false })]);
  });
});
