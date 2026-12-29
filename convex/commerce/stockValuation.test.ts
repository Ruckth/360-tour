// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { ConvexError } from 'convex/values';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import schema from '../schema';
import { readBudget } from '../lib/readBudget';
import { resortLocalParts, resortMidnight, resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { writeStockMovement, type StockMovementInput } from './private/stockLedger';
import { memoryStore, valueMovement } from './private/stockValuation';
import { replayMatches } from './private/stockValuationBackfill';
import { resolveCommerceSettings } from './validators';

/*
 * B1 stock valuation: the memo's "Done when" cases T1–T13, in satang. Oil is counted in ml and bought in a
 * "1 L bottle" (size 1000). Receipts, transfers, supplier returns, opening stock and the POS sale go through their
 * real commands; sales, service use and returns are posted at the ledger with the arguments their callers pass.
 */

const modules = import.meta.glob('/convex/**/*.ts');
const p = api.commerce.purchasing;
const sv = api.commerce.stockValuation;
const transfers = api.commerce.stockExpansion;
const OWNER = 'valuation-owner@example.com';
const BOTTLE = { label: '1 L bottle', size: 1000 };
const methods = ['fifo', 'average'] as const;
type Method = typeof methods[number];
const all = { requester: true, approver: true, buyer: true, receiver: true, lead: true };
const none = { requester: false, approver: false, buyer: false, receiver: false, lead: false };

// Each test builds two branches and a catalogue; the first also loads every module.
vi.setConfig({ testTimeout: 60_000 });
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
  const owner = await asTestOwner(t, { email: OWNER, emailVerified: true, tokenIdentifier: 'valuation-owner' });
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
    const receiver = await grant('receiver@example.com', 'manager', [beach]);
    for (const [staffGrantId, branchId, roles] of [
      [ownerGrant._id, beach, all], [ownerGrant._id, town, all], [lead, town, { ...none, lead: true }],
      [receiver, beach, { ...none, receiver: true }], [cashier, beach, none],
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
      categoryId, name: 'Spa stock', status: 'active', vatProfile: 'standard', options: [], minPrice: 30000, maxPrice: 30000, variantCount: 5, sort: 0, revision: 0,
    });
    const variant = (label: string, sku: string, extra: Partial<Doc<'productVariants'>> = {}) => ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label, sku, normalizedSku: sku.toLowerCase(), productName: label, productStatus: 'active',
      searchText: `${label} ${sku}`, price: 30000, status: 'active', revision: 0, ...extra,
    });
    return {
      beach, town,
      oil: await variant('Massage oil', 'OIL-1', { stockUnit: 'ml', purchasePack: BOTTLE }),
      shampoo: await variant('Shampoo', 'SHA-1', { stockUnit: 'piece' }),
      mask: await variant('Face mask', 'MASK-1', { stockUnit: 'piece' }),
      pads: await variant('Cotton pads', 'PAD-1', { stockUnit: 'piece', purchasePack: { label: 'Box of 3', size: 3 } }),
    };
  });
  const as = (name: string) => t.withIdentity({ email: `${name}@example.com`, emailVerified: true, tokenIdentifier: name });
  let seq = 0;
  const key = (prefix: string) => `${prefix}-key-${++seq}`;

  /** A direct receipt: per pack when `pack` is given, else per base unit; no unitCost is a price still to confirm. */
  async function receive(branchId: Id<'branches'>, variantId: Id<'productVariants'>, accepted: number, price: { unitCost?: number; pack?: typeof BOTTLE } = {}) {
    const posted = await owner.mutation(p.receiveWithoutOrder, {
      branchId, reason: 'Delivery', lines: [{ variantId, accepted, ...price }], operationKey: key('receipt'),
    });
    const receiptId = posted.id as Id<'supplierReceipts'>;
    const line = (await t.run(ctx => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', receiptId)).first()))!;
    return { receiptId, lineId: line._id, movementId: line.movementId! };
  }
  /** A ledger movement as its caller posts it (outbound at Warn may go below zero). */
  async function move(branchId: Id<'branches'>, variantId: Id<'productVariants'>, delta: number, kind: StockMovementInput['kind'], extra: Partial<StockMovementInput> = {}) {
    const { movementId } = await t.run(ctx => writeStockMovement(ctx, {
      branchId, variantId, delta, kind, actor: 'test', sourceKey: key(kind), allowNegative: delta < 0, ...extra,
    }));
    return movementId;
  }
  async function opening(branchId: Id<'branches'>, variantId: Id<'productVariants'>, quantity: number, unitCost?: number) {
    const operationId = await owner.mutation(api.commerce.stock.postOperation, {
      branchId, kind: 'opening', operationKey: key('opening'),
      lines: [{ variantId, quantity, expectedRevision: 0, ...(unitCost === undefined ? {} : { unitCost }) }],
    });
    return (await t.run(ctx => ctx.db.get(operationId)))!.lines[0].movementId!;
  }
  async function start(method: Method, reason = 'Accountant confirmed') {
    const view = await owner.query(sv.overview, { branchId: ids.beach });
    if (!view.canRead) throw new Error('The owner reads costs');
    const result = await owner.mutation(sv.start, { method, reason, settingsRevision: view.settingsRevision, key: `start-${method}` });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    return result;
  }
  const values = (branchId: Id<'branches'>, variantId: Id<'productVariants'>) => t.run(ctx => ctx.db.query('stockValues')
    .withIndex('by_branchId_and_variantId', q => q.eq('branchId', branchId).eq('variantId', variantId)).unique());
  const rows = (movementId: Id<'stockMovements'>) => t.run(ctx => ctx.db.query('stockValuationLayers').withIndex('by_movementId', q => q.eq('movementId', movementId)).collect());
  /** A movement's cost at its branch: the sum of its branch rows, later corrections included. */
  const cost = async (movementId: Id<'stockMovements'>) => (await rows(movementId)).filter(row => row.scope === 'branch').reduce((sum, row) => sum + row.value, 0);
  const openRows = (branchId: Id<'branches'>, variantId: Id<'productVariants'>) => t.run(ctx => ctx.db.query('stockValuationLayers')
    .withIndex('by_scope_and_branchId_and_variantId_and_open', q => q.eq('scope', 'branch').eq('branchId', branchId).eq('variantId', variantId).eq('open', true)).collect());
  const openTransit = () => t.run(async ctx => (await ctx.db.query('stockValuationLayers').collect()).filter(row => row.scope === 'transit' && row.open));
  const companyValue = async () => {
    const totals = await t.run(ctx => ctx.db.query('stockValues').collect());
    return totals.reduce((sum, row) => sum + row.value, 0) + (await openTransit()).reduce((sum, row) => sum + row.remainingValue, 0);
  };
  return { t, owner, as, key, ...ids, receive, move, opening, start, values, rows, cost, openRows, openTransit, companyValue };
}
type Fixture = Awaited<ReturnType<typeof setup>>;

/** One small shop's totals: the first page holds every row. */
const onePage = { paginationOpts: { numItems: 500, cursor: null } };
async function totalsOf(who: Pick<Fixture['owner'], 'query'>, args: { branchId: Id<'branches'>; allBranches?: boolean }) {
  const [totals] = (await who.query(sv.totalsPage, { ...args, ...onePage })).page;
  const inTransit = args.allBranches ? (await who.query(sv.transitPage, { branchId: args.branchId, ...onePage })).page[0] : null;
  return { value: totals.value, items: totals.items, needsCost: totals.needsCost, belowZero: totals.belowZero, inTransit };
}

/** T1's two oil receipts at Beach: 2000 ml at ฿450.00 a bottle, then 1000 ml at ฿520.00 a bottle. */
async function twoOilReceipts(fx: Fixture) {
  const r1 = await fx.receive(fx.beach, fx.oil, 2000, { unitCost: 45_000, pack: BOTTLE });
  const r2 = await fx.receive(fx.beach, fx.oil, 1000, { unitCost: 52_000, pack: BOTTLE });
  return { r1, r2 };
}

/** T3's order at Beach: cotton pads, "Box of 3" at ฿100.00 a box, received 1 unit and then 2 on the same order line. */
async function packOrder(fx: Fixture) {
  const pack = { label: 'Box of 3', size: 3 };
  const supplierId = (await fx.owner.mutation(p.addSupplier, { branchId: fx.beach, name: 'Cotton Co', phone: '0800', operationKey: fx.key('supplier') })).id as Id<'suppliers'>;
  const draft = await fx.owner.mutation(p.saveOrder, {
    branchId: fx.beach, supplierId, lines: [{ variantId: fx.pads, quantity: 3, pack, unitCost: 10_000 }], operationKey: fx.key('order'),
  });
  const orderId = draft.id as Id<'purchaseOrders'>;
  await fx.owner.mutation(p.issuePurchaseOrder, { orderId, expectedRevision: draft.revision!, operationKey: fx.key('issue') });
  const movements: Id<'stockMovements'>[] = [];
  for (const accepted of [1, 2]) {
    const detail = await fx.owner.query(p.order, { orderId });
    const posted = await fx.owner.mutation(p.receivePurchaseOrder, {
      orderId, expectedIssuedRevision: detail.order.issuedRevision, lines: [{ orderLineId: detail.lines[0]._id, accepted }], operationKey: fx.key('receive'),
    });
    const line = (await fx.t.run(ctx => ctx.db.query('supplierReceiptLines').withIndex('by_receiptId', q => q.eq('receiptId', posted.id as Id<'supplierReceipts'>)).first()))!;
    movements.push(line.movementId!);
  }
  return { orderId, movements };
}

/** Every ledger kind, for T10's coverage check. */
const ALL_KINDS: StockMovementInput['kind'][] = [
  'opening', 'sale', 'service_use', 'room_bill', 'taken_back', 'return', 'write_off', 'adjust', 'count', 'purchase_receipt',
  'direct_receipt', 'correction', 'supplier_return', 'transfer_out', 'transfer_in', 'transfer_short', 'lot_adjustment',
];
const STEPS = 90;

/** Rows and totals with ids replaced by what they mean, so two databases compare. */
async function snapshot(fx: Fixture) {
  return fx.t.run(async ctx => {
    const names = new Map<string, string>([[fx.beach, 'beach'], [fx.town, 'town'], [fx.oil, 'oil'], [fx.shampoo, 'shampoo'], [fx.mask, 'mask'], [fx.pads, 'pads']]);
    const movements = await ctx.db.query('stockMovements').collect();
    const order = new Map(movements.map((row, index) => [row._id as string, index]));
    const lines = new Map((await ctx.db.query('stockTransferLines').collect()).map((row, index) => [row._id as string, index]));
    const layers = await ctx.db.query('stockValuationLayers').collect();
    const byId = new Map(layers.map(row => [row._id as string, row]));
    const movement = (row: Doc<'stockValuationLayers'>) => row.movementId ? order.get(row.movementId) : null;
    const describe = (row: Doc<'stockValuationLayers'>) => `${movement(row)}:${row.scope}:${row.source}:${row.quantity}`;
    return {
      rows: layers.map(row => JSON.stringify([
        row.scope, names.get(row.branchId), names.get(row.variantId), movement(row), row.kind, row.quantity, row.value,
        row.remainingQty, row.remainingValue, row.open, row.cost, row.source, row.linkedLayerId ? describe(byId.get(row.linkedLayerId)!) : null,
        row.transferLineId ? lines.get(row.transferLineId) : null, row.listed, row.costNow ?? null,
      ])).sort(),
      values: (await ctx.db.query('stockValues').collect()).map(row => JSON.stringify([
        names.get(row.branchId), names.get(row.variantId), row.quantity, row.value, row.estimatedQty, row.missingQty, row.estimatedRows, row.missingRows,
        row.needsCost, row.lastCost ?? null, row.method, row.pending ?? null,
      ])).sort(),
    };
  });
}

/** An approved method change, effective a moment ago (what `changeMethod` records, at its effective date). */
async function switchMethod(fx: Fixture, to: Method) {
  await fx.t.run(async ctx => {
    const settings = (await ctx.db.query('commerceSettings').first())!;
    const costing = settings.stockCosting!;
    const now = Date.now();
    const from = [...costing.changes ?? []].reverse()[0]?.to ?? costing.method;
    const change = { from, to, effectiveAt: now - 1, approvalRef: `RD-${now}`, reason: 'Approved', by: OWNER, at: now };
    await ctx.db.patch(settings._id, { stockCosting: { ...costing, changes: [...costing.changes ?? [], change] } });
  });
}

const sum = <T,>(rows: T[], pick: (row: T) => number) => rows.reduce((total, row) => total + pick(row), 0);

/**
 * What must hold after every movement: per branch and item, the open rows hold the running total's units, which are
 * the on-hand; the listed rows (Needs a cost) are the stock rows whose cost isn't actual (FIFO: every open one; average:
 * every one with a share of the value, used up or not, while stock lasts), their counts and units are the item's, and needsCost says whether there
 * are any; no open stock row is worth less than zero; zero units are worth zero and units on hand zero or more; under
 * FIFO the open rows are the value; and the running total is every row's value. Closed rows hold nothing, transit
 * holds what it took, and each transfer leg moves value without making or losing a satang.
 */
async function invariants(fx: Fixture) {
  const [layers, totals, levels, movements] = await fx.t.run(async ctx => [
    await ctx.db.query('stockValuationLayers').collect(), await ctx.db.query('stockValues').collect(),
    await ctx.db.query('stockLevels').collect(), await ctx.db.query('stockMovements').collect(),
  ] as const);
  for (const total of totals) {
    const mine = layers.filter(row => row.scope === 'branch' && row.branchId === total.branchId && row.variantId === total.variantId);
    const open = mine.filter(row => row.open);
    const stock = open.filter(row => row.remainingQty > 0);
    const listed = mine.filter(row => row.listed);
    const where = `${total.variantId} at ${total.branchId}`;
    expect(sum(open, row => row.remainingQty), where).toBe(total.quantity);
    expect(levels.find(row => row.branchId === total.branchId && row.variantId === total.variantId)?.onHand ?? 0, where).toBe(total.quantity);
    expect(listed.filter(row => row.cost === 'actual' || row.remainingQty < 0), where).toEqual([]);
    // FIFO lists every open estimate; moving average every estimate with a share of the blended value, units or not.
    const share = (row: Doc<'stockValuationLayers'>) => (row.averageUnits ?? 0) * Math.exp((row.averageAt ?? 0) - (total.averageLog ?? 0));
    const counts = (row: Doc<'stockValuationLayers'>) => total.method === 'fifo' ? row.remainingQty > 0 : Math.abs(share(row)) > 1e-6;
    expect(mine.filter(row => row.cost !== 'actual' && row.remainingQty >= 0 && counts(row) !== row.listed), where).toEqual([]);
    if (total.method === 'fifo' || total.quantity <= 0) expect(listed.filter(row => row.remainingQty === 0), where).toEqual([]);
    for (const cost of ['estimated', 'missing'] as const) {
      const ofCost = listed.filter(row => row.cost === cost);
      expect([ofCost.length, sum(ofCost, row => row.remainingQty)], `${where} ${cost}`)
        .toEqual(cost === 'estimated' ? [total.estimatedRows, total.estimatedQty] : [total.missingRows, total.missingQty]);
    }
    expect(total.needsCost, where).toBe(listed.length > 0);
    expect(stock.filter(row => row.remainingValue < 0), where).toEqual([]);
    if (total.quantity === 0) expect(total.value, where).toBe(0);
    if (total.quantity > 0) expect(total.value, where).toBeGreaterThanOrEqual(0);
    if (total.method === 'fifo') expect(sum(open, row => row.remainingValue), where).toBe(total.value);
    expect(sum(mine, row => row.value), where).toBe(total.value);
  }
  expect(layers.filter(row => !row.open && (row.remainingQty !== 0 || row.remainingValue !== 0))).toEqual([]);
  const transit = layers.filter(row => row.scope === 'transit');
  expect(sum(transit, row => row.value)).toBe(sum(transit.filter(row => row.open), row => row.remainingValue));
  // Needs a cost pages exactly the listed rows of each branch.
  for (const branchId of [fx.beach, fx.town]) {
    const shown: string[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page: { page: { layerId: string }[]; isDone: boolean; continueCursor: string } =
        await fx.owner.query(sv.listNeedsCost, { branchId, paginationOpts: { numItems: 25, cursor } });
      shown.push(...page.page.map(row => row.layerId));
      if (page.isDone) break;
      cursor = page.continueCursor;
    }
    expect(shown.sort(), `Needs a cost at ${branchId}`).toEqual(layers.filter(row => row.listed && row.branchId === branchId).map(row => row._id as string).sort());
  }
  // A send puts into transit what left the branch (deficit part included); a receipt takes out what it brings in.
  for (const leg of movements.filter(row => row.kind === 'transfer_out' || row.kind === 'transfer_in')) {
    const own = layers.filter(row => row.movementId === leg._id && row.source !== 'correction' && row.source !== 'revaluation');
    const moved = leg.kind === 'transfer_out' ? own : own.filter(row => row.source === 'transfer');
    expect(sum(moved, row => row.value), `${leg.kind} ${leg._id}`).toBe(0);
  }
}

/**
 * T10's history: mulberry32 picks the order, branch, item and quantity; each step type takes its kinds in turn, so
 * all are reached. `costs` enters costs as it goes and `change` switches the method halfway (both need valuation
 * running); `check` checks the invariants after every step.
 */
async function t10History(fx: Fixture, method: Method, options: { costs: boolean; change: boolean; check: boolean }) {
  let seed = method === 'average' ? 29 : 17;
  const random = (n: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const turns = new Map<string, number>();
  const turn = <T,>(name: string, choices: readonly T[]) => {
    const taken = turns.get(name) ?? 0;
    turns.set(name, taken + 1);
    return choices[taken % choices.length];
  };
  type Sent = { id: Id<'stockMovements'>; branchId: Id<'branches'>; variantId: Id<'productVariants'>; left: number };
  const sales: Sent[] = [];
  const receipts: Sent[] = [];
  const supplierReturns: Sent[] = [];
  const items = [fx.oil, fx.shampoo];
  const onHand = async (branchId: Id<'branches'>, variantId: Id<'productVariants'>) => (await fx.t.run(ctx => ctx.db.query('stockLevels')
    .withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique()))?.onHand ?? 0;
  await fx.opening(fx.town, fx.shampoo, 4);
  // An order receipt (purchase_receipt); the loop's receipts are direct ones.
  await packOrder(fx);
  await fx.move(fx.beach, fx.pads, -2, 'sale');
  for (let step = 0; step < STEPS; step++) {
    if (options.change && step === STEPS / 2) await switchMethod(fx, method === 'fifo' ? 'average' : 'fifo');
    const branchId = random(3) === 0 ? fx.town : fx.beach;
    const variantId = items[random(2)];
    const quantity = 1 + random(40);
    switch (random(10)) {
      case 0: case 1: {
        const posted = await fx.receive(branchId, variantId, quantity, random(4) === 0 ? {} : { unitCost: 1_000 + random(500) * 7 });
        receipts.push({ id: posted.movementId, branchId, variantId, left: quantity });
        break;
      }
      case 2: case 3: sales.push({ id: await fx.move(branchId, variantId, -quantity, 'sale'), branchId, variantId, left: quantity }); break;
      case 4: await fx.move(branchId, variantId, -quantity, turn('out', ['service_use', 'write_off', 'room_bill'] as const)); break;
      case 5: await fx.move(branchId, variantId, random(2) ? quantity : -quantity, turn('found', ['adjust', 'count', 'lot_adjustment'] as const)); break;
      case 6: {
        // Back in: a return, a take-back or a correction of a sale, and a correction of a supplier return.
        const kind = turn('back', ['return', 'correction', 'taken_back', 'undo-return'] as const);
        const from = kind === 'undo-return' ? supplierReturns : sales;
        const original = from.find(row => row.left > 0);
        if (!original) break;
        const back = Math.min(original.left, quantity);
        original.left -= back;
        await fx.move(original.branchId, original.variantId, back, kind === 'undo-return' ? 'correction' : kind, { originalMovementId: original.id });
        break;
      }
      case 7: {
        const receipt = receipts.find(row => row.left > 0);
        if (!receipt) break;
        const out = Math.min(receipt.left, quantity);
        receipt.left -= out;
        const kind = turn('undo', ['supplier_return', 'correction'] as const);
        const id = await fx.move(receipt.branchId, receipt.variantId, -out, kind, { originalMovementId: receipt.id });
        if (kind === 'supplier_return') supplierReturns.push({ id, branchId: receipt.branchId, variantId: receipt.variantId, left: out });
        break;
      }
      case 8: {
        // From the branch that has the item, to the other.
        const [originId, destinationId] = await onHand(fx.beach, variantId) > 0 ? [fx.beach, fx.town] : [fx.town, fx.beach];
        const sent = Math.min(quantity, await onHand(originId, variantId));
        if (sent <= 0) break;
        const transferId = await fx.owner.mutation(transfers.createTransfer, {
          originId, destinationId, requestId: fx.key('transfer'), lines: [{ variantId, quantity: sent }],
        });
        await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
        const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
        const got = random(sent + 1);
        if (got) await fx.owner.mutation(transfers.receiveTransfer, { transferId, requestId: fx.key('receive'), lines: [{ lineId: line._id, quantity: got }] });
        // Every other part-received transfer closes its shortfall; the rest stay in transit.
        if (got < sent && turn('short', [true, false])) {
          await fx.owner.mutation(transfers.closeTransferShort, { transferId, requestId: fx.key('short'), reason: 'Short', reviewed: [{ lineId: line._id, quantity: sent - got }] });
        }
        break;
      }
      case 9: {
        if (!options.costs) break;
        const needs = await fx.owner.query(sv.listNeedsCost, { branchId, paginationOpts: { numItems: 5, cursor: null } });
        const row = needs.page[0];
        if (row) await fx.owner.mutation(sv.enterCost, { branchId, layerId: row.layerId, unitCost: 1_234, per: 'unit', reason: 'Priced' });
        break;
      }
    }
    if (options.check) await invariants(fx);
  }
  return { sales };
}

describe.each(methods)('%s', method => {
  const fifo = method === 'fifo';

  it('T1/T2: values two receipts at their pack costs and issues them by the method, ending at zero', async () => {
    const fx = await setup();
    await fx.start(method);
    const { r1, r2 } = await twoOilReceipts(fx);
    expect(await fx.cost(r1.movementId)).toBe(90_000);
    expect(await fx.cost(r2.movementId)).toBe(52_000);
    expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 3000, value: 142_000, needsCost: false, method });
    const use = await fx.move(fx.beach, fx.oil, -1500, 'service_use');
    expect(await fx.cost(use)).toBe(fifo ? -67_500 : -71_000);
    expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 1500, value: fifo ? 74_500 : 71_000 });
    if (fifo) {
      expect((await fx.openRows(fx.beach, fx.oil)).map(row => [row.remainingQty, row.remainingValue])).toEqual([[500, 22_500], [1000, 52_000]]);
    }
    const sale = await fx.move(fx.beach, fx.oil, -1000, 'sale');
    expect(await fx.cost(sale)).toBe(fifo ? -48_500 : -47_333);
    const last = await fx.move(fx.beach, fx.oil, -500, 'sale');
    expect(await fx.cost(last)).toBe(fifo ? -26_000 : -23_667);
    expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 0, value: 0 });
    expect(await fx.openRows(fx.beach, fx.oil)).toEqual([]);
    // The inspect sheet reads the same sum.
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale })).toEqual({ value: fifo ? -48_500 : -47_333, cost: 'actual', inTransit: false });
  });

  it('T4: a transfer carries its cost through transit, and the shortfall leaves as the transit loss', async () => {
    const fx = await setup();
    await fx.start(method);
    await twoOilReceipts(fx);
    await fx.move(fx.beach, fx.oil, -1500, 'service_use');
    const before = await fx.companyValue();
    const transferId = await fx.owner.mutation(transfers.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'oil-to-town', lines: [{ variantId: fx.oil, quantity: 300 }],
    });
    await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    expect(await fx.cost(line.dispatchMovementId!)).toBe(fifo ? -13_500 : -14_200);
    expect((await fx.openTransit()).map(row => [row.remainingQty, row.remainingValue, row.branchId])).toEqual([[300, fifo ? 13_500 : 14_200, fx.beach]]);
    expect(await fx.companyValue()).toBe(before);
    const receipt = { transferId, requestId: 'town-receives', lines: [{ lineId: line._id, quantity: 250 }] };
    await fx.owner.mutation(transfers.receiveTransfer, receipt);
    const inbound = (await fx.t.run(ctx => ctx.db.query('stockMovements').withIndex('by_branch_and_date', q => q.eq('branchId', fx.town)).collect()))
      .find(row => row.kind === 'transfer_in')!;
    expect(await fx.cost(inbound._id)).toBe(fifo ? 11_250 : 11_833);
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 250, value: fifo ? 11_250 : 11_833 });
    expect(await fx.companyValue()).toBe(before);
    await fx.owner.mutation(transfers.closeTransferShort, { transferId, requestId: 'close-short', reason: 'Bottle leaked', reviewed: [{ lineId: line._id, quantity: 50 }] });
    const short = (await fx.t.run(ctx => ctx.db.query('stockMovements').withIndex('by_branch_and_date', q => q.eq('branchId', fx.town)).collect()))
      .find(row => row.kind === 'transfer_short')!;
    const loss = (await fx.rows(short._id)).filter(row => row.scope === 'transit');
    expect(loss.map(row => row.value)).toEqual([fifo ? -2_250 : -2_367]);
    expect(await fx.openTransit()).toEqual([]);
    expect(await fx.companyValue() - loss[0].value).toBe(before);
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.town, movementId: short._id })).toEqual({ value: loss[0].value, cost: 'actual', inTransit: true });
  });

  it('T5: a deficit is estimated at the last cost and corrected on its own issue when stock arrives', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.town, fx.oil, 100, { unitCost: 50_000, pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -100, 'service_use');
    const use = await fx.move(fx.town, fx.oil, -200, 'service_use');
    const deficit = (await fx.rows(use))[0];
    expect(deficit).toMatchObject({ quantity: -200, value: -10_000, remainingQty: -200, remainingValue: -10_000, cost: 'estimated', source: 'deficit', open: true });
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: -200, value: -10_000 });
    const receipt = await fx.receive(fx.town, fx.oil, 1000, { unitCost: 60_000, pack: BOTTLE });
    const corrections = (await fx.rows(use)).filter(row => row.source === 'correction');
    expect(corrections.map(row => [row.value, row.cost, row.kind])).toEqual([[-2_000, 'actual', 'service_use']]);
    expect(await fx.cost(use)).toBe(-12_000);
    // Filled at an actual cost, the deficit's issue is no longer an estimate.
    expect((await fx.rows(use)).find(row => row.source === 'deficit')).toMatchObject({ open: false, cost: 'actual', filledCost: 'actual' });
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.town, movementId: use })).toEqual({ value: -12_000, cost: 'actual', inTransit: false });
    expect((await fx.rows(receipt.movementId))).toEqual([expect.objectContaining({ quantity: 1000, value: 60_000, remainingQty: 800, remainingValue: 48_000 })]);
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 800, value: 48_000, needsCost: false });
  });

  it('T6: a return comes back at the sale\'s own cost, and returning everything nets the sale to zero', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 14_000 });
    const sale = await fx.move(fx.beach, fx.shampoo, -6, 'sale');
    expect(await fx.cost(sale)).toBe(fifo ? -64_000 : -72_000);
    const back = await fx.move(fx.beach, fx.shampoo, 3, 'return', { originalMovementId: sale });
    expect(await fx.cost(back)).toBe(fifo ? 32_000 : 36_000);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 7, value: fifo ? 88_000 : 84_000 });
    const rest = await fx.move(fx.beach, fx.shampoo, 3, 'return', { originalMovementId: sale });
    expect(await fx.cost(sale) + await fx.cost(back) + await fx.cost(rest)).toBe(0);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 120_000 });
  });

  it('T7: a supplier return leaves from its receipt\'s row at that receipt\'s cost', async () => {
    const fx = await setup();
    await fx.start(method);
    const r1 = await fx.receive(fx.town, fx.shampoo, 10, { unitCost: 10_000 });
    const r2 = await fx.receive(fx.town, fx.shampoo, 10, { unitCost: 14_000 });
    await fx.owner.mutation(p.supplierReturn, { receiptLineId: r1.lineId, quantity: 4, outcome: 'credit_expected', reason: 'Damaged', operationKey: fx.key('return') });
    const movement = (await fx.t.run(ctx => ctx.db.query('stockMovements').withIndex('by_originalMovementId', q => q.eq('originalMovementId', r1.movementId)).first()))!;
    const [out] = await fx.rows(movement._id);
    const [r1Row] = await fx.rows(r1.movementId);
    expect(out).toMatchObject({ quantity: -4, value: -40_000, source: 'original', linkedLayerId: r1Row._id });
    expect(await fx.values(fx.town, fx.shampoo)).toMatchObject({ quantity: 16, value: 200_000 });
    if (fifo) {
      const [r2Row] = await fx.rows(r2.movementId);
      expect((await fx.openRows(fx.town, fx.shampoo)).map(row => [row._id, row.remainingQty, row.remainingValue]))
        .toEqual([[r1Row._id, 6, 60_000], [r2Row._id, 10, 140_000]]);
    }
  });

  it('T8: opening stock without a cost is missing until a person enters one', async () => {
    const fx = await setup();
    await fx.start(method);
    const open = await fx.opening(fx.beach, fx.mask, 10);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 10, value: 0, missingQty: 10, needsCost: true });
    const needs = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 10, cursor: null } });
    expect(needs.page).toEqual([expect.objectContaining({ itemLabel: 'Face mask · Face mask', kind: 'opening', remainingQty: 10, remainingValue: 0, cost: 'missing' })]);
    const sale = await fx.move(fx.beach, fx.mask, -2, 'sale');
    expect((await fx.rows(sale)).map(row => [row.value, row.cost])).toEqual([[0, 'missing']]);
    const [row] = await fx.rows(open);
    expect(await code(fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: row._id, unitCost: 10_000, per: 'pack', reason: 'Invoice found' }))).toBe('STOCK_PACK_UNKNOWN');
    await expect(fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: row._id, unitCost: 10_000, per: 'unit', reason: 'Invoice found' }))
      .resolves.toEqual({ revaluation: 80_000, units: 8 });
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 8, value: 80_000, missingQty: 0, needsCost: false });
    expect((await fx.rows(sale)).map(item => [item.value, item.cost])).toEqual([[0, 'missing']]);
    expect((await fx.rows(open)).find(item => item.source === 'revaluation')).toMatchObject({ value: 80_000, linkedLayerId: row._id, reason: 'Invoice found' });
    expect(await code(fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: row._id, unitCost: 10_000, per: 'unit', reason: 'Again' }))).toBe('STOCK_COST_NOT_NEEDED');
  });

  it('T9: a receipt with its price to confirm is estimated at the last cost, then revalued per bottle', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.town, fx.oil, 100, { unitCost: 45_000, pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -100, 'service_use');
    const tbc = await fx.receive(fx.town, fx.oil, 1000, { pack: BOTTLE });
    const [row] = await fx.rows(tbc.movementId);
    expect(row).toMatchObject({ value: 45_000, cost: 'estimated', source: 'current' });
    const use = await fx.move(fx.town, fx.oil, -400, 'service_use');
    expect((await fx.rows(use)).map(item => [item.value, item.cost])).toEqual([[-18_000, 'estimated']]);
    expect(await fx.owner.mutation(sv.enterCost, { branchId: fx.town, layerId: row._id, unitCost: 50_000, per: 'pack', reason: 'Invoice arrived' }))
      .toEqual({ revaluation: 3_000, units: 600 });
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 600, value: 30_000, needsCost: false });
  });

  it('T13: retried receipts, sales and transfer receipts add no rows and change no totals', async () => {
    const fx = await setup();
    await fx.start(method);
    const receipt = { branchId: fx.beach, reason: 'Delivery', lines: [{ variantId: fx.shampoo, accepted: 10, unitCost: 10_000 }], operationKey: 'retry-receipt' };
    const first = await fx.owner.mutation(p.receiveWithoutOrder, receipt);
    expect(await fx.owner.mutation(p.receiveWithoutOrder, receipt)).toEqual(first);
    const sale = { branchId: fx.beach, variantId: fx.shampoo, delta: -2, kind: 'sale' as const, actor: 'till', sourceKey: 'retry-sale' };
    const sold = await fx.t.run(ctx => writeStockMovement(ctx, sale));
    expect(await fx.t.run(ctx => writeStockMovement(ctx, sale))).toEqual(sold);
    const transferId = await fx.owner.mutation(transfers.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'retry-transfer', lines: [{ variantId: fx.shampoo, quantity: 3 }],
    });
    await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    const transferReceipt = { transferId, requestId: 'retry-receive', lines: [{ lineId: line._id, quantity: 3 }] };
    const received = await fx.owner.mutation(transfers.receiveTransfer, transferReceipt);
    const snapshot = () => fx.t.run(async ctx => ({
      rows: (await ctx.db.query('stockValuationLayers').collect()).length,
      values: (await ctx.db.query('stockValues').collect()).map(row => [row.branchId, row.quantity, row.value]),
    }));
    const before = await snapshot();
    expect(await fx.owner.mutation(p.receiveWithoutOrder, receipt)).toEqual(first);
    expect(await fx.t.run(ctx => writeStockMovement(ctx, sale))).toEqual(sold);
    expect(await fx.owner.mutation(transfers.receiveTransfer, transferReceipt)).toBe(received);
    expect(await snapshot()).toEqual(before);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 5, value: 50_000 });
    expect(await fx.values(fx.town, fx.shampoo)).toMatchObject({ quantity: 3, value: 30_000 });
  });

  it('T10: after a random sequence of every movement kind and a method change, rows, balances and costs agree at every step', async () => {
    const fx = await setup();
    await fx.start(method);
    const run = await t10History(fx, method, { costs: true, change: true, check: true });
    const layers = await fx.t.run(ctx => ctx.db.query('stockValuationLayers').collect());
    // The run reached every ledger kind, an entered cost, a method change and each kind of reversal.
    const movements = await fx.t.run(ctx => ctx.db.query('stockMovements').collect());
    expect([...new Set(movements.map(row => row.kind))].sort()).toEqual([...ALL_KINDS].sort());
    expect(layers.some(row => row.source === 'revaluation')).toBe(true);
    expect(layers.some(row => row.source === 'merge')).toBe(true);
    const byId = new Map(movements.map(row => [row._id, row]));
    const reversal = (originalKind: string) => movements.some(row =>
      row.kind === 'correction' && row.delta > 0 && row.originalMovementId && byId.get(row.originalMovementId)?.kind === originalKind);
    expect(reversal('sale')).toBe(true);
    expect(reversal('supplier_return')).toBe(true);
    for (const sale of run.sales.slice(0, 5)) {
      const shown = await fx.owner.query(sv.movementCost, { branchId: sale.branchId, movementId: sale.id });
      expect(shown?.value).toBe(await fx.cost(sale.id));
    }
  });

  it('T10: the backfill replays a random history to the same rows and totals as live valuation', async () => {
    const live = await setup();
    await live.start(method);
    await t10History(live, method, { costs: false, change: false, check: false });
    const replayed = await setup();
    await t10History(replayed, method, { costs: false, change: false, check: false });
    await replayed.start(method);
    expect(await replayed.t.run(ctx => ctx.db.query('stockValuationBackfill').first())).toMatchObject({ state: 'done', oversizedCount: 0 });
    const expected = await snapshot(live);
    expect(expected.rows.length).toBeGreaterThan(60);
    expect(await snapshot(replayed)).toEqual(expected);
  });
});

