// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { legacyUnattributedLotCode } from './private/stockExpansionLedger';
import { readStockLevel, writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const lots = api.commerce.stockLots;
const expansion = api.commerce.stockExpansion;
const minute = 60_000;
const day = 24 * 60 * minute;

// Scheduled pages and lot-expiry timers run only when a test drains them; the clock itself stays real.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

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
  const lotIdOf = (code: string, variantId = fixture.variantId) => t.run(async ctx => (await ctx.db.query('stockLots')
    .withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', code)).unique())!._id);
  let receipts = 0;
  /** Receives units into a lot, as a receipt without an order (or another receipt kind). */
  async function receive(code: string, expiresAt: number, quantity: number, kind: 'direct_receipt' | 'purchase_receipt' | 'opening' = 'direct_receipt') {
    await t.run(ctx => writeStockMovement(ctx, {
      ...scope, kind, delta: quantity, actor: 'seed', sourceKey: `receive-${++receipts}`, lotReceipt: { code, expiresAt },
    }));
    return lotIdOf(code);
  }
  /** Adds units found on the shelf: a lot adjustment, not a receipt. */
  async function found(code: string, expiresAt: number, quantity: number) {
    await owner.mutation(expansion.adjustLot, {
      ...scope, requestId: `found-${++receipts}`, change: { kind: 'add', lot: { code, expiresAt } }, reason: 'Found on the shelf', quantity,
    });
    return lotIdOf(code);
  }
  const balance = (lotId: Id<'stockLots'>) => t.run(async ctx => (await ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_lotId', q => q.eq('branchId', fixture.branchId).eq('lotId', lotId)).unique())!);
  async function holdAndBin(lotId: Id<'stockLots'>, held: number, inBins: number) {
    await t.run(async ctx => {
      const now = Date.now();
      const binId = await ctx.db.insert('stockBins', { branchId: fixture.branchId, name: 'Back shelf', normalizedName: 'back shelf' });
      await ctx.db.insert('stockBinPositions', { ...scope, binId, lotId, quantity: inBins });
      await ctx.db.insert('stockReservations', {
        ...scope, sourceKey: `hold-${lotId}`, quantity: held, expiresAt: now + 30 * minute,
        allocations: [{ lotId, quantity: held }], state: 'active', actor: 'seed', createdAt: now - 10 * minute,
      });
    });
  }
  return { t, owner, receiver, scope, receive, found, balance, holdAndBin, ...fixture };
}

/** A tracked item seeded straight into the tables: `lots` lots of 10 units (the first expired), holds of 1 on the others. */
async function seedTrackedItem(ctx: MutationCtx, branchId: Id<'branches'>, name: string, shape: { lots: number; holds: number }) {
  const now = Date.now();
  const categoryId = await ctx.db.insert('productCategories', { name, sort: 1 });
  const productId = await ctx.db.insert('products', {
    categoryId, name, status: 'active', vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 1, revision: 0,
  });
  const variantId = await ctx.db.insert('productVariants', {
    productId, optionValueIds: [], label: '50 ml', productName: name, price: 1000, status: 'active', revision: 0, lotTracked: true,
  });
  await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: now });
  const lotIds: Id<'stockLots'>[] = [];
  for (let index = 0; index < shape.lots; index++) {
    const expiresAt = index === 0 ? now - minute : now + (index + 1) * day;
    const lotId = await ctx.db.insert('stockLots', { variantId, code: `${name}-${index}`, expiresAt, receivedAt: now - 300 * day });
    await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: 10, inStock: true, revision: 1 });
    lotIds.push(lotId);
  }
  await ctx.db.insert('stockLevels', { branchId, variantId, productId, onHand: 10 * shape.lots, revision: 1, needsRecount: false });
  for (let index = 0; index < shape.holds; index++) {
    await ctx.db.insert('stockReservations', {
      branchId, variantId, sourceKey: `${name}-hold-${index}`, quantity: 1, expiresAt: now + day,
      allocations: [{ lotId: lotIds[1 + (index % (shape.lots - 1))]!, quantity: 1 }], state: 'active', actor: 'seed', createdAt: now,
    });
  }
  return { variantId, expired: lotIds[0]! };
}

