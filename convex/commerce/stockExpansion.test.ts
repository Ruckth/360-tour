// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import { CHECKOUT_STOCK_HOLD_MS } from '../shared/commerce/caps';
import { lotExpired } from '../shared/commerce/stock';
import { resortDateTime, resortMidnight } from '../shared/time';
import schema from '../schema';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { allocateStockLots, readStockAvailability } from './private/stockAvailability';
import { legacyUnattributedLotCode, readStockReturnLots } from './private/stockExpansionLedger';
import { readStockLevel, writeStockMovement } from './private/stockLedger';
import { consumeStock, extendPaidPickupHold, releaseStock, reserveStock } from './private/stockReservations';

const modules = import.meta.glob('/convex/**/*.ts');
const endpoints = api.commerce.stockExpansion;
const minute = 60_000;

afterEach(() => vi.useRealTimers());

async function setup() {
  const t = convexTest(schema, modules);
  const identity = { email: 'stockowner@example.com', emailVerified: true, tokenIdentifier: 'issuer|stock-owner' };
  const owner = await asTestOwner(t, identity);
  const receiverIdentity = { email: 'receiver@example.com', emailVerified: true, tokenIdentifier: 'issuer|receiver' };
  const receiver = t.withIdentity(receiverIdentity);
  const senderIdentity = { email: 'sender@example.com', emailVerified: true, tokenIdentifier: 'issuer|sender' };
  const sender = t.withIdentity(senderIdentity);
  const fixture = await t.run(async ctx => {
    const originId = await seedTestBranch(ctx);
    const destinationId = await seedTestBranch(ctx, 'phuket');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', identity.email)).unique())!;
    const now = Date.now();
    const receiverGrant = await ctx.db.insert('staffGrants', {
      email: receiverIdentity.email, role: 'cashier', tokenIdentifier: receiverIdentity.tokenIdentifier,
      branchIds: [destinationId], createdAt: now, updatedAt: now, updatedByEmail: identity.email,
    });
    const senderGrant = await ctx.db.insert('staffGrants', {
      email: senderIdentity.email, role: 'cashier', tokenIdentifier: senderIdentity.tokenIdentifier,
      branchIds: [originId], createdAt: now, updatedAt: now, updatedByEmail: identity.email,
    });
    const all = { requester: true, buyer: true, receiver: true, lead: true, approver: true };
    for (const [staffGrantId, branchId, roles] of [
      [ownerGrant._id, originId, all],
      [ownerGrant._id, destinationId, all],
      [senderGrant, originId, { requester: true, buyer: true, receiver: false, lead: false, approver: false }],
      [receiverGrant, destinationId, { requester: false, buyer: false, receiver: true, lead: false, approver: false }],
    ] as const) {
      await ctx.db.insert('stockGrants', { staffGrantId, branchId, roles, revision: 1, changedBy: identity.email, changedAt: now });
    }
    const categoryId = await ctx.db.insert('productCategories', { name: 'Clinic shop', sort: 1 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'Stock item', status: 'active', vatProfile: 'standard',
      options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 1, revision: 0,
    });
    const variantId = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: 'Stock item', price: 1000, status: 'active', revision: 0,
    });
    return { branchId: originId, originId, destinationId, variantId };
  });
  return { t, owner, receiver, sender, ...fixture };
}

it('dispatches once, requires destination authority, and closes a partial transfer with shortage evidence', async () => {
  const { t, owner, receiver, originId, destinationId, variantId } = await setup();
  await t.run(ctx => writeStockMovement(ctx, {
    branchId: originId, variantId, delta: 8, kind: 'opening', sourceKey: 'opening', actor: 'seed',
  }));
  const draft = { originId, destinationId, lines: [{ variantId, quantity: 3 }], requestId: 'draft' };
  const transferId = await owner.mutation(endpoints.createTransfer, draft);
  expect(await owner.mutation(endpoints.createTransfer, draft)).toBe(transferId);
  await expect(receiver.mutation(endpoints.sendTransfer, { transferId, revision: 0 })).rejects.toThrow('access to this branch');
  await owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 });
  await owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 });
  const afterDispatch = await receiver.query(endpoints.transferDetail, { transferId, branchId: destinationId });
  expect(afterDispatch!.transfer.state).toBe('inTransit');
  const lineId = afterDispatch!.lines[0]!._id;
  const receipt = { transferId, requestId: 'received-1', lines: [{ lineId, quantity: 2 }] };
  const eventId = await receiver.mutation(endpoints.receiveTransfer, receipt);
  expect(await receiver.mutation(endpoints.receiveTransfer, receipt)).toBe(eventId);
  await expect(receiver.mutation(endpoints.receiveTransfer, {
    ...receipt, requestId: 'excess',
  })).rejects.toThrow('exceeds the quantity still in transit');
  await expect(receiver.mutation(endpoints.closeTransferShort, { transferId, requestId: 'short', reason: 'One missing', reviewed: [{ lineId, quantity: 1 }] }))
    .rejects.toThrow('required stock permission');
  await owner.mutation(endpoints.closeTransferShort, { transferId, requestId: 'short', reason: 'One missing', reviewed: [{ lineId, quantity: 1 }] });
  const final = await owner.query(endpoints.transferDetail, { transferId, branchId: originId });
  expect(final!.transfer).toMatchObject({ state: 'short', shortageReason: 'One missing' });
  expect(final!.lines).toMatchObject([{ quantity: 3, received: 2 }]);
  expect(await t.run(async ctx => [
    (await readStockLevel(ctx, originId, variantId))?.onHand,
    (await readStockLevel(ctx, destinationId, variantId))?.onHand,
  ])).toEqual([5, 2]);
});

