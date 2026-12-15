// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import schema from '../schema';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { legacyUnattributedLotCode } from './private/stockExpansionLedger';
import { writeStockMovement } from './private/stockLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const lots = api.commerce.stockLots;
const expansion = api.commerce.stockExpansion;
const minute = 60_000;
const day = 24 * 60 * minute;

afterEach(() => vi.useRealTimers());

type Roles = { requester: boolean; buyer: boolean; receiver: boolean; lead: boolean; approver: boolean };
const leadRoles: Roles = { requester: true, buyer: true, receiver: true, lead: true, approver: true };
const receiverRoles: Roles = { requester: false, buyer: false, receiver: true, lead: false, approver: false };

/**
 * Two branches. The owner is a lead at Main only; Ploy is a lead at Main and a receiver at Beach;
 * Nok leads both branches; Ben is a receiver at Main.
 */
async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'lotowner@example.com', emailVerified: true, tokenIdentifier: 'issuer|lot-owner' });
  const people = {
    ploy: { email: 'ploy@example.com', emailVerified: true, tokenIdentifier: 'issuer|ploy' },
    nok: { email: 'nok@example.com', emailVerified: true, tokenIdentifier: 'issuer|nok' },
    ben: { email: 'ben@example.com', emailVerified: true, tokenIdentifier: 'issuer|ben' },
  };
  const fixture = await t.run(async ctx => {
    const branchId = await seedTestBranch(ctx);
    const beachId = await seedTestBranch(ctx, 'beach');
    const ownerGrant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'lotowner@example.com')).unique())!;
    const now = Date.now();
    const staff = async (identity: { email: string; tokenIdentifier: string }, branchIds: Id<'branches'>[], roles: [Id<'branches'>, Roles][]) => {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: identity.email, role: 'cashier', tokenIdentifier: identity.tokenIdentifier,
        branchIds, createdAt: now, updatedAt: now, updatedByEmail: 'lotowner@example.com',
      });
      for (const [branch, branchRoles] of roles) {
        await ctx.db.insert('stockGrants', { staffGrantId, branchId: branch, roles: branchRoles, revision: 1, changedBy: 'seed', changedAt: now });
      }
    };
    await ctx.db.insert('stockGrants', { staffGrantId: ownerGrant._id, branchId, roles: leadRoles, revision: 1, changedBy: 'seed', changedAt: now });
    await staff(people.ploy, [branchId, beachId], [[branchId, leadRoles], [beachId, receiverRoles]]);
    await staff(people.nok, [branchId, beachId], [[branchId, leadRoles], [beachId, leadRoles]]);
    await staff(people.ben, [branchId], [[branchId, receiverRoles]]);
    const categoryId = await ctx.db.insert('productCategories', { name: 'Shop', sort: 1 });
    const productId = await ctx.db.insert('products', {
      categoryId, name: 'After-sun gel', status: 'active', vatProfile: 'standard',
      options: [], minPrice: 1000, maxPrice: 1000, variantCount: 2, sort: 1, revision: 0,
    });
    const variantId = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: '200 ml', productName: 'After-sun gel', price: 1000, status: 'active', revision: 0,
    });
    const otherVariantId = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], label: '50 ml', productName: 'After-sun gel', price: 500, status: 'active', revision: 0,
    });
    return { branchId, beachId, variantId, otherVariantId };
  });
  const { branchId, variantId } = fixture;
  await owner.mutation(expansion.enableLotTracking, { branchId, variantId });
  await owner.mutation(expansion.enableLotTracking, { branchId, variantId: fixture.otherVariantId });
  let sources = 0;
  /** Receives units into a lot at a branch (a receipt without an order), dating its arrival now. */
  async function receive(code: string, expiresAt: number, quantity: number, at = branchId, item = variantId) {
    await t.run(ctx => writeStockMovement(ctx, {
      branchId: at, variantId: item, kind: 'direct_receipt', delta: quantity, actor: 'seed', actorLabel: 'ben@example.com',
      sourceKey: `receive-${++sources}`, lotReceipt: { code, expiresAt },
    }));
    return (await t.run(ctx => ctx.db.query('stockLots')
      .withIndex('by_variantId_and_code', q => q.eq('variantId', item).eq('code', code)).unique()))!._id;
  }
  /** One sale at the till: no lot named, so the ledger picks the lot first-expiry-first-out. */
  async function sell(quantity: number, at = branchId) {
    const movement = await t.run(ctx => writeStockMovement(ctx, {
      branchId: at, variantId, kind: 'sale', delta: -quantity, actor: 'till', sourceKey: `sale-${++sources}`,
    }));
    return (await t.run(ctx => ctx.db.query('stockLotMovements')
      .withIndex('by_movementId', q => q.eq('movementId', movement.movementId)).unique()))!.allocations;
  }
  const lot = (lotId: Id<'stockLots'>) => t.run(async ctx => (await ctx.db.get(lotId))!);
  const balances = (lotId: Id<'stockLots'>) => t.run(ctx => ctx.db.query('stockLotBalances').withIndex('by_lotId', q => q.eq('lotId', lotId)).collect());
  const details = async (lotId: Id<'stockLots'>) => {
    const row = await lot(lotId);
    return {
      code: row.code, expiresAt: row.expiresAt,
      ...(row.supplierCode === undefined ? {} : { supplierCode: row.supplierCode }),
      ...(row.receivedAt === undefined ? {} : { receivedAt: row.receivedAt }),
    };
  };
  async function hold(lotId: Id<'stockLots'>, quantity: number, endsAt: number, at = branchId) {
    await t.run(ctx => ctx.db.insert('stockReservations', {
      branchId: at, variantId, sourceKey: `hold-${++sources}`, quantity, expiresAt: endsAt,
      allocations: [{ lotId, quantity }], state: 'active', actor: 'seed', createdAt: Date.now(),
    }));
  }
  return {
    t, owner, receive, sell, lot, balances, details, hold, ...fixture,
    ploy: t.withIdentity(people.ploy), nok: t.withIdentity(people.nok), ben: t.withIdentity(people.ben),
  };
}