it('lists only expired lots with stock, flags likely typos, shows the legacy lot as unidentified, flagged first then oldest', async () => {
  const { t, owner, receiver, scope, receive, branchId, variantId } = await setup();
  const now = Date.now();
  const old = await receive('L-0377', now - 2 * minute, 2);
  const typo = await receive('L-0412', now - minute, 6);
  await receive('L-0440', now + 100 * day, 3);
  const empty = await receive('L-0300', now - 3 * minute, 1);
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
  expect(review.lots[0]).toMatchObject({ code: 'L-0412', onHand: 6, likelyTypedWrong: true, unidentified: false, productName: 'After-sun gel', label: '200 ml' });
  expect(review.lots[0]).not.toHaveProperty('writable');
  expect(review.lots[1]).toMatchObject({ unidentified: true, likelyTypedWrong: false, onHand: 1 });
  expect(review.lots[2]).toMatchObject({ code: 'L-0377', likelyTypedWrong: false, receivedAt: now - 180 * day });
  expect(JSON.stringify(review)).not.toMatch(/cost|value/i);

  const sheet = await owner.query(lots.expiredLotsToWriteOff, { branchId });
  expect(sheet.lots.map(row => row.lotId)).toEqual([typo, legacy, old]);
  expect(sheet.lots[0]).toMatchObject({ held: 0, inBins: 0, writable: 6, unchecked: false });

  const receiverView = await receiver.query(lots.expiredLotsReview, { branchId });
  expect(receiverView.canWriteOff).toBe(false);
  expect(receiverView.lots).toHaveLength(3);
  await expect(receiver.query(lots.expiredLotsToWriteOff, { branchId })).rejects.toThrow('required stock permission');
});

it('keeps Balances and the card working when one item drifts or has too many holds, and the sheet marks only those items', async () => {
  const { t, owner, branchId } = await setup();
  const { good, drifted, busy } = await t.run(async ctx => {
    const good = await seedTrackedItem(ctx, branchId, 'Good', { lots: 2, holds: 0 });
    const drifted = await seedTrackedItem(ctx, branchId, 'Drifted', { lots: 2, holds: 0 });
    const busy = await seedTrackedItem(ctx, branchId, 'Busy', { lots: 12, holds: 101 });
    // The branch balance no longer matches the item's lots.
    const level = (await readStockLevel(ctx, branchId, drifted.variantId))!;
    await ctx.db.patch(level._id, { onHand: level.onHand + 1 });
    return { good, drifted, busy };
  });
  await expect(owner.query(api.commerce.stock.listBalances, { branchId, paginationOpts: { numItems: 25, cursor: null } })).resolves.toBeTruthy();
  const card = await owner.query(lots.expiredLotsReview, { branchId });
  expect(card.lots.map(row => row.lotId).sort()).toEqual([good.expired, drifted.expired, busy.expired].sort());

  const sheet = await owner.query(lots.expiredLotsToWriteOff, { branchId });
  const byLot = new Map(sheet.lots.map(row => [row.lotId, row]));
  expect(byLot.get(good.expired)).toMatchObject({ unchecked: false, writable: 10 });
  expect(byLot.get(drifted.expired)).toMatchObject({ unchecked: true, writable: 0, held: 0, inBins: 0 });
  expect(byLot.get(busy.expired)).toMatchObject({ unchecked: true, writable: 0 });
  // The healthy item can still be written off from the same list.
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'good-only', lots: [{ lotId: good.expired, expectedRevision: 1, free: 10, found: 10 }],
  })).resolves.toMatchObject({ units: 10 });
});

it('writes off each lot once with the missing units as lost, and records one umbrella operation', async () => {
  const { t, owner, receive, balance, branchId, variantId } = await setup();
  const lotId = await receive('L-0412', Date.now() - minute, 6);
  const { revision } = await balance(lotId);
  const result = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'expired-1', lots: [{ lotId, expectedRevision: revision!, free: 6, found: 5 }],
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

it('writes off two lots of one item in one batch', async () => {
  const { t, owner, receive, balance, branchId, variantId } = await setup();
  const first = await receive('L-0001', Date.now() - 2 * minute, 3);
  const second = await receive('L-0002', Date.now() - minute, 4);
  await receive('L-0003', Date.now() + 30 * day, 5);
  const result = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'two-lots', lots: [
      { lotId: first, expectedRevision: (await balance(first)).revision!, free: 3, found: 3 },
      { lotId: second, expectedRevision: (await balance(second)).revision!, free: 4, found: 1 },
    ],
  });
  expect(result).toMatchObject({ units: 7, skipped: [] });
  expect(await balance(first)).toMatchObject({ onHand: 0, inStock: false });
  expect(await balance(second)).toMatchObject({ onHand: 0, inStock: false });
  const operation = await t.run(ctx => ctx.db.get(result.operationId));
  expect(operation!.lines.map(line => line.delta)).toEqual([-3, -1, -3]);
  expect((await t.run(ctx => readStockLevel(ctx, branchId, variantId)))!.onHand).toBe(5);
});