it('T3: pack rounding carries the order line\'s remainder, and the rows total the line\'s accepted value', async () => {
  const fx = await setup();
  await fx.start('fifo');
  const { orderId, movements } = await packOrder(fx);
  const values = [];
  for (const movementId of movements) values.push(await fx.cost(movementId));
  expect(values).toEqual([3_333, 6_667]);
  expect((await fx.owner.query(p.order, { orderId })).lines[0].acceptedValue).toBe(10_000);
  expect(await fx.values(fx.beach, fx.pads)).toMatchObject({ quantity: 3, value: 10_000 });
});

it('writes nothing for anyone who never starts valuation', async () => {
  const fx = await setup();
  await twoOilReceipts(fx);
  await fx.move(fx.beach, fx.oil, -500, 'sale');
  await fx.opening(fx.beach, fx.mask, 4, 1_000);
  expect(await fx.t.run(ctx => ctx.db.query('stockValuationLayers').collect())).toEqual([]);
  expect(await fx.t.run(ctx => ctx.db.query('stockValues').collect())).toEqual([]);
  expect(await fx.owner.query(sv.overview, { branchId: fx.beach })).toMatchObject({ canRead: true, method: null, since: null, backfill: null });
});

it('keeps the extra reads of a sale small once valuation runs', async () => {
  const fx = await setup();
  const sell = (sourceKey: string) => fx.t.run(async ctx => {
    const budget = readBudget(ctx);
    const before = { ranges: budget.ranges, documents: budget.documents };
    await writeStockMovement(ctx, { branchId: fx.beach, variantId: fx.shampoo, delta: -1, kind: 'sale', actor: 'till', sourceKey });
    return { ranges: budget.ranges - before.ranges, documents: budget.documents - before.documents };
  });
  for (let index = 0; index < 4; index++) await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 + index });
  const off = await sell('sale-off');
  await fx.start('fifo');
  const on = await sell('sale-on');
  // Progress, the item's running total, its open rows (one here) and nothing else.
  expect(on.ranges - off.ranges).toBeLessThanOrEqual(3);
  expect(on.documents - off.documents).toBeLessThanOrEqual(3);
});