it('fixes an expired date: the lot sells again at once, at every branch, and its new expiry is scheduled', async () => {
  const { t, nok, receive, sell, lot, balances, details, branchId, beachId } = await setup();
  const expired = Date.now() - day;
  const lotId = await receive('L-0412', expired, 6);
  await receive('L-0412', expired, 3, beachId);
  expect((await nok.query(lots.expiredLotsReview, { branchId })).lots.map(row => row.lotId)).toEqual([lotId]);
  await expect(sell(1)).rejects.toThrow();

  const next = resortMidnight(resortTodayIso(Date.now() + 365 * day));
  const before = await details(lotId);
  const result = await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'fix-1', expected: before, changes: { expiresAt: next }, reasonCode: 'typed_wrong',
  });
  expect(result).toMatchObject({ sellsAgain: true });
  expect((await lot(lotId))).toMatchObject({ expiresAt: next, expiryCorrectedAt: expect.any(Number), code: 'L-0412' });
  expect((await lot(lotId)).arrivalCorrectedAt).toBeUndefined();
  expect((await balances(lotId)).map(row => row.expiresAt)).toEqual([next, next]);
  // Sellable straight away: the card clears, the panel counts the units, and the till takes them.
  expect((await nok.query(lots.expiredLotsReview, { branchId })).lots).toEqual([]);
  expect(await nok.query(expansion.lotBalances, { branchId, variantId: (await lot(lotId)).variantId })).toMatchObject({ sellable: 6, expired: 0 });
  expect(await sell(2)).toEqual([{ lotId, quantity: 2 }]);
  expect(await sell(1, beachId)).toEqual([{ lotId, quantity: 1 }]);

  const jobs = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(jobs.some(job => job.name.includes('notifyLotExpiry') && job.scheduledTime === next &&
    (job.args[0] as { lotId: string }).lotId === lotId)).toBe(true);
  const rows = await t.run(ctx => ctx.db.query('stockLotCorrections').withIndex('by_lotId_and_createdAt', q => q.eq('lotId', lotId)).collect());
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    branchId, reasonCode: 'typed_wrong', actorLabel: 'nok@example.com', before, after: { ...before, expiresAt: next },
  });
  expect(JSON.stringify(rows[0])).not.toMatch(/cost/i);
});