it('skips held units and units in bins and reports them, also on a replay', async () => {
  const { owner, receive, balance, holdAndBin, branchId } = await setup();
  const lotId = await receive('L-0377', Date.now() - minute, 4);
  await holdAndBin(lotId, 1, 1);
  const review = await owner.query(lots.expiredLotsToWriteOff, { branchId });
  expect(review.lots[0]).toMatchObject({ onHand: 4, held: 1, inBins: 1, writable: 2 });
  const request = { branchId, operationKey: 'expired-held', lots: [{ lotId, expectedRevision: review.lots[0]!.revision, free: 2, found: 2 }] };
  const result = await owner.mutation(lots.writeOffExpiredLots, request);
  expect(result).toMatchObject({ units: 2, skipped: [{ lotId, held: 1, inBins: 1 }] });
  expect(await balance(lotId)).toMatchObject({ onHand: 2, inStock: true });
  await expect(owner.mutation(lots.writeOffExpiredLots, request)).resolves.toEqual(result);
});

it('counts only free units as found: held and binned units stay, and more than the free units is refused', async () => {
  const { t, owner, receive, holdAndBin, branchId, variantId } = await setup();
  const lotId = await receive('L-0412', Date.now() - minute, 10);
  await holdAndBin(lotId, 4, 4);
  const review = await owner.query(lots.expiredLotsToWriteOff, { branchId });
  expect(review.lots[0]).toMatchObject({ onHand: 10, held: 4, inBins: 4, writable: 2 });
  const { revision } = review.lots[0]!;
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'too-many', lots: [{ lotId, expectedRevision: revision, free: 2, found: 3 }],
  })).rejects.toMatchObject({ data: { code: 'STOCK_FOUND_NOT_FREE', lotId, writable: 2 } });
  // Nothing found on the shelf: only the 2 free units can leave, as Lost.
  const result = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'none-found', lots: [{ lotId, expectedRevision: revision, free: 2, found: 0 }],
  });
  expect(result).toMatchObject({ units: 2, skipped: [{ lotId, held: 4, inBins: 4 }] });
  const { level, operation } = await t.run(async ctx => ({
    level: await readStockLevel(ctx, branchId, variantId), operation: await ctx.db.get(result.operationId),
  }));
  expect(level!.onHand).toBe(8);
  const movements = await t.run(ctx => Promise.all(operation!.lines.map(line => ctx.db.get(line.movementId))));
  expect(movements.map(row => [row!.delta, row!.reasonCode])).toEqual([[-2, 'lost']]);
});

it('refuses a write-off when the lot\'s free units changed after the review, though its revision did not', async () => {
  const { t, owner, receive, balance, holdAndBin, branchId, variantId } = await setup();
  const lotId = await receive('L-0377', Date.now() - minute, 10);
  await holdAndBin(lotId, 0, 6);
  const review = (await owner.query(lots.expiredLotsToWriteOff, { branchId })).lots[0]!;
  expect(review).toMatchObject({ onHand: 10, inBins: 6, writable: 4 });
  // The binned units go back to Unassigned: still on the premises, and nobody reviewed them as free.
  const binId = await t.run(async ctx => (await ctx.db.query('stockBins').first())!._id);
  await owner.mutation(api.commerce.stock.relocateBinStock, { branchId, variantId, from: binId, to: null, lotId, quantity: 6, requestKey: 'move-out' });
  expect((await balance(lotId)).revision).toBe(review.revision);
  const request = (free: number) => ({ branchId, operationKey: `free-${free}`, lots: [{ lotId, expectedRevision: review.revision, free, found: 4 }] });
  await expect(owner.mutation(lots.writeOffExpiredLots, request(4)))
    .rejects.toMatchObject({ data: { code: 'STOCK_FOUND_NOT_FREE', lotId, writable: 10 } });
  expect(await balance(lotId)).toMatchObject({ onHand: 10 });
  // Reviewed again with all 10 free: the 6 not found on the shelf leave as Lost.
  await expect(owner.mutation(lots.writeOffExpiredLots, request(10))).resolves.toMatchObject({ units: 10 });
});