it('keeps the extra reads of an average sale small behind many older estimates: actual stock is read first', async () => {
  const fx = await setup();
  const sell = (sourceKey: string) => fx.t.run(async ctx => {
    const budget = readBudget(ctx);
    const before = { ranges: budget.ranges, documents: budget.documents };
    await writeStockMovement(ctx, { branchId: fx.beach, variantId: fx.shampoo, delta: -1, kind: 'sale', actor: 'till', sourceKey });
    return { ranges: budget.ranges - before.ranges, documents: budget.documents - before.documents };
  });
  await fx.receive(fx.beach, fx.shampoo, 1, { unitCost: 10_000 });
  await fx.move(fx.beach, fx.shampoo, -1, 'sale');
  // 30 estimates stay open, all older than the one priced receipt.
  for (let index = 0; index < 30; index++) await fx.receive(fx.beach, fx.shampoo, 1);
  await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
  const off = await sell('sale-off');
  await fx.start('average');
  expect((await fx.openRows(fx.beach, fx.shampoo)).filter(row => row.cost === 'estimated')).toHaveLength(30);
  const on = await sell('sale-on');
  // Progress, the item's running total, its actual open rows (one here) and the faded-share check's few oldest listed
  // rows: a fixed number of reads, however many estimates are open.
  expect(on.ranges - off.ranges).toBeLessThanOrEqual(4);
  expect(on.documents - off.documents).toBeLessThanOrEqual(7);
});

