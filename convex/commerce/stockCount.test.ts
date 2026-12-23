// @vitest-environment edge-runtime
import { expect, it } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { seedTestBranch } from '../testing/staff.test-support';
import { addCountStaff, countBase, refusal, seedCountItem, fakeCountTimers } from '../testing/stockCount.test-support';
import { emptyStockRoles } from './private/stockAccess';
import { prepareCountPage } from './private/stockCountPrepare';
import { stockSearchFields } from './private/stockCatalog';
import { writeStockMovement } from './private/stockLedger';

const count = api.commerce.stockCount;
const stock = api.commerce.stock;
const page = { numItems: 25, cursor: null };
const DAY = 86_400_000;

fakeCountTimers();

async function fixture() {
  const base = await countBase();
  const { t, branchId, otherBranchId } = base;
  const ids = await t.run(async ctx => {
    const staff = (email: string, tokenIdentifier: string, role: 'manager' | 'cashier', roles: Parameters<typeof addCountStaff>[1]['roles']) =>
      addCountStaff(ctx, { email, tokenIdentifier, role, branchIds: [branchId, otherBranchId], roles });
    const leadId = await staff('ploy@example.com', 'lead', 'manager', { lead: true, receiver: true });
    const receiverId = await staff('nok@example.com', 'receiver', 'cashier', { receiver: true });
    const secondId = await staff('aom@example.com', 'second', 'cashier', { receiver: true });
    const requesterId = await staff('mai@example.com', 'requester', 'cashier', { requester: true });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa shop', sort: 0 });
    const otherCategoryId = await ctx.db.insert('productCategories', { name: 'Snacks', sort: 1 });
    const robe = await seedCountItem(ctx, branchId, categoryId, { name: 'Robe', sku: 'ROB-1', barcode: '8850001', onHand: 10 });
    const serum = await seedCountItem(ctx, branchId, categoryId, { name: 'Serum', sku: 'SER-1', barcode: '8850002', tracked: [{ code: 'L-0390', quantity: 4 }, { code: 'L-0431', quantity: 6 }] });
    const unstocked = await seedCountItem(ctx, branchId, otherCategoryId, { name: 'Candle', sku: 'CAN-1' });
    const archived = await seedCountItem(ctx, branchId, otherCategoryId, { name: 'Old soap', sku: 'OLD-1', onHand: 3, status: 'archived' });
    const archivedEmpty = await seedCountItem(ctx, branchId, otherCategoryId, { name: 'Gone tea', sku: 'TEA-1', onHand: 0, status: 'archived' });
    const recount = await seedCountItem(ctx, branchId, otherCategoryId, { name: 'Oil', sku: 'OIL-1', status: 'archived', needsRecount: true });
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Shop shelf C', normalizedName: 'shop shelf c' });
    const emptyBinId = await ctx.db.insert('stockBins', { branchId, name: 'Back room', normalizedName: 'back room' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId: robe, binId, quantity: 4 });
    return { leadId, receiverId, secondId, requesterId, categoryId, otherCategoryId, robe, serum, unstocked, archived, archivedEmpty, recount, binId, emptyBinId };
  });
  return { ...base, requester: base.as('mai@example.com', 'requester'), ...ids };
}

const SYSTEM_FIELDS = ['snapshotOnHand', 'systemAtCount', 'diff', 'changed', 'overRule', 'firstCount', 'onHand', 'frozenDelta'];

/** Walks a whole response: no system quantity, at any depth. */
function expectBlind(value: unknown, path = 'response') {
  if (Array.isArray(value)) value.forEach((row, index) => expectBlind(row, `${path}[${index}]`));
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      expect(SYSTEM_FIELDS, `${path}.${key} leaks a system number`).not.toContain(key);
      expectBlind(child, `${path}.${key}`);
    }
  }
}

function lineFor(rows: Record<string, unknown>[], label: string, lotCode?: string) {
  const row = rows.find(line => String(line.label).startsWith(label) && (lotCode === undefined || line.lotCode === lotCode));
  if (!row) throw new Error(`No line ${label} ${lotCode ?? ''}`);
  return row as { _id: Id<'stockCountLines'>; revision: number; label: string; lotCode?: string; status: string; countedQty?: number } & Record<string, unknown>;
}

/** Runs a write with every table it reads or writes recorded. */
async function touchedTables(ctx: MutationCtx, write: (ctx: MutationCtx) => Promise<unknown>) {
  const tables = new Set<string>();
  const note = (args: unknown[]) => {
    for (const arg of args) {
      if (typeof arg !== 'string') continue;
      if (arg === 'stockCountSessions' || ctx.db.normalizeId('stockCountSessions', arg)) tables.add('stockCountSessions');
      if (arg === 'stockCountOpenRounds' || ctx.db.normalizeId('stockCountOpenRounds', arg)) tables.add('stockCountOpenRounds');
    }
  };
  const db = new Proxy(ctx.db, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (['get', 'query', 'insert', 'patch', 'replace', 'delete'].includes(String(prop))) note(args);
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  await write({ ...ctx, db });
  return [...tables];
}

/** A line's saves, oldest first. */
const entriesOf = (f: { t: Awaited<ReturnType<typeof fixture>>['t'] }, lineId: Id<'stockCountLines'>) =>
  f.t.run(async ctx => (await ctx.db.query('stockCountEntries').collect()).filter(entry => entry.lineId === lineId));

const save = (lineId: Id<'stockCountLines'>, quantity: number, revision = 0, clientKey = `k-${lineId}-${quantity}-${revision}`, mode: 'replace' | 'add' = 'replace') =>
  ({ lineId, quantity, mode, clientKey, expectedRevision: revision });

it('builds whole-branch lines: active items, archived items with stock or recount, one line per lot', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const rows = await f.lines(sessionId);
  const labels = rows.map(row => `${String(row.label)}${row.lotCode ? ` ${String(row.lotCode)}` : ''}`).sort();
  expect(labels).toEqual(['Candle · Standard', 'Oil · Standard', 'Old soap · Standard', 'Robe · Standard', 'Serum · Standard L-0390', 'Serum · Standard L-0431']);
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ state: 'counting', blind: true, salesMode: 'keep', recountUnits: 4, totals: { lines: 6, counted: 0 } });
  // Starting writes nothing to stock.
  expect((await f.level(f.robe))!.revision).toBe(1);
});

it('builds Items, Bin and Category lines and refuses an empty bin or too many items', async () => {
  const f = await fixture();
  const items = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  expect((await f.lines(items)).map(row => row.lotCode ?? row.label).sort()).toEqual(['L-0390', 'L-0431', 'Robe · Standard']);
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: items, reason: 'Wrong items' });

  const bin = await f.start({ scope: { kind: 'bin', binId: f.binId } });
  expect((await f.lines(bin)).map(row => [row.label, row.binId])).toEqual([['Robe · Standard', f.binId]]);
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: bin, reason: 'Done elsewhere' });

  const category = await f.start({ scope: { kind: 'category', categoryId: f.categoryId } });
  expect((await f.lines(category)).map(row => row.lotCode ?? row.label).sort()).toEqual(['L-0390', 'L-0431', 'Robe · Standard']);
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: category, reason: 'Done elsewhere' });

  await expect(f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'empty', scope: { kind: 'bin', binId: f.emptyBinId } }))
    .rejects.toMatchObject({ data: { code: 'COUNT_BIN_EMPTY', message: 'Back room has no items. Choose another bin.' } });
  await expect(f.lead.query(count.previewCountStart, { branchId: f.branchId, scope: { kind: 'bin', binId: f.emptyBinId } }))
    .resolves.toMatchObject({ emptyBin: true, openCount: null });
  await expect(f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'none', scope: { kind: 'items', variantIds: [] } }))
    .rejects.toMatchObject({ data: { code: 'COUNT_ITEMS_REQUIRED', message: 'Pick at least one item to count.' } });
  const tooMany = Array.from({ length: 501 }, () => f.robe);
  await expect(f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'many', scope: { kind: 'items', variantIds: tooMany } }))
    .rejects.toMatchObject(refusal('COUNT_ITEMS_LIMIT'));
});