it('moves a date earlier into the past: the lot stops selling at once and expiry subscribers are told', async () => {
  const { t, nok, receive, sell, lot, details, branchId, variantId } = await setup();
  const soon = await receive('L-0100', Date.now() + 10 * day, 4);
  const later = await receive('L-0200', Date.now() + 40 * day, 4);
  // It arrived a month ago, so a date two days back is still after its arrival.
  await t.run(ctx => ctx.db.patch(soon, { receivedAt: Date.now() - 30 * day }));
  const past = Date.now() - 2 * day;
  const result = await nok.mutation(lots.correctLot, {
    branchId, lotId: soon, operationKey: 'past-1', expected: await details(soon),
    changes: { expiresAt: past }, reasonCode: 'supplier_changed',
  });
  expect(result).toMatchObject({ sellsAgain: false });
  // The tracking row's expiry mark moves, so every screen reading the item refreshes now, not at the old date.
  const tracking = await t.run(ctx => ctx.db.query('stockTracking').withIndex('by_variantId', q => q.eq('variantId', variantId)).unique());
  expect(tracking!.lastExpiryAt).toBe(past);
  expect(await nok.query(expansion.lotBalances, { branchId, variantId })).toMatchObject({ sellable: 4, expired: 4 });
  expect((await nok.query(lots.expiredLotsReview, { branchId })).lots.map(row => row.lotId)).toEqual([soon]);
  // The till now skips the corrected lot.
  expect(await sell(1)).toEqual([{ lotId: later, quantity: 1 }]);
  expect((await lot(soon)).expiryCorrectedAt).toBeDefined();
});

it('makes the till pick by the new date, at every branch holding the lot', async () => {
  const { nok, receive, sell, balances, details, branchId, beachId } = await setup();
  const [a, b] = [Date.now() + 10 * day, Date.now() + 20 * day];
  const first = await receive('L-A', a, 5);
  const second = await receive('L-B', b, 5);
  await receive('L-B', b, 5, beachId);
  await receive('L-A', a, 5, beachId);
  expect(await sell(1)).toEqual([{ lotId: first, quantity: 1 }]);
  const earlier = Date.now() + 5 * day;
  await nok.mutation(lots.correctLot, {
    branchId, lotId: second, operationKey: 'earlier', expected: await details(second), changes: { expiresAt: earlier }, reasonCode: 'typed_wrong',
  });
  expect((await balances(second)).map(row => row.expiresAt)).toEqual([earlier, earlier]);
  expect(await sell(1)).toEqual([{ lotId: second, quantity: 1 }]);
  expect(await sell(1, beachId)).toEqual([{ lotId: second, quantity: 1 }]);
});

it('corrects the code, supplier code and arrival together; only an arrival change marks the arrival as corrected', async () => {
  const { nok, receive, lot, details, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 6);
  const arrived = resortMidnight(resortTodayIso(Date.now() - 3 * day));
  const first = await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'rename', expected: await details(lotId),
    changes: { code: '  L-0413 ', supplierCode: ' AG-27-1130 ', receivedAt: arrived }, reasonCode: 'other', reason: 'Label was smudged',
  });
  expect(first).toMatchObject({ sellsAgain: false, changed: 3 });
  expect(await lot(lotId)).toMatchObject({ code: 'L-0413', supplierCode: 'AG-27-1130', receivedAt: arrived, arrivalCorrectedAt: expect.any(Number) });
  expect((await lot(lotId)).expiryCorrectedAt).toBeUndefined();
  // An empty supplier code clears it.
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'clear', expected: await details(lotId),
    changes: { supplierCode: '' }, reasonCode: 'supplier_changed',
  });
  const row = await lot(lotId);
  expect(row.supplierCode).toBeUndefined();
});