it('T11: the backfill writes the same rows and totals as live valuation, and starts oversized items at a missing cost', async () => {
  /** T1–T9's movements without the cost entries (they need valuation running), through their real commands. */
  async function history(fx: Fixture) {
    await twoOilReceipts(fx);
    await packOrder(fx);
    await fx.move(fx.beach, fx.oil, -1500, 'service_use');
    const transferId = await fx.owner.mutation(transfers.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'oil-to-town', lines: [{ variantId: fx.oil, quantity: 300 }],
    });
    await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    await fx.owner.mutation(transfers.receiveTransfer, { transferId, requestId: 'town-receives', lines: [{ lineId: line._id, quantity: 250 }] });
    await fx.owner.mutation(transfers.closeTransferShort, { transferId, requestId: 'close-short', reason: 'Leak', reviewed: [{ lineId: line._id, quantity: 50 }] });
    await fx.move(fx.town, fx.oil, -400, 'service_use');
    await fx.receive(fx.town, fx.oil, 1000, { unitCost: 60_000, pack: BOTTLE });
    await fx.receive(fx.town, fx.oil, 500, { pack: BOTTLE });
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 14_000 });
    const sale = await fx.move(fx.beach, fx.shampoo, -6, 'sale');
    await fx.move(fx.beach, fx.shampoo, 3, 'return', { originalMovementId: sale });
    const r1 = await fx.receive(fx.town, fx.shampoo, 10, { unitCost: 10_000 });
    await fx.owner.mutation(p.supplierReturn, { receiptLineId: r1.lineId, quantity: 4, outcome: 'credit_expected', reason: 'Damaged', operationKey: fx.key('return') });
    await fx.opening(fx.beach, fx.mask, 10);
    await fx.opening(fx.town, fx.mask, 6, 9_000);
    await fx.move(fx.beach, fx.mask, -2, 'sale');
  }
  for (const method of methods) {
    const live = await setup();
    await live.start(method);
    await history(live);
    const replayed = await setup();
    await history(replayed);
    await replayed.start(method);
    expect(await replayed.t.run(ctx => ctx.db.query('stockValuationBackfill').first())).toMatchObject({ state: 'done', variantsDone: 4, oversizedCount: 0 });
    const expected = await snapshot(live);
    expect(expected.rows.length).toBeGreaterThan(20);
    expect(await snapshot(replayed)).toEqual(expected);
  }

  // An item with more history than one backfill transaction holds starts from one missing row per branch.
  const fx = await setup();
  for (const delta of [5, 4, -2, 3]) await (delta > 0 ? fx.receive(fx.beach, fx.shampoo, delta, { unitCost: 10_000 }) : fx.move(fx.beach, fx.shampoo, delta, 'sale'));
  await fx.receive(fx.beach, fx.oil, 10, { unitCost: 45_000, pack: BOTTLE });
  // Older data whose balance doesn't match its movements starts the same way instead of stopping the backfill.
  await fx.move(fx.town, fx.mask, 3, 'adjust');
  await fx.t.run(async ctx => {
    const level = (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', fx.mask).eq('branchId', fx.town)).unique())!;
    await ctx.db.patch(level._id, { onHand: 7 });
  });
  const view = await fx.owner.query(sv.overview, { branchId: fx.beach });
  if (!view.canRead) throw new Error('The owner reads costs');
  await fx.owner.mutation(sv.start, { method: 'fifo', reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'oversized' });
  await fx.t.mutation(internal.commerce.stockValuation.backfill, { maxMovements: 3 });
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await fx.t.run(ctx => ctx.db.query('stockValuationBackfill').first())).toMatchObject({ state: 'done', oversizedCount: 2 });
  expect((await fx.t.run(ctx => ctx.db.query('stockValuationOversized').collect())).map(row => [row.variantId, row.reason]))
    .toEqual([[fx.shampoo, 'history'], [fx.mask, 'mismatch']]);
  // A seed is a balance, not a movement: kind opening, source seed, no movement.
  expect((await fx.openRows(fx.beach, fx.shampoo)).map(row => [row.kind, row.source, row.movementId, row.remainingQty, row.cost]))
    .toEqual([['opening', 'seed', undefined, 10, 'missing']]);
  expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 0, missingQty: 10, needsCost: true });
  expect(await fx.values(fx.town, fx.mask)).toMatchObject({ quantity: 7, value: 0, missingQty: 7, needsCost: true });
  expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 10, value: 450, needsCost: false });
  const needs = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 10, cursor: null } });
  expect(needs.page.map(row => [row.sku, row.remainingQty, row.cost])).toEqual([['SHA-1', 10, 'missing']]);
  const everywhere = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, allBranches: true, paginationOpts: { numItems: 10, cursor: null } });
  expect(everywhere.page.map(row => [row.branchName, row.sku, row.remainingQty]).sort()).toEqual([['beach-shop', 'SHA-1', 10], ['town-shop', 'MASK-1', 7]]);
  expect(await fx.owner.query(sv.overview, { branchId: fx.beach })).toMatchObject({ backfill: { state: 'done', oversized: 2 } });
});

describe('a customer return reverses its own sale at that sale\'s own current cost', () => {
  it.each(methods)('%s: units still in the sale\'s deficit cancel it at its estimate, so a later fill re-costs only units that left', async method => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.mask, 1, { unitCost: 795 });
    await fx.move(fx.beach, fx.mask, -1, 'sale');
    const saleA = await fx.move(fx.beach, fx.mask, -3, 'sale');
    const saleB = await fx.move(fx.beach, fx.mask, -3, 'sale');
    // Two of B's units never left: they cancel its deficit at B's own estimate (795 a unit), with no correction, and
    // fill nothing of A's.
    const first = await fx.move(fx.beach, fx.mask, 2, 'return', { originalMovementId: saleB });
    expect((await fx.rows(first)).map(row => [row.source, row.cost, row.quantity, row.value, row.remainingQty])).toEqual([['cancel', 'estimated', 2, 1_590, 0]]);
    expect((await fx.rows(saleB)).map(row => [row.source, row.remainingQty, row.remainingValue, row.open])).toEqual([['deficit', -1, -795, true]]);
    expect((await fx.rows(saleA)).map(row => [row.source, row.remainingQty, row.open])).toEqual([['deficit', -3, true]]);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: -4, value: -3_180 });
    // 4 at 100 fill A's 3 and B's last unit: A costs 300, B 1,690 (the 1,590 that came back and its last unit's 100).
    await fx.receive(fx.beach, fx.mask, 4, { unitCost: 100 });
    expect([await fx.cost(saleA), await fx.cost(saleB)]).toEqual([-300, -1_690]);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 0, value: 0 });
    // B's last unit comes back at what is left of its cost: 1,690 − 1,590 (before, 300 − 1,590: worth −1,290).
    const last = await fx.move(fx.beach, fx.mask, 1, 'return', { originalMovementId: saleB });
    expect((await fx.rows(last)).map(row => [row.source, row.cost, row.quantity, row.value, row.remainingQty, row.remainingValue]))
      .toEqual([['original', 'actual', 1, 100, 1, 100]]);
    expect(await fx.cost(saleB) + await fx.cost(first) + await fx.cost(last)).toBe(0);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 1, value: 100, needsCost: false });
  });

  it.each(methods)('%s: after the deficit cancels, the rest come back at their share of what is left, never below zero', async method => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.mask, 1, { unitCost: 795 });
    await fx.move(fx.beach, fx.mask, -1, 'sale');
    await fx.receive(fx.beach, fx.mask, 2, { unitCost: 0 });
    // 2 leave from stock at 0, 3 into a deficit at 795 a unit.
    const sale = await fx.move(fx.beach, fx.mask, -5, 'sale');
    expect(await fx.cost(sale)).toBe(-2_385);
    // 3 of the 4 cancel the deficit; the fourth is one of the 2 that left at 0 (before, 4 of 5 at 2,385 came back at
    // 1,908 and filled the deficit at that, so the last unit came back at 1,431 − 1,908: worth −477).
    const back = await fx.move(fx.beach, fx.mask, 4, 'return', { originalMovementId: sale });
    expect((await fx.rows(back)).map(row => [row.source, row.cost, row.quantity, row.value])).toEqual([['cancel', 'estimated', 3, 2_385], ['original', 'actual', 1, 0]]);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 1, value: 0 });
    await fx.move(fx.beach, fx.mask, -1, 'sale');
    const last = await fx.move(fx.beach, fx.mask, 1, 'return', { originalMovementId: sale });
    expect((await fx.rows(last)).map(row => [row.source, row.cost, row.value])).toEqual([['original', 'actual', 0]]);
    expect(await fx.cost(sale) + await fx.cost(back) + await fx.cost(last)).toBe(0);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 1, value: 0 });
  });

  it.each(methods)('%s: undoing such a return leaves from what it put into stock, not from the units that cancelled the deficit', async method => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.mask, 1, { unitCost: 795 });
    await fx.move(fx.beach, fx.mask, -1, 'sale');
    await fx.receive(fx.beach, fx.mask, 2, { unitCost: 0 });
    const sale = await fx.move(fx.beach, fx.mask, -5, 'sale');
    const back = await fx.move(fx.beach, fx.mask, 4, 'return', { originalMovementId: sale });
    await fx.receive(fx.beach, fx.mask, 1, { unitCost: 500 });
    // The unit that went into stock came back at 0: undoing one unit takes it at that, not at the 795 estimate.
    const undo = await fx.move(fx.beach, fx.mask, -1, 'correction', { originalMovementId: back });
    expect(await fx.cost(undo)).toBe(0);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 1, value: 500 });
  });

  it.each(methods)('%s: undoing a return ends where the history without it does: units that only cancelled the deficit leave like any issue', async method => {
    // 1: of 3 sold from 2 on hand, 1 comes back (cancelling the deficit), 4 at 300 come in, and the return is undone.
    // 2: of 5 sold from 3 on hand, all 5 come back (2 cancel, 3 into stock), 10 at 500 come in, and all 5 are undone.
    const cases = [
      { onHand: 2, sold: 3, returned: 1, later: 4, price: 300, ends: { quantity: 3, value: 900 } },
      { onHand: 3, sold: 5, returned: 5, later: 10, price: 500, ends: { quantity: 8, value: 4_000 } },
    ];
    for (const item of cases) {
      const run = async (undone: boolean) => {
        const fx = await setup();
        await fx.start(method);
        await fx.receive(fx.beach, fx.mask, item.onHand, { unitCost: 100 });
        const sale = await fx.move(fx.beach, fx.mask, -item.sold, 'sale');
        const back = undone ? await fx.move(fx.beach, fx.mask, item.returned, 'return', { originalMovementId: sale }) : null;
        await fx.receive(fx.beach, fx.mask, item.later, { unitCost: item.price });
        if (back) await fx.move(fx.beach, fx.mask, -item.returned, 'correction', { originalMovementId: back });
        return { fx, back };
      };
      const twin = await run(false);
      expect(await twin.fx.values(twin.fx.beach, twin.fx.mask)).toMatchObject(item.ends);
      const { fx, back } = await run(true);
      // Before, moving average took the cancelled units back at their estimate (100): 1,100 and 4,800.
      expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ ...item.ends, needsCost: false });
      // The row that cancelled the deficit holds no units and no share, so it never lists.
      const [cancel] = await fx.rows(back!);
      expect([cancel.source, cancel.remainingQty, cancel.averageUnits, cancel.listed]).toEqual(['cancel', 0, undefined, false]);
    }
  });

  it.each(methods)('%s: a sale filled by 150 deliveries comes back at all of its cost, every row of it read', async method => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.mask, 1, { unitCost: 100 });
    await fx.move(fx.beach, fx.mask, -1, 'sale');
    // 150 into a deficit, then deliveries of one at 100, 101, … 249: a correction on the sale for each.
    const sale = await fx.move(fx.beach, fx.mask, -150, 'sale');
    for (let batch = 0; batch < 3; batch++) {
      await fx.t.run(async ctx => {
        for (let index = 0; index < 50; index++) {
          const unit = 100 + batch * 50 + index;
          await writeStockMovement(ctx, {
            branchId: fx.beach, variantId: fx.mask, delta: 1, kind: 'direct_receipt', actor: 'test', sourceKey: `delivery-${unit}`, cost: { value: unit },
          });
        }
      });
    }
    expect([(await fx.rows(sale)).length, await fx.cost(sale)]).toEqual([151, -26_175]);
    // Its first 100 rows alone once priced the return.
    const back = await fx.move(fx.beach, fx.mask, 150, 'return', { originalMovementId: sale });
    expect((await fx.rows(back)).map(row => [row.source, row.quantity, row.value])).toEqual([['original', 150, 26_175]]);
    expect(await fx.cost(sale) + await fx.cost(back)).toBe(0);
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 150, value: 26_175 });
  });
});