it('prepares a round of more than 100 lines over several scheduled pages', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    for (let i = 0; i < 130; i++) await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Bulk ${i}`, onHand: i % 3 });
  });
  const sessionId = await f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'bulk', scope: { kind: 'branch' } });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ state: 'preparing' });
  await f.drain();
  const session = await f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  expect(session).toMatchObject({ state: 'counting', totals: { lines: 136 } });
  const rows = await f.lines(sessionId);
  expect(rows).toHaveLength(136);
  expect(new Set(rows.map(row => `${String(row.variantId)}:${String(row.lotId)}`)).size).toBe(136);
});

it('prepares a Category round of products with many variants in bounded runs', async () => {
  const f = await fixture();
  const categoryId = await f.t.run(async ctx => {
    const id = await ctx.db.insert('productCategories', { name: 'Apparel', sort: 2 });
    // 45 variants each: the third product crosses a prepare run's row limit part way through.
    for (let p = 0; p < 3; p++) {
      const name = `Tee ${p}`;
      const productId = await ctx.db.insert('products', {
        categoryId: id, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 1, maxPrice: 1, variantCount: 45, sort: 0, revision: 1,
      });
      for (let i = 0; i < 45; i++) {
        const status = i === 44 ? 'archived' as const : 'active' as const;
        await ctx.db.insert('productVariants', {
          productId, optionValueIds: [], label: `V${i}`, price: 1, status, revision: 1,
          ...stockSearchFields({ name, status: 'active' }, { label: `V${i}`, sku: undefined, barcode: undefined }),
        });
      }
    }
    return id;
  });
  const sessionId = await f.start({ scope: { kind: 'category', categoryId } });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ state: 'counting', prepareFailed: false, totals: { lines: 3 * 44 } });
  const rows = await f.lines(sessionId);
  expect(new Set(rows.map(row => row.variantId)).size).toBe(3 * 44);
});

it('records a failed prepare run on the round and lets a lead retry it', async () => {
  const f = await fixture();
  const crowded = await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Crowded', tracked: [] });
    const { productId } = (await ctx.db.get(variantId))!;
    // More lots in stock than one item may hold: reading them fails until the data is repaired.
    for (let i = 0; i < 101; i++) {
      const expiresAt = Date.now() + 90 * DAY;
      const lotId = await ctx.db.insert('stockLots', { variantId, code: `C-${i}`, expiresAt });
      await ctx.db.insert('stockLotBalances', { branchId: f.branchId, variantId, lotId, expiresAt, onHand: 1, inStock: true, revision: 1 });
    }
    await ctx.db.insert('stockLevels', { branchId: f.branchId, productId, variantId, onHand: 101, revision: 1 });
    return variantId;
  });
  const sessionId = await f.start();
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  await expect(header()).resolves.toMatchObject({ state: 'preparing', prepareFailed: true });
  await expect(f.receiver.mutation(count.retryCountPrepare, { branchId: f.branchId, sessionId })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await f.t.run(async ctx => {
    const row = await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_variantId_and_inStock_and_expiresAt', q =>
      q.eq('branchId', f.branchId).eq('variantId', crowded).eq('inStock', true)).first();
    await ctx.db.patch(row!._id, { onHand: 0, inStock: false });
  });
  await f.lead.mutation(count.retryCountPrepare, { branchId: f.branchId, sessionId });
  await f.lead.mutation(count.retryCountPrepare, { branchId: f.branchId, sessionId });
  await f.drain();
  await expect(header()).resolves.toMatchObject({ state: 'counting', prepareFailed: false, totals: { lines: 106 } });
  expect(await f.lines(sessionId)).toHaveLength(106);
  await expect(f.lead.mutation(count.retryCountPrepare, { branchId: f.branchId, sessionId })).rejects.toMatchObject(refusal('COUNT_NOT_PREPARING'));
});

it('lists every item with stock when a sale moves a balance row between prepare runs', async () => {
  const f = await fixture();
  const shelf = await f.t.run(async ctx => {
    // With the fixture's 4 lines, 48 items of two lots fill the first run right before the archived items.
    for (let i = 0; i < 48; i++) {
      await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Kit ${i}`, tracked: [{ code: `K${i}-A`, quantity: 1 }, { code: `K${i}-B`, quantity: 1 }] });
    }
    const ids: Id<'productVariants'>[] = [];
    for (let i = 0; i < 5; i++) ids.push(await seedCountItem(ctx, f.branchId, f.otherCategoryId, { name: `Shelf ${i}`, onHand: 1, status: 'archived' }));
    return ids;
  });
  const sessionId = await f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'moved-row', scope: { kind: 'branch' } });
  await f.t.run(ctx => prepareCountPage(ctx, sessionId, ''));
  // Selling below 0 marks the item Needs recount, which moves its balance row to the end of the index.
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.branchId, variantId: f.archived, delta: -4, kind: 'sale', sourceKey: 'oversold', actor: 'till', allowNegative: true,
  }));
  await f.drain();
  const rows = await f.lines(sessionId);
  for (const [index, variantId] of shelf.entries()) expect(rows.some(row => row.variantId === variantId), `Shelf ${index}`).toBe(true);
  expect(rows.filter(row => row.variantId === f.archived)).toHaveLength(1);
});

it('keeps one open round per branch, replays a start key, and lets another branch count', async () => {
  const f = await fixture();
  const args = { branchId: f.branchId, operationKey: 'one', scope: { kind: 'branch' as const } };
  const first = await f.lead.mutation(count.startCount, args);
  expect(await f.lead.mutation(count.startCount, args)).toBe(first);
  await expect(f.lead.mutation(count.startCount, { ...args, operationKey: 'two' })).rejects.toMatchObject({
    data: { code: 'COUNT_ALREADY_OPEN', message: 'Koh Samui already has a count open. Finish or cancel it before you start another.' },
  });
  await expect(f.lead.mutation(count.startCount, { ...args, scope: { kind: 'items', variantIds: [f.robe] } })).rejects.toMatchObject(refusal('STOCK_KEY_CONFLICT'));
  await expect(f.lead.query(count.previewCountStart, { branchId: f.branchId, scope: { kind: 'branch' } }))
    .resolves.toMatchObject({ openCount: { sessionId: first } });
  await expect(f.lead.mutation(count.startCount, { ...args, branchId: f.otherBranchId, operationKey: 'other' })).resolves.toBeTruthy();
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: first, reason: 'Restart' });
  await expect(f.lead.mutation(count.startCount, { ...args, operationKey: 'three' })).resolves.toBeTruthy();
  await expect(f.lead.query(count.listCounts, { branchId: f.branchId, paginationOpts: page }))
    .resolves.toMatchObject({ page: [{ state: 'preparing' }, { state: 'cancelled', _id: first }] });
});

it('applies stock roles and named counters', async () => {
  const f = await fixture();
  await expect(f.receiver.mutation(count.startCount, { branchId: f.branchId, operationKey: 'r', scope: { kind: 'branch' } }))
    .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(f.lead.query(stock.access, { branchId: f.branchId }))
    .resolves.toMatchObject({ canStartCount: true, canCount: true, countRecountUnits: 4, lastFullCountAt: null });
  await expect(f.receiver.query(stock.access, { branchId: f.branchId })).resolves.toMatchObject({ canStartCount: false, canCount: true });
  await expect(f.requester.query(stock.access, { branchId: f.branchId })).resolves.toMatchObject({ canStartCount: false, canCount: false });
  await expect(f.owner.query(stock.access, { branchId: f.branchId })).resolves.toMatchObject({ canStartCount: true, canCount: true });

  const sessionId = await f.start({ counters: [f.receiverId] });
  const [robe] = (await f.lines(sessionId, f.receiver)).filter(row => row.label === 'Robe · Standard') as { _id: Id<'stockCountLines'> }[];
  await expect(f.receiver.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ permissions: { canCount: true, canLead: false, canCancel: false } });
  await expect(f.second.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ permissions: { canCount: false, notCounter: true } });
  await expect(f.second.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 9)] }))
    .rejects.toMatchObject({ data: { code: 'COUNT_NOT_COUNTER', message: 'You’re not a counter on this count.' } });
  await expect(f.lead.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 9)] }))
    .rejects.toMatchObject(refusal('COUNT_NOT_COUNTER'));
  await expect(f.requester.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 9)] }))
    .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(f.requester.query(count.listCounts, { branchId: f.branchId, paginationOpts: page })).resolves.toMatchObject({ page: [{ _id: sessionId }] });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 9)] }))
    .resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: 9 }] });
  await expect(f.receiver.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'x' })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(f.receiver.mutation(count.addCountItem, { branchId: f.branchId, sessionId, variantId: f.robe })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(f.lead.mutation(count.startCount, { branchId: f.otherBranchId, operationKey: 'bad-counter', scope: { kind: 'branch' }, counters: [f.requesterId] }))
    .rejects.toMatchObject(refusal('COUNT_COUNTER_INVALID'));
  const many = await f.t.run(ctx => Promise.all(Array.from({ length: 21 }, (_, i) => ctx.db.insert('staffGrants', {
    role: 'cashier', branchIds: [f.otherBranchId], email: `c${i}@example.com`, tokenIdentifier: `c${i}`, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
  }))));
  await expect(f.lead.mutation(count.startCount, { branchId: f.otherBranchId, operationKey: 'many-counters', scope: { kind: 'branch' }, counters: many }))
    .rejects.toMatchObject({ data: { code: 'COUNT_COUNTERS_LIMIT', message: 'Name at most 20 counters.', max: 20 } });
});