it('flags a likely typo from the arrival day: 7 days after it is fine, earlier is flagged, and an expiry before arrival counts back', async () => {
  const { t, owner, receive, branchId } = await setup();
  const arrivalDay = resortMidnight(resortTodayIso(Date.now() - 30 * day));
  const dated = [
    ['ON-TIME', arrivalDay + 7 * day],
    ['ONE-DAY-SHORT', arrivalDay + 7 * day - 1],
    ['BEFORE', arrivalDay - 3 * day],
  ] as const;
  for (const [code, expiresAt] of dated) {
    const lotId = await receive(code, expiresAt, 1);
    await t.run(async ctx => {
      const row = (await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique())!;
      // Arrived at 10:00 resort time on the arrival day.
      await ctx.db.patch(lotId, { receivedAt: arrivalDay + 10 * 60 * minute });
      await ctx.db.patch(row._id, { expiresAt });
    });
  }
  const review = await owner.query(lots.expiredLotsReview, { branchId });
  const byCode = new Map(review.lots.map(row => [row.code, row]));
  expect(byCode.get('ON-TIME')).toMatchObject({ likelyTypedWrong: false, daysAfterArrival: 7 });
  expect(byCode.get('ONE-DAY-SHORT')).toMatchObject({ likelyTypedWrong: true, daysAfterArrival: 6 });
  expect(byCode.get('BEFORE')).toMatchObject({ likelyTypedWrong: true, daysAfterArrival: -3 });
});

it('refuses stale lots, another branch\'s lot, unexpired lots, a receiver, and a batch with nothing free', async () => {
  const { t, owner, receiver, receive, balance, holdAndBin, branchId, variantId } = await setup();
  const first = await receive('L-0001', Date.now() - 2 * minute, 3);
  const second = await receive('L-0002', Date.now() - minute, 2);
  const [a, b] = [await balance(first), await balance(second)];
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'stale', lots: [
      { lotId: first, expectedRevision: a.revision!, free: 3, found: 3 },
      { lotId: second, expectedRevision: (b.revision ?? 0) - 1, free: 2, found: 2 },
    ],
  })).rejects.toMatchObject({ data: { code: 'STALE_STOCK_LOT', lotId: second } });
  expect((await balance(first)).onHand).toBe(3);
  expect((await balance(second)).onHand).toBe(2);

  const elsewhere = await t.run(async ctx => {
    const otherBranch = await seedTestBranch(ctx, 'phuket');
    const lotId = await ctx.db.insert('stockLots', { variantId, code: 'P-1', expiresAt: Date.now() - day });
    await ctx.db.insert('stockLotBalances', { branchId: otherBranch, variantId, lotId, expiresAt: Date.now() - day, onHand: 2, inStock: true, revision: 1 });
    return lotId;
  });
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'elsewhere', lots: [{ lotId: elsewhere, expectedRevision: 1, free: 2, found: 2 }],
  })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_NOT_FOUND', lotId: elsewhere } });

  const future = await receive('L-0500', Date.now() + day, 2);
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'future', lots: [{ lotId: future, expectedRevision: (await balance(future)).revision!, free: 2, found: 2 }],
  })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_NOT_EXPIRED' } });
  await expect(receiver.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'receiver', lots: [{ lotId: first, expectedRevision: a.revision!, free: 3, found: 3 }],
  })).rejects.toThrow('required stock permission');

  await holdAndBin(second, 1, 1);
  await expect(owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'all-held', lots: [{ lotId: second, expectedRevision: b.revision!, free: 0, found: 0 }],
  })).rejects.toMatchObject({ data: { code: 'STOCK_NOTHING_TO_WRITE_OFF' } });
});