describe('the backfill checks its replay before it writes', () => {
  it.each(methods)('%s: values an item from its history after a customer return cancelled its sale\'s deficit, as live valuation did', async method => {
    /**
     * Sale B's return of 2 cancels its own deficit at B's estimate. The receipt at 100 then fills the older sale A's
     * deficit and B's last unit, and B's last unit comes back at what is left of B's cost: 100. Before a return cancelled
     * its sale's deficit, that unit came back at 300 − 1,590, and the backfill set the item aside rather than carry it.
     */
    async function history(fx: Fixture) {
      await fx.receive(fx.beach, fx.mask, 1, { unitCost: 795 });
      await fx.move(fx.beach, fx.mask, -1, 'sale');
      await fx.move(fx.beach, fx.mask, -3, 'sale');
      const saleB = await fx.move(fx.beach, fx.mask, -3, 'sale');
      await fx.move(fx.beach, fx.mask, 2, 'return', { originalMovementId: saleB });
      await fx.receive(fx.beach, fx.mask, 4, { unitCost: 100 });
      await fx.receive(fx.beach, fx.mask, 5, { unitCost: 1_000 });
      return fx.move(fx.beach, fx.mask, 1, 'return', { originalMovementId: saleB });
    }
    const live = await setup();
    await live.start(method);
    const lastReturn = await history(live);
    expect((await live.rows(lastReturn)).map(row => [row.source, row.cost, row.remainingQty, row.remainingValue])).toEqual([['original', 'actual', 1, 100]]);
    expect(await live.values(live.beach, live.mask)).toMatchObject({ quantity: 6, value: 5_100 });
    const replayed = await setup();
    await history(replayed);
    await replayed.start(method);
    expect(await replayed.t.run(ctx => ctx.db.query('stockValuationBackfill').first())).toMatchObject({ state: 'done', oversizedCount: 0 });
    expect(await snapshot(replayed)).toEqual(await snapshot(live));
  });

  it('sets an item aside when its rows do not add up to its total, or an estimate that counts is off the list', async () => {
    const fx = await setup();
    // Before valuation starts the ledger writes no cost rows: each item's history is replayed here as the backfill does.
    const priced = new Set<Id<'stockMovements'>>();
    for (const variantId of [fx.mask, fx.shampoo]) {
      priced.add(await fx.move(fx.beach, variantId, 4, 'direct_receipt'));
      const unpriced = await fx.move(fx.beach, variantId, 2, 'direct_receipt');
      await fx.move(fx.beach, variantId, -1, 'sale');
      // The shampoo's unpriced receipt then goes back to the supplier: its row closes with a share of 2 × 5/6 − 2.
      if (variantId === fx.shampoo) await fx.move(fx.beach, variantId, -2, 'supplier_return', { originalMovementId: unpriced });
    }
    const results = await fx.t.run(async ctx => {
      const replay = async (variantId: Id<'productVariants'>) => {
        const movements = await ctx.db.query('stockMovements').withIndex('by_variantId_and_createdAt', q => q.eq('variantId', variantId)).collect();
        const levels = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId)).collect();
        const store = memoryStore(ctx, variantId, 'average', movements);
        for (const movement of movements) await valueMovement(store, 'average', movement, priced.has(movement._id) ? { cost: { value: 4_000 } } : {});
        return { store, values: await store.values(fx.beach), matches: () => replayMatches(store, levels, 'average') };
      };
      const verdicts: boolean[] = [];
      verdicts.push((await replay(fx.mask)).matches());
      // A total moved without a row of its own: under moving average no other check sees it.
      const unrecorded = await replay(fx.mask);
      unrecorded.values.value += 1;
      verdicts.push(unrecorded.matches());
      // The unpriced receipt's estimate still has its share of the average, but is taken off the list (and its counts).
      const unlisted = await replay(fx.mask);
      const [estimate] = unlisted.store.allListed(fx.beach);
      await unlisted.store.patch(estimate, { listed: false });
      unlisted.values.estimatedRows -= 1;
      unlisted.values.estimatedQty -= estimate.remainingQty;
      verdicts.push(unlisted.matches());
      // The same for a row that is closed (its units went back to the supplier) while its share still counts.
      verdicts.push((await replay(fx.shampoo)).matches());
      const returned = await replay(fx.shampoo);
      const [closed] = returned.store.allListed(fx.beach);
      await returned.store.patch(closed, { listed: false });
      returned.values.estimatedRows -= 1;
      verdicts.push(returned.matches());
      return { verdicts, closed: [closed.open, closed.remainingQty, closed.cost, closed.averageUnits] };
    });
    expect(results.closed).toEqual([false, 0, 'estimated', expect.closeTo(-1 / 3, 6)]);
    expect(results.verdicts).toEqual([true, false, false, true, false]);
  });
});

it('T12: only the owner starts valuation, the method locks, and only cost readers of the branch see costs', async () => {
  const fx = await setup();
  const view = await fx.owner.query(sv.overview, { branchId: fx.beach });
  if (!view.canRead) throw new Error('The owner reads costs');
  const startArgs = { method: 'fifo' as const, reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'first-start' };
  await expect(fx.as('lead').mutation(sv.start, startArgs)).rejects.toThrow();
  const started = await fx.owner.mutation(sv.start, startArgs);
  expect(started).toMatchObject({ method: 'fifo', startedAt: expect.any(Number) });
  // The same start retried replays; any other start is refused.
  expect(await fx.owner.mutation(sv.start, startArgs)).toEqual(started);
  expect(await code(fx.owner.mutation(sv.start, { ...startArgs, method: 'average', key: 'second-start' }))).toBe('STOCK_COSTING_LOCKED');
  expect(await code(fx.owner.mutation(sv.start, { ...startArgs, key: 'third-start' }))).toBe('STOCK_COSTING_LOCKED');
  await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await fx.owner.query(sv.overview, { branchId: fx.beach })).toMatchObject({ canRead: true, method: 'fifo', since: started.startedAt, backfill: { state: 'done' } });

  // Cashiers and receivers see no costs; a stock lead only at their own branch; All branches is the owner's.
  for (const name of ['cashier', 'receiver']) {
    expect(await fx.as(name).query(sv.overview, { branchId: fx.beach })).toEqual({ canRead: false, isOwner: false });
    expect(await code(totalsOf(fx.as(name), { branchId: fx.beach }))).toBe('STOCK_FORBIDDEN');
  }
  const lead = fx.as('lead');
  await expect(totalsOf(lead, { branchId: fx.town })).resolves.toMatchObject({ value: 0, items: 0, inTransit: null });
  expect(await code(totalsOf(lead, { branchId: fx.beach }))).toBe('STOCK_FORBIDDEN');
  expect(await code(lead.query(sv.listItems, { branchId: fx.town, allBranches: true, paginationOpts: { numItems: 5, cursor: null } }))).toBe('STOCK_FORBIDDEN');
  expect(await code(lead.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 5, cursor: null } }))).toBe('STOCK_FORBIDDEN');

  // The settings history shows the start with its reason.
  const settingsId = (await fx.t.run(ctx => ctx.db.query('commerceSettings').first()))!._id;
  const history = await fx.owner.query(api.commerce.history.staffPage, { target: { targetType: 'settings', targetId: settingsId }, paginationOpts: { numItems: 5, cursor: null } });
  expect(history.page).toHaveLength(1);
  expect(JSON.stringify(history.page[0])).toContain('Accountant confirmed');
  // ... under its own label, not a generic update.
  expect(history.page[0].fact).toEqual({ key: 'valuationStarted', args: { method: 'fifo' } });
  // The adjustment audit keeps the method, when and by whom (not the change list itself).
  const audit = await fx.t.run(ctx => ctx.db.query('commerceAdjustments').collect());
  expect(audit.map(row => row.after)).toEqual([{ stockCosting: { method: 'fifo', startedAt: started.startedAt, startedBy: OWNER, changes: 0, changeTo: null, changeEffectiveAt: null } }]);
});

it('records an approved method change for the start of a month, then merges each item at the effective date', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await twoOilReceipts(fx);
  const now = Date.now();
  const today = resortLocalParts(now).date;
  const [year, month] = today.split('-').map(Number);
  const nextMonth = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`;
  const change = { ownerEmail: OWNER, to: 'average' as const, effectiveAt: resortMidnight(nextMonth), approvalRef: 'RD-2026-001', reason: 'Approved by the Revenue Department' };
  expect(await code(fx.t.mutation(internal.commerce.stockValuation.changeMethod, { ...change, effectiveAt: resortMidnight(resortTodayIso()) + 3_600_000 }))).toBe('INVALID_EFFECTIVE_DATE');
  expect(await code(fx.t.mutation(internal.commerce.stockValuation.changeMethod, { ...change, ownerEmail: 'lead@example.com' }))).toBe('STOCK_FORBIDDEN');
  await fx.t.mutation(internal.commerce.stockValuation.changeMethod, change);
  expect(await code(fx.t.mutation(internal.commerce.stockValuation.changeMethod, { ...change, approvalRef: 'RD-2026-002' }))).toBe('STOCK_COSTING_CHANGE_PENDING');
  // The settings history words the change by its method and date, the start before it.
  const settingsId = (await fx.t.run(ctx => ctx.db.query('commerceSettings').first()))!._id;
  const history = await fx.owner.query(api.commerce.history.staffPage, { target: { targetType: 'settings', targetId: settingsId }, paginationOpts: { numItems: 5, cursor: null } });
  expect(history.page.map(entry => entry.fact)).toEqual([
    { key: 'valuationMethodChanged', args: { method: 'average', date: change.effectiveAt } },
    { key: 'valuationStarted', args: { method: 'fifo' } },
  ]);
  expect(await fx.owner.query(sv.overview, { branchId: fx.beach })).toMatchObject({ method: 'fifo', pendingChange: { to: 'average', effectiveAt: change.effectiveAt } });

  // The effective date arrives: the scheduled merge turns the item's open rows into one average row, value unchanged.
  await fx.t.run(async ctx => {
    const settings = (await ctx.db.query('commerceSettings').first())!;
    await ctx.db.patch(settings._id, { stockCosting: { ...settings.stockCosting!, changes: settings.stockCosting!.changes!.map(item => ({ ...item, effectiveAt: now - 1 })) } });
  });
  await fx.t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
  expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 3000, value: 142_000, method: 'average' });
  expect((await fx.openRows(fx.beach, fx.oil)).map(row => [row.source, row.remainingQty, row.remainingValue])).toEqual([['merge', 3000, 142_000]]);
  const use = await fx.move(fx.beach, fx.oil, -1500, 'service_use');
  expect(await fx.cost(use)).toBe(-71_000);
});

it('a method change cancelled before it starts (Ask AI undo) leaves every item on its method: the merge does nothing', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await twoOilReceipts(fx);
  const today = resortLocalParts(Date.now()).date;
  const [year, month] = today.split('-').map(Number);
  const nextMonth = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`;
  const approvalRef = 'RD-2026-077';
  const card = await fx.owner.mutation(api.concierge.staffTasks.changes.prepare, {
    request: { kind: 'change_cost_method', args: { method: 'average', startDate: nextMonth, approvalRef, reason: 'Approved' } },
  });
  await fx.owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId: card.changeId, typed: approvalRef });
  const undo = await fx.owner.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId: card.changeId });
  expect(await fx.owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId: undo.changeId })).toMatchObject({ status: 'confirmed' });
  const before = { values: await fx.values(fx.beach, fx.oil), rows: await fx.openRows(fx.beach, fx.oil) };
  expect(before.values).toMatchObject({ method: 'fifo' });
  // The start date comes and a merge runs anyway (one scheduled before the job id was kept): nothing moves.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(resortMidnight(nextMonth) + 60_000);
  try {
    await fx.t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
  } finally {
    clock.mockRestore();
  }
  expect(await fx.values(fx.beach, fx.oil)).toEqual(before.values);
  expect(await fx.openRows(fx.beach, fx.oil)).toEqual(before.rows);
  expect(await fx.owner.query(sv.overview, { branchId: fx.beach })).toMatchObject({ method: 'fifo', pendingChange: null });
});

it('values a real checkout sale once valuation runs, and a retried settle adds nothing', async () => {
  const fx = await setup();
  await fx.start('average');
  await fx.receive(fx.beach, fx.shampoo, 4, { unitCost: 10_000 });
  const { tillId } = await fx.owner.mutation(api.commerce.tills.acknowledge, { deviceKey: 'valuation-payment-device-01' });
  const load = { tillId, deviceKey: 'valuation-payment-device-01' };
  const { orderId } = await fx.owner.mutation(api.pos.retail.add, { branchId: fx.beach, variantId: fx.shampoo, quantity: 3, expectedPrice: 30000, clientKey: 'valuation-sale-line' });
  const order = (await fx.t.run(ctx => ctx.db.get(orderId)))!;
  const opened = await fx.owner.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
    orderId, tillId, tabKey: 'valuation-tab-position', load, clientKey: 'valuation-sale-payment', expectedRevision: order.revision, expectedDue: order.due,
    businessDate: resortTodayIso(), customers: [], vouchers: [], legs: [{ key: 'card', method: 'card', amount: order.due }],
  });
  if (opened.status !== 'ready') throw new Error(JSON.stringify(opened));
  const attempt = { attemptId: opened.attempt.attemptId, ownerRevision: opened.attempt.ownerRevision, tillId, tabKey: 'valuation-tab-position' };
  await fx.owner.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: 'card' });
  await fx.owner.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, { ...attempt, legKey: 'card', outcome: 'taken' });
  await expect(fx.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ status: 'settled', replayed: false });
  const count = () => fx.t.run(async ctx => (await ctx.db.query('stockValuationLayers').collect()).length);
  const rowsAfterSale = await count();
  await expect(fx.owner.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt)).resolves.toMatchObject({ replayed: true });
  expect(await count()).toBe(rowsAfterSale);
  const sale = (await fx.t.run(ctx => ctx.db.query('stockMovements').withIndex('by_branch_and_date', q => q.eq('branchId', fx.beach)).collect())).find(row => row.kind === 'sale')!;
  expect(await fx.cost(sale._id)).toBe(-30_000);
  expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 1, value: 10_000 });
});