it('never returns a system number on the count sheet while blind: counting, after sending, and in a recount', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const sheet = async (as = f.receiver) => {
    expectBlind(await as.query(count.countSession, { branchId: f.branchId, sessionId }), 'countSession');
    expectBlind(await f.lines(sessionId, as), 'countLines');
    expectBlind(await as.query(count.findCountItem, { branchId: f.branchId, sessionId, code: '8850001' }), 'findCountItem');
    expectBlind(await as.query(count.countItemLines, { branchId: f.branchId, sessionId, variantId: f.serum }), 'countItemLines');
    expectBlind(await as.query(count.listCounts, { branchId: f.branchId, paginationOpts: page }), 'listCounts');
  };
  await sheet();
  await sheet(f.lead);
  const rows = await f.lines(sessionId);
  const saved = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [
    save(lineFor(rows, 'Robe')._id, 7), save(lineFor(rows, 'Serum', 'L-0390')._id, 4), save(lineFor(rows, 'Serum', 'L-0431')._id, 1),
  ] });
  expectBlind(saved, 'saveCounts');
  const conflict = await f.second.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(lineFor(rows, 'Robe')._id, 8, 0, 'late')] });
  expect(conflict.results[0]).toMatchObject({ kind: 'conflict', theirs: { countedQty: 7, byLabel: 'nok@example.com' } });
  expectBlind(conflict, 'conflict');
  await sheet();
  await f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId });
  await sheet();
  await sheet(f.lead);
  // A lead sends lines back; the recount view must stay blind too.
  await f.t.run(async ctx => {
    const robe = await ctx.db.get(lineFor(rows, 'Robe')._id);
    await ctx.db.patch(robe!._id, { status: 'recount', countedQty: undefined, recountRound: 1, firstCount: { qty: 7, systemAtCount: 10, by: 'receiver', at: 1 } });
    await ctx.db.patch(sessionId, { state: 'recount', recountRound: 1 });
  });
  await sheet();
  expectBlind(await f.lines(sessionId, f.receiver, 'recount'), 'recount lines');
  expect(await f.lines(sessionId, f.receiver, 'recount')).toHaveLength(1);
});

it('shows system numbers on an open (not blind) count', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] }, blind: false });
  const [robe] = await f.lines(sessionId);
  expect(robe).toMatchObject({ snapshotOnHand: 10 });
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id as Id<'stockCountLines'>, 4)] });
  expect((await f.lines(sessionId))[0]).toMatchObject({ countedQty: 4, systemAtCount: 10, diff: -6, changed: true, overRule: true });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { counted: 1, changed: 1, overRule: 1 } });
});

it('dedupes saves by client key, refuses a reused key with new details, and returns stale lines as conflicts while the rest saves', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const rows = await f.lines(sessionId);
  const robe = lineFor(rows, 'Robe')._id;
  const lot = lineFor(rows, 'Serum', 'L-0390')._id;
  const entries = [save(robe, 9, 0, 'a1')];
  const first = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries });
  expect(await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries })).toMatchObject({ results: first.results });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 8, 0, 'a1')] }))
    .rejects.toMatchObject(refusal('STOCK_KEY_CONFLICT'));
  const mixed = await f.second.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 5, 0, 'b1'), save(lot, 3, 0, 'b2')] });
  expect(mixed.results).toMatchObject([{ lineId: robe, kind: 'conflict', revision: 1 }, { lineId: lot, kind: 'saved', countedQty: 3 }]);
  const entryCount = await entriesOf(f, robe);
  expect(entryCount).toHaveLength(1);
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, -1, 1, 'neg')] }))
    .rejects.toMatchObject({ data: { code: 'INVALID_COUNT_QUANTITY', message: 'Enter a whole number, 0 or more.' } });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 1_000_001, 1, 'big')] }))
    .rejects.toMatchObject({ data: { code: 'INVALID_COUNT_QUANTITY', message: 'That number is too large.' } });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { lines: 3, counted: 2 } });
});

it('resolves two counters on one line with Add mine, Use mine or Keep theirs, keeping every entry', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const robe = lineFor(await f.lines(sessionId), 'Robe')._id;
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 6, 0, 'r1')] });
  const resolve = (choice: 'add' | 'use' | 'keep', quantity: number, expectedRevision: number, clientKey: string) =>
    f.second.mutation(count.resolveCountConflict, { branchId: f.branchId, sessionId, lineId: robe, choice, quantity, expectedRevision, clientKey });
  await expect(resolve('add', 3, 1, 's1')).resolves.toMatchObject({ kind: 'saved', countedQty: 9, revision: 2 });
  await expect(resolve('use', 4, 2, 's2')).resolves.toMatchObject({ kind: 'saved', countedQty: 4, revision: 3 });
  await expect(resolve('keep', 99, 3, 's3')).resolves.toMatchObject({ kind: 'kept', countedQty: 4, revision: 3 });
  await expect(resolve('use', 5, 1, 's4')).resolves.toMatchObject({ kind: 'conflict', theirs: { countedQty: 4 } });
  const entries = await entriesOf(f, robe);
  expect(entries.map(entry => [entry.actorLabel, entry.mode, entry.quantity])).toEqual([
    ['nok@example.com', 'replace', 6], ['aom@example.com', 'add', 3], ['aom@example.com', 'replace', 4],
  ]);
});

it('measures each line against live stock at the moment it is saved', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] }, blind: false });
  const robe = lineFor(await f.lines(sessionId), 'Robe')._id;
  const sell = (key: string) => f.t.run(ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: -1, kind: 'sale', sourceKey: key, actor: 'till' }));
  await sell('sale-before');
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 9, 0, 'c1')] });
  expect((await f.lines(sessionId))[0]).toMatchObject({ snapshotOnHand: 10, systemAtCount: 9, diff: 0, changed: false });
  await sell('sale-after');
  expect((await f.lines(sessionId))[0]).toMatchObject({ systemAtCount: 9, diff: 0 });
  // A later save takes a fresh reading: the latest save's moment wins.
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 8, 1, 'c2')] });
  expect((await f.lines(sessionId))[0]).toMatchObject({ systemAtCount: 8, diff: 0, changed: false });
});

it('adds found lots by the lot rules', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const found = (variantId: Id<'productVariants'>, code: string, expiresAt = Date.now() + 200 * DAY) =>
    f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId, code, expiresAt });
  await expect(found(f.robe, 'L-1')).rejects.toMatchObject(refusal('STOCK_LOT_TRACKING_REQUIRED'));
  await expect(found(f.serum, ' L-0431 ')).rejects.toMatchObject({
    data: { code: 'COUNT_LOT_ALREADY_LISTED', message: 'L-0431 is already a lot of this item. Count it in its row above.' },
  });
  await expect(found(f.serum, '')).rejects.toMatchObject(refusal('INVALID_STOCK_TEXT'));
  await expect(found(f.serum, 'x'.repeat(81))).rejects.toMatchObject(refusal('INVALID_STOCK_TEXT'));
  await expect(found(f.serum, 'Pre-tracking stock (verify lot)')).rejects.toMatchObject(refusal('INVALID_STOCK_LOT'));
  const expiry = Date.now() + 120 * DAY;
  const lineId = await found(f.serum, 'L-0500', expiry);
  expect(await found(f.serum, 'L-0500', expiry)).toBe(lineId);
  await expect(found(f.serum, 'L-0500', expiry + DAY)).rejects.toMatchObject(refusal('LOT_EXPIRY_CONFLICT'));
  // A lot code that exists without stock here is reused only with the same expiry.
  const emptyLot = await f.t.run(ctx => ctx.db.insert('stockLots', { variantId: f.serum, code: 'L-0200', expiresAt: expiry }));
  await expect(found(f.serum, 'L-0200', expiry + DAY)).rejects.toMatchObject(refusal('LOT_EXPIRY_CONFLICT'));
  const reused = await found(f.serum, 'L-0200', expiry);
  const rows = await f.lines(sessionId);
  expect(rows.find(row => row._id === reused)).toMatchObject({ lotId: emptyLot, foundLot: { code: 'L-0200', expiresAt: expiry } });
  expect(rows.find(row => row._id === lineId)).toMatchObject({ foundLot: { code: 'L-0500', expiresAt: expiry }, status: 'pending' });
  expect(await f.t.run(ctx => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0500')).unique())).toBeNull();
  await expect(f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.unstocked, code: 'L-9', expiresAt: expiry }))
    .rejects.toMatchObject(refusal('COUNT_ITEM_NOT_IN_SCOPE'));
});