it('replays the same request key without writing twice, and refuses a reused key with other details', async () => {
  const { t, owner, receive, balance, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() - minute, 6);
  const request = { branchId, operationKey: 'expired-replay', lots: [{ lotId, expectedRevision: (await balance(lotId)).revision!, free: 6, found: 6 }] };
  const first = await owner.mutation(lots.writeOffExpiredLots, request);
  const count = () => t.run(async ctx => (await ctx.db.query('stockMovements').withIndex('by_sourceKey').collect()).length);
  const before = await count();
  await expect(owner.mutation(lots.writeOffExpiredLots, request)).resolves.toEqual({ operationId: first.operationId, units: 6, skipped: [] });
  expect(await count()).toBe(before);
  await expect(owner.mutation(lots.writeOffExpiredLots, { ...request, lots: [{ ...request.lots[0]!, found: 5 }] }))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
});

it('undoing a write-off through the correction flow puts the units back into the same lot', async () => {
  const { t, owner, receive, balance, branchId, scope } = await setup();
  const lotId = await receive('L-0377', Date.now() - minute, 4);
  await receive('L-0390', Date.now() + 20 * day, 3);
  const { operationId } = await owner.mutation(lots.writeOffExpiredLots, {
    branchId, operationKey: 'undo-me', lots: [{ lotId, expectedRevision: (await balance(lotId)).revision!, free: 4, found: 4 }],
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

it('dates new lots from receipts only: found and converted lots stay undated and are never flagged', async () => {
  const { t, owner, receive, found, branchId } = await setup();
  const before = Date.now();
  for (const [code, kind] of [['R-1', 'direct_receipt'], ['R-2', 'purchase_receipt'], ['R-3', 'opening']] as const) {
    const lotId = await receive(code, before + day, 2, kind);
    expect((await t.run(ctx => ctx.db.get(lotId)))!.receivedAt).toBeGreaterThanOrEqual(before);
  }
  const shelf = await found('F-1', before - day, 1);
  expect((await t.run(ctx => ctx.db.get(shelf)))!.receivedAt).toBeUndefined();

  const fresh = await t.run(async ctx => {
    const product = (await ctx.db.query('products').first())!;
    const variantId = await ctx.db.insert('productVariants', {
      productId: product._id, optionValueIds: [], label: '50 ml', price: 500, status: 'active', revision: 0,
    });
    await ctx.db.insert('stockLevels', { branchId, variantId, productId: product._id, onHand: 5, revision: 1, needsRecount: false });
    return variantId;
  });
  // The shelf already holds a lot that expired 10 days ago; staff enter its real date when converting.
  await owner.mutation(expansion.convertLotTracking, {
    branchId, variantId: fresh, requestId: 'convert', branches: [{ branchId, expectedRevision: 1, lots: [
      { code: 'OLD-1', expiresAt: before - 10 * day, quantity: 2 }, { code: 'NEW-1', expiresAt: before + 90 * day, quantity: 3 },
    ] }],
  });
  const converted = await t.run(ctx => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', fresh).eq('code', 'OLD-1')).unique());
  expect(converted!.receivedAt).toBeUndefined();
  const review = await owner.query(lots.expiredLotsReview, { branchId });
  const old = review.lots.find(row => row.code === 'OLD-1');
  expect(old).toMatchObject({ likelyTypedWrong: false });
  expect(old?.receivedAt).toBeUndefined();
  expect(review.lots.find(row => row.code === 'F-1')).toMatchObject({ likelyTypedWrong: false });
});

it('backfills arrival from the earliest receipt only, in any page order, continues by itself, and a rerun changes nothing', async () => {
  vi.useFakeTimers();
  const { t, owner, receive, found, scope, branchId } = await setup();
  const t0 = Date.now();
  const received = await receive('L-0412', t0 + 25 * day, 6);
  const foundFirst = await found('L-0500', t0 + 25 * day, 1);
  const neverReceived = await found('L-0600', t0 + 25 * day, 1);
  // Later: another receipt into the first lot, a receipt into the found lot, then a found unit and a removal.
  vi.setSystemTime(t0 + 3 * day);
  await receive('L-0412', t0 + 25 * day, 1);
  await receive('L-0500', t0 + 25 * day, 2, 'purchase_receipt');
  await found('L-0412', t0 + 25 * day, 1);
  await owner.mutation(expansion.adjustLot, { ...scope, requestId: 'less', reason: 'Broken', quantity: 1, change: { kind: 'remove', lotId: received } });
  // A lot converted before arrival dates existed, with a unit found later: still no receipt.
  const converted = await t.run(async ctx => {
    const product = (await ctx.db.query('products').first())!;
    const variantId = await ctx.db.insert('productVariants', { productId: product._id, optionValueIds: [], label: '50 ml', price: 500, status: 'active', revision: 0 });
    await ctx.db.insert('stockLevels', { branchId, variantId, productId: product._id, onHand: 5, revision: 1, needsRecount: false });
    return variantId;
  });
  await owner.mutation(expansion.convertLotTracking, {
    branchId, variantId: converted, requestId: 'convert', branches: [{ branchId, expectedRevision: 1, lots: [{ code: 'C-1', expiresAt: t0 + 25 * day, quantity: 5 }] }],
  });
  await owner.mutation(expansion.adjustLot, {
    branchId, variantId: converted, requestId: 'found-converted', reason: 'Found one in the back', quantity: 1,
    change: { kind: 'add', lot: { code: 'C-1', expiresAt: t0 + 25 * day } },
  });
  const convertedLot = (await t.run(ctx => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', converted).eq('code', 'C-1')).unique()))!._id;
  const clear = () => t.run(async ctx => {
    for (const lotId of [received, foundFirst, neverReceived, convertedLot]) await ctx.db.patch(lotId, { receivedAt: undefined });
  });
  const arrival = () => t.run(ctx => Promise.all([received, foundFirst, neverReceived, convertedLot].map(async lotId => (await ctx.db.get(lotId))!.receivedAt ?? null)));
  const expected = [t0, t0 + 3 * day, null, null];

  await clear();
  const first = await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 1, cursor: null }, continueBatches: true });
  expect(first.isDone).toBe(false);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await arrival()).toEqual(expected);

  // The same pages run last to first give the same dates.
  const cursors: (string | null)[] = [null];
  for (;;) {
    const page = await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 1, cursor: cursors[cursors.length - 1]! } });
    if (page.isDone) break;
    cursors.push(page.continueCursor);
  }
  await clear();
  for (const cursor of cursors.reverse()) {
    await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 1, cursor } });
  }
  expect(await arrival()).toEqual(expected);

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
  expect(await arrival()).toEqual(expected);
  vi.setSystemTime(t0 + 26 * day);
  const review = await owner.query(lots.expiredLotsReview, { branchId });
  expect(review.lots.find(row => row.lotId === convertedLot)).toMatchObject({ likelyTypedWrong: false });
});