it('lists items with their flags and totals for the branch, and every branch for the owner', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await twoOilReceipts(fx);
  await fx.opening(fx.town, fx.mask, 6);
  await fx.move(fx.town, fx.shampoo, -2, 'sale');
  const page = { paginationOpts: { numItems: 10, cursor: null } };
  expect(await totalsOf(fx.owner, { branchId: fx.town })).toEqual({ value: 0, items: 1, needsCost: 1, belowZero: 1, inTransit: null });
  expect(await totalsOf(fx.owner, { branchId: fx.beach, allBranches: true })).toEqual({
    value: 142_000, items: 2, needsCost: 1, belowZero: 1, inTransit: { value: 0 },
  });
  const town = await fx.owner.query(sv.listItems, { branchId: fx.town, ...page });
  expect(town.page.map(row => [row.sku, row.quantity, row.value, row.missingQty]).sort()).toEqual([['MASK-1', 6, 0, 6], ['SHA-1', -2, 0, 0]]);
  expect((await fx.owner.query(sv.listItems, { branchId: fx.town, flag: 'belowZero', ...page })).page.map(row => row.sku)).toEqual(['SHA-1']);
  expect((await fx.owner.query(sv.listItems, { branchId: fx.town, flag: 'needsCost', ...page })).page.map(row => row.sku)).toEqual(['MASK-1']);
  const everywhere = await fx.owner.query(sv.listItems, { branchId: fx.beach, allBranches: true, ...page });
  expect(everywhere.page.map(row => [row.branchName, row.sku]).sort()).toEqual([['beach-shop', 'OIL-1'], ['town-shop', 'MASK-1'], ['town-shop', 'SHA-1']]);
  const found = await fx.owner.query(sv.listItems, { branchId: fx.beach, search: 'oil', ...page });
  expect(found.page).toEqual([expect.objectContaining({ sku: 'OIL-1', stockUnit: 'ml', purchasePack: BOTTLE, quantity: 3000, value: 142_000 })]);
});

describe('balance rows (seed and merge) belong to no movement', () => {
  it('proof A: a cost entered on a merged row leaves the sale that triggered the merge alone', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    const tbc = await fx.receive(fx.beach, fx.shampoo, 5);
    expect(await fx.rows(tbc.movementId)).toEqual([expect.objectContaining({ value: 50_000, cost: 'estimated' })]);
    await switchMethod(fx, 'average');
    const sale = await fx.move(fx.beach, fx.shampoo, -2, 'sale');
    expect(await fx.cost(sale)).toBe(-20_000);
    // The merge wrote two balance rows: kind opening, source merge, no movement.
    const merged = (await fx.openRows(fx.beach, fx.shampoo)).filter(row => row.source === 'merge');
    expect(merged.map(row => [row.kind, row.movementId, row.cost, row.remainingQty, row.remainingValue]))
      .toEqual([['opening', undefined, 'actual', 3, 30_000], ['opening', undefined, 'estimated', 5, 50_000]]);
    const needs = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 10, cursor: null } });
    expect(needs.page).toEqual([expect.objectContaining({ layerId: merged[1]._id, balance: 'merge', kind: 'opening' })]);
    // 4,000 more per unit on the 5 merged units, of which the sale took a fifth of every unit's share: +16,000.
    expect(await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: merged[1]._id, unitCost: 14_000, per: 'unit', reason: 'Invoice' }))
      .toEqual({ revaluation: 16_000, units: 5 });
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale })).toEqual({ value: -20_000, cost: 'estimated', inTransit: false });
    const back = await fx.move(fx.beach, fx.shampoo, 2, 'return', { originalMovementId: sale });
    expect(await fx.cost(back)).toBe(20_000);
    // The returned units come back at the sale's own cost and flag, so they wait under Needs a cost.
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 116_000, estimatedQty: 2 });
    const [returned] = await fx.rows(back);
    await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: returned._id, unitCost: 12_000, per: 'unit', reason: 'Average at the time' });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 120_000, needsCost: false });
  });

  it('proof B: a seeded balance is no movement, so its cost moves no sale and a return takes the current cost', async () => {
    const fx = await setup();
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    const sale = await fx.move(fx.beach, fx.shampoo, -2, 'sale');
    const view = await fx.owner.query(sv.overview, { branchId: fx.beach });
    if (!view.canRead) throw new Error('The owner reads costs');
    await fx.owner.mutation(sv.start, { method: 'fifo', reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'proof-b' });
    await fx.t.mutation(internal.commerce.stockValuation.backfill, { maxMovements: 1 });
    await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
    const [seedRow] = await fx.openRows(fx.beach, fx.shampoo);
    expect(seedRow).toMatchObject({ kind: 'opening', source: 'seed', remainingQty: 3, remainingValue: 0, cost: 'missing' });
    expect(seedRow.movementId).toBeUndefined();
    expect(await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: seedRow._id, unitCost: 10_000, per: 'unit', reason: 'Invoice' }))
      .toEqual({ revaluation: 30_000, units: 3 });
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale })).toBeNull();
    const back = await fx.move(fx.beach, fx.shampoo, 1, 'return', { originalMovementId: sale });
    expect((await fx.rows(back)).map(row => [row.value, row.cost, row.source])).toEqual([[10_000, 'estimated', 'current']]);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 4, value: 40_000 });
  });

  it('proof C: entering a cost on a merged missing row changes the item, not the sale that merged it', async () => {
    const fx = await setup();
    await fx.start('fifo');
    await fx.opening(fx.beach, fx.mask, 10);
    await fx.move(fx.beach, fx.mask, 5, 'adjust', { cost: { value: 2_500 } });
    await switchMethod(fx, 'average');
    const sale = await fx.move(fx.beach, fx.mask, -3, 'sale');
    const before = await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale });
    expect(before).toEqual({ value: -500, cost: 'missing', inTransit: false });
    const missing = (await fx.openRows(fx.beach, fx.mask)).find(row => row.source === 'merge' && row.cost === 'missing')!;
    expect(missing).toMatchObject({ remainingQty: 10, remainingValue: 0, kind: 'opening' });
    // Re-running the average with 300 a unit: 5,500 for 15 units, 3 sold, 12 left at 4,400.
    await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: missing._id, unitCost: 300, per: 'unit', reason: 'Invoice' });
    expect(await fx.values(fx.beach, fx.mask)).toMatchObject({ quantity: 12, value: 4_400, needsCost: false });
    expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: sale })).toEqual(before);
  });

  it('seeds stock still in transit as a transit row, received at the other branch as needing a cost', async () => {
    const fx = await setup();
    await fx.receive(fx.beach, fx.oil, 1000, { unitCost: 45_000, pack: BOTTLE });
    await fx.move(fx.beach, fx.oil, -100, 'service_use');
    const transferId = await fx.owner.mutation(transfers.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'seed-transit', lines: [{ variantId: fx.oil, quantity: 400 }],
    });
    await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    const view = await fx.owner.query(sv.overview, { branchId: fx.beach });
    if (!view.canRead) throw new Error('The owner reads costs');
    await fx.owner.mutation(sv.start, { method: 'fifo', reason: 'Accountant confirmed', settingsRevision: view.settingsRevision, key: 'seed-transit' });
    await fx.t.mutation(internal.commerce.stockValuation.backfill, { maxMovements: 1 });
    await fx.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await fx.openTransit()).map(row => [row.source, row.kind, row.branchId, row.transferLineId, row.remainingQty, row.cost]))
      .toEqual([['seed', 'opening', fx.beach, line._id, 400, 'missing']]);
    expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 500, missingQty: 500 });
    await fx.owner.mutation(transfers.receiveTransfer, { transferId, requestId: 'seed-transit-in', lines: [{ lineId: line._id, quantity: 400 }] });
    expect(await fx.openTransit()).toEqual([]);
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 400, value: 0, missingQty: 400, needsCost: true });
    const needs = await fx.owner.query(sv.listNeedsCost, { branchId: fx.town, paginationOpts: { numItems: 10, cursor: null } });
    expect(needs.page.map(row => [row.kind, row.remainingQty, row.cost])).toEqual([['transfer_in', 400, 'missing']]);
  });
});

describe('method merges and moving-average revaluation', () => {
  it('B-M2: an average to FIFO merge shares the total by quantity, never leaving a row below zero', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const tbc = await fx.receive(fx.beach, fx.shampoo, 10);
    expect(await fx.rows(tbc.movementId)).toEqual([expect.objectContaining({ value: 1_000, cost: 'estimated' })]);
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 1_000 });
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 20, value: 8_000 });
    await switchMethod(fx, 'fifo');
    await fx.t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
    expect((await fx.openRows(fx.beach, fx.shampoo)).map(row => [row.source, row.cost, row.remainingQty, row.remainingValue]))
      .toEqual([['merge', 'actual', 10, 4_000], ['merge', 'estimated', 10, 4_000]]);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 20, value: 8_000, estimatedQty: 10, method: 'fifo' });
  });

  // Average: A 10 at 100, B 10 at 300, C 10 to be confirmed (estimated at the average, 2,000). All of B goes back to
  // the supplier and 10 are sold, leaving 10 worth 1,500. A cost for C moves the value by the change per unit × C's
  // units still blended in (half of them after the sale), which is what re-running the average with that cost gives.
  it.each([[0, 500], [100, 1_000], [200, 1_500]])('B-M3: entering %i a unit for the estimated row leaves %i', async (unitCost, value) => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.town, fx.shampoo, 10, { unitCost: 100 });
    const b = await fx.receive(fx.town, fx.shampoo, 10, { unitCost: 300 });
    const c = await fx.receive(fx.town, fx.shampoo, 10);
    await fx.owner.mutation(p.supplierReturn, { receiptLineId: b.lineId, quantity: 10, outcome: 'credit_expected', reason: 'Wrong item', operationKey: fx.key('return') });
    await fx.move(fx.town, fx.shampoo, -10, 'sale');
    expect(await fx.values(fx.town, fx.shampoo)).toMatchObject({ quantity: 10, value: 1_500 });
    const [row] = await fx.rows(c.movementId);
    expect(row).toMatchObject({ remainingQty: 10, remainingValue: 2_000, cost: 'estimated' });
    await fx.owner.mutation(sv.enterCost, { branchId: fx.town, layerId: row._id, unitCost, per: 'unit', reason: 'Invoice' });
    expect(await fx.values(fx.town, fx.shampoo)).toMatchObject({ quantity: 10, value, needsCost: false });
  });
});