it('sends a full, partial or empty round by the scope rules', async () => {
  const f = await fixture();
  const branch = await f.start();
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: branch }))
    .rejects.toMatchObject({ data: { code: 'COUNT_NOTHING_COUNTED', message: 'Count at least one item before you send.' } });
  const rows = await f.lines(branch);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: branch, entries: [save(lineFor(rows, 'Robe')._id, 10)] });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: branch }))
    .rejects.toMatchObject({ data: { code: 'COUNT_NOT_FINISHED', message: 'Count all 6 items, or send it as a partial count.' } });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: branch, asPartial: true }))
    .resolves.toMatchObject({ kind: 'sent' });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId: branch })).resolves.toMatchObject({ state: 'review', partial: true });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: branch, entries: [save(lineFor(rows, 'Candle')._id, 1)] }))
    .resolves.toMatchObject({ results: [{ kind: 'refused', code: 'COUNT_NOT_COUNTING' }] });
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: branch, reason: 'Practice round' });

  const full = await f.start();
  const all = await f.lines(full);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: full, entries: all.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `f-${String(row._id)}`)) });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: full })).resolves.toMatchObject({ kind: 'sent' });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId: full })).resolves.toMatchObject({ state: 'review', partial: false });
  const events = await f.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockCount').eq('entityId', full)).collect());
  expect(events.map(event => event.kind)).toEqual(['count_started', 'count_sent']);
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: full, reason: 'Practice round' });

  const items = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.unstocked] } });
  const itemRows = await f.lines(items);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: items, entries: [save(lineFor(itemRows, 'Robe')._id, 10)] });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: items })).resolves.toMatchObject({ kind: 'sent' });
});

it('adds a pending line for stock that arrives after a whole-branch count starts and refuses a full send', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `n-${String(row._id)}`)) });
  const fresh = await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Late delivery', status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 5, kind: 'purchase_receipt', sourceKey: 'late', actor: 'buyer' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 1, kind: 'purchase_receipt', sourceKey: 'late-2', actor: 'buyer' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId: f.serum, delta: 2, kind: 'transfer_in', sourceKey: 'late-lot', actor: 'buyer', lotReceipt: { code: 'L-0777', expiresAt: Date.now() + 100 * DAY } });
    // Listed items and sales add nothing.
    await writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: 3, kind: 'purchase_receipt', sourceKey: 'robe-more', actor: 'buyer' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: -1, kind: 'sale', sourceKey: 'robe-sale', actor: 'till' });
    return variantId;
  });
  const after = await f.lines(sessionId);
  expect(after.filter(row => row.addedAfterStart).map(row => [row.variantId, row.lotCode ?? null, row.status]).sort())
    .toEqual([[f.serum, 'L-0777', 'pending'], [fresh, null, 'pending']].sort());
  expect(after.filter(row => row.newStockPending).map(row => row._id).sort()).toEqual(after.filter(row => row.addedAfterStart).map(row => row._id).sort());
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { lines: 8, counted: 6, newStock: 2 } });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId })).rejects.toMatchObject({
    data: { code: 'COUNT_NEW_STOCK', items: 2, message: '2 items got stock after the count started. Count them, or send it as a partial count.' },
  });
  const late = after.filter(row => row.addedAfterStart);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: late.map(row => save(row._id as Id<'stockCountLines'>, 2, 0, `l-${String(row._id)}`)) });
  expect((await f.lines(sessionId)).filter(row => row.newStockPending)).toEqual([]);
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { lines: 8, counted: 8, newStock: 0 } });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ kind: 'sent' });
  // A round that is not whole-branch gains no lines from new stock.
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'Practice round' });
  const items = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  await f.t.run(ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: fresh, delta: 1, kind: 'purchase_receipt', sourceKey: 'late-3', actor: 'buyer' }));
  expect(await f.lines(items)).toHaveLength(1);
});

it('lists new stock right away however many movements came first, and a full send waits for it', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `n-${String(row._id)}`)) });
  const late = await f.t.run(async ctx => {
    for (let i = 0; i < 200; i++) await writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: 1, kind: 'purchase_receipt', sourceKey: `robe:${i}`, actor: 'buyer' });
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Late item', status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 7, kind: 'purchase_receipt', sourceKey: 'late', actor: 'buyer' });
    return variantId;
  });
  const after = await f.lines(sessionId);
  expect(after.filter(row => row.variantId === late)).toMatchObject([{ status: 'pending', addedAfterStart: true }]);
  expect(after.filter(row => row.variantId === f.robe)).toHaveLength(1);
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId })).rejects.toMatchObject({
    data: { code: 'COUNT_NEW_STOCK', message: '1 item got stock after the count started. Count it, or send it as a partial count.' },
  });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId, asPartial: true })).resolves.toEqual({ kind: 'sent' });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ state: 'review', partial: true });
});

it('sends within the read budget after more than 100 receipts since the start', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `n-${String(row._id)}`)) });
  for (const kind of ['purchase_receipt', 'direct_receipt', 'transfer_in', 'opening'] as const) {
    await f.t.run(async ctx => {
      for (let i = 0; i < 26; i++) {
        const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: `New ${kind} ${i}` });
        await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 1, kind, sourceKey: `r:${kind}:${i}`, actor: 'buyer' });
      }
    });
  }
  // New stock is counted up to 101 ("more than 100"), so the check stays one bounded read however much arrived.
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId })).rejects.toMatchObject({ data: {
    code: 'COUNT_NEW_STOCK', items: 101, message: 'More than 100 items got stock after the count started. Count them, or send it as a partial count.',
  } });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId, asPartial: true })).resolves.toEqual({ kind: 'sent' });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ state: 'review', partial: true, totals: { lines: 6 + 101, counted: 6, newStock: 101 } });
  expect(await f.t.run(async ctx => (await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q =>
    q.eq('sessionId', sessionId).eq('status', 'pending')).collect()).length)).toBe(104);
});

it('ties a found lot to the real lot when the same code arrives, so the round never lists it twice', async () => {
  const f = await fixture();
  const sessionId = await f.start({ blind: false });
  const expiresAt = Date.now() + 120 * DAY;
  const found = await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-9000', expiresAt });
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, row._id === found ? 5 : 1, 0, `n-${String(row._id)}`)) });
  await f.t.run(ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: f.serum, delta: 5, kind: 'transfer_in', sourceKey: 'same-code', actor: 'buyer', lotReceipt: { code: 'L-9000', expiresAt } }));
  const lotId = await f.t.run(async ctx => (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-9000')).unique())!._id);
  expect((await f.lines(sessionId)).filter(row => row.lotCode === 'L-9000')).toMatchObject([{ _id: found, lotId, countedQty: 5, systemAtCount: 0 }]);
  // From now on the line measures against the lot's live balance.
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(found, 9, 1, 'again')] });
  expect((await f.lines(sessionId)).find(row => row._id === found)).toMatchObject({ systemAtCount: 5, diff: 4 });
  await expect(f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-9000', expiresAt })).resolves.toBe(found);
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId })).resolves.toEqual({ kind: 'sent' });
});

it('ties a found lot to a real lot only when the code and the expiry both match', async () => {
  const f = await fixture();
  const sessionId = await f.start({ blind: false });
  const expiresAt = Date.now() + 120 * DAY;
  const found = await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-9200', expiresAt });
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.branchId, variantId: f.serum, delta: 3, kind: 'transfer_in', sourceKey: 'same-code-later-expiry', actor: 'buyer',
    lotReceipt: { code: 'L-9200', expiresAt: expiresAt + 30 * DAY },
  }));
  const rows = (await f.lines(sessionId)).filter(row => row.lotCode === 'L-9200');
  // The counter's lot keeps its own expiry; the lot that arrived gets its own line.
  const own = rows.find(row => row._id === found);
  expect(own).toMatchObject({ foundLot: { code: 'L-9200', expiresAt } });
  expect(own).not.toHaveProperty('lotId');
  expect(rows.filter(row => row._id !== found)).toMatchObject([{ lotId: expect.any(String) as unknown, lotExpiresAt: expiresAt + 30 * DAY, newStockPending: true }]);
});

it('finds a lot’s own line however many lines the item has, so new stock never lists a lot twice', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const expiresAt = Date.now() + 200 * DAY;
  // More lines for one item than a bounded read of its lines returns; the last lot sorts last.
  const last = await f.t.run(async ctx => {
    let lotId: Id<'stockLots'> | undefined;
    for (let i = 0; i < 151; i++) {
      lotId = await ctx.db.insert('stockLots', { variantId: f.serum, code: `X-${i}`, expiresAt });
      await ctx.db.insert('stockCountLines', {
        sessionId, branchId: f.branchId, variantId: f.serum, lotId, label: 'Serum · Standard', status: 'pending',
        snapshotOnHand: 0, changed: false, overRule: false, recountRound: 0, revision: 0,
      });
    }
    return lotId!;
  });
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.branchId, variantId: f.serum, delta: 2, kind: 'transfer_in', sourceKey: 'x-150', actor: 'buyer', lotReceipt: { code: 'X-150', expiresAt },
  }));
  const lines = await f.t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q =>
    q.eq('sessionId', sessionId).eq('variantId', f.serum).eq('lotId', last)).collect());
  expect(lines).toHaveLength(1);
});