it('refuses a code another lot of the item uses, the placeholder code and empty or long codes; another item may share it', async () => {
  const { nok, receive, lot, details, branchId, otherVariantId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 6);
  await receive('L-0431', Date.now() + 100 * day, 2);
  await receive('L-0377', Date.now() + 100 * day, 2, branchId, otherVariantId);
  const base = { branchId, lotId, reasonCode: 'typed_wrong' as const };
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'taken', expected: await details(lotId), changes: { code: ' L-0431' } }))
    .rejects.toMatchObject({ data: { code: 'LOT_CODE_TAKEN' } });
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'legacy', expected: await details(lotId), changes: { code: legacyUnattributedLotCode } }))
    .rejects.toMatchObject({ data: { code: 'INVALID_STOCK_LOT' } });
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'empty', expected: await details(lotId), changes: { code: '   ' } }))
    .rejects.toMatchObject({ data: { code: 'INVALID_STOCK_TEXT' } });
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'long', expected: await details(lotId), changes: { code: 'L'.repeat(81) } }))
    .rejects.toMatchObject({ data: { code: 'INVALID_STOCK_TEXT' } });
  // Exact match, as on receipt: another case is another code.
  await nok.mutation(lots.correctLot, { ...base, operationKey: 'case', expected: await details(lotId), changes: { code: 'l-0431' } });
  await nok.mutation(lots.correctLot, { ...base, operationKey: 'other-item', expected: await details(lotId), changes: { code: 'L-0377' } });
  expect((await lot(lotId)).code).toBe('L-0377');
});

it('never corrects the placeholder lot for units returned before tracking', async () => {
  const { t, nok, owner, branchId, variantId } = await setup();
  const lotId = await t.run(async ctx => {
    const id = await ctx.db.insert('stockLots', { variantId, code: legacyUnattributedLotCode, expiresAt: 1 });
    await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId: id, expiresAt: 1, onHand: 1, inStock: true, revision: 1 });
    return id;
  });
  for (const actor of [nok, owner]) {
    await expect(actor.mutation(lots.correctLot, {
      branchId, lotId, operationKey: 'legacy-lot', expected: { code: legacyUnattributedLotCode, expiresAt: 1 },
      changes: { code: 'L-9000', expiresAt: Date.now() + day }, reasonCode: 'typed_wrong',
    })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_UNIDENTIFIED' } });
  }
  expect(await nok.query(lots.previewLotCorrection, { branchId, lotId })).toMatchObject({ canCorrect: false, blocked: 'unidentified' });
});

it('refuses an expiry before the arrival day, allows the arrival day itself, and checks a corrected arrival too', async () => {
  const { nok, receive, details, lot, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 6);
  const arrivalDay = resortMidnight(resortTodayIso((await lot(lotId)).receivedAt!));
  const base = { branchId, lotId, reasonCode: 'typed_wrong' as const };
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'before', expected: await details(lotId), changes: { expiresAt: arrivalDay - day } }))
    .rejects.toMatchObject({ data: { code: 'LOT_EXPIRY_BEFORE_ARRIVAL', arrivedAt: arrivalDay } });
  await nok.mutation(lots.correctLot, { ...base, operationKey: 'same-day', expected: await details(lotId), changes: { expiresAt: arrivalDay } });
  // A corrected arrival is checked against the expiry the same way, and can't be in the future.
  await expect(nok.mutation(lots.correctLot, {
    ...base, operationKey: 'arrival', expected: await details(lotId), changes: { receivedAt: arrivalDay - 5 * day, expiresAt: arrivalDay - 6 * day },
  })).rejects.toMatchObject({ data: { code: 'LOT_EXPIRY_BEFORE_ARRIVAL', arrivedAt: arrivalDay - 5 * day } });
  await expect(nok.mutation(lots.correctLot, {
    ...base, operationKey: 'future', expected: await details(lotId), changes: { receivedAt: Date.now() + 2 * day },
  })).rejects.toMatchObject({ data: { code: 'LOT_ARRIVAL_IN_FUTURE' } });
});

it('skips the arrival check for a lot with no arrival date', async () => {
  const { t, nok, receive, details, lot, branchId } = await setup();
  const lotId = await receive('C-1', Date.now() + 100 * day, 2);
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: undefined }));
  const longAgo = Date.now() - 400 * day;
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'undated', expected: await details(lotId), changes: { expiresAt: longAgo }, reasonCode: 'typed_wrong',
  });
  expect((await lot(lotId)).expiresAt).toBe(longAgo);
});

