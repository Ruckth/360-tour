// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { legacyUnattributedLotCode } from './private/stockExpansionLedger';
import { readStockLevel } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const lots = api.commerce.stockLots;
const expansion = api.commerce.stockExpansion;
const minute = 60_000;
const day = 24 * 60 * minute;

afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'lotowner@example.com', emailVerified: true, tokenIdentifier: 'issuer|lot-owner' });
  const receiverIdentity = { email: 'shelf@example.com', emailVerified: true, tokenIdentifier: 'issuer|shelf' };
  const receiver = t.withIdentity(receiverIdentity);
  const fixture = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'lotowner@example.com')).unique())!;
    const now = Date.now();
    const receiverGrant = await ctx.db.insert('staffGrants', {
      email: receiverIdentity.email, role: 'cashier', tokenIdentifier: receiverIdentity.tokenIdentifier,
      branchIds: [branchId], createdAt: now, updatedAt: now, updatedByEmail: 'lotowner@example.com',
    });
    const all = { requester: true, buyer: true, receiver: true, lead: true, approver: true };
    const receiverOnly = { requester: false, buyer: false, receiver: true, lead: false, approver: false };
    await ctx.db.insert('stockGrants', { staffGrantId: ownerGrant._id, branchId, roles: all, revision: 1, changedBy: 'seed', changedAt: now });
    await ctx.db.insert('stockGrants', { staffGrantId: receiverGrant, branchId, roles: receiverOnly, revision: 1, changedBy: 'seed', changedAt: now });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 1 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'After-sun gel', status: 'active', vatProfile: 'standard',
      options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 1, revision: 0,
    });
    const variantId = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: '200 ml', productName: 'After-sun gel', price: 1000, status: 'active', revision: 0,
    });
    return { branchId, variantId };
  });
  const scope = { branchId: fixture.branchId, variantId: fixture.variantId };
  await owner.mutation(expansion.enableLotTracking, scope);
  async function addLot(code: string, expiresAt: number, quantity: number) {
    await owner.mutation(expansion.adjustLot, {
      ...scope, requestId: 'add-' + code, change: { kind: 'add', lot: { code, expiresAt } }, reason: 'Verified receipt', quantity,
    });
    return t.run(async ctx => (await ctx.db.query('stockLots').withIndex('by_variantId_and_code',
      q => q.eq('variantId', fixture.variantId).eq('code', code)).unique())!._id);
  }
  const balance = (lotId: Id<'stockLots'>) => t.run(async ctx => (await ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_lotId', q => q.eq('branchId', fixture.branchId).eq('lotId', lotId)).unique())!);
  return { t, owner, receiver, scope, addLot, balance, ...fixture };
}

it('lists only expired lots with stock, flags likely typos, shows the legacy lot as unidentified, flagged first then oldest', async () => {
  const { t, owner, receiver, scope, addLot, branchId, variantId } = await setup();
  const now = Date.now();
  const old = await addLot('L-0377', now - 2 * minute, 2);
  const typo = await addLot('L-0412', now - minute, 6);
  await addLot('L-0440', now + 100 * day, 3);
  const empty = await addLot('L-0300', now - 3 * minute, 1);
  await owner.mutation(expansion.adjustLot, { ...scope, requestId: 'empty', reason: 'Gone', quantity: 1, change: { kind: 'remove', lotId: empty } });
  // L-0377 arrived months before it expired; the legacy lot has no real date.
  const legacy = await t.run(async ctx => {
    await ctx.db.patch(old, { receivedAt: now - 180 * day });
    const lotId = await ctx.db.insert('stockLots', { variantId, code: legacyUnattributedLotCode, expiresAt: 1, receivedAt: now - day });
    await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt: 1, onHand: 1, inStock: true, revision: 1 });
    const level = (await readStockLevel(ctx, branchId, variantId))!;
    await ctx.db.patch(level._id, { onHand: level.onHand + 1, revision: level.revision + 1 });
    return lotId;
  });

  const review = await owner.query(lots.expiredLotsReview, { branchId });
  expect(review.canWriteOff).toBe(true);
  expect(review.lots.map(row => row.lotId)).toEqual([typo, legacy, old]);
  expect(review.lots[0]).toMatchObject({ code: 'L-0412', onHand: 6, held: 0, inBins: 0, writable: 6, likelyTypedWrong: true, unidentified: false, productName: 'After-sun gel', label: '200 ml' });
  expect(review.lots[1]).toMatchObject({ unidentified: true, likelyTypedWrong: false, onHand: 1 });
  expect(review.lots[2]).toMatchObject({ code: 'L-0377', likelyTypedWrong: false, receivedAt: now - 180 * day });
  expect(JSON.stringify(review)).not.toMatch(/cost|value/i);

  const receiverView = await receiver.query(lots.expiredLotsReview, { branchId });
  expect(receiverView.canWriteOff).toBe(false);
  expect(receiverView.lots).toHaveLength(3);
});