it('adds new stock to an open round without reading or writing the round document that counters save to', async () => {
  const f = await fixture();
  const sessionId = await f.start({ blind: false });
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `n-${String(row._id)}`)) });
  const expiresAt = Date.now() + 120 * DAY;
  const found = await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-9100', expiresAt });
  const fresh = await f.t.run(ctx => seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Late kit', status: 'archived' }));
  const round = await f.t.run(ctx => ctx.db.get(sessionId));
  const movements: [string, (ctx: MutationCtx) => Promise<unknown>][] = [
    ['receipt of a new item', ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: fresh, delta: 3, kind: 'purchase_receipt', sourceKey: 'rs-1', actor: 'buyer' })],
    ['return of a listed item', ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: 1, kind: 'return', sourceKey: 'rs-2', actor: 'till' })],
    ['transfer in of a new lot', ctx => writeStockMovement(ctx, {
      branchId: f.branchId, variantId: f.serum, delta: 2, kind: 'transfer_in', sourceKey: 'rs-3', actor: 'buyer', lotReceipt: { code: 'L-0800', expiresAt },
    })],
    ['receipt of the found lot', ctx => writeStockMovement(ctx, {
      branchId: f.branchId, variantId: f.serum, delta: 4, kind: 'purchase_receipt', sourceKey: 'rs-4', actor: 'buyer', lotReceipt: { code: 'L-9100', expiresAt },
    })],
  ];
  for (const [name, write] of movements) {
    const tables = await f.t.run(ctx => touchedTables(ctx, write));
    expect(tables, name).toEqual(['stockCountOpenRounds']);
  }
  // The round is as the counters left it; the new lines wait to be counted.
  expect(await f.t.run(ctx => ctx.db.get(sessionId))).toEqual(round);
  const after = await f.lines(sessionId);
  expect(after.filter(row => row.newStockPending).map(row => [row.variantId, row.lotCode ?? null]).sort()).toEqual([[f.serum, 'L-0800'], [fresh, null]].sort());
  const tied = after.find(row => row._id === found);
  expect(tied).toMatchObject({ lotId: expect.any(String) as unknown });
  expect(tied).not.toHaveProperty('newStockPending');
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { lines: 9, counted: 6, newStock: 2 } });
});

it('lets new stock be counted while the round waits for review or a recount, and clears it at the first save', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const rows = await f.lines(sessionId);
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: rows.map(row => save(row._id as Id<'stockCountLines'>, 1, 0, `n-${String(row._id)}`)) });
  await f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId });
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  const receive = (name: string) => f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name, status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 2, kind: 'purchase_receipt', sourceKey: name, actor: 'buyer' });
  });
  const robe = lineFor(rows, 'Robe');
  // In review: the new line is pending and countable; the counted lines stay closed.
  await receive('Review delivery');
  const inReview = lineFor(await f.lines(sessionId), 'Review delivery');
  expect(inReview).toMatchObject({ status: 'pending', newStockPending: true });
  await expect(header()).resolves.toMatchObject({ state: 'review', totals: { lines: 7, counted: 6, newStock: 1 } });
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(inReview._id, 2)] });
  await expect(header()).resolves.toMatchObject({ state: 'review', totals: { lines: 7, counted: 7, newStock: 0 } });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 3, 1)] }))
    .resolves.toMatchObject({ results: [{ kind: 'refused', lineId: robe._id, code: 'COUNT_NOT_COUNTING' }] });
  // In a recount: the same, and lines not sent back stay locked.
  await f.t.run(ctx => ctx.db.patch(sessionId, { state: 'recount', recountRound: 1 }));
  await receive('Recount delivery');
  const inRecount = lineFor(await f.lines(sessionId), 'Recount delivery');
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(inRecount._id, 2)] });
  await expect(header()).resolves.toMatchObject({ totals: { lines: 8, counted: 8, newStock: 0 } });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe._id, 3, 1)] }))
    .resolves.toMatchObject({ results: [{ kind: 'refused', lineId: robe._id, code: 'COUNT_LINE_LOCKED' }] });
  // A new line sent back before anyone counted it clears at its first count.
  await receive('Sent back delivery');
  const back = lineFor(await f.lines(sessionId), 'Sent back delivery');
  await f.t.run(ctx => ctx.db.patch(back._id, { status: 'recount', recountRound: 1 }));
  await expect(header()).resolves.toMatchObject({ totals: { newStock: 1 } });
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(back._id, 2)] });
  await expect(header()).resolves.toMatchObject({ totals: { lines: 9, counted: 9, newStock: 0 } });
  const counted = lineFor(await f.lines(sessionId), 'Sent back delivery');
  expect(counted).toMatchObject({ status: 'counted' });
  expect(counted).not.toHaveProperty('newStockPending');
});

it('refuses a found lot for a lot the round already lists, even after it sold out', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const lot = await f.t.run(async ctx => {
    const row = await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0390')).unique();
    await writeStockMovement(ctx, { branchId: f.branchId, variantId: f.serum, delta: -4, kind: 'sale', sourceKey: 'sell-out', actor: 'till', lotAllocations: [{ lotId: row!._id, quantity: 4 }] });
    return row!;
  });
  await expect(f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0390', expiresAt: lot.expiresAt }))
    .rejects.toMatchObject({ data: { code: 'COUNT_LOT_ALREADY_LISTED', message: 'L-0390 is already a lot of this item. Count it in its row above.' } });
  expect((await f.lines(sessionId)).filter(row => row.lotId === lot._id)).toHaveLength(1);
});

it('counts a lot that the system places in another bin as a new line of a Bin round', async () => {
  const f = await fixture();
  const lots = await f.t.run(async ctx => {
    const byCode = async (code: string) => (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', code)).unique())!;
    const [elsewhere, here] = [await byCode('L-0390'), await byCode('L-0431')];
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.serum, binId: f.binId, lotId: here._id, quantity: 2 });
    return { elsewhere, here };
  });
  const sessionId = await f.start({ scope: { kind: 'bin', binId: f.binId }, blind: false });
  expect((await f.lines(sessionId)).map(row => row.lotCode ?? row.label).sort()).toEqual(['L-0431', 'Robe · Standard']);
  const add = (code: string, expiresAt: number) => f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code, expiresAt });
  await expect(add('L-0390', lots.elsewhere.expiresAt + DAY)).rejects.toMatchObject(refusal('LOT_EXPIRY_CONFLICT'));
  const lineId = await add('L-0390', lots.elsewhere.expiresAt);
  const line = (await f.lines(sessionId)).find(row => row._id === lineId);
  expect(line).toMatchObject({ lotId: lots.elsewhere._id, binId: f.binId, snapshotOnHand: 0, lotCode: 'L-0390' });
  expect(line?.foundLot).toBeUndefined();
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(lineId, 3, 0, 'in-bin')] });
  expect((await f.lines(sessionId)).find(row => row._id === lineId)).toMatchObject({ systemAtCount: 0, diff: 3 });
  await expect(add('L-0431', lots.here.expiresAt)).rejects.toMatchObject(refusal('COUNT_LOT_ALREADY_LISTED'));
});

it('returns the stored result when a save is replayed after the round was sent', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const robe = lineFor(await f.lines(sessionId), 'Robe')._id;
  const entry = save(robe, 9, 0, 'once');
  const first = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [entry] });
  await f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [entry] })).resolves.toMatchObject({ results: first.results });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [entry, save(robe, 4, 1, 'new')] }))
    .resolves.toMatchObject({ results: [first.results[0], { kind: 'refused', lineId: robe, clientKey: 'new', code: 'COUNT_NOT_COUNTING' }] });
});

it('keeps each counter’s client keys to themselves', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const rows = await f.lines(sessionId);
  const robe = lineFor(rows, 'Robe')._id;
  const lot = lineFor(rows, 'Serum', 'L-0390')._id;
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 3, 0, 'line-1')] });
  // The same key from another counter is their own save: here a stale one, so a conflict.
  await expect(f.second.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 3, 0, 'line-1')] }))
    .resolves.toMatchObject({ results: [{ kind: 'conflict', theirs: { countedQty: 3, byLabel: 'nok@example.com' } }] });
  await expect(f.second.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(lot, 4, 0, 'lot-a'), save(robe, 5, 1, 'line-1')] }))
    .resolves.toMatchObject({ results: [{ kind: 'saved', lineId: lot, countedQty: 4 }, { kind: 'saved', lineId: robe, countedQty: 5 }] });
  const entries = await entriesOf(f, robe);
  expect(entries.map(entry => entry.actorLabel)).toEqual(['nok@example.com', 'aom@example.com']);
  // The first counter's replay still returns their own result.
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 3, 0, 'line-1')] }))
    .resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: 3, revision: 1 }] });
});