it('needs a change, a reason text for Other, current values, and a lead', async () => {
  const { nok, ploy, ben, receive, details, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 6);
  const expected = await details(lotId);
  await expect(nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'nothing', expected, changes: { code: 'L-0412', expiresAt: expected.expiresAt }, reasonCode: 'typed_wrong',
  })).rejects.toMatchObject({ data: { code: 'STOCK_LOT_NO_CHANGE' } });
  await expect(nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'why', expected, changes: { code: 'L-0413' }, reasonCode: 'other', reason: '  ',
  })).rejects.toMatchObject({ data: { code: 'STOCK_REASON_REQUIRED' } });
  await expect(ben.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'receiver', expected, changes: { code: 'L-0413' }, reasonCode: 'typed_wrong',
  })).rejects.toMatchObject({ data: { code: 'STOCK_FORBIDDEN' } });

  // Ploy saves first; Nok's edit started from the old values and is refused with who and when.
  await ploy.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'ploy', expected, changes: { expiresAt: expected.expiresAt + 365 * day }, reasonCode: 'typed_wrong',
  });
  const stale = nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'nok', expected, changes: { code: 'L-0413' }, reasonCode: 'typed_wrong',
  });
  // The refusal carries the lot as it is now, so the sheet can show what changed.
  await expect(stale).rejects.toMatchObject({ data: {
    code: 'STALE_STOCK_LOT_DETAILS', changedBy: 'ploy@example.com', changedAt: expect.any(Number), current: await details(lotId),
  } });
});

it('lets a lead correct a lot only where every branch holding it is theirs; the owner always can', async () => {
  const { nok, ploy, owner, receive, sell, details, lot, branchId, beachId } = await setup();
  const expiry = Date.now() + 100 * day;
  const lotId = await receive('L-0412', expiry, 6);
  await receive('L-0412', expiry, 1, beachId);
  const change = async (actor: typeof ploy, key: string) => actor.mutation(lots.correctLot, {
    branchId, lotId, operationKey: key, expected: await details(lotId), changes: { supplierCode: key }, reasonCode: 'supplier_changed',
  });
  // Ploy is only a receiver at Beach, which still holds a unit.
  await expect(change(ploy, 'ploy-1')).rejects.toMatchObject({ data: { code: 'STOCK_LOT_ELSEWHERE', branch: 'beach' } });
  const preview = await ploy.query(lots.previewLotCorrection, { branchId, lotId });
  expect(preview).toMatchObject({ canCorrect: false, blocked: 'otherBranch', blockedBranch: 'beach' });
  expect(preview.branches).toEqual(expect.arrayContaining([
    expect.objectContaining({ branchId, onHand: 6, here: true, canEdit: true }),
    expect.objectContaining({ branchId: beachId, name: 'beach', onHand: 1, here: false, canEdit: false }),
  ]));
  await change(nok, 'nok-1');
  // The owner has no stock role at Beach and may still correct it.
  await change(owner, 'owner-1');
  expect((await lot(lotId)).supplierCode).toBe('owner-1');
  // Once Beach has sold its unit, the lot is only at Ploy's branch.
  await sell(1, beachId);
  await change(ploy, 'ploy-2');
  expect((await lot(lotId)).supplierCode).toBe('ploy-2');
  expect((await ploy.query(lots.previewLotCorrection, { branchId, lotId })).canCorrect).toBe(true);
});

it('refuses a date that would stop held units selling before their hold ends; earlier dates after the hold and later dates pass', async () => {
  const { t, nok, receive, hold, details, lot, branchId, beachId } = await setup();
  const expiry = Date.now() + 100 * day;
  const lotId = await receive('L-0390', expiry, 9);
  await receive('L-0390', expiry, 2, beachId);
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: Date.now() - 30 * day }));
  const holdEnds = Date.now() + 3 * day;
  await hold(lotId, 2, holdEnds, beachId);
  const base = { branchId, lotId, reasonCode: 'typed_wrong' as const };
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'held', expected: await details(lotId), changes: { expiresAt: Date.now() + day } }))
    .rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 2 } });
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'held-past', expected: await details(lotId), changes: { expiresAt: Date.now() - day } }))
    .rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 2 } });
  // A lot is only kept for a hold when it expires after the hold ends, so the hold's own end is refused too.
  await expect(nok.mutation(lots.correctLot, { ...base, operationKey: 'held-edge', expected: await details(lotId), changes: { expiresAt: holdEnds } }))
    .rejects.toMatchObject({ data: { code: 'STOCK_LOT_HELD', units: 2 } });
  const preview = await nok.query(lots.previewLotCorrection, { branchId, lotId });
  expect(preview.holds).toEqual([{ quantity: 2, expiresAt: holdEnds }]);
  // Earlier, but still after the hold ends.
  await nok.mutation(lots.correctLot, { ...base, operationKey: 'after-hold', expected: await details(lotId), changes: { expiresAt: holdEnds + 2 * day } });
  // Later is always fine.
  await nok.mutation(lots.correctLot, { ...base, operationKey: 'later', expected: await details(lotId), changes: { expiresAt: holdEnds + 50 * day } });
  expect((await lot(lotId)).expiresAt).toBe(holdEnds + 50 * day);
});