it('allocates earliest eligible lots and traces their custody and original expiry across transfer and sale return', async () => {
  const { t, owner, receiver, sender, originId, destinationId, variantId } = await setup();
  const now = Date.now();
  const scope = { branchId: originId, variantId };
  await owner.mutation(endpoints.enableLotTracking, scope);
  await expect(owner.query(endpoints.trackedItems, { branchId: originId, variantIds: [variantId] })).resolves.toEqual([variantId]);
  await expect(owner.query(api.commerce.stock.selectedBalances, { branchId: originId, variantIds: [variantId] }))
    .resolves.toMatchObject([{ variantId, lotTracked: true, onHand: 0 }]);
  for (const [code, expiresAt, quantity] of [
    ['expired', now - 86_400_000, 2], ['early', now + 100 * minute, 2], ['late', now + 200 * minute, 5],
  ] as const) {
    await owner.mutation(endpoints.adjustLot, {
      ...scope, requestId: code, change: { kind: 'add', lot: { code, expiresAt } }, reason: 'Verified receipt', quantity,
    });
  }
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ onHand: 9, sellable: 7 });
  const transferId = await owner.mutation(endpoints.createTransfer, {
    originId, destinationId, requestId: 'tracked-draft', lines: [{ variantId, quantity: 3 }],
  });
  await owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 });
  const line = (await receiver.query(endpoints.transferDetail, { transferId, branchId: destinationId }))!.lines[0]!;
  expect(line.lots).toMatchObject([{ code: 'early', quantity: 2 }, { code: 'late', quantity: 1 }]);
  await expect(receiver.mutation(endpoints.receiveTransfer, {
    transferId, requestId: 'missing-lot', lines: [{ lineId: line._id, quantity: 1 }],
  })).rejects.toThrow('Confirm the shipped lot');
  const [early, late] = line.lots;
  const expired = (await owner.query(endpoints.lotBalances, scope)).lots.find(lot => lot.code === 'expired')!;
  await expect(receiver.mutation(endpoints.receiveTransfer, {
    transferId, requestId: 'unshipped', lines: [{ lineId: line._id, quantity: 1, allocations: [{ lotId: expired.lotId, quantity: 1 }] }],
  })).rejects.toThrow('exceeds the dispatch');
  const partial = { transferId, requestId: 'partial', lines: [{ lineId: line._id, quantity: 1, allocations: [{ lotId: early!.lotId, quantity: 1 }] }] };
  await expect(sender.mutation(endpoints.receiveTransfer, partial)).rejects.toThrow('access to this branch');
  expect(await t.run(ctx => readStockLevel(ctx, destinationId, variantId))).toBeNull();
  const first = await receiver.mutation(endpoints.receiveTransfer, partial);
  expect(await receiver.mutation(endpoints.receiveTransfer, partial)).toBe(first);
  await expect(receiver.mutation(endpoints.receiveTransfer, { ...partial, lines: [{
    lineId: line._id, quantity: 1, allocations: [{ lotId: late!.lotId, quantity: 1 }],
  }] })).rejects.toThrow('used for a different action');
  const second = await owner.mutation(endpoints.receiveTransfer, {
    transferId, requestId: 'received', lines: [{ lineId: line._id, quantity: 2,
      allocations: [{ lotId: early!.lotId, quantity: 1 }, { lotId: late!.lotId, quantity: 1 }],
    }],
  });
  expect(second).not.toBe(first);
  const { page } = await receiver.query(endpoints.transferEvents, {
    branchId: destinationId, transferId, paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page).toMatchObject([
    { actor: 'stockowner@example.com', receipts: [{ quantity: 2 }] },
    { actor: 'receiver@example.com', receipts: [{ quantity: 1 }] },
  ]);
  const dest = { ...scope, branchId: destinationId };
  const sale = await t.run(ctx => writeStockMovement(ctx, {
    ...dest, delta: -2, kind: 'sale', actor: 'cashier', sourceKey: 'tracked-sale',
  }));
  expect(await receiver.query(endpoints.movementLots, { branchId: destinationId, movementId: sale.movementId }))
    .toMatchObject({ allocations: [{ code: 'early', quantity: 2 }] });
  const returned = await t.run(ctx => writeStockMovement(ctx, {
    ...dest, delta: 1, kind: 'return', actor: 'cashier', sourceKey: 'tracked-return', originalMovementId: sale.movementId,
  }));
  expect(await receiver.query(endpoints.movementLots, { branchId: destinationId, movementId: returned.movementId }))
    .toMatchObject({ allocations: [{ code: 'early', expiresAt: now + 100 * minute, quantity: 1 }] });
  expect(await owner.query(endpoints.lotBalances, dest)).toMatchObject({ onHand: 2, sellable: 2 });
});

it('reserves without changing physical stock, excludes holds from sales, and releases on expiry', async () => {
  vi.useFakeTimers();
  const { t, originId: branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: 5, kind: 'opening', sourceKey: 'opening', actor: 'seed',
  }));
  const now = Date.now();
  const request = { ...scope, quantity: 3, sourceKey: 'hold-1', expiresAt: now + minute, actor: 'portal' };
  const reservationId = await t.run(ctx => reserveStock(ctx, request));
  const another = await t.run(ctx => reserveStock(ctx, { ...request, sourceKey: 'hold-2', quantity: 1 }));
  expect(await t.run(ctx => reserveStock(ctx, request))).toBe(reservationId);
  await expect(t.run(ctx => reserveStock(ctx, { ...request, sourceKey: 'excess-hold' }))).rejects.toThrow('insufficient sellable stock');
  await expect(t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: -2, kind: 'sale', sourceKey: 'walk-in', actor: 'cashier',
  }))).rejects.toThrow('held for another order');
  await t.run(ctx => releaseStock(ctx, another, 'portal'));
  const consume = { reservationId, sourceKey: 'paid-1', actor: 'portal' };
  expect(await t.run(ctx => consumeStock(ctx, consume.reservationId, consume.sourceKey, consume.actor))).toMatchObject({ before: 5, after: 2 });
  expect(await t.run(ctx => consumeStock(ctx, consume.reservationId, consume.sourceKey, consume.actor))).toMatchObject({ before: 5, after: 2 });
  const expires = await t.run(ctx => reserveStock(ctx, { ...request, sourceKey: 'hold-3', quantity: 2 }));
  expect(await t.run(ctx => readStockAvailability(ctx, { ...scope, onHand: 2 }))).toMatchObject({ held: 2, sellable: 0 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.run(ctx => readStockAvailability(ctx, { ...scope, onHand: 2 }))).toMatchObject({ held: 0, sellable: 2 });
  expect(await t.run(ctx => ctx.db.get(expires))).toMatchObject({ state: 'expired' });
});

it('keeps a held lot eligible through hold expiry and excludes it from walk-in FEFO allocation', async () => {
  vi.useFakeTimers();
  // A minute to midnight: the lot printed for today is good for one more minute.
  vi.setSystemTime(resortDateTime('2026-11-20', '23:59'));
  const { t, owner, branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt, quantity] of [
    ['today', resortMidnight('2026-11-20'), 2], ['tomorrow', resortMidnight('2026-11-21'), 3],
  ] as const) {
    await owner.mutation(endpoints.adjustLot, {
      ...scope, requestId: code, reason: 'Verified receipt', quantity, change: { kind: 'add', lot: { code, expiresAt } },
    });
  }
  const reservationId = await t.run(ctx => reserveStock(ctx, {
    ...scope, sourceKey: 'portal-checkout', actor: 'portal', quantity: 3, expiresAt: now + 2 * minute,
  }));
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({
    onHand: 5, sellable: 2, held: 3, lots: [{ code: 'today', available: 2 }, { code: 'tomorrow', available: 0 }],
  });
  await vi.advanceTimersByTimeAsync(minute);
  await t.finishInProgressScheduledFunctions();
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ onHand: 5, sellable: 0, held: 3 });
  await expect(t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: -1, kind: 'sale', actor: 'cashier', sourceKey: 'walk-in', allowNegative: true,
  }))).rejects.toThrow('insufficient sellable stock');
  const consumed = await t.run(ctx => consumeStock(ctx, reservationId, 'online-sale', 'portal'));
  expect(await owner.query(endpoints.movementLots, { branchId, movementId: consumed.movementId }))
    .toMatchObject({ allocations: [{ code: 'tomorrow', quantity: 3 }] });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('requires exact lot confirmation for partial multi-lot returns and reuses the same movement on retry', async () => {
  const { t, owner, branchId, destinationId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt] of [['early', now + minute], ['late', now + 10 * minute]] as const) {
    await owner.mutation(endpoints.adjustLot, {
      ...scope, requestId: code, reason: 'Verified receipt', quantity: 2, change: { kind: 'add', lot: { code, expiresAt } },
    });
  }
  const sale = await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: -4, kind: 'sale', sourceKey: 'counter-sale', actor: 'cashier',
  }));
  const original = { ...scope, originalMovementId: sale.movementId };
  const { lots: options, tracked } = await t.run(ctx => readStockReturnLots(ctx, original));
  expect(tracked).toBe(true);
  expect(options).toMatchObject([{ code: 'early', quantity: 2 }, { code: 'late', quantity: 2 }]);
  expect(await t.run(ctx => readStockReturnLots(ctx, { ...original, branchId: destinationId }))).toEqual({ tracked: false, lots: [] });
  const physicalReturn = { ...original, delta: 1, kind: 'return' as const, sourceKey: 'confirmed-return', actor: 'cashier' };
  await expect(t.run(ctx => writeStockMovement(ctx, physicalReturn))).rejects.toThrow('Confirm the lot code');
  const exact = { ...physicalReturn, lotAllocations: [{ lotId: options[1]!.lotId, quantity: 1 }] };
  const applied = await t.run(ctx => writeStockMovement(ctx, exact));
  expect(await t.run(ctx => writeStockMovement(ctx, exact))).toEqual(applied);
  await expect(t.run(ctx => writeStockMovement(ctx, {
    ...exact, lotAllocations: [{ lotId: options[0]!.lotId, quantity: 1 }],
  }))).rejects.toThrow('already used for a different action');
  expect(await t.run(ctx => readStockReturnLots(ctx, original))).toMatchObject({ tracked: true, lots: [
    { code: 'early', quantity: 2 }, { code: 'late', quantity: 1 },
  ] });
});