it('refuses quick counts and lot counts for items in the open round, but lets other stock work carry on', async () => {
  const f = await fixture();
  await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const robe = await f.level(f.robe);
  const quick = (variantId: Id<'productVariants'>, expectedRevision: number, operationKey: string) => f.lead.mutation(stock.postOperation, {
    branchId: f.branchId, kind: 'count', operationKey, reason: 'Shelf check', lines: [{ variantId, quantity: 1, expectedRevision }],
  });
  await expect(quick(f.robe, robe!.revision, 'q1')).rejects.toMatchObject({
    data: { code: 'stock_in_open_count', message: 'Robe · Standard is in the open count at Koh Samui. Count it there.' },
  });
  await expect(quick(f.unstocked, 0, 'q2')).resolves.toBeTruthy();
  const lot = await f.t.run(async ctx => {
    const row = await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0390')).unique();
    const balance = await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', f.branchId).eq('lotId', row!._id)).unique();
    return { lotId: row!._id, revision: balance!.revision ?? 0 };
  });
  await expect(f.lead.mutation(api.commerce.stockExpansion.countLot, {
    branchId: f.branchId, variantId: f.serum, lotId: lot.lotId, expectedRevision: lot.revision, expectedOnHand: 4, quantity: 3, requestId: 'lc', reason: 'Shelf',
  })).rejects.toMatchObject(refusal('stock_in_open_count'));
  await expect(f.lead.mutation(stock.postOperation, {
    branchId: f.branchId, kind: 'adjust', operationKey: 'adj', reasonCode: 'damaged', reason: 'Torn', lines: [{ variantId: f.robe, quantity: -1, expectedRevision: robe!.revision }],
  })).resolves.toBeTruthy();
  // Another branch's items are not in this round.
  const other = await f.level(f.robe, f.otherBranchId);
  await expect(f.lead.mutation(stock.postOperation, {
    branchId: f.otherBranchId, kind: 'count', operationKey: 'q3', reason: 'Shelf check', lines: [{ variantId: f.robe, quantity: 1, expectedRevision: other?.revision ?? 0 }],
  })).resolves.toBeTruthy();
});

it('refuses a quick count for an item of a Bin or Category round that is still preparing', async () => {
  const f = await fixture();
  const quick = (variantId: Id<'productVariants'>, expectedRevision: number, operationKey: string) => f.lead.mutation(stock.postOperation, {
    branchId: f.branchId, kind: 'count', operationKey, reason: 'Shelf check', lines: [{ variantId, quantity: 8, expectedRevision }],
  });
  const category = await f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'c', scope: { kind: 'category', categoryId: f.categoryId } });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId: category })).resolves.toMatchObject({ state: 'preparing' });
  await expect(quick(f.robe, 1, 'q1')).rejects.toMatchObject(refusal('stock_in_open_count'));
  await expect(quick(f.unstocked, 0, 'q2')).resolves.toBeTruthy();
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: category, reason: 'Wrong shelf' });
  await f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'b', scope: { kind: 'bin', binId: f.binId } });
  await expect(quick(f.robe, 1, 'q3')).rejects.toMatchObject(refusal('stock_in_open_count'));
  await expect(quick(f.unstocked, 1, 'q4')).resolves.toBeTruthy();
});

it('holds an item of a preparing Bin round by any position it has in that bin, and by none elsewhere', async () => {
  const f = await fixture();
  const sessionId = await f.lead.mutation(count.startCount, { branchId: f.branchId, operationKey: 'b', scope: { kind: 'bin', binId: f.binId } });
  await f.t.run(async ctx => {
    const lotId = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0431')).unique())!._id;
    // In the bin only as a lot; in the bin with nothing left; and in another bin only.
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.serum, binId: f.binId, lotId, quantity: 6 });
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.archived, binId: f.binId, quantity: 0 });
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.unstocked, binId: f.emptyBinId, quantity: 2 });
  });
  await expect(f.receiver.query(count.itemsInOpenCount, { branchId: f.branchId, variantIds: [f.robe, f.serum, f.unstocked, f.archived, f.recount] }))
    .resolves.toEqual({ sessionId, scopeLabel: 'Shop shelf C', variantIds: [f.robe, f.serum, f.archived] });
});

it('names the items a quick count would be refused for, to receivers only', async () => {
  const f = await fixture();
  const ask = (who: typeof f.receiver, variantIds: Id<'productVariants'>[], branchId = f.branchId) => who.query(count.itemsInOpenCount, { branchId, variantIds });
  await expect(ask(f.receiver, [f.robe])).resolves.toBeNull();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  await expect(ask(f.receiver, [f.unstocked, f.robe, f.robe])).resolves.toEqual({ sessionId, scopeLabel: 'Koh Samui', variantIds: [f.robe] });
  await expect(ask(f.receiver, [f.unstocked])).resolves.toBeNull();
  await expect(ask(f.receiver, [f.robe], f.otherBranchId)).resolves.toBeNull();
  await expect(ask(f.requester, [f.robe])).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(ask(f.receiver, Array.from({ length: 100 }, () => f.robe))).resolves.toMatchObject({ variantIds: [f.robe] });
  await expect(ask(f.receiver, Array.from({ length: 101 }, () => f.robe))).rejects.toMatchObject(refusal('INVALID_STOCK_LINES'));
});

it('refuses to switch lot tracking on for an item in an open round at any branch', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const owner = await ctx.db.query('staffGrants').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', 'owner')).unique();
    await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId: owner!._id, roles: { ...emptyStockRoles, lead: true }, revision: 1, changedBy: 'owner', changedAt: 1 });
  });
  await f.start({ branchId: f.otherBranchId, scope: { kind: 'items', variantIds: [f.unstocked] } });
  await expect(f.owner.mutation(api.commerce.stockExpansion.enableLotTracking, { branchId: f.branchId, variantId: f.unstocked }))
    .rejects.toMatchObject(refusal('stock_in_open_count'));
  await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const robe = await f.level(f.robe);
  await expect(f.owner.mutation(api.commerce.stockExpansion.convertLotTracking, {
    branchId: f.branchId, variantId: f.robe, requestId: 'convert-robe',
    branches: [{ branchId: f.branchId, expectedRevision: robe!.revision, lots: [{ code: 'R-1', expiresAt: Date.now() + 90 * DAY, quantity: 10 }] }],
  })).rejects.toMatchObject(refusal('stock_in_open_count'));
});

it('keeps a round within the line cap: items whole, partial when new stock is cut, partial kept on send', async () => {
  const f = await fixture();
  const items = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const full = { lines: 4_999, counted: 0, changed: 0, overRule: 0 };
  await f.t.run(ctx => ctx.db.patch(items, { totals: full }));
  // Serum brings two lots and only one fits.
  await expect(f.lead.mutation(count.addCountItem, { branchId: f.branchId, sessionId: items, variantId: f.serum }))
    .rejects.toMatchObject({ data: { code: 'COUNT_LINE_CAP', message: 'This count is full. Count the rest in another round.' } });
  expect(await f.t.run(async ctx => (await ctx.db.get(items))!.itemIds)).toEqual([f.robe]);
  // A round cut at the cap stays partial when it is sent.
  await f.t.run(ctx => ctx.db.patch(items, { partial: true, totals: { ...full, lines: 1 } }));
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: items, entries: [save(lineFor(await f.lines(items), 'Robe')._id, 10)] });
  await f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: items });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId: items })).resolves.toMatchObject({ state: 'review', partial: true });
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: items, reason: 'Practice round' });
  // A whole-branch round at the cap still lists new stock; past the cap it is partial, and sends only as partial.
  const branch = await f.start();
  await f.t.run(ctx => ctx.db.patch(branch, { totals: { ...full, lines: 5_000, counted: 5_000 } }));
  await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Over the cap', status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 2, kind: 'purchase_receipt', sourceKey: 'over-cap', actor: 'buyer' });
  });
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId: branch });
  await expect(header()).resolves.toMatchObject({ partial: true, lineCapReached: true, totals: { lines: 5_001, counted: 5_000, newStock: 1 } });
  const over = lineFor(await f.lines(branch), 'Over the cap');
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: branch, entries: [save(over._id, 2)] });
  await expect(header()).resolves.toMatchObject({ partial: true, totals: { lines: 5_001, counted: 5_001, newStock: 0 } });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: branch })).rejects.toMatchObject({
    data: { code: 'COUNT_NOT_FINISHED', message: 'This count reached its line limit, so it can only go as a partial count.' },
  });
  await expect(f.receiver.mutation(count.sendCountForReview, { branchId: f.branchId, sessionId: branch, asPartial: true })).resolves.toEqual({ kind: 'sent' });
  await expect(header()).resolves.toMatchObject({ state: 'review', partial: true });
});