it('writes off each lot once with the missing units as lost, and records one umbrella operation', async () => {
  const { t, owner, addLot, balance, branchId, variantId } = await setup();
  const lotId = await addLot('L-0412', Date.now() - minute, 6);
  const { revision } = await balance(lotId);
  const result = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'expired-1', lots: [{ lotId, expectedRevision: revision!, found: 5 }],
  });
  expect(result).toMatchObject({ units: 6, skipped: [] });
  expect(await balance(lotId)).toMatchObject({ onHand: 0, inStock: false });
  const { movements, operation, level } = await t.run(async ctx => ({
    movements: await ctx.db.query('stockMovements').withIndex('by_sourceKey').collect(),
    operation: await ctx.db.get(result.operationId),
    level: await readStockLevel(ctx, branchId, variantId),
  }));
  const writeOffs = movements.filter(row => row.kind === 'write_off');
  expect(writeOffs.map(row => [row.delta, row.reasonCode, row.sourceId])).toEqual(expect.arrayContaining([
    [-5, 'expired', result.operationId], [-1, 'lost', result.operationId],
  ]));
  expect(writeOffs).toHaveLength(2);
  expect(operation).toMatchObject({ kind: 'adjust', reasonCode: 'expired', branchId });
  expect(operation!.lines.map(line => line.delta).sort()).toEqual([-1, -5]);
  expect(level?.onHand).toBe(0);
  const evidence = await t.run(ctx => Promise.all(writeOffs.map(row => ctx.db.query('stockLotMovements')
    .withIndex('by_movementId', q => q.eq('movementId', row._id)).unique())));
  expect(evidence.map(row => row?.allocations[0]?.lotId)).toEqual([lotId, lotId]);
  expect((await owner.query(lots.expiredLotsReview, { branchId })).lots).toEqual([]);
});

it('skips held units and units in bins and reports them', async () => {
  const { t, owner, addLot, balance, branchId, variantId } = await setup();
  const lotId = await addLot('L-0377', Date.now() - minute, 4);
  await t.run(async ctx => {
    const now = Date.now();
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Back shelf', normalizedName: 'back shelf' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId, binId, lotId, quantity: 1 });
    await ctx.db.insert('stockReservations', {
      branchId, variantId, sourceKey: 'hold-before-midnight', quantity: 1, expiresAt: now + 30 * minute,
      allocations: [{ lotId, quantity: 1 }], state: 'active', actor: 'seed', createdAt: now - 10 * minute,
    });
  });
  const review = await owner.query(lots.expiredLotsReview, { branchId });
  expect(review.lots[0]).toMatchObject({ onHand: 4, held: 1, inBins: 1, writable: 2 });
  const result = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'expired-held', lots: [{ lotId, expectedRevision: review.lots[0]!.revision, found: 4 }],
  });
  expect(result).toMatchObject({ units: 2, skipped: [{ lotId, held: 1, inBins: 1 }] });
  expect(await balance(lotId)).toMatchObject({ onHand: 2, inStock: true });
});

it('refuses the whole batch when any lot changed since the review', async () => {
  const { owner, addLot, balance, branchId } = await setup();
  const first = await addLot('L-0001', Date.now() - 2 * minute, 3);
  const second = await addLot('L-0002', Date.now() - minute, 2);
  const [a, b] = [await balance(first), await balance(second)];
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'stale', lots: [
      { lotId: first, expectedRevision: a.revision!, found: 3 },
      { lotId: second, expectedRevision: (b.revision ?? 0) - 1, found: 2 },
    ],
  })).rejects.toMatchObject({ data: { code: 'STALE_STOCK_LOT', lotId: second } });
  expect((await balance(first)).onHand).toBe(3);
  expect((await balance(second)).onHand).toBe(2);
});

it('replays the same request key without writing twice, and refuses a reused key with other details', async () => {
  const { t, owner, addLot, balance, branchId } = await setup();
  const lotId = await addLot('L-0412', Date.now() - minute, 6);
  const request = { branchId, operationKey: 'expired-replay', lots: [{ lotId, expectedRevision: (await balance(lotId)).revision!, found: 6 }] };
  const first = await owner.mutation(lots.writeOffExpiredLots, request);
  const count = () => t.run(async ctx => (await ctx.db.query('stockMovements').withIndex('by_sourceKey').collect()).length);
  const before = await count();
  await expect(owner.mutation(lots.writeOffExpiredLots, request)).resolves.toMatchObject({ operationId: first.operationId, units: 6 });
  expect(await count()).toBe(before);
  await expect(owner.mutation(lots.writeOffExpiredLots, { ...request, lots: [{ ...request.lots[0]!, found: 5 }] }))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
});

it('refuses a receiver and lots that have not expired', async () => {
  const { owner, receiver, addLot, balance, branchId } = await setup();
  const expired = await addLot('L-0412', Date.now() - minute, 2);
  const future = await addLot('L-0500', Date.now() + day, 2);
  await expect(receiver.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'receiver', lots: [{ lotId: expired, expectedRevision: (await balance(expired)).revision!, found: 2 }],
  })).rejects.toThrow('required stock permission');
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'future', lots: [{ lotId: future, expectedRevision: (await balance(future)).revision!, found: 2 }],
  })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_NOT_EXPIRED' } });
});