it('keeps legacy sale and return balances valid without lot evidence', async () => {
  const { t, branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: 2, kind: 'opening', sourceKey: 'initial-stock', actor: 'stock-lead',
  }));
  const sale = await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: -2, kind: 'sale', sourceKey: 'legacy-sale', actor: 'cashier',
  }));
  expect(await t.run(ctx => readStockReturnLots(ctx, { ...scope, originalMovementId: sale.movementId }))).toEqual({ tracked: false, lots: [] });
  expect(await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: 1, kind: 'return', sourceKey: 'legacy-return', actor: 'cashier',
  }))).toMatchObject({ before: 0, after: 1 });
});

it('makes an attached hold available only to its order and consumes it with the sale movement', async () => {
  vi.useFakeTimers();
  const { t, branchId, destinationId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  const orderId = await t.run(async ctx => {
    await writeStockMovement(ctx, { ...scope, delta: 3, kind: 'opening', sourceKey: 'opening', actor: 'seed' });
    return ctx.db.insert('orders', {
      status: 'draft', creditBranchId: branchId, orderNumber: 1, currency: 'THB', itemCount: 1, hasItems: true,
      total: 1000, due: 1000, revision: 1, createdBy: 'cashier', createdAt: now, updatedAt: now,
    });
  });
  await expect(t.run(ctx => reserveStock(ctx, {
    branchId: destinationId, variantId, orderId, quantity: 1, sourceKey: 'other-branch', actor: 'shop', expiresAt: now + minute,
  }))).rejects.toThrow('valid order reference');
  const reservationId = await t.run(ctx => reserveStock(ctx, {
    ...scope, orderId, quantity: 2, sourceKey: 'shop-cart', actor: 'shop', expiresAt: now + minute,
  }));
  expect(await t.run(ctx => readStockAvailability(ctx, { ...scope, onHand: 3 }))).toMatchObject({ sellable: 1, held: 2 });
  expect(await t.run(ctx => readStockAvailability(ctx, { ...scope, onHand: 3, orderId }))).toMatchObject({
    sellable: 3, held: 0, reservationId, reservationQuantity: 2,
  });
  const sale = { ...scope, reservationId, delta: -2, kind: 'sale' as const, actor: 'cashier', sourceKey: 'sale' };
  await expect(t.run(ctx => writeStockMovement(ctx, { ...sale, sourceId: 'another-order' }))).rejects.toThrow('does not match the sale');
  const result = await t.run(ctx => writeStockMovement(ctx, { ...sale, sourceId: orderId }));
  expect(result).toMatchObject({ before: 3, after: 1 });
  expect(await t.run(ctx => ctx.db.get(reservationId))).toMatchObject({ state: 'consumed', movementId: result.movementId });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('prevents inactive destination receiving and lets its origin lead close with a zero-delta shortage trace', async () => {
  const { t, owner, receiver, originId, destinationId, variantId } = await setup();
  await t.run(ctx => writeStockMovement(ctx, {
    branchId: originId, variantId, delta: 4, kind: 'opening', sourceKey: 'origin-opening', actor: 'stock-lead',
  }));
  const transferId = await owner.mutation(endpoints.createTransfer, {
    originId, destinationId, requestId: 'dest-closing', lines: [{ variantId, quantity: 3 }],
  });
  await owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 });
  const initial = await owner.query(endpoints.transferDetail, { transferId, branchId: originId });
  const line = initial!.lines[0]!;
  await t.run(ctx => ctx.db.patch(destinationId, { state: 'suspended' }));
  await expect(receiver.mutation(endpoints.receiveTransfer, {
    transferId, requestId: 'suspended-receipt', lines: [{ lineId: line._id, quantity: 1 }],
  })).rejects.toThrow('destination must be active');
  await expect(owner.mutation(endpoints.closeTransferShort, {
    transferId, branchId: destinationId, requestId: 'wrong-branch', reason: 'Destination closed', reviewed: [{ lineId: line._id, quantity: 3 }],
  })).rejects.toThrow('branch responsible');
  const request = { transferId, branchId: originId, requestId: 'short-at-origin', reason: 'Destination closed', reviewed: [{ lineId: line._id, quantity: 3 }] };
  const eventId = await owner.mutation(endpoints.closeTransferShort, request);
  expect(await owner.mutation(endpoints.closeTransferShort, request)).toBe(eventId);
  const detail = await owner.query(endpoints.transferDetail, { transferId, branchId: originId });
  expect(detail!.transfer).toMatchObject({ state: 'short', shortageReason: request.reason });
  expect(Object.keys(detail!.transfer)).not.toContain('createdBy');
  const events = (await owner.query(endpoints.transferEvents, { transferId, branchId: originId, paginationOpts: { cursor: null, numItems: 10 } })).page;
  expect(events[0]).toMatchObject({ actingBranchId: originId, actor: 'stockowner@example.com', shortages: [{ quantity: 3 }] });
  expect(Object.keys(events[0]!)).not.toContain('operationKey');
  const trace = await t.run(ctx => ctx.db.get(events[0]!.shortages![0]!.movementId));
  expect(trace).toMatchObject({
    kind: 'transfer_short', delta: 0, before: 1, after: 1, branchId: originId, originalMovementId: line.dispatchMovementId,
  });
  expect(await t.run(ctx => readStockLevel(ctx, destinationId, variantId))).toBeNull();
});

it('posts a verified lot count below held stock and audits only the holds backed by the missing units', async () => {
  vi.useFakeTimers();
  const { t, owner, branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt] of [['court', now + 10 * minute], ['beach', now + 20 * minute]] as const) {
    await owner.mutation(endpoints.adjustLot, {
      ...scope, requestId: code, reason: 'Initial stock', quantity: 3, change: { kind: 'add', lot: { code, expiresAt } },
    });
  }
  const first = await t.run(ctx => reserveStock(ctx, {
    ...scope, sourceKey: 'first-lot', actor: 'portal', quantity: 3, expiresAt: now + minute,
  }));
  const second = await t.run(ctx => reserveStock(ctx, {
    ...scope, sourceKey: 'second-lot', actor: 'portal', quantity: 2, expiresAt: now + minute,
  }));
  const { lots } = await owner.query(endpoints.lotBalances, scope);
  const request = {
    ...scope, lotId: lots[0]!.lotId, expectedOnHand: 3, expectedRevision: lots[0]!.revision, quantity: 1, requestId: 'verified-count', reason: 'Two missing from shelf',
  };
  const movement = await owner.mutation(endpoints.countLot, request);
  expect(await owner.mutation(endpoints.countLot, request)).toEqual(movement);
  expect(await t.run(ctx => ctx.db.get(first))).toMatchObject({
    state: 'released', closedReason: 'verified_count', movementId: movement.movementId,
  });
  expect(await t.run(ctx => ctx.db.get(second))).toMatchObject({ state: 'active' });
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ onHand: 4, sellable: 2, held: 2 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('records an untracked verified count below held stock and links the release to its movement', async () => {
  vi.useFakeTimers();
  const { t, originId: branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  await t.run(ctx => writeStockMovement(ctx, { ...scope, delta: 5, kind: 'opening', sourceKey: 'initial', actor: 'stock' }));
  const reservationId = await t.run(ctx => reserveStock(ctx, {
    ...scope, sourceKey: 'hold', actor: 'portal', quantity: 4, expiresAt: Date.now() + minute,
  }));
  const movement = await t.run(ctx => writeStockMovement(ctx, {
    ...scope, delta: -3, kind: 'count', sourceKey: 'verified-count', actor: 'stock', clearRecount: true, reason: 'Shelf shortfall confirmed',
  }));
  expect(movement).toMatchObject({ before: 5, after: 2 });
  expect(await t.run(ctx => ctx.db.get(reservationId))).toMatchObject({
    state: 'released', closedReason: 'verified_count', movementId: movement.movementId,
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('preserves creation identity after a draft edit, rejects stale dispatch and shortage review, and finds older receipts by state', async () => {
  const { t, owner, receiver, originId, destinationId, variantId } = await setup();
  const opening = { branchId: originId, variantId, delta: 6, kind: 'opening' as const, sourceKey: 'opening', actor: 'stock' };
  await t.run(ctx => writeStockMovement(ctx, opening));
  const third = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx, 'third');
    const stockGrant = (await ctx.db.query('stockGrants').first())!;
    await ctx.db.insert('stockGrants', {
      staffGrantId: stockGrant.staffGrantId, branchId, roles: stockGrant.roles, revision: 1, changedBy: 'owner', changedAt: Date.now(),
    });
    return branchId;
  });
  const draft = { originId, destinationId: third, requestId: 'original', note: 'Run 1', lines: [{ variantId, quantity: 4 }] };
  const transferId = await owner.mutation(endpoints.createTransfer, draft);
  const edit = { transferId, revision: 0, destinationId, note: 'Driver 42', lines: [{ variantId, quantity: 5 }] };
  await owner.mutation(endpoints.editTransfer, edit);
  await expect(owner.mutation(endpoints.editTransfer, edit)).rejects.toThrow('draft has changed');
  expect(await owner.mutation(endpoints.createTransfer, draft)).toBe(transferId);
  expect(await t.run(ctx => readStockLevel(ctx, originId, variantId))).toMatchObject({ onHand: 6 });
  await expect(owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 })).rejects.toThrow('draft changed');
  await owner.mutation(endpoints.sendTransfer, { transferId, revision: 1 });
  const origin = await owner.query(endpoints.transferDetail, { branchId: originId, transferId });
  const dest = await receiver.query(endpoints.transferDetail, { branchId: destinationId, transferId });
  expect(origin?.transfer.reference).toEqual(dest?.transfer.reference);
  expect(dest?.transfer.note).toBe('Driver 42');
  expect(dest).not.toHaveProperty('events');
  expect(await receiver.query(endpoints.transferDetail, { branchId: destinationId, transferId: 'invalid' })).toBeNull();
  await t.run(async ctx => {
    for (let i = 0; i < 5; i++) {
      await ctx.db.insert('stockTransfers', { originId, destinationId, sourceKey: 'closed' + i, state: 'received', createdAt: Date.now(), createdBy: 'stock' });
    }
  });
  expect(await owner.query(endpoints.transferDetail, { branchId: third, transferId })).toBeNull();
  const queue = await receiver.query(endpoints.listTransfers, {
    branchId: destinationId, direction: 'destination', state: 'inTransit', paginationOpts: { cursor: null, numItems: 2 },
  });
  expect(queue.page.map(row => row._id)).toEqual([transferId]);
  const lineId = dest!.lines[0]!._id;
  const short = { branchId: destinationId, transferId, requestId: 'short', reason: 'Stock missing', reviewed: [{ lineId, quantity: 5 }] };
  await receiver.mutation(endpoints.receiveTransfer, { transferId, requestId: 'receive', lines: [{ lineId, quantity: 2 }] });
  await expect(owner.mutation(endpoints.closeTransferShort, short)).rejects.toThrow('Outstanding quantities changed');
  await owner.mutation(endpoints.closeTransferShort, { ...short, reviewed: [{ lineId, quantity: 3 }] });
  const { page } = await owner.query(endpoints.transferEvents, {
    branchId: destinationId, transferId, paginationOpts: { cursor: null, numItems: 10 },
  });
  expect(page[0]!.shortages).toMatchObject([{ lineId, quantity: 3 }]);
});

it('reconciles stock and active holds in two branches before converting and retains historical return policy', async () => {
  vi.useFakeTimers();
  const { t, owner, originId, destinationId, variantId } = await setup();
  const now = Date.now();
  const scope = { branchId: originId, variantId };
  const dest = { ...scope, branchId: destinationId };
  await t.run(async ctx => {
    await writeStockMovement(ctx, { ...scope, delta: 6, kind: 'opening', sourceKey: 'open-1', actor: 'stock' });
    await writeStockMovement(ctx, { ...dest, delta: 3, kind: 'opening', sourceKey: 'open-2', actor: 'stock' });
  });
  const sale = await t.run(ctx => writeStockMovement(ctx, { ...scope, delta: -1, kind: 'sale', sourceKey: 'old-sale', actor: 'staff' }));
  const hold = await t.run(ctx => reserveStock(ctx, { ...scope, sourceKey: 'hold', expiresAt: now + minute, quantity: 2, actor: 'checkout' }));
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ tracking: false, canEnable: false, canConvert: true });
  const originLots = [{ code: 'north', expiresAt: now + 2 * minute, quantity: 5 }];
  const destinationLots = [{ code: 'south', expiresAt: now + 3 * minute, quantity: 3 }];
  const buildConversion = async () => ({
    ...scope, requestId: 'conversion',
    branches: (await owner.query(endpoints.lotConversionBalances, scope)).branches.map(row => ({
      branchId: row.branchId, expectedRevision: row.revision, lots: row.branchId === originId ? originLots : destinationLots,
    })),
  });
  const reviewed = await buildConversion();
  await expect(owner.mutation(endpoints.convertLotTracking, { ...reviewed, branches: reviewed.branches.map(row => row.branchId === destinationId
    ? { ...row, lots: [{ ...destinationLots[0]!, quantity: 1 }] } : row) })).rejects.toThrow('must equal on-hand');
  await t.run(async ctx => {
    await writeStockMovement(ctx, { ...dest, delta: -1, kind: 'sale', sourceKey: 'after-review-sale', actor: 'staff' });
    await writeStockMovement(ctx, { ...dest, delta: 1, kind: 'opening', sourceKey: 'after-review-receipt', actor: 'staff' });
  });
  await expect(owner.mutation(endpoints.convertLotTracking, reviewed)).rejects.toThrow('Stock activity changed');
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ tracking: false, lots: [] });
  const rechecked = await buildConversion();
  const id = await owner.mutation(endpoints.convertLotTracking, rechecked);
  expect(await owner.mutation(endpoints.convertLotTracking, { ...rechecked, branches: [...rechecked.branches].reverse() })).toBe(id);
  await expect(owner.mutation(endpoints.convertLotTracking, { ...rechecked, branches: reviewed.branches })).rejects.toThrow('already used for different stock');
  const audit = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt',
    q => q.eq('entityType', 'stockTracking').eq('entityId', id)).unique());
  expect(audit).toMatchObject({ kind: 'converted', after: { branches: expect.arrayContaining(rechecked.branches) } });
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ tracking: true, onHand: 5, held: 2, sellable: 3, lots: [{ code: 'north', onHand: 5 }] });
  expect(await owner.query(endpoints.lotBalances, dest)).toMatchObject({ tracking: true, onHand: 3, lots: [{ code: 'south', onHand: 3 }] });
  expect(await t.run(ctx => ctx.db.get(hold))).toMatchObject({ allocations: [{ quantity: 2 }] });
  expect(await t.run(ctx => readStockReturnLots(ctx, { ...scope, originalMovementId: sale.movementId }))).toEqual({ tracked: false, lots: [] });
  await t.run(ctx => writeStockMovement(ctx, { ...scope, delta: 1, kind: 'return', sourceKey: 'old-return', actor: 'staff', originalMovementId: sale.movementId }));
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ tracking: true, onHand: 6, expired: 1, held: 2, sellable: 3 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('re-picks a range order\'s hold onto a lot that lasts until pickup when the item is converted to lot tracking', async () => {
  const { t, owner, branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  const day = 24 * 60 * minute;
  const pickupBy = now + 30 * day;
  await t.run(ctx => writeStockMovement(ctx, { ...scope, delta: 2, kind: 'opening', sourceKey: 'open', actor: 'stock' }));
  // An unpaid range order: the hold ends within the hour, but its lot must last until pickup.
  const hold = await t.run(ctx => reserveStock(ctx, {
    ...scope, sourceKey: 'range-hold', expiresAt: now + 30 * minute, protectLotsUntil: pickupBy, quantity: 1, actor: 'checkout',
  }));
  const [level] = (await owner.query(endpoints.lotConversionBalances, scope)).branches;
  await owner.mutation(endpoints.convertLotTracking, {
    ...scope, requestId: 'range-conversion', branches: [{ branchId, expectedRevision: level!.revision, lots: [
      { code: 'SHORT', expiresAt: now + 5 * day, quantity: 1 }, { code: 'LONG', expiresAt: now + 60 * day, quantity: 1 },
    ] }],
  });
  const long = await t.run(async ctx => (await ctx.db.query('stockLots')
    .withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', 'LONG')).unique())!._id);
  expect(await t.run(ctx => ctx.db.get(hold))).toMatchObject({ allocations: [{ lotId: long, quantity: 1 }] });
  // Paying the deposit extends the hold to pickup, which its lot must outlast.
  await expect(t.run(ctx => extendPaidPickupHold(ctx, hold, pickupBy))).resolves.toBe(pickupBy);
});

it('handles lot count ABA, depleted lookup and per-session completion', async () => {
  vi.useFakeTimers();
  const { t, owner, originId: branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  const expiresAt = Date.now() + minute;
  await owner.mutation(endpoints.enableLotTracking, scope);
  const put = (code: string, quantity: number, requestId: string) =>
    owner.mutation(endpoints.adjustLot, { ...scope, requestId, reason: 'Recount', quantity, change: { kind: 'add', lot: { code, expiresAt } } });
  await put('first', 5, 'stock-1');
  await put('second', 2, 'stock-2');
  const { lots } = await owner.query(endpoints.lotBalances, scope);
  const first = lots.find(lot => lot.code === 'first')!;
  const second = lots.find(lot => lot.code === 'second')!;
  const sessionId = await owner.mutation(endpoints.startLotCountSession, scope);
  const count = (lot: { lotId: typeof first.lotId; onHand: number; revision: number }, quantity: number, requestId: string) =>
    owner.mutation(endpoints.countLot, { ...scope, sessionId, lotId: lot.lotId, expectedOnHand: lot.onHand,
      expectedRevision: lot.revision, quantity, reason: 'Verified', requestId });
  await owner.mutation(endpoints.adjustLot, { ...scope, requestId: 'take-one', reason: 'Recount', quantity: 1, change: { kind: 'remove', lotId: first.lotId } });
  await put('first', 1, 'add-one');
  await expect(count(first, 4, 'stale')).rejects.toThrow('lot balance changed');
  const refreshed = (await owner.query(endpoints.lotBalances, scope)).lots.find(lot => lot.code === 'first')!;
  await count(refreshed, 5, 'fresh-count');
  const session = await owner.query(endpoints.readLotCountSession, scope);
  expect(session?.lots).toEqual(expect.arrayContaining([
    expect.objectContaining({ lotId: first.lotId, counted: true }), expect.objectContaining({ lotId: second.lotId, counted: false }),
  ]));
  await expect(owner.mutation(endpoints.finishLotCountSession, { ...scope, sessionId })).rejects.toThrow('pending');
  await count(second, 0, 'clear-second');
  expect((await owner.query(endpoints.branchExpiry, { branchId, window: 'month', paginationOpts: { cursor: null, numItems: 10 } })).page.map(lot => lot.code)).toEqual(['first']);
  const recovered = await owner.query(endpoints.findCountLot, { ...scope, code: 'second' });
  expect(recovered).toMatchObject({ lotId: second.lotId, onHand: 0 });
  await count(recovered!, 2, 'found-second');
  await owner.mutation(endpoints.finishLotCountSession, { ...scope, sessionId });
  expect(await owner.query(endpoints.readLotCountSession, scope)).toBeNull();
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('explains expired stock, secures holds across SKUs and rejects lots expiring inside the checkout hold window', async () => {
  vi.useFakeTimers();
  // Five to midnight, so today's lot ends inside the ten-minute checkout hold.
  vi.setSystemTime(resortDateTime('2026-11-20', '23:55'));
  const { t, owner, originId: branchId, destinationId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt, quantity] of [['expired', resortMidnight('2026-11-19'), 2], ['soon', resortMidnight('2026-11-20'), 3], ['later', resortMidnight('2026-11-21'), 5]] as const) {
    const request = { ...scope, requestId: code, reason: 'Receipt', quantity, change: { kind: 'add' as const, lot: { code, expiresAt } } };
    const first = await owner.mutation(endpoints.adjustLot, request);
    expect(await owner.mutation(endpoints.adjustLot, request)).toEqual(first);
  }
  const request = { ...scope, expiresAt: now + 10 * minute, checkout: true as const, actor: 'staff' };
  await expect(t.run(ctx => reserveStock(ctx, { ...request, quantity: 6, sourceKey: 'too-short' }))).rejects.toThrow('expire before the ten-minute checkout hold');
  await t.run(ctx => reserveStock(ctx, { ...request, quantity: 3, sourceKey: 'later-hold' }));
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({ onHand: 10, held: 3, expired: 2, sellable: 5, lots: [
    { code: 'expired', expired: true, available: 0 }, { code: 'soon', reserved: 0 }, { code: 'later', reserved: 3 },
  ] });
  const another = await t.run(async ctx => {
    const existing = (await ctx.db.get(variantId))!;
    const id = await ctx.db.insert('productVariants', {
      productId: existing.productId, optionValueIds: [], label: 'Second SKU', price: 100, status: 'active', revision: 0,
    });
    return id;
  });
  await owner.mutation(endpoints.enableLotTracking, { branchId, variantId: another });
  await owner.mutation(endpoints.adjustLot, {
    branchId, variantId: another, requestId: 'another-sku', reason: 'Receipt', quantity: 5,
    change: { kind: 'add', lot: { code: 'another-sku', expiresAt: resortMidnight('2026-11-21') } },
  });
  await t.run(ctx => reserveStock(ctx, { ...request, variantId: another, quantity: 2, sourceKey: 'second-hold' }));
  const paginationOpts = { cursor: null, numItems: 10 };
  const expiryQueue = await owner.query(endpoints.branchExpiry, { branchId, window: 'week', paginationOpts });
  expect(expiryQueue.page).toEqual(expect.arrayContaining([expect.objectContaining({ variantId: another, code: 'another-sku' })]));
  expect(expiryQueue.page.map(row => row.code)).not.toContain('expired');
  expect((await owner.query(endpoints.branchReservations, { branchId, paginationOpts })).page).toEqual(expect.arrayContaining([
    expect.objectContaining({ variantId, quantity: 3, expiresAt: request.expiresAt, checkout: true }),
    expect.objectContaining({ variantId: another, quantity: 2, expiresAt: request.expiresAt, checkout: true }),
  ]));
  expect((await owner.query(endpoints.branchReservations, { branchId: destinationId, paginationOpts })).page).toEqual([]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('shows on-hand and dispatchable units and names a SKU when dispatch stock is insufficient', async () => {
  vi.useFakeTimers();
  const { t, owner, originId, destinationId, variantId } = await setup();
  const scope = { branchId: originId, variantId };
  const now = Date.now();
  await t.run(ctx => ctx.db.patch(variantId, { sku: 'LOT-SKU' }));
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt, quantity] of [['expired', now - 86_400_000, 3], ['live', now + 10 * minute, 9]] as const) {
    await owner.mutation(endpoints.adjustLot, { ...scope, requestId: code, reason: 'Intake', quantity, change: { kind: 'add', lot: { code, expiresAt } } });
  }
  await t.run(ctx => reserveStock(ctx, { ...scope, sourceKey: 'hold-five', expiresAt: now + minute, quantity: 5, actor: 'checkout' }));
  expect(await owner.query(endpoints.transferAvailability, { branchId: originId, variantIds: [variantId] }))
    .toEqual([{ variantId, onHand: 12, sellable: 4 }]);
  const transferId = await owner.mutation(endpoints.createTransfer, { originId, destinationId, requestId: 'draft-six', lines: [{ variantId, quantity: 6 }] });
  const detail = await owner.query(endpoints.transferDetail, { branchId: originId, transferId });
  expect(detail?.lines).toMatchObject([{ onHand: 12, sellable: 4, quantity: 6 }]);
  await expect(owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 })).rejects.toThrow('LOT-SKU has 4 dispatchable units');
  expect(await t.run(ctx => readStockLevel(ctx, originId, variantId))).toMatchObject({ onHand: 12 });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('separates binned, reserved, expired and sellable lot quantities without overlap', async () => {
  vi.useFakeTimers();
  const { t, owner, originId: branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt, quantity] of [['Expired', now - 86_400_000, 4], ['Live', now + 10 * minute, 8]] as const) {
    await owner.mutation(endpoints.adjustLot, { ...scope, requestId: code, reason: 'Intake', quantity, change: { kind: 'add', lot: { code, expiresAt } } });
  }
  await t.run(ctx => reserveStock(ctx, { ...scope, sourceKey: 'held-two', expiresAt: now + minute, quantity: 2, actor: 'checkout' }));
  const bin = await owner.mutation(api.commerce.stock.addBin, { branchId, name: 'Bin' });
  const { lots } = await owner.query(endpoints.lotBalances, scope);
  await owner.mutation(api.commerce.stock.relocateBinStock, { ...scope, from: null, to: bin, lotId: lots[0]!.lotId, quantity: 1, requestKey: 'hide-expired' });
  await owner.mutation(api.commerce.stock.relocateBinStock, { ...scope, from: null, to: bin, lotId: lots[1]!.lotId, quantity: 2, requestKey: 'store-live' });
  expect(await owner.query(endpoints.lotBalances, scope)).toMatchObject({
    onHand: 12, held: 2, assigned: 3, expired: 3, sellable: 4,
    lots: [{ code: 'Expired', assigned: 1, reserved: 0, available: 0 }, { code: 'Live', assigned: 2, reserved: 2, available: 4 }],
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

it('takes the week count from the month rows: at the seven and thirty day edges and past the cap', async () => {
  vi.useFakeTimers();
  const { t, owner, originId: branchId, destinationId, variantId } = await setup();
  const day = 24 * 60 * minute;
  const now = Date.now();
  let made = 0;
  const lots = (branch: typeof branchId, count: number, expiresAt: number) => t.run(async ctx => {
    for (let i = 0; i < count; i++) {
      const lotId = await ctx.db.insert('stockLots', { variantId, code: `edge-${made++}`, expiresAt });
      await ctx.db.insert('stockLotBalances', { branchId: branch, variantId, lotId, expiresAt, onHand: 1, inStock: true });
    }
  });
  const counts = (branch: typeof branchId) => owner.query(endpoints.branchExpiryCounts, { branchId: branch });

  await lots(destinationId, 60, now + 2 * day);
  await lots(destinationId, 1, now + 7 * day);
  await lots(destinationId, 1, now + 7 * day + 1);
  await lots(destinationId, 10, now + 20 * day);
  await lots(destinationId, 1, now + 30 * day);
  await lots(destinationId, 1, now + 30 * day + 1);
  expect(await counts(destinationId)).toMatchObject({ expired: 0, week: 61, month: 73 });

  // More in the week than the cap: both stop at 101.
  await lots(destinationId, 60, now + 3 * day);
  expect(await counts(destinationId)).toMatchObject({ week: 101, month: 101 });

  // The month past the cap, the week under it.
  await lots(branchId, 5, now + day);
  await lots(branchId, 110, now + 20 * day);
  expect(await counts(branchId)).toMatchObject({ week: 5, month: 101 });
});

it('counts the expiry tabs within a bound and marks the lot the till sells next', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(resortDateTime('2026-11-20', '23:55'));
  const { t, owner, receiver, originId: branchId, destinationId, variantId } = await setup();
  const scope = { branchId, variantId };
  const day = 24 * 60 * minute;
  const now = Date.now();
  await owner.mutation(endpoints.enableLotTracking, scope);
  for (const [code, expiresAt, quantity] of [
    ['placeholder', 1, 1], ['expired', resortMidnight('2026-11-19'), 2], ['edge', resortMidnight('2026-11-20'), 1], ['minutes', resortMidnight('2026-11-20'), 1],
    ['held', now + 2 * day, 3], ['next', now + 3 * day, 4],
    ['later', now + 20 * day, 5], ['far', now + 60 * day, 6],
  ] as const) {
    await owner.mutation(endpoints.adjustLot, { ...scope, requestId: code, reason: 'Receipt', quantity, change: { kind: 'add', lot: { code, expiresAt } } });
  }
  // The pre-tracking placeholder lot is dated 1 ms after the epoch: always expired, never the next sale.
  await t.run(async ctx => {
    const lot = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', 'placeholder')).unique())!;
    await ctx.db.patch(lot._id, { code: legacyUnattributedLotCode });
  });
  // 'edge' and 'minutes' expire inside the till's ten-minute hold, so a paid sale skips them. A checkout hold then takes
  // every unit of the earliest good lot, so the till's next sale comes from the lot after it.
  await t.run(ctx => reserveStock(ctx, { ...scope, sourceKey: 'hold-held', quantity: 3, expiresAt: now + 10 * minute, checkout: true, actor: 'till' }));
  const paginationOpts = { cursor: null, numItems: 10 };

  // 'edge' is today's lot: the lower bound of the 7- and 30-day counts.
  expect(await owner.query(endpoints.branchExpiryCounts, { branchId })).toEqual({ expired: 2, week: 4, month: 5, canCorrect: true });
  const month = await owner.query(endpoints.branchExpiry, { branchId, window: 'month', paginationOpts });
  expect(month.page.map(row => [row.code, row.sellsFirst])).toEqual([
    ['edge', false], ['minutes', false], ['held', false], ['next', true], ['later', false],
  ]);
  expect(month.page[0]).not.toHaveProperty('value');
  const expired = await owner.query(endpoints.branchExpiry, { branchId, window: 'expired', paginationOpts });
  expect(expired.page.map(row => [row.code, row.sellsFirst])).toEqual([[legacyUnattributedLotCode, false], ['expired', false]]);

  // The hint names the lot the till's own allocator picks for a one-unit paid sale (past the checkout hold).
  const tillPick = await t.run(async ctx => {
    const stock = await readStockAvailability(ctx, { ...scope, onHand: (await readStockLevel(ctx, branchId, variantId))!.onHand });
    return allocateStockLots(stock.lots, 1, Date.now() + CHECKOUT_STOCK_HOLD_MS)[0]!.lotId;
  });
  const hinted = month.page.find(row => row.sellsFirst)!;
  expect(await t.run(async ctx => (await ctx.db.get(hinted._id))!.lotId)).toBe(tillPick);
  expect((await owner.query(endpoints.lotBalances, scope)).sellsFirst).toBe(tillPick);

  // Tab counts stop reading at 101 rows; the page shows "100+".
  await t.run(async ctx => {
    for (let i = 0; i < 105; i++) {
      const lotId = await ctx.db.insert('stockLots', { variantId, code: `bulk-${i}`, expiresAt: now - day });
      await ctx.db.insert('stockLotBalances', { branchId: destinationId, variantId, lotId, expiresAt: now - day, onHand: 1, inStock: true });
    }
  });
  expect(await owner.query(endpoints.branchExpiryCounts, { branchId: destinationId })).toEqual({ expired: 101, week: 0, month: 0, canCorrect: true });
  expect(await receiver.query(endpoints.branchExpiryCounts, { branchId: destinationId })).toMatchObject({ canCorrect: false });
  // An item whose lots can't be reconciled still lists, without a hint.
  const bulk = await owner.query(endpoints.branchExpiry, { branchId: destinationId, window: 'expired', paginationOpts });
  expect(bulk.page).toHaveLength(10);
  expect(bulk.page.every(row => !row.sellsFirst)).toBe(true);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
});

describe('receiving a transfer short in one step', () => {
  async function sent(quantity: number) {
    const fx = await setup();
    const { t, owner, originId, destinationId, variantId } = fx;
    await t.run(ctx => writeStockMovement(ctx, { branchId: originId, variantId, delta: 30, kind: 'opening', sourceKey: 'opening', actor: 'seed' }));
    const transferId = await owner.mutation(endpoints.createTransfer, { originId, destinationId, lines: [{ variantId, quantity }], requestId: 'draft' });
    await owner.mutation(endpoints.sendTransfer, { transferId, revision: 0 });
    const read = async () => (await owner.query(endpoints.transferDetail, { transferId, branchId: destinationId }))!;
    const onHand = () => t.run(async ctx => (await readStockLevel(ctx, destinationId, variantId))?.onHand ?? 0);
    return { ...fx, transferId, lineId: (await read()).lines[0]!._id, read, onHand };
  }

  it('receives what arrived and closes the rest, once per key', async () => {
    const { t, owner, transferId, lineId, read, onHand } = await sent(24);
    const args = { transferId, requestId: 'short-1', reason: 'Lost in transit', lines: [{ lineId, quantity: 22 }], short: [{ lineId, quantity: 2 }] };
    const result = await owner.mutation(endpoints.receiveTransferShort, args);
    expect(await owner.mutation(endpoints.receiveTransferShort, args)).toEqual(result);
    expect(await read()).toMatchObject({ transfer: { state: 'short', shortageReason: 'Lost in transit' }, lines: [{ received: 22 }] });
    expect(await onHand()).toBe(22);
    const events = await t.run(ctx => ctx.db.query('stockTransferEvents').withIndex('by_transferId', q => q.eq('transferId', transferId)).collect());
    expect(events.map(event => event.kind)).toEqual(['receive', 'short']);
    await expect(owner.mutation(endpoints.receiveTransferShort, { ...args, reason: 'Damaged in transit' })).rejects.toThrow('different action');
  });

  it('needs both roles: a receiver who does not lead posts nothing, and neither does a lead who does not receive', async () => {
    const { t, receiver, transferId, lineId, read, onHand } = await sent(5);
    const args = { transferId, requestId: 'short-1', reason: 'Lost in transit', lines: [{ lineId, quantity: 3 }], short: [{ lineId, quantity: 2 }] };
    await expect(receiver.mutation(endpoints.receiveTransferShort, args)).rejects.toThrow('required stock permission');
    await t.run(async ctx => {
      const staff = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'receiver@example.com')).unique())!;
      const grant = (await ctx.db.query('stockGrants').collect()).find(row => row.staffGrantId === staff._id)!;
      await ctx.db.patch(grant._id, { roles: { requester: false, buyer: false, receiver: false, lead: true, approver: false } });
    });
    await expect(receiver.mutation(endpoints.receiveTransferShort, args)).rejects.toThrow('required stock permission');
    expect((await read()).transfer.state).toBe('inTransit');
    expect(await onHand()).toBe(0);
  });

  it('posts nothing when the missing units are not what was reviewed, or nothing is missing', async () => {
    const { owner, transferId, lineId, read, onHand } = await sent(5);
    const args = { transferId, requestId: 'short-1', reason: 'Lost in transit', lines: [{ lineId, quantity: 3 }], short: [{ lineId, quantity: 1 }] };
    await expect(owner.mutation(endpoints.receiveTransferShort, args)).rejects.toThrow('Outstanding quantities changed');
    await expect(owner.mutation(endpoints.receiveTransferShort, { ...args, lines: [{ lineId, quantity: 5 }], short: [] })).rejects.toThrow('already closed');
    expect(await read()).toMatchObject({ transfer: { state: 'inTransit' }, lines: [{ received: 0 }] });
    expect(await onHand()).toBe(0);
  });
});

describe('clearing Needs recount by counting every lot', () => {
  async function tracked() {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const fx = await setup();
    const { t, owner, originId, variantId } = fx;
    const scope = { branchId: originId, variantId };
    await owner.mutation(endpoints.enableLotTracking, scope);
    let keys = 0;
    const tick = () => vi.setSystemTime(Date.now() + 1_000);
    const add = async (code: string, quantity: number, days: number) => {
      tick();
      await owner.mutation(endpoints.adjustLot, {
        ...scope, requestId: `add-${code}`, change: { kind: 'add', lot: { code, expiresAt: Date.now() + days * 86_400_000 } }, reason: 'Verified receipt', quantity,
      });
    };
    const lot = (code: string) => t.run(async ctx => {
      const row = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', code)).unique())!;
      const balance = (await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', originId).eq('lotId', row._id)).unique())!;
      return balance;
    });
    const countArgs = async (code: string, quantity?: number) => {
      const position = await lot(code);
      return {
        ...scope, lotId: position.lotId, expectedRevision: position.revision!, expectedOnHand: position.onHand,
        quantity: quantity ?? position.onHand, requestId: `count-${++keys}`, reason: 'Shelf count',
      };
    };
    const count = async (code: string, quantity?: number) => {
      tick();
      const args = await countArgs(code, quantity);
      await owner.mutation(endpoints.countLot, args);
      return args;
    };
    const move = (delta: number, markRecount?: boolean) => {
      tick();
      return t.run(ctx => writeStockMovement(ctx, {
        ...scope, delta, kind: 'sale', actor: 'till', sourceKey: `sale-${++keys}`, ...(markRecount ? { markRecount } : {}),
      }));
    };
    const level = async () => (await t.run(ctx => readStockLevel(ctx, originId, variantId)))!;
    await add('A', 3, 10);
    await add('B', 2, 20);
    return { ...fx, scope, add, lot, count, countArgs, move, level, tick };
  }
  const flagged = async (read: () => Promise<{ needsRecount?: boolean }>) => (await read()).needsRecount === true;

  it('keeps the flag while one lot is uncounted and clears it, with its time, on the last one', async () => {
    const { lot, count, move, level } = await tracked();
    await move(-1, true);
    expect((await level()).recountSince).toBe(Date.now());
    const before = await level();
    await count('A');
    expect(await level()).toMatchObject({ needsRecount: true, recountSince: before.recountSince, onHand: 4 });
    expect((await lot('A')).countedAt).toBe(Date.now());
    await count('B');
    expect(await level()).toMatchObject({ needsRecount: false, onHand: 4 });
    expect((await level()).recountSince).toBeUndefined();
  });

  it('makes earlier counts too old when the flag is raised again, but not when a sale only carries it', async () => {
    const { add, count, move, level } = await tracked();
    await add('D', 5, 40);
    await move(-1, true);
    const since = (await level()).recountSince;
    await count('B');
    await move(-1);
    expect((await level()).recountSince).toBe(since);
    await move(-1, true);
    expect((await level()).recountSince).toBe(Date.now());
    await count('D');
    // B still has units and its count is from before the second shortage (both sales emptied A).
    expect(await flagged(level)).toBe(true);
    await count('B');
    expect(await flagged(level)).toBe(false);
  });

  it('needs a count time on every lot when the flag was raised without one', async () => {
    const { t, count, level } = await tracked();
    const row = await level();
    await t.run(ctx => ctx.db.patch(row._id, { needsRecount: true }));
    await count('B');
    expect(await flagged(level)).toBe(true);
    await count('A');
    expect(await flagged(level)).toBe(false);
  });

  it('includes a lot received after the flag and drops one that a sale emptied', async () => {
    const { add, count, move, level, lot } = await tracked();
    await move(-1, true);
    await count('A');
    await add('C', 4, 30);
    await count('B');
    expect(await flagged(level)).toBe(true);
    // The two units left in A sell; B and C are what is left to have counted.
    await move(-2);
    expect((await lot('A')).onHand).toBe(0);
    await count('C');
    expect(await flagged(level)).toBe(false);
  });

  it('keeps the flag while units sit outside any lot: the lot count is refused', async () => {
    const { t, count, move, level } = await tracked();
    await move(-1, true);
    const row = await level();
    await t.run(ctx => ctx.db.patch(row._id, { onHand: row.onHand + 1 }));
    await expect(count('A')).rejects.toThrow('differ');
    expect(await flagged(level)).toBe(true);
  });

  it('replays the last count without clearing or restamping a later flag', async () => {
    const { owner, count, move, level, lot, tick } = await tracked();
    await move(-1, true);
    await count('A');
    const last = await count('B', 3);
    expect(await flagged(level)).toBe(false);
    tick();
    const countedAt = (await lot('B')).countedAt;
    await owner.mutation(endpoints.countLot, last);
    expect(await level()).toMatchObject({ needsRecount: false, onHand: 5 });
    await move(-1, true);
    tick();
    await owner.mutation(endpoints.countLot, last);
    expect(await flagged(level)).toBe(true);
    expect((await lot('B')).countedAt).toBe(countedAt);
  });
});

describe('finding a lot by its code', () => {
  const find = api.commerce.stockLots.findByCode;

  it('matches exact and prefix codes as stored, in this branch only, lots with units first, and refuses another branch', async () => {
    const { t, owner, receiver, originId, destinationId, variantId } = await setup();
    const day = 86_400_000;
    const now = Date.now();
    await t.run(async ctx => {
      for (const [code, branchId, onHand, expiresAt] of [
        ['AB-1', originId, 0, now + day], ['AB-12', originId, 3, now - day], ['ab-13', originId, 2, now + day],
        ['AB-14', destinationId, 2, now + day], ['AC-1', originId, 1, now + day],
      ] as const) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand, inStock: onHand > 0 });
      }
    });
    const found = await owner.query(find, { branchId: originId, code: ' AB-1 ' });
    expect(found.more).toBe(false);
    // The exact code first, though it has no units; capitals and lower case both match what was typed.
    expect(found.lots).toMatchObject([
      { code: 'AB-1', onHand: 0, expired: false },
      { code: 'AB-12', onHand: 3, expired: true, label: 'Stock item', variantId },
      { code: 'ab-13', onHand: 2 },
    ]);
    expect((await owner.query(find, { branchId: originId, code: 'ab' })).lots.map(lot => lot.code).sort()).toEqual(['AB-1', 'AB-12', 'ab-13']);
    expect((await owner.query(find, { branchId: originId, code: 'Ab' })).lots.map(lot => lot.code).sort()).toEqual(['AB-1', 'AB-12', 'ab-13']);
    expect(await owner.query(find, { branchId: originId, code: '  ' })).toEqual({ more: false, lots: [] });
    await expect(receiver.query(find, { branchId: originId, code: 'AB' })).rejects.toThrow('access to this branch');
    await expect(t.query(find, { branchId: originId, code: 'AB' })).rejects.toThrow();
  });

  it('puts the code exactly as typed before its capitals', async () => {
    const { t, owner, originId, variantId } = await setup();
    await t.run(async ctx => {
      for (const code of ['AB-1', 'ab-1']) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt: Date.now() + 1_000_000 });
        await ctx.db.insert('stockLotBalances', { branchId: originId, variantId, lotId, expiresAt: Date.now() + 1_000_000, onHand: 1, inStock: true });
      }
    });
    for (const code of ['ab-1', 'AB-1']) expect((await owner.query(find, { branchId: originId, code })).lots[0]!.code).toBe(code);
  });

  it('shows 20 and says there are more', async () => {
    const { t, owner, originId, variantId } = await setup();
    await t.run(async ctx => {
      for (let i = 0; i < 25; i++) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code: `LOT-${String(i).padStart(2, '0')}`, expiresAt: Date.now() + 1_000_000 });
        await ctx.db.insert('stockLotBalances', { branchId: originId, variantId, lotId, expiresAt: Date.now() + 1_000_000, onHand: 1, inStock: true });
      }
    });
    const found = await owner.query(find, { branchId: originId, code: 'LOT-' });
    expect(found.more).toBe(true);
    expect(found.lots).toHaveLength(20);
  });

  it('lists a lot once when the typed code has no letters, and says there are more when this branch is left out', async () => {
    const { t, owner, originId, destinationId, variantId } = await setup();
    await t.run(async ctx => {
      const add = async (code: string, branchId: typeof originId) => {
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt: Date.now() + 1_000_000 });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt: Date.now() + 1_000_000, onHand: 1, inStock: true });
      };
      await add('2027', originId);
      for (let i = 0; i < 50; i++) await add(`L-${String(i).padStart(2, '0')}`, destinationId);
      await add('L-99', originId);
    });
    expect((await owner.query(find, { branchId: originId, code: '20' })).lots).toHaveLength(1);
    expect(await owner.query(find, { branchId: originId, code: 'L-' })).toEqual({ more: true, lots: [] });
    expect((await owner.query(find, { branchId: originId, code: 'L-9' })).lots).toMatchObject([{ code: 'L-99' }]);
  });
});