it('refuses to add an item that brings no lines and leaves the round as it was', async () => {
  const f = await fixture();
  const gel = await f.t.run(ctx => seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Gel', tracked: [] }));
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const before = await f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  await expect(f.lead.mutation(count.addCountItem, { branchId: f.branchId, sessionId, variantId: gel })).rejects.toMatchObject({
    data: { code: 'COUNT_ITEM_NO_LOTS', message: 'Gel · Standard has no lots in stock here. Add the lot you find as a found lot.' },
  });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ revision: before.revision, totals: { lines: 1 } });
  expect(await f.t.run(async ctx => (await ctx.db.get(sessionId))!.itemIds)).toEqual([f.robe]);
  // A lead adds it as a found lot instead; a receiver can't add an item outside the round.
  await expect(f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: gel, code: 'G-1', expiresAt: Date.now() + 90 * DAY }))
    .rejects.toMatchObject(refusal('COUNT_ITEM_NOT_IN_SCOPE'));
  await expect(f.lead.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: gel, code: 'G-1', expiresAt: Date.now() + 90 * DAY })).resolves.toBeTruthy();
});

it('cancels only with a reason, by a lead, and changes no stock', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const robe = lineFor(await f.lines(sessionId), 'Robe')._id;
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 2)] });
  await expect(f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: '  ' }))
    .rejects.toMatchObject(refusal('COUNT_REASON_REQUIRED'));
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'Counted the wrong shelf' });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId }))
    .resolves.toMatchObject({ state: 'cancelled', cancelReason: 'Counted the wrong shelf', totals: { counted: 1 } });
  expect((await f.level(f.robe))).toMatchObject({ onHand: 10, revision: 1 });
  expect(await f.t.run(ctx => ctx.db.query('stockMovements').withIndex('by_branch_and_kind_and_date', q => q.eq('branchId', f.branchId).eq('kind', 'count')).first())).toBeNull();
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 3, 1, 'after')] }))
    .rejects.toMatchObject(refusal('COUNT_NOT_COUNTING'));
});

it('lets only the owner set the recount rule, with a stale guard and one history row', async () => {
  const f = await fixture();
  await expect(f.lead.mutation(count.setCountRule, { branchId: f.branchId, units: 6, expectedRevision: 0 })).rejects.toThrow('Not authorized');
  await expect(f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 0, expectedRevision: 0 })).rejects.toMatchObject(refusal('INVALID_COUNT_RULE'));
  await expect(f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 2.5, expectedRevision: 0 })).rejects.toMatchObject(refusal('INVALID_COUNT_RULE'));
  expect(await f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 6, expectedRevision: 0 })).toBe(1);
  await expect(f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 8, expectedRevision: 0 })).rejects.toMatchObject(refusal('STALE_STOCK_POLICY'));
  expect(await f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 6, expectedRevision: 1 })).toBe(1);
  await expect(f.lead.query(stock.access, { branchId: f.branchId })).resolves.toMatchObject({ countRecountUnits: 6, policyRevision: 1 });
  const rows = await f.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockBranchPolicy').eq('entityId', f.branchId)).collect());
  expect(rows.map(row => [row.kind, row.before, row.after])).toEqual([['count_rule_changed', { countRecountUnits: 4 }, { countRecountUnits: 6 }]]);
  // The rule is copied onto a round when it starts.
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  await f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 2, expectedRevision: 1 });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ recountUnits: 6 });
});

it('finds a counted item by the barcode on its line, then by SKU', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const find = (code: string) => f.receiver.query(count.findCountItem, { branchId: f.branchId, sessionId, code });
  await expect(find('8850002')).resolves.toMatchObject({ kind: 'match', variantId: f.serum, lots: true, lineIds: expect.arrayContaining([expect.any(String), expect.any(String)]) as unknown });
  await expect(find('rob-1')).resolves.toMatchObject({ kind: 'match', variantId: f.robe, lots: false });
  await expect(find('CAN-1')).resolves.toMatchObject({ kind: 'notInCount', variantId: f.unstocked, label: 'Candle · Standard' });
  await expect(find('nothing-here')).resolves.toEqual({ kind: 'none' });
  await f.t.run(async ctx => {
    const robeLine = await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId).eq('variantId', f.robe)).first();
    await ctx.db.patch(robeLine!._id, { barcode: '8850002' });
  });
  await expect(find('8850002')).resolves.toMatchObject({ kind: 'choose', options: [expect.anything(), expect.anything()] as unknown });
});

it('lets a lead add an item to a partial round, with its own snapshot', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] }, blind: false });
  const added = await f.lead.mutation(count.addCountItem, { branchId: f.branchId, sessionId, variantId: f.serum });
  expect(added.lineIds).toHaveLength(2);
  expect(await f.lead.mutation(count.addCountItem, { branchId: f.branchId, sessionId, variantId: f.serum })).toEqual(added);
  const rows = await f.lines(sessionId);
  expect(lineFor(rows, 'Serum', 'L-0431')).toMatchObject({ snapshotOnHand: 6 });
  const branch = await f.t.run(ctx => ctx.db.patch(sessionId, { scope: { kind: 'branch' } }));
  expect(branch).toBeNull();
  await expect(f.lead.mutation(count.addCountItem, { branchId: f.branchId, sessionId, variantId: f.unstocked })).rejects.toMatchObject(refusal('COUNT_SCOPE_FIXED'));
});

it('offers a lead the branch bins and the staff who may be named counters', async () => {
  const f = await fixture();
  const options = await f.lead.query(count.countStartOptions, { branchId: f.branchId });
  expect(options.bins.map(bin => bin.name).sort()).toEqual(['Back room', 'Shop shelf C']);
  // The owner, and leads and receivers who are bound and assigned; the requester is not offered.
  expect(options.counters.map(row => row.label)).toEqual(['aom@example.com', 'nok@example.com', 'owner@example.com', 'ploy@example.com']);
  // Every offered counter is one startCount accepts.
  await f.start({ counters: options.counters.map(row => row.staffGrantId) });
  await f.t.run(ctx => ctx.db.patch(f.secondId, { tokenIdentifier: undefined }));
  expect((await f.lead.query(count.countStartOptions, { branchId: f.branchId })).counters.map(row => row.label)).not.toContain('aom@example.com');
  await expect(f.receiver.query(count.countStartOptions, { branchId: f.branchId })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
});

it('offers only the owner at a branch with no stock staff, and refuses a lead of another branch', async () => {
  const f = await fixture();
  const hillId = await f.t.run(ctx => seedTestBranch(ctx, 'hill-shop'));
  await expect(f.owner.query(count.countStartOptions, { branchId: hillId })).resolves.toEqual({
    bins: [], counters: [{ staffGrantId: expect.any(String) as unknown, label: 'owner@example.com' }], leads: [],
  });
  await expect(f.lead.query(count.countStartOptions, { branchId: hillId })).rejects.toMatchObject(refusal('BRANCH_FORBIDDEN'));
  // Staff granted at both branches are offered at the second one too; its bins are its own.
  const other = await f.lead.query(count.countStartOptions, { branchId: f.otherBranchId });
  expect(other.bins).toEqual([]);
  expect(other.counters.map(row => row.label)).toEqual(['aom@example.com', 'nok@example.com', 'owner@example.com', 'ploy@example.com']);
});

it('shows current stock on an open count, and "matches the system" saves the balance at the moment of saving', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] }, blind: false });
  const sell = (key: string) => f.t.run(ctx => writeStockMovement(ctx, { branchId: f.branchId, variantId: f.robe, delta: -1, kind: 'sale', sourceKey: key, actor: 'till' }));
  await sell('sale-1');
  const rows = await f.lines(sessionId);
  const robe = lineFor(rows, 'Robe')._id;
  // The snapshot stays as it was at the start; the sheet shows stock as it is now.
  expect(lineFor(rows, 'Robe')).toMatchObject({ snapshotOnHand: 10, onHand: 9 });
  expect(lineFor(rows, 'Serum', 'L-0390')).toMatchObject({ onHand: 4 });
  await expect(f.receiver.query(count.countItemLines, { branchId: f.branchId, sessionId, variantId: f.robe })).resolves.toMatchObject([{ onHand: 9 }]);
  // A sale between what the counter saw (9) and the save: the count is the balance at the save.
  await sell('sale-2');
  const match = { ...save(robe, 9, 0, 'match-1'), matchSystem: true };
  const saved = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [match] });
  expect(saved.results).toMatchObject([{ kind: 'saved', lineId: robe, countedQty: 8, revision: 1 }]);
  expect(lineFor(await f.lines(sessionId), 'Robe')).toMatchObject({ countedQty: 8, systemAtCount: 8, diff: 0, changed: false, onHand: 8 });
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ totals: { counted: 1, changed: 0 } });
  const entries = await entriesOf(f, robe);
  expect(entries.map(entry => [entry.mode, entry.quantity, entry.countedQty, entry.matchSystem])).toEqual([['replace', 8, 8, true]]);
  // A replay returns the stored result; the same key as a typed count is a different operation.
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [match] })).resolves.toMatchObject({ results: saved.results });
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 9, 0, 'match-1')] }))
    .rejects.toMatchObject(refusal('STOCK_KEY_CONFLICT'));
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [{ ...save(robe, 1, 1, 'match-add', 'add'), matchSystem: true }] }))
    .rejects.toMatchObject(refusal('INVALID_COUNT_ENTRIES'));
  // A closed round shows no current stock.
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'Practice round' });
  expect(lineFor(await f.lines(sessionId), 'Robe')).not.toHaveProperty('onHand');

  // A blind round never takes "matches the system": the counter never saw a system number.
  const blindId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  const blindRobe = lineFor(await f.lines(blindId), 'Robe');
  expect(blindRobe).not.toHaveProperty('onHand');
  await expect(f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId: blindId, entries: [{ ...save(blindRobe._id, 0, 0, 'blind-match'), matchSystem: true }] }))
    .rejects.toMatchObject(refusal('COUNT_BLIND'));
  expect(lineFor(await f.lines(blindId), 'Robe')).toMatchObject({ status: 'pending', revision: 0 });
});