it('replays the same key without a second correction, and refuses the key with other details', async () => {
  const { t, nok, receive, details, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() - day, 6);
  const request = {
    branchId, lotId, operationKey: 'replay', expected: await details(lotId),
    changes: { expiresAt: Date.now() + 100 * day }, reasonCode: 'typed_wrong' as const,
  };
  const first = await nok.mutation(lots.correctLot, request);
  await expect(nok.mutation(lots.correctLot, request)).resolves.toEqual(first);
  expect(await t.run(async ctx => (await ctx.db.query('stockLotCorrections').collect()).length)).toBe(1);
  await expect(nok.mutation(lots.correctLot, { ...request, changes: { expiresAt: Date.now() + 101 * day } }))
    .rejects.toMatchObject({ data: { code: 'STOCK_KEY_CONFLICT' } });
});

it('fills the arrival of an older lot corrected before the backfill, when the correction left the arrival alone', async () => {
  const { t, nok, receive, details, lot, branchId } = await setup();
  const lotId = await receive('OLD-1', Date.now() + 100 * day, 5);
  const receipt = await t.run(async ctx => (await ctx.db.query('stockMovements').collect()).find(row => row.kind === 'direct_receipt')!);
  // A lot made before arrival dates were recorded.
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: undefined }));
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'code-only', expected: await details(lotId), changes: { code: 'OLD-1A' }, reasonCode: 'typed_wrong',
  });
  await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 25, cursor: null } });
  expect((await lot(lotId)).receivedAt).toBe(receipt.createdAt);
});

it('keeps a corrected arrival when the backfill runs again', async () => {
  const { t, nok, receive, details, lot, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 6);
  const arrived = resortMidnight(resortTodayIso(Date.now() - 2 * day));
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'arrival', expected: await details(lotId), changes: { receivedAt: arrived }, reasonCode: 'typed_wrong',
  });
  // The receipt is later than the corrected arrival, so only the arrival correction keeps it.
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: arrived }));
  await t.mutation(internal.commerce.stockLots.backfillLotArrival, { paginationOpts: { numItems: 25, cursor: null } });
  expect((await lot(lotId)).receivedAt).toBe(arrived);
});

it('previews what a date fix touches: other branches, free units here, holds and the last change', async () => {
  const { nok, ben, receive, hold, details, branchId, beachId } = await setup();
  const expired = Date.now() - day;
  const lotId = await receive('L-0412', expired, 6);
  await receive('L-0412', expired, 3, beachId);
  await hold(lotId, 1, Date.now() + day);
  const preview = await nok.query(lots.previewLotCorrection, { branchId, lotId });
  expect(preview).toMatchObject({
    canCorrect: true, unidentified: false, productName: 'After-sun gel', label: '200 ml',
    details: await details(lotId), here: { onHand: 6, free: 5 },
  });
  expect(preview.lastChange).toBeUndefined();
  expect(preview.branches.map(row => [row.name, row.onHand, row.here])).toEqual(expect.arrayContaining([['beach', 3, false]]));
  expect(JSON.stringify(preview)).not.toMatch(/cost|value/i);
  expect(await ben.query(lots.previewLotCorrection, { branchId, lotId })).toMatchObject({ canCorrect: false, blocked: 'role' });

  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'fix', expected: await details(lotId), changes: { supplierCode: 'AG-1' }, reasonCode: 'supplier_changed',
  });
  expect((await nok.query(lots.previewLotCorrection, { branchId, lotId })).lastChange).toMatchObject({ actorLabel: 'nok@example.com' });
});