it.each(['2026-12-31', '2027-02-28'])('keeps a lot good through its printed last day (%s), and expired from 00:00 the day after', (day) => {
  const stored = resortMidnight(day);
  for (const time of ['00:00', '00:10', '05:59', '06:00', '06:59', '07:00', '23:59']) expect(lotExpired(stored, resortDateTime(day, time))).toBe(false);
  expect(lotExpired(stored, stored + 86_400_000 - 1)).toBe(false);
  expect(lotExpired(stored, stored + 86_400_000)).toBe(true);
});

it('sells and lists a lot through its last day, and as expired the next, without changing the stored date', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(resortDateTime('2026-12-30', '12:00'));
  const { t, owner, branchId, variantId } = await setup();
  const scope = { branchId, variantId };
  await owner.mutation(endpoints.enableLotTracking, scope);
  await owner.mutation(endpoints.adjustLot, {
    ...scope, requestId: 'eve', reason: 'Verified receipt', quantity: 4, change: { kind: 'add', lot: { code: 'EVE', expiresAt: resortMidnight('2026-12-31') } },
  });
  const balances = () => owner.query(endpoints.lotBalances, scope);
  const counts = () => owner.query(endpoints.branchExpiryCounts, { branchId });
  const listed = async (window: 'expired' | 'week') =>
    (await owner.query(endpoints.branchExpiry, { branchId, window, paginationOpts: { numItems: 25, cursor: null } })).page.map(row => [row.code, row.expired, row.sellsFirst]);
  const sale = (sourceKey: string) => t.run(ctx => writeStockMovement(ctx, { ...scope, delta: -1, kind: 'sale', actor: 'cashier', sourceKey, allowNegative: true }));

  // 23:30 on the last day: a hold reaching past midnight may not take it, one ending before does.
  vi.setSystemTime(resortDateTime('2026-12-31', '23:30'));
  expect(await balances()).toMatchObject({ sellable: 4, expired: 0 });
  expect(await counts()).toMatchObject({ expired: 0, week: 1 });
  expect(await listed('expired')).toEqual([]);
  expect(await listed('week')).toEqual([['EVE', false, true]]);
  await expect(t.run(ctx => reserveStock(ctx, { ...scope, sourceKey: 'over-midnight', actor: 'portal', quantity: 1, expiresAt: resortDateTime('2027-01-01', '00:10') })))
    .rejects.toThrow();
  await sale('eve-sale');

  vi.setSystemTime(resortDateTime('2027-01-01', '00:00'));
  expect(await balances()).toMatchObject({ onHand: 3, sellable: 0, expired: 3 });
  expect(await counts()).toMatchObject({ expired: 1, week: 0 });
  expect(await listed('expired')).toEqual([['EVE', true, false]]);
  await expect(sale('new-year-sale')).rejects.toThrow('insufficient sellable stock');
  expect((await t.run(ctx => ctx.db.query('stockLots').collect())).map(lot => lot.expiresAt)).toEqual([resortMidnight('2026-12-31')]);
});