it('refuses a line it cannot take on its own and saves the rest of the batch', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  const rows = await f.lines(sessionId);
  const robe = lineFor(rows, 'Robe')._id;
  const early = lineFor(rows, 'Serum', 'L-0390')._id;
  const late = lineFor(rows, 'Serum', 'L-0431')._id;
  const otherId = await f.lead.mutation(count.startCount, { branchId: f.otherBranchId, operationKey: 'other-round', scope: { kind: 'items', variantIds: [f.robe] } });
  await f.drain();
  const [stranger] = (await f.lead.query(count.countLines, { branchId: f.otherBranchId, sessionId: otherId, paginationOpts: page })).page;
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId });

  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(robe, 999_998, 0, 'big')] });
  const batch = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [
    save(robe, 5, 1, 'over', 'add'), save(stranger._id, 1, 0, 'stranger'), save(early, 4, 0, 'early'),
  ] });
  expect(batch.results).toEqual([
    { kind: 'refused', lineId: robe, clientKey: 'over', code: 'COUNT_TOO_LARGE', message: 'That number is too large.' },
    { kind: 'refused', lineId: stranger._id, clientKey: 'stranger', code: 'COUNT_LINE_NOT_FOUND', message: 'This line is not in the count.' },
    { kind: 'saved', lineId: early, clientKey: 'early', countedQty: 4, revision: 1 },
  ]);
  await expect(header()).resolves.toMatchObject({ totals: { counted: 2 } });
  expect(lineFor(await f.lines(sessionId), 'Robe')).toMatchObject({ countedQty: 999_998, revision: 1 });
  // Add mine past the cap is refused the same way.
  await expect(f.second.mutation(count.resolveCountConflict, {
    branchId: f.branchId, sessionId, lineId: robe, choice: 'add', quantity: 3, expectedRevision: 1, clientKey: 'add-over',
  })).resolves.toMatchObject({ kind: 'refused', code: 'COUNT_TOO_LARGE' });

  // In a recount only the lines sent back take a count; the rest of the batch still saves.
  await f.t.run(async ctx => {
    await ctx.db.patch(late, { status: 'recount', recountRound: 1 });
    await ctx.db.patch(sessionId, { state: 'recount', recountRound: 1 });
  });
  const before = (await header()).revision;
  const recount = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(early, 5, 1, 'locked'), save(late, 6, 0, 'sent-back')] });
  expect(recount.results).toMatchObject([
    { kind: 'refused', lineId: early, code: 'COUNT_LINE_LOCKED', message: 'Only the lines sent back can be counted now.' },
    { kind: 'saved', lineId: late, countedQty: 6 },
  ]);
  // A batch with nothing saved leaves the round document alone.
  const refusedOnly = await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(early, 5, 1, 'locked-2')] });
  expect(refusedOnly.results).toMatchObject([{ kind: 'refused', code: 'COUNT_LINE_LOCKED' }]);
  expect((await header()).revision).toBe(before + 1);
});

it('lists every line of one item, blind-safe, however far down the sheet it is', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const serum = await f.receiver.query(count.countItemLines, { branchId: f.branchId, sessionId, variantId: f.serum });
  expect(serum.map(line => line.lotCode).sort()).toEqual(['L-0390', 'L-0431']);
  expect(serum[0]).toMatchObject({ variantId: f.serum, label: 'Serum · Standard', status: 'pending', revision: 0 });
  expectBlind(serum, 'countItemLines');
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'Practice round' });
  const items = await f.start({ scope: { kind: 'items', variantIds: [f.robe] }, blind: false });
  await expect(f.receiver.query(count.countItemLines, { branchId: f.branchId, sessionId: items, variantId: f.serum })).resolves.toEqual([]);
  await expect(f.receiver.query(count.countItemLines, { branchId: f.branchId, sessionId: items, variantId: f.robe })).resolves.toMatchObject([{ snapshotOnHand: 10, onHand: 10 }]);
  await expect(f.receiver.query(count.countItemLines, { branchId: f.otherBranchId, sessionId: items, variantId: f.robe })).rejects.toMatchObject(refusal('COUNT_NOT_FOUND'));
});

// A barcode typed into a count box can be saved before anyone knows it was one. Putting an empty box back takes the count
// away again: the same revision check as a save, only the counter's own count, and the round's totals go back with it.
it('takes a counter’s own count back to not counted', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const robe = lineFor(await f.lines(sessionId), 'Robe');
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  const before = await header();
  const take = (who: typeof f.receiver, entry: ReturnType<typeof save> & { clear?: boolean }) =>
    who.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [entry] });
  await take(f.receiver, save(robe._id, 8));
  const clear = { ...save(robe._id, 0, 1, 'clear-1'), clear: true };
  // Another counter's count, and a revision that has moved on, are left as they are.
  await expect(take(f.second, { ...clear, clientKey: 'clear-other' })).resolves.toMatchObject({ results: [{ kind: 'conflict', theirs: { countedQty: 8 } }] });
  await expect(take(f.receiver, { ...clear, clientKey: 'clear-stale', expectedRevision: 0 })).resolves.toMatchObject({ results: [{ kind: 'conflict' }] });
  await expect(take(f.receiver, clear)).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: null, revision: 2 }] });
  const after = lineFor(await f.lines(sessionId), 'Robe');
  expect([after.status, after.countedQty, after.revision]).toEqual(['pending', undefined, 2]);
  expect((await header()).totals).toEqual(before.totals);
  // The same key again answers the same, and writes nothing.
  await expect(take(f.receiver, clear)).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: null, revision: 2 }] });
  // Nothing to take back: nothing is written.
  await expect(take(f.receiver, { ...clear, clientKey: 'clear-2', expectedRevision: 2 })).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: null, revision: 2 }] });
  // A clear carries no number, and the same access rules as a save.
  await expect(take(f.receiver, { ...save(robe._id, 3, 2, 'clear-3'), clear: true })).rejects.toMatchObject({ data: { code: 'INVALID_COUNT_ENTRIES' } });
  await expect(take(f.requester, { ...clear, clientKey: 'clear-4', expectedRevision: 2 })).rejects.toMatchObject({ data: { code: expect.any(String) as unknown } });
  // It counts again afterwards.
  await expect(take(f.receiver, save(robe._id, 9, 2))).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: 9 }] });
});

it('gives a cleared new-stock line its pending mark back', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  const variantId = await f.t.run(async ctx => {
    const id = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Late delivery', status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId: id, delta: 5, kind: 'purchase_receipt', sourceKey: 'late', actor: 'buyer' });
    return id;
  });
  const header = () => f.lead.query(count.countSession, { branchId: f.branchId, sessionId });
  const before = await header();
  const late = (await f.lines(sessionId)).find(row => row.variantId === variantId)!;
  const lineId = late._id as Id<'stockCountLines'>;
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [save(lineId, 8)] });
  await f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [{ ...save(lineId, 0, 1, 'clear-late'), clear: true }] });
  expect((await f.lines(sessionId)).find(row => row._id === lineId)).toMatchObject({ status: 'pending', newStockPending: true });
  expect((await header()).totals).toEqual(before.totals);
});