it('never changes an arrival date a person corrected', async () => {
  const { t, receive } = await setup();
  const lotId = await receive('L-0412', Date.now() + 25 * day, 6);
  const corrected = Date.now() + day;
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: corrected, arrivalCorrectedAt: Date.now() }));
  const result = await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 25, cursor: null } });
  expect(result).toMatchObject({ updated: 0, isDone: true });
  expect((await t.run(ctx => ctx.db.get(lotId)))!.receivedAt).toBe(corrected);
});

it('records who adjusted a lot', async () => {
  const { t, found, variantId } = await setup();
  await found('L-0500', Date.now() + 30 * day, 2);
  const movement = await t.run(ctx => ctx.db.query('stockMovements').withIndex('by_variantId_and_createdAt', q => q.eq('variantId', variantId)).first());
  expect(movement).toMatchObject({ kind: 'lot_adjustment', actorLabel: 'lotowner@example.com', actorSearch: 'lotowner@example.com' });
});

describe('writing off units of one lot', () => {
  const write = (lotId: Id<'stockLots'>, branchId: Id<'branches'>, expectedRevision: number, extra: object = {}) =>
    ({ branchId, lotId, operationKey: 'lot-off-1', expectedRevision, quantity: 1, reasonCode: 'damaged' as const, ...extra });

  it('posts one write-off on that lot with its reason and who did it, once per key', async () => {
    const { t, owner, receive, balance, branchId, variantId } = await setup();
    // The other lot expires first: the till would take it, the write-off must not.
    const first = await receive('L-1', Date.now() + 10 * day, 5);
    const second = await receive('L-2', Date.now() + 20 * day, 4);
    const args = write(second, branchId, (await balance(second)).revision!);
    const result = await owner.mutation(lots.writeOffLotUnits, args);
    expect(await owner.mutation(lots.writeOffLotUnits, args)).toEqual(result);
    expect(await balance(first)).toMatchObject({ onHand: 5 });
    expect(await balance(second)).toMatchObject({ onHand: 3 });
    const { movement, operation, level } = await t.run(async ctx => ({
      movement: await ctx.db.get(result.movementId), operation: await ctx.db.get(result.operationId), level: await readStockLevel(ctx, branchId, variantId),
    }));
    expect(movement).toMatchObject({ kind: 'write_off', delta: -1, before: 9, after: 8, reasonCode: 'damaged', actorLabel: 'lotowner@example.com', sourceId: result.operationId });
    expect(operation).toMatchObject({ kind: 'adjust', reasonCode: 'damaged', lines: [{ delta: -1, movementId: result.movementId }] });
    expect(level?.onHand).toBe(8);
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, quantity: 2 })).rejects.toThrow('already used for different details');
  });

  it('refuses a receiver, a stale lot, no units, Other without words, and another branch\'s lot', async () => {
    const { t, owner, receiver, receive, balance, branchId } = await setup();
    const lotId = await receive('L-1', Date.now() + 10 * day, 5);
    const { revision } = await balance(lotId);
    const args = write(lotId, branchId, revision!);
    await expect(receiver.mutation(lots.writeOffLotUnits, args)).rejects.toThrow('required stock permission');
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, expectedRevision: revision! - 1 })).rejects.toThrow('Stock changed after your review');
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, quantity: 0 })).rejects.toThrow('whole number');
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, reasonCode: 'other', reason: '  ' })).rejects.toThrow('Enter a reason');
    const elsewhere = await t.run(async ctx => {
      const otherId = await seedTestBranch(ctx, 'phuket');
      const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'lotowner@example.com')).unique())!;
      await ctx.db.insert('stockGrants', {
        staffGrantId: grant._id, branchId: otherId, revision: 1, changedBy: 'seed', changedAt: Date.now(),
        roles: { requester: true, buyer: true, receiver: true, lead: true, approver: true },
      });
      return otherId;
    });
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, branchId: elsewhere })).rejects.toThrow('no stock at the selected branch');
    expect(await balance(lotId)).toMatchObject({ onHand: 5, revision });
  });

  it('never takes more than the lot\'s free units: held and binned units stay', async () => {
    const { owner, receive, balance, holdAndBin, branchId } = await setup();
    const lotId = await receive('L-1', Date.now() + 10 * day, 6);
    await receive('L-2', Date.now() + 20 * day, 9);
    await holdAndBin(lotId, 2, 3);
    const args = write(lotId, branchId, (await balance(lotId)).revision!);
    await expect(owner.mutation(lots.writeOffLotUnits, { ...args, quantity: 2 })).rejects.toThrow('Fewer units of this lot are free');
    await owner.mutation(lots.writeOffLotUnits, args);
    expect(await balance(lotId)).toMatchObject({ onHand: 5 });
  });

  it('is undone by the correction path into the same lot, even one it emptied', async () => {
    const { t, owner, receive, balance, branchId, variantId } = await setup();
    const lotId = await receive('L-1', Date.now() + 10 * day, 2);
    await receive('L-2', Date.now() + 5 * day, 3);
    const { movementId } = await owner.mutation(lots.writeOffLotUnits, write(lotId, branchId, (await balance(lotId)).revision!, { quantity: 2 }));
    expect(await balance(lotId)).toMatchObject({ onHand: 0, inStock: false });
    const level = (await t.run(ctx => readStockLevel(ctx, branchId, variantId)))!;
    await owner.mutation(api.commerce.stock.postCorrection, {
      branchId, movementId, quantity: 2, expectedRevision: level.revision, reason: 'Undone', operationKey: 'undo-lot-off',
    });
    expect(await balance(lotId)).toMatchObject({ onHand: 2, inStock: true });
    expect((await t.run(ctx => readStockLevel(ctx, branchId, variantId)))!.onHand).toBe(5);
  });
});