describe.each(methods)('%s cost details', method => {
  const fifo = method === 'fifo';

  it('m2: a supplier return after an entered cost leaves at the entered cost', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.town, fx.oil, 100, { unitCost: 45_000, pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -100, 'service_use');
    const tbc = await fx.receive(fx.town, fx.oil, 1000, { pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -400, 'service_use');
    const [row] = await fx.rows(tbc.movementId);
    await fx.owner.mutation(sv.enterCost, { branchId: fx.town, layerId: row._id, unitCost: 50_000, per: 'pack', reason: 'Invoice arrived' });
    const out = await fx.move(fx.town, fx.oil, -400, 'supplier_return', { originalMovementId: tbc.movementId });
    expect((await fx.rows(out)).map(item => [item.value, item.source])).toEqual([[-20_000, 'original']]);
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 200, value: 10_000 });
  });

  it('m3: a deficit is estimated at the last actual cost taken (FIFO) or the last average (average)', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 150 });
    const sale = await fx.move(fx.beach, fx.shampoo, -25, 'sale');
    expect((await fx.rows(sale)).map(row => [row.source, row.quantity, row.value])).toEqual([
      ['method', -20, -2_500], ['deficit', -5, fifo ? -750 : -625],
    ]);
  });

  it('m4: a transfer carries each cost quality it took into its own transit row, and back out at the other branch', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    await fx.receive(fx.beach, fx.shampoo, 5);
    const transferId = await fx.owner.mutation(transfers.createTransfer, {
      originId: fx.beach, destinationId: fx.town, requestId: 'mixed', lines: [{ variantId: fx.shampoo, quantity: 8 }],
    });
    await fx.owner.mutation(transfers.sendTransfer, { transferId, revision: 0 });
    // FIFO sends 5 actual and 3 estimated units; under average every unit carries the one blended cost, estimated.
    expect((await fx.openTransit()).map(row => [row.cost, row.remainingQty, row.remainingValue]))
      .toEqual(fifo ? [['actual', 5, 50_000], ['estimated', 3, 30_000]] : [['estimated', 8, 80_000]]);
    const line = (await fx.t.run(ctx => ctx.db.query('stockTransferLines').withIndex('by_transferId', q => q.eq('transferId', transferId)).first()))!;
    await fx.owner.mutation(transfers.receiveTransfer, { transferId, requestId: 'mixed-in', lines: [{ lineId: line._id, quantity: 8 }] });
    expect(await fx.values(fx.town, fx.shampoo)).toMatchObject({ quantity: 8, value: 80_000, estimatedQty: fifo ? 3 : 8 });
  });

  it('R6: a supplier return of a priced receipt whose row is used up leaves at the cost entered for it', async () => {
    const fx = await setup();
    await fx.start(method);
    await fx.receive(fx.town, fx.oil, 100, { unitCost: 45_000, pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -100, 'service_use');
    const tbc = await fx.receive(fx.town, fx.oil, 1000, { pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -400, 'service_use');
    const [row] = await fx.rows(tbc.movementId);
    await fx.owner.mutation(sv.enterCost, { branchId: fx.town, layerId: row._id, unitCost: 50_000, per: 'pack', reason: 'Invoice arrived' });
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 600, value: 30_000 });
    await fx.receive(fx.town, fx.oil, 1000, { unitCost: 50_000, pack: BOTTLE });
    await fx.move(fx.town, fx.oil, -600, 'service_use');
    // The entered cost is kept over the row's whole receipt.
    expect((await fx.rows(tbc.movementId))[0]).toMatchObject({ remainingQty: 0, costNow: { value: 50_000, quantity: 1000 } });
    // ฿500.00 a bottle is 10,000 for 200 ml, not the 9,000 its estimate of ฿450.00 a bottle came in at.
    const out = await fx.move(fx.town, fx.oil, -200, 'supplier_return', { originalMovementId: tbc.movementId });
    expect(await fx.cost(out)).toBe(-10_000);
    expect(await fx.values(fx.town, fx.oil)).toMatchObject({ quantity: 800, value: 40_000 });
    await invariants(fx);
  });

  it('a supplier return whose receipt row is already used up leaves by the method, not as the original', async () => {
    const fx = await setup();
    await fx.start(method);
    const r1 = await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 14_000 });
    await fx.move(fx.beach, fx.shampoo, -5, 'sale');
    const out = await fx.move(fx.beach, fx.shampoo, -2, 'supplier_return', { originalMovementId: r1.movementId });
    const [row] = await fx.rows(out);
    expect(row).toMatchObject({ source: 'method', value: fifo ? -28_000 : -20_000 });
    expect(row.linkedLayerId).toBeUndefined();
  });
});

it('keeps the last cost as the row\'s own unit cost, not one take\'s rounded value', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.receive(fx.beach, fx.pads, 3, { unitCost: 10_000, pack: { label: 'Box of 3', size: 3 } });
  const sale = await fx.move(fx.beach, fx.pads, -1, 'sale');
  expect(await fx.cost(sale)).toBe(-3_333);
  expect(await fx.values(fx.beach, fx.pads)).toMatchObject({ quantity: 2, value: 6_667, lastCost: { value: 10_000, quantity: 3 } });
});

it('refuses a cost for a row a method change merges, asking for a reload, and lists the merged row instead', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 10_000 });
  const tbc = await fx.receive(fx.beach, fx.shampoo, 5);
  const [row] = await fx.rows(tbc.movementId);
  await switchMethod(fx, 'average');
  expect(await code(fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: row._id, unitCost: 14_000, per: 'unit', reason: 'Invoice' })))
    .toBe('STOCK_COST_LIST_CHANGED');
  await fx.t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
  const needs = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 10, cursor: null } });
  expect(needs.page.map(item => [item.balance, item.cost, item.remainingQty])).toEqual([['merge', 'estimated', 5]]);
  await invariants(fx);
});

it('m2: Needs a cost reads listed rows only, so hundreds of deficits never push an item off the first page', async () => {
  const fx = await setup();
  await fx.start('fifo');
  await fx.receive(fx.beach, fx.shampoo, 1, { unitCost: 100 });
  for (let batch = 0; batch < 8; batch++) {
    await fx.t.run(async ctx => {
      for (let index = 0; index < 50; index++) {
        await writeStockMovement(ctx, { branchId: fx.beach, variantId: fx.shampoo, delta: -1, kind: 'sale', actor: 'till', sourceKey: `deficit-${batch}-${index}`, allowNegative: true });
      }
    });
  }
  await fx.opening(fx.beach, fx.mask, 3);
  expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: -399, needsCost: false });
  for (const allBranches of [false, true]) {
    const first = await fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, allBranches, paginationOpts: { numItems: 5, cursor: null } });
    expect(first).toMatchObject({ isDone: true, page: [expect.objectContaining({ sku: 'MASK-1', remainingQty: 3, cost: 'missing' })] });
  }
});

describe('moving average keeps an estimate on Needs a cost while it counts in the value', () => {
  const needs = (fx: Fixture) => fx.owner.query(sv.listNeedsCost, { branchId: fx.beach, paginationOpts: { numItems: 10, cursor: null } });

  it('R1: a sale takes actual stock first, so the estimate stays in stock and its cost re-runs the average', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const [row] = await fx.rows(x.movementId);
    expect(row).toMatchObject({ value: 1_000, cost: 'estimated' });
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 1_000, needsCost: true, estimatedRows: 1, estimatedQty: 10 });
    expect((await needs(fx)).page.map(item => [item.layerId, item.usedUp, item.remainingQty])).toEqual([[row._id, false, 10]]);
    // Re-running the history with 300 a unit: 4,000 for 20 units, half sold, 2,000 left.
    await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: row._id, unitCost: 300, per: 'unit', reason: 'Invoice' });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 2_000, needsCost: false });
    await invariants(fx);
  });

  it('R1: when estimates themselves are sold, a used-up one stays listed and correctable until the item runs out', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    const x1 = await fx.receive(fx.beach, fx.shampoo, 10);
    const x2 = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.receive(fx.beach, fx.shampoo, 5, { unitCost: 100 });
    // 15 sold: the 5 actual units, then the older estimate X1 whole.
    await fx.move(fx.beach, fx.shampoo, -15, 'sale');
    const [one] = await fx.rows(x1.movementId);
    const [two] = await fx.rows(x2.movementId);
    expect([one.remainingQty, one.open, one.listed, two.remainingQty, two.listed]).toEqual([0, false, true, 10, true]);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 1_000, estimatedRows: 2, estimatedQty: 10, needsCost: true });
    expect((await needs(fx)).page.map(item => [item.layerId, item.usedUp, item.remainingQty, item.unitCost])).toEqual([
      [one._id, true, 0, { value: 1_000, quantity: 10 }], [two._id, false, 10, { value: 1_000, quantity: 10 }],
    ]);
    await invariants(fx);
    // X1 at 200 a unit is 1,000 more for its 10 units, of which 4 are still blended in (10 of 25, 15 sold): 400 more.
    // Re-running the history: 3,500 for 25 units, 15 sold, 1,400 left.
    expect(await fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId: one._id, unitCost: 200, per: 'unit', reason: 'Invoice' }))
      .toEqual({ revaluation: 400, units: 0 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 1_400, estimatedRows: 1, estimatedQty: 10 });
    await invariants(fx);
    // Selling the rest empties the item: X2's estimate no longer counts anywhere, so it leaves the list.
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 0, value: 0, estimatedRows: 0, needsCost: false });
    expect((await needs(fx)).page).toEqual([]);
    await invariants(fx);
  });

  it('a share that fades out of the average stops flagging the item before it runs out (#300)', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    // Half of X is still blended in; each "receive 10 at 100, sell 10" halves its share again: 5 × 0.5^k units.
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    const turnover = async (times: number) => {
      let sale: Id<'stockMovements'> | undefined;
      for (let i = 0; i < times; i++) {
        await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
        sale = await fx.move(fx.beach, fx.shampoo, -10, 'sale');
      }
      return sale!;
    };
    await turnover(20);
    const [row] = await fx.rows(x.movementId);
    expect(row.listed).toBe(true);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, needsCost: true, estimatedRows: 1 });
    // After 23 halvings the share is under a millionth of a unit: it moves no satang, so it leaves the list.
    const sale = await turnover(5);
    expect((await fx.rows(x.movementId))[0].listed).toBe(false);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 1_000, needsCost: false, estimatedRows: 0 });
    expect((await needs(fx)).page).toEqual([]);
    expect((await fx.rows(sale)).map(item => item.cost)).toEqual(['actual']);
    await invariants(fx);
  });

  const enter = (fx: Fixture, layerId: Id<'stockValuationLayers'>, unitCost: number, per: 'unit' | 'pack' = 'unit') =>
    fx.owner.mutation(sv.enterCost, { branchId: fx.beach, layerId, unitCost, per, reason: 'Invoice' });

  // A 10 at 100 and X 10 to be confirmed (estimated at 1,000); 10 sold, so half of X is still blended in; B 10 at 300.
  it('F1: a supplier return past an estimate\'s share keeps it listed with a negative share, and its cost moves the value back', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 300 });
    // All 10 of X go back at its estimate: 1,000, though only 5 of its units were still in the average.
    const out = await fx.move(fx.beach, fx.shampoo, -10, 'supplier_return', { originalMovementId: x.movementId });
    expect(await fx.cost(out)).toBe(-1_000);
    const [row] = await fx.rows(x.movementId);
    expect([row.remainingQty, row.listed, row.averageUnits]).toEqual([0, true, expect.closeTo(-5, 9)]);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 3_000, needsCost: true, estimatedRows: 1, estimatedQty: 0 });
    expect((await needs(fx)).page.map(item => [item.layerId, item.usedUp, item.returned])).toEqual([[row._id, true, true]]);
    await invariants(fx);
    // Re-running the history at 200 a unit: 3,000 for 20, 10 sold at 150, B in at 3,000, X back at 2,000: 2,500 left.
    expect(await enter(fx, row._id, 200)).toEqual({ revaluation: -500, units: 0 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 10, value: 2_500, needsCost: false });
    await invariants(fx);
  });

  it('F1: a supplier return of an estimate after the item ran out lists it again, so its cost still corrects the value', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.move(fx.beach, fx.shampoo, -20, 'sale');
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 0, value: 0, needsCost: false });
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 300 });
    const out = await fx.move(fx.beach, fx.shampoo, -5, 'supplier_return', { originalMovementId: x.movementId });
    expect(await fx.cost(out)).toBe(-500);
    const [row] = await fx.rows(x.movementId);
    expect([row.remainingQty, row.listed, row.averageUnits]).toEqual([0, true, expect.closeTo(-5, 9)]);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 5, value: 2_500, needsCost: true, estimatedRows: 1 });
    await invariants(fx);
    // At 200 a unit the 5 went back at 1,000, not 500: 5 left worth 2,000.
    expect(await enter(fx, row._id, 200)).toEqual({ revaluation: -500, units: 0 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 5, value: 2_000, needsCost: false });
    await invariants(fx);
  });

  // A 10 at 100 and X 10 to be confirmed (1,000); 10 sold, so X still has a share of 5.
  async function returnedPastShare(fx: Fixture, options: { b: boolean; back: number }) {
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.move(fx.beach, fx.shampoo, -10, 'sale');
    if (options.b) await fx.receive(fx.beach, fx.shampoo, 1, { unitCost: 100 });
    await fx.move(fx.beach, fx.shampoo, -options.back, 'supplier_return', { originalMovementId: x.movementId });
    return (await fx.rows(x.movementId))[0];
  }

  it('M1: a cost entered after a return past the share never takes the value below zero (B 1 at 100, all of X back)', async () => {
    const fx = await setup();
    const row = await returnedPastShare(fx, { b: true, back: 10 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 1, value: 100 });
    // Re-run at 130: 2,300 for 20, 10 sold leave 1,150, B makes 1,250 for 11, and X's 1,300 back is capped at 1,250.
    expect(await enter(fx, row._id, 130)).toEqual({ revaluation: -100, units: 0 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 1, value: 0 });
    await invariants(fx);
  });

  it('M1: the same without B, 8 of X back', async () => {
    const fx = await setup();
    const row = await returnedPastShare(fx, { b: false, back: 8 });
    expect(row).toMatchObject({ remainingQty: 2, listed: true });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 2, value: 200 });
    expect((await needs(fx)).page.map(item => [item.usedUp, item.returned])).toEqual([[false, true]]);
    // Re-run at 200: 3,000 for 20, 10 sold leave 1,500, and X's 1,600 back is capped at 1,500.
    expect(await enter(fx, row._id, 200)).toEqual({ revaluation: -200, units: 2 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 2, value: 0 });
    await invariants(fx);
  });

  // After the return (2 left, worth 200; uncapped the stock from before it is worth 200), C comes in at 100 a unit.
  it.each([
    // Re-run: X's 1,600 (or 10,000) back is capped at the 1,500 (or 7,000) there was, then C: 7 worth 500.
    ['S1', 5, 0, 200, -200, { quantity: 7, value: 500 }],
    ['S1b', 5, 0, 1_000, -200, { quantity: 7, value: 500 }],
    // C 8, then 5 of the 10 sold: re-run 2 worth 0, C makes 10 worth 800, half sold leaves 5 worth 400.
    ['S1c', 8, 5, 200, -100, { quantity: 5, value: 400 }],
  ] as const)('%s: a cost entered after a capped return caps it against the stock it had then, not the stock now', async (_name, c, sold, unitCost, revaluation, after) => {
    const fx = await setup();
    const row = await returnedPastShare(fx, { b: false, back: 8 });
    await fx.receive(fx.beach, fx.shampoo, c, { unitCost: 100 });
    if (sold) await fx.move(fx.beach, fx.shampoo, -sold, 'sale');
    expect(await enter(fx, row._id, unitCost)).toMatchObject({ revaluation });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject(after);
    await invariants(fx);
  });

  it('S3: a row that came in after the return moves the value linearly, whichever cost comes first', async () => {
    for (const order of ['x first', 'z first'] as const) {
      const fx = await setup();
      const x = await returnedPastShare(fx, { b: false, back: 8 });
      // Z comes in at the average, 100 a unit: 7 worth 700.
      const z = await fx.receive(fx.beach, fx.shampoo, 5);
      const [zRow] = await fx.rows(z.movementId);
      expect(zRow).toMatchObject({ value: 500, afterReturn: expect.any(String), listed: true });
      // Re-run with X at 200 and Z at 300: X's 1,600 back is capped at 1,500, then Z: 7 worth 1,500.
      const enterX = () => enter(fx, x._id, 200);
      const enterZ = () => enter(fx, zRow._id, 300);
      const moves = order === 'x first' ? [await enterX(), await enterZ()] : [await enterZ(), await enterX()];
      expect(moves.map(move => move.revaluation)).toEqual(order === 'x first' ? [-200, 1_000] : [1_000, -200]);
      expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 7, value: 1_500 });
      await invariants(fx);
    }
  });

  // Y 10 with no cost yet (missing, at 0), A 10 at 100, X 10 estimated at the average (500); 20 sold leave 10 worth
  // 500, a third of each still blended in; 8 of X go back at 400. Uncapped, the stock from before the return is 100.
  it.each([
    // Re-run at 100 each: 3,000 for 30, 20 sold leave 1,000, X's 800 back leaves 2 worth 200, in either order.
    ['S2', 100, ['x', 'y'], [-100, 200], 200],
    ['S2', 100, ['y', 'x'], [333, -233], 200],
    // Re-run at 1,000 each: 21,000 for 30, 20 sold leave 7,000, X's 8,000 back is capped: 2 worth 0, never 16.67 a unit.
    ['S2b', 1_000, ['x', 'y'], [-100, 0], 0],
    ['S2b', 1_000, ['y', 'x'], [3_333, -3_433], 0],
  ] as const)('%s: costs entered in any order after a return give the re-run (at %i, %j)', async (_name, unitCost, order, revaluations, value) => {
    const fx = await setup();
    await fx.start('average');
    const y = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.move(fx.beach, fx.shampoo, -20, 'sale');
    await fx.move(fx.beach, fx.shampoo, -8, 'supplier_return', { originalMovementId: x.movementId });
    const [xRow] = await fx.rows(x.movementId);
    const [yRow] = await fx.rows(y.movementId);
    expect([xRow.value, yRow.value, yRow.cost]).toEqual([500, 0, 'missing']);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 2, value: 100 });
    const moved: number[] = [];
    for (const which of order) moved.push((await enter(fx, which === 'x' ? xRow._id : yRow._id, unitCost)).revaluation);
    expect(moved).toEqual(revaluations);
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 2, value });
    await invariants(fx);
  });

  it('m1: a supplier return of an estimate with a few units left leaves at its whole receipt\'s cost', async () => {
    const fx = await setup();
    await fx.start('average');
    await twoOilReceipts(fx);
    await fx.move(fx.beach, fx.oil, -3000, 'service_use');
    const x1 = await fx.receive(fx.beach, fx.oil, 2000, { pack: BOTTLE });
    await fx.receive(fx.beach, fx.oil, 2000, { pack: BOTTLE });
    await fx.move(fx.beach, fx.oil, -1999, 'service_use');
    expect((await fx.rows(x1.movementId))[0]).toMatchObject({ remainingQty: 1, remainingValue: 47 });
    // All 2,000 ml go back at 94,667, not at the 47 its last ml holds (which would be 94,000).
    const out = await fx.move(fx.beach, fx.oil, -2000, 'supplier_return', { originalMovementId: x1.movementId });
    expect(await fx.cost(out)).toBe(-94_667);
    expect(await fx.values(fx.beach, fx.oil)).toMatchObject({ quantity: 1, value: 47 });
    await invariants(fx);
  });

  it('F2: a cost for an estimate with a few units left moves the average by the change over its whole receipt', async () => {
    const fx = await setup();
    await fx.start('average');
    await twoOilReceipts(fx);
    await fx.move(fx.beach, fx.oil, -3000, 'service_use');
    // Both come in at the last average, 142,000 for 3,000 ml: 94,667 for 2,000 ml.
    const x1 = await fx.receive(fx.beach, fx.oil, 2000, { pack: BOTTLE });
    await fx.receive(fx.beach, fx.oil, 2000, { pack: BOTTLE });
    await fx.move(fx.beach, fx.oil, -1999, 'service_use');
    const [row] = await fx.rows(x1.movementId);
    expect([row.value, row.remainingQty, row.remainingValue, row.cost]).toEqual([94_667, 1, 47, 'estimated']);
    // ฿500.00 a bottle is 100,000 for its 2,000 ml, 5,333 more; 2,001 of 4,000 ml are left, so 1,000.5 ml of it count.
    expect(await enter(fx, row._id, 50_000, 'pack')).toEqual({ revaluation: 2_668, units: 1 });
    expect((await fx.rows(x1.movementId))[0]).toMatchObject({ cost: 'actual', costNow: { value: 100_000, quantity: 2000 } });
    await invariants(fx);
  });

  it('F4: after average, FIFO and average again, a return moves the value back by its own units only', async () => {
    const fx = await setup();
    await fx.start('average');
    await fx.receive(fx.beach, fx.shampoo, 10, { unitCost: 100 });
    await fx.move(fx.beach, fx.shampoo, -5, 'sale');
    const x = await fx.receive(fx.beach, fx.shampoo, 10);
    await fx.move(fx.beach, fx.shampoo, -5, 'sale');
    for (const method of ['fifo', 'average'] as const) {
      await switchMethod(fx, method);
      await fx.t.mutation(internal.commerce.stockValuation.mergeMethod, { cursor: null });
      expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ method, quantity: 10, value: 1_000 });
    }
    // The second average starts afresh: X's own row has no share left, so returning 2 of it leaves -2.
    const out = await fx.move(fx.beach, fx.shampoo, -2, 'supplier_return', { originalMovementId: x.movementId });
    expect(await fx.cost(out)).toBe(-200);
    const [row] = await fx.rows(x.movementId);
    expect([row.listed, row.averageUnits]).toEqual([true, expect.closeTo(-2, 9)]);
    expect(await enter(fx, row._id, 200)).toEqual({ revaluation: -200, units: 0 });
    expect(await fx.values(fx.beach, fx.shampoo)).toMatchObject({ quantity: 8, value: 600 });
    await invariants(fx);
  });
});