it('lists a lot\'s history: corrections, this lot\'s movements here and the day it expired under its old date', async () => {
  vi.useFakeTimers();
  const { nok, ben, receive, sell, details, branchId, beachId } = await setup();
  const t0 = Date.now();
  const lotId = await receive('L-0412', t0 + day, 6);
  await receive('L-0412', t0 + day, 4, beachId);
  const other = await receive('L-0500', t0 + 50 * day, 3);
  vi.setSystemTime(t0 + 2 * minute);
  expect(await sell(1)).toEqual([{ lotId, quantity: 1 }]);
  vi.setSystemTime(t0 + 2 * day);
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'fix', expected: await details(lotId), changes: { expiresAt: t0 + 300 * day, supplierCode: 'AG-27' },
    reasonCode: 'typed_wrong',
  });

  const history = await ben.query(lots.lotHistory, { branchId, lotId });
  expect(history.more).toBe(false);
  expect(history.entries.map(entry => [entry.type, entry.at])).toEqual([
    ['correction', t0 + 2 * day],
    ['expired', t0 + day],
    ['movement', t0 + 2 * minute],
    ['movement', t0],
  ]);
  expect(history.entries[0]).toMatchObject({
    type: 'correction', actorLabel: 'nok@example.com', reasonCode: 'typed_wrong',
    before: { expiresAt: t0 + day }, after: { expiresAt: t0 + 300 * day, supplierCode: 'AG-27' },
  });
  expect(history.entries[2]).toMatchObject({ type: 'movement', movementKind: 'sale', quantity: -1 });
  expect(history.entries[3]).toMatchObject({ type: 'movement', movementKind: 'direct_receipt', quantity: 6, actorLabel: 'ben@example.com' });
  // Beach's receipt and the other lot stay out of Main's history.
  expect(JSON.stringify(history)).not.toContain(other);
  expect(history.entries.filter(entry => entry.type === 'movement')).toHaveLength(2);
});

it('shows the 50 latest movements of the item here and points older lines to Activity', async () => {
  const { t, nok, receive, branchId, variantId } = await setup();
  const lotId = await receive('L-0412', Date.now() + 100 * day, 60);
  await t.run(async ctx => {
    for (let index = 0; index < 55; index++) {
      await writeStockMovement(ctx, { branchId, variantId, kind: 'sale', delta: -1, actor: 'till', sourceKey: `bulk-${index}` });
    }
  });
  const history = await nok.query(lots.lotHistory, { branchId, lotId });
  expect(history.more).toBe(true);
  expect(history.entries).toHaveLength(50);
  expect(history.entries.every(entry => entry.type === 'movement' && entry.movementKind === 'sale')).toBe(true);
});

it('stops flagging a lot as likely typed wrong once a person has corrected its expiry', async () => {
  const { t, nok, receive, details, branchId } = await setup();
  const lotId = await receive('L-0412', Date.now() - 8 * day, 6);
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: Date.now() - 10 * day }));
  const flagged = async () => (await nok.query(lots.expiredLotsReview, { branchId })).lots.find(row => row.lotId === lotId)?.likelyTypedWrong;
  expect(await flagged()).toBe(true);
  // A code fix says nothing about the date.
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'code', expected: await details(lotId), changes: { code: 'L-0413' }, reasonCode: 'typed_wrong',
  });
  expect(await flagged()).toBe(true);
  // The box really says five days after arrival: it stays expired, and is no longer flagged.
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'date', expected: await details(lotId), changes: { expiresAt: Date.now() - 5 * day }, reasonCode: 'other', reason: 'Checked the box',
  });
  expect(await flagged()).toBe(false);
});

it('refuses a write-off of a lot whose date was fixed meanwhile at another branch, naming the lot', async () => {
  const { nok, receive, details, branchId, beachId } = await setup();
  const expired = Date.now() - day;
  const fixed = await receive('A', expired, 3);
  await receive('A', expired, 2, beachId);
  const other = await receive('B', expired - day, 4);
  const review = await nok.query(lots.expiredLotsToWriteOff, { branchId });
  const picks = review.lots.map(row => ({ lotId: row.lotId, expectedRevision: row.revision, free: row.writable, found: row.writable }));
  expect(picks.map(pick => pick.lotId).sort()).toEqual([fixed, other].sort());
  await nok.mutation(lots.correctLot, {
    branchId: beachId, lotId: fixed, operationKey: 'fix-at-beach', expected: await details(fixed), changes: { expiresAt: Date.now() + 300 * day }, reasonCode: 'typed_wrong',
  });
  await expect(nok.mutation(lots.writeOffExpiredLots, { branchId, operationKey: 'write-off', lots: picks }))
    .rejects.toMatchObject({ data: { code: 'STOCK_LOT_NOT_EXPIRED', lotId: fixed } });
});