it('undoing a write-off through the correction flow puts the units back into the same lot', async () => {
  const { t, owner, addLot, balance, branchId, scope } = await setup();
  const lotId = await addLot('L-0377', Date.now() - minute, 4);
  await addLot('L-0390', Date.now() + 20 * day, 3);
  const { operationId } = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'undo-me', lots: [{ lotId, expectedRevision: (await balance(lotId)).revision!, found: 4 }],
  });
  const movementId = (await t.run(ctx => ctx.db.get(operationId)))!.lines[0]!.movementId;
  const level = await t.run(ctx => readStockLevel(ctx, branchId, scope.variantId));
  await owner.mutation(api.commerce.stock.postCorrection, {
    branchId, movementId, quantity: 4, expectedRevision: level!.revision, reason: 'Wrong lot, these were fine',
    operationKey: 'undo-write-off',
  });
  expect(await balance(lotId)).toMatchObject({ onHand: 4, inStock: true });
  const view = await owner.query(expansion.lotBalances, scope);
  expect(view.lots.find(row => row.lotId === lotId)).toMatchObject({ onHand: 4, expired: true });
  expect(view.lots.find(row => row.code === 'L-0390')).toMatchObject({ onHand: 3 });
  expect((await owner.query(lots.expiredLotsReview, { branchId })).lots.map(row => row.lotId)).toEqual([lotId]);
});

it('gives new lots an arrival date at both insert sites', async () => {
  const { t, owner, addLot, branchId } = await setup();
  const before = Date.now();
  const received = await addLot('L-0001', before + day, 2);
  expect((await t.run(ctx => ctx.db.get(received)))!.receivedAt).toBeGreaterThanOrEqual(before);

  const fresh = await t.run(async ctx => {
    const product = (await ctx.db.query('products').first())!;
    const variantId = await ctx.db.insert('productVariants', {
      productId: product._id, optionValueIds: [], label: '50 ml', price: 500, status: 'active', revision: 0,
    });
    await ctx.db.insert('stockLevels', { branchId, variantId, productId: product._id, onHand: 2, revision: 1, needsRecount: false });
    return variantId;
  });
  await owner.mutation(expansion.convertLotTracking, {
    branchId, variantId: fresh, requestId: 'convert', branches: [{ branchId, expectedRevision: 1, lots: [{ code: 'C-1', expiresAt: before + day, quantity: 2 }] }],
  });
  const converted = await t.run(async ctx => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', fresh).eq('code', 'C-1')).unique());
  expect(converted!.receivedAt).toBeGreaterThanOrEqual(before);
});

it('backfills arrival dates from the earliest positive movement, idempotently, across continued pages', async () => {
  vi.useFakeTimers();
  const { t, owner, addLot, scope } = await setup();
  const now = Date.now();
  const lotId = await addLot('L-0412', now - minute, 6);
  const other = await addLot('L-0377', now - 2 * minute, 2);
  // A later receipt into the same lot, then a removal: neither may move the arrival date forward.
  vi.setSystemTime(now + 3 * day);
  await owner.mutation(expansion.adjustLot, {
    ...scope, requestId: 'more', change: { kind: 'add', lot: { code: 'L-0412', expiresAt: now - minute } }, reason: 'Found more', quantity: 1,
  });
  await owner.mutation(expansion.adjustLot, { ...scope, requestId: 'less', reason: 'Broken', quantity: 1, change: { kind: 'remove', lotId } });
  const firstReceipt = await t.run(async ctx => {
    const rows = await ctx.db.query('stockMovements').withIndex('by_sourceKey').collect();
    await ctx.db.patch(lotId, { receivedAt: undefined });
    await ctx.db.patch(other, { receivedAt: undefined });
    return Math.min(...rows.filter(row => row.delta > 0 && row.after === 6).map(row => row.createdAt));
  });

  const page = await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 1, cursor: null }, continueBatches: true });
  expect(page.isDone).toBe(false);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const [lot, second] = await t.run(ctx => Promise.all([ctx.db.get(lotId), ctx.db.get(other)]));
  expect(lot!.receivedAt).toBe(firstReceipt);
  expect(second!.receivedAt).toBeLessThanOrEqual(firstReceipt);

  // A second full run changes nothing.
  let updated = 0;
  let cursor: string | null = null;
  for (;;) {
    const rerun: { updated: number; isDone: boolean; continueCursor: string } = await t.mutation(
      internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 25, cursor } });
    updated += rerun.updated;
    if (rerun.isDone) break;
    cursor = rerun.continueCursor;
  }
  expect(updated).toBe(0);
  expect((await t.run(ctx => ctx.db.get(lotId)))!.receivedAt).toBe(firstReceipt);
});