const QUALITIES = ['actual', 'estimated', 'missing'] as const;
type Quality = typeof QUALITIES[number];
const worse = (a: Quality, b: Quality) => QUALITIES.indexOf(a) > QUALITIES.indexOf(b) ? a : b;

it('moving average matches a plain running total of units and value, flagging issues while an estimate counts', async () => {
  const fx = await setup();
  await fx.start('average');
  // The reference: Q units worth V. An issue of q takes q/Q of V rounded half up (all of V for the last unit), and is
  // estimated while a receipt without a price has come in since the item last ran out. That receipt comes in at the
  // average, or at the last actual cost when there is no stock.
  let units = 0;
  let value = 0;
  let estimates = 0;
  let last = { value: 0, quantity: 1 };
  const share = (total: number, part: number, whole: number) => part === whole ? total : Math.floor((2 * total * part + whole) / (2 * whole));
  let seed = 11;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  let estimatedSales = 0;
  let emptied = 0;
  for (let step = 0; step < 70; step++) {
    const quantity = 1 + random(12);
    const kind = step === 0 ? 0 : units > 0 ? random(5) : random(2);
    if (kind === 0) {
      const unit = 100 + random(900);
      await fx.receive(fx.beach, fx.mask, quantity, { unitCost: unit });
      units += quantity;
      value += quantity * unit;
      last = { value: quantity * unit, quantity };
    } else if (kind === 1) {
      const estimate = units > 0 ? share(value, quantity, units) : share(last.value, quantity, last.quantity);
      const { movementId } = await fx.receive(fx.beach, fx.mask, quantity);
      expect((await fx.rows(movementId)).map(row => [row.value, row.cost]), `step ${step}`).toEqual([[estimate, 'estimated']]);
      units += quantity;
      value += estimate;
      estimates++;
    } else {
      const taken = Math.min(quantity, units);
      const cost = share(value, taken, units);
      const flag: Quality = estimates ? 'estimated' : 'actual';
      const id = await fx.move(fx.beach, fx.mask, -taken, 'sale');
      expect(await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: id }), `step ${step}`).toEqual({ value: -cost, cost: flag, inTransit: false });
      units -= taken;
      value -= cost;
      if (flag === 'actual' && cost > 0) last = { value: cost, quantity: taken };
      if (flag === 'estimated') estimatedSales++;
      if (!units) {
        estimates = 0;
        emptied++;
      }
    }
    expect(await fx.values(fx.beach, fx.mask), `step ${step}`).toMatchObject({ quantity: units, value, needsCost: estimates > 0 });
  }
  expect([estimatedSales > 3, emptied > 1]).toEqual([true, true]);
  await invariants(fx);
});

it('FIFO matches a plain queue of receipts and issues, deficits, their corrections and estimates included', async () => {
  const fx = await setup();
  await fx.start('fifo');
  // The reference: lots of whole units at a whole unit cost and a quality, oldest first. A receipt without a price
  // comes in at the oldest lot's unit cost, else the last actual unit cost taken or received (missing at 0 when none).
  // Units issued beyond the lots wait at that last actual unit cost, and the next receipt corrects each issue by what
  // they really cost. A sale is as good as the worst cost it drew: its lots, its deficit while open, and its fills.
  type Sale = { drew: Quality; deficit: Quality | null; fills: Quality };
  const lots: { quantity: number; unit: number; cost: Quality }[] = [];
  const deficits: { id: Id<'stockMovements'>; quantity: number; unit: number; sale: Sale }[] = [];
  const costs = new Map<Id<'stockMovements'>, number>();
  const sales = new Map<Id<'stockMovements'>, Sale>();
  let last = 0;
  let seed = 7;
  const random = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
  for (let step = 0; step < 60; step++) {
    const quantity = 1 + random(12);
    if (random(2) === 0) {
      const priced = random(4) !== 0;
      const unit = priced ? 100 + random(900) : lots.length ? lots[0].unit : last;
      const cost: Quality = priced ? 'actual' : lots.length ? worse('estimated', lots[0].cost) : last ? 'estimated' : 'missing';
      const { movementId } = await fx.receive(fx.beach, fx.mask, quantity, priced ? { unitCost: unit } : {});
      let left = quantity;
      while (left > 0 && deficits.length) {
        const deficit = deficits[0];
        const filled = Math.min(left, deficit.quantity);
        costs.set(deficit.id, costs.get(deficit.id)! - filled * (unit - deficit.unit));
        deficit.sale.fills = worse(deficit.sale.fills, cost);
        deficit.quantity -= filled;
        left -= filled;
        if (!deficit.quantity) {
          deficit.sale.deficit = null;
          deficits.shift();
        }
      }
      if (left) lots.push({ quantity: left, unit, cost });
      costs.set(movementId, quantity * unit);
      if (priced) last = unit;
    } else {
      const id = await fx.move(fx.beach, fx.mask, -quantity, 'sale');
      const sale: Sale = { drew: 'actual', deficit: null, fills: 'actual' };
      let left = quantity;
      let value = 0;
      while (left > 0 && lots.length) {
        const lot = lots[0];
        const taken = Math.min(left, lot.quantity);
        value += taken * lot.unit;
        sale.drew = worse(sale.drew, lot.cost);
        if (lot.cost === 'actual') last = lot.unit;
        lot.quantity -= taken;
        left -= taken;
        if (!lot.quantity) lots.shift();
      }
      if (left) {
        sale.deficit = last ? 'estimated' : 'missing';
        deficits.push({ id, quantity: left, unit: last, sale });
      }
      costs.set(id, -(value + left * last));
      sales.set(id, sale);
    }
    for (const [id, value] of costs) {
      const sale = sales.get(id);
      if (!sale) expect(await fx.cost(id), `step ${step}`).toBe(value);
      else {
        const shown = await fx.owner.query(sv.movementCost, { branchId: fx.beach, movementId: id });
        expect(shown, `step ${step}`).toEqual({ value, cost: worse(worse(sale.drew, sale.deficit ?? 'actual'), sale.fills), inTransit: false });
      }
    }
    const onHand = sum(lots, lot => lot.quantity * lot.unit) - sum(deficits, deficit => deficit.quantity * deficit.unit);
    expect(await fx.values(fx.beach, fx.mask), `step ${step}`).toMatchObject({ value: onHand });
  }
});