it('lets a lead correct a lot from a branch with none of it, when they lead every branch holding it', async () => {
  const { nok, receive, details, lot, branchId, beachId } = await setup();
  const lotId = await receive('ONLY-BEACH', Date.now() + 100 * day, 2, beachId);
  const preview = await nok.query(lots.previewLotCorrection, { branchId, lotId });
  expect(preview).toMatchObject({ canCorrect: true, here: { onHand: 0, free: 0 } });
  expect(preview.branches.map(row => [row.name, row.here])).toEqual([['beach', false]]);
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'from-main', expected: await details(lotId), changes: { supplierCode: 'S-1' }, reasonCode: 'supplier_changed',
  });
  expect((await lot(lotId)).supplierCode).toBe('S-1');
});

it('shows an expiry only at a branch that held the lot when it expired', async () => {
  const { nok, receive, branchId, beachId } = await setup();
  const lotId = await receive('LATE', Date.now() - 10 * day, 2, beachId);
  expect((await nok.query(lots.lotHistory, { branchId, lotId })).entries).toEqual([]);
  // Beach got it already expired: its history starts with the receipt.
  expect((await nok.query(lots.lotHistory, { branchId: beachId, lotId })).entries.map(entry => entry.type)).toEqual(['movement']);
});

it('works out expiry moments only for the time its latest 50 corrections cover, and says when older ones exist', async () => {
  const { t, nok, receive, details, branchId } = await setup();
  const lotId = await receive('L-1', Date.now() + 100 * day, 2);
  await t.run(ctx => ctx.db.patch(lotId, { receivedAt: Date.now() - 30 * day }));
  // A date already past when it was set never shows as a separate expiry.
  await nok.mutation(lots.correctLot, {
    branchId, lotId, operationKey: 'past', expected: await details(lotId), changes: { expiresAt: Date.now() - 5 * day }, reasonCode: 'typed_wrong',
  });
  for (let index = 0; index < 50; index++) {
    await nok.mutation(lots.correctLot, {
      branchId, lotId, operationKey: `code-${index}`, expected: await details(lotId), changes: { code: `L-${index + 2}` }, reasonCode: 'typed_wrong',
    });
  }
  const history = await nok.query(lots.lotHistory, { branchId, lotId });
  expect(history.more).toBe(true);
  expect(history.entries.filter(entry => entry.type === 'correction')).toHaveLength(50);
  expect(history.entries.some(entry => entry.type === 'expired')).toBe(false);
});

it('marks the placeholder lot in the lot panel, and lets an owner without the lead role correct lots', async () => {
  const { t, owner, ben, receive, branchId, variantId } = await setup();
  await receive('L-1', Date.now() + 100 * day, 2);
  await t.run(async ctx => {
    const lotId = await ctx.db.insert('stockLots', { variantId, code: legacyUnattributedLotCode, expiresAt: 1 });
    await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt: 1, onHand: 1, inStock: true, revision: 1 });
    const level = (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique())!;
    await ctx.db.patch(level._id, { onHand: level.onHand + 1 });
    // The owner only receives stock here.
    const grant = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'lotowner@example.com')).unique())!;
    const stockGrant = (await ctx.db.query('stockGrants').collect()).find(row => row.staffGrantId === grant._id)!;
    await ctx.db.patch(stockGrant._id, { roles: receiverRoles });
  });
  const panel = await owner.query(expansion.lotBalances, { branchId, variantId });
  expect(panel).toMatchObject({ canAdjust: false, canCorrect: true });
  expect(panel.lots.map(row => [row.code, row.unidentified])).toEqual(expect.arrayContaining([['L-1', false], [legacyUnattributedLotCode, true]]));
  expect(await ben.query(expansion.lotBalances, { branchId, variantId })).toMatchObject({ canAdjust: false, canCorrect: false });
});
