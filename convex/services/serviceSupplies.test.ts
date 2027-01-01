// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { readStockAvailability, reserveStock, writeStockMovement } from '../commerce/model';
import { emptyStockRoles } from '../commerce/private/stockAccess';
import { appointmentStockBranch, insertOrder } from '../pos/model';
import { insertFixture } from '../testing/completeFixture.test-support';
import { addCountStaff, countBase, seedCountItem } from '../testing/stockCount.test-support';
import { localDateTimeUtc } from './model';
import { recordAppointmentChange } from './private/appointmentChanges';

const commands = api.services.commands;
const now = localDateTimeUtc('2026-11-01', '09:00');
const start = localDateTimeUtc('2026-11-01', '10:00');
const paginationOpts = { numItems: 20, cursor: null };
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const base = await countBase();
  const { t, owner, branchId } = base;
  const { oil, towel, archived } = await t.run(async ctx => {
    await addCountStaff(ctx, { email: 'ploy@example.com', tokenIdentifier: 'lead', role: 'cashier', roles: { lead: true }, branchIds: [branchId] });
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa', sort: 1 });
    const oil = await seedCountItem(ctx, branchId, categoryId, { name: 'Massage oil', sku: 'OIL-100', onHand: 50 });
    await ctx.db.patch(oil, { stockUnit: 'ml' });
    const towel = await seedCountItem(ctx, branchId, categoryId, { name: 'Towel set', onHand: 2 });
    const archived = await seedCountItem(ctx, branchId, categoryId, { name: 'Old', status: 'archived' });
    return { oil, towel, archived };
  });
  const staffId = await owner.mutation(commands.createStaff.createStaff, {
    name: 'Mali', role: 'Therapist', color: '#abc',
    workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [],
  });
  const lines = [{ variantId: oil, quantity: 20 }, { variantId: towel, quantity: 1 }];
  const create = (slug: string, supplies?: typeof lines) => owner.mutation(commands.createService.createService, {
    slug, name: slug, description: '', category: 'Wellness', durationMin: 60, bufferMin: 15,
    price: 120000, currency: 'THB', staffIds: [staffId], supplies,
  });
  const serviceId = await create('massage');
  const save = (supplies: typeof lines, expectedRevision = 0) =>
    owner.mutation(commands.updateService.updateService, { serviceId, supplies, expectedRevision });
  const book = async (time = start) => (await owner.mutation(commands.createAppointment.createAppointment, {
    staffId, serviceId, start: time, guestName: 'Ann', guestPhone: '',
  })).appointmentId;
  const complete = (appointmentId: Id<'appointments'>) =>
    owner.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'completed' });
  const reopen = (appointmentId: Id<'appointments'>, expectedRevision = 1) =>
    owner.mutation(commands.correctAppointmentStatus.correctAppointmentStatus, {
      appointmentId, expectedRevision, status: 'arrived', effectiveAt: Date.now(), reason: 'Wrong service',
    });
  const movements = () => t.run(async ctx => (await ctx.db.query('stockMovements').take(20)).filter(row => row.kind !== 'opening'));
  const exceptions = () => t.run(ctx => ctx.db.query('stockExceptions').take(20));
  const outcomes = () => t.run(async ctx => (await ctx.db.query('appointmentSupplyUses').unique())?.lines ?? null);
  return { ...base, countLines: base.lines, oil, towel, archived, serviceId, lines, create, save, book, complete, reopen, movements, exceptions, outcomes };
}

it('saves the list with the service revision, validates it and limits access to admins', async () => {
  const f = await setup();
  const { owner, lead, serviceId, lines, oil, archived } = f;
  const query = api.services.admin.serviceSupplies;
  await expect(lead.query(query, { serviceId })).rejects.toThrow();
  await expect(lead.mutation(commands.updateService.updateService, { serviceId, expectedRevision: 0, supplies: lines })).rejects.toThrow();
  await expect(owner.mutation(commands.updateService.updateService, { serviceId, supplies: lines })).rejects.toThrow('latest supplies');
  await expect(f.save(Array.from({ length: 21 }, () => lines[0]))).rejects.toThrow('at most 20');
  await expect(f.save([lines[0], lines[0]])).rejects.toThrow('only once');
  for (const quantity of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(f.save([{ variantId: oil, quantity }])).rejects.toThrow('whole quantity');
  }
  await expect(f.save([{ variantId: archived, quantity: 1 }])).rejects.toThrow('active stock item');
  await f.save(lines);
  await expect(f.save([])).rejects.toThrow('changed');
  expect(await owner.query(query, { serviceId })).toMatchObject({ revision: 1, lines });
  const items = await owner.query(api.commerce.stock.supplyItems, { paginationOpts, search: 'oil-100' });
  expect(items.page).toMatchObject([{ variantId: oil, productName: 'Massage oil', stockUnit: 'ml' }]);
  expect(items.page[0]).not.toHaveProperty('onHand');
  await f.save([], 1);
  expect(await owner.query(query, { serviceId })).toMatchObject({ revision: 2, lines: [] });
});

it('charges each item once at the primary branch and exposes the appointment in filtered Activity', async () => {
  const f = await setup();
  await f.save(f.lines);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  await expect(f.complete(appointmentId)).rejects.toThrow('no longer fits this appointment');
  const appointment = await f.t.run(ctx => ctx.db.get(appointmentId));
  expect(await f.t.run(ctx => recordAppointmentChange(ctx, appointment!, { status: 'completed' }, { actor: 'retry', kind: 'status' }))).toBe(false);
  expect((await f.level(f.oil))?.onHand).toBe(30);
  expect((await f.level(f.towel))?.onHand).toBe(1);
  expect(await f.movements()).toHaveLength(2);
  expect(await f.owner.query(api.services.admin.appointmentSupplies, { appointmentId })).toMatchObject([
    { variantId: f.oil, productName: 'Massage oil', stockUnit: 'ml', postedQuantity: 20, shortage: null },
    { variantId: f.towel, productName: 'Towel set', postedQuantity: 1, shortage: null },
  ]);
  const activity = await f.lead.query(api.commerce.stock.listActivity, { branchId: f.branchId, kind: 'service_use', paginationOpts });
  expect(activity.page.map(row => row.delta).sort((a, b) => a - b)).toEqual([-20, -1]);
  for (const row of activity.page) expect(row).toMatchObject({ sourceId: appointmentId, sourceRef: appointment!.confirmationCode, kind: 'service_use' });
  expect(await f.exceptions()).toEqual([]);
});

it.each(['cancelled', 'no_show', 'no supplies'])('does not move stock for %s', async scenario => {
  const f = await setup();
  if (scenario !== 'no supplies') await f.save(f.lines);
  const appointmentId = await f.book();
  vi.setSystemTime(start);
  if (scenario === 'cancelled') await f.owner.mutation(commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: 0 });
  else if (scenario === 'no_show') await f.owner.mutation(commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'no_show' });
  else await f.complete(appointmentId);
  expect(await f.movements()).toEqual([]);
  expect(await f.t.run(ctx => ctx.db.query('appointmentSupplyUses').first())).toBeNull();
});

it('uses the paid charging line, ignoring a draft and a void order', async () => {
  const f = await setup();
  await f.save([f.lines[0]]);
  const appointmentId = await f.book();
  const orderId = await f.t.run(async ctx => {
    const order = await insertOrder(ctx, 'staff', { stockBranchId: f.otherBranchId });
    await insertFixture(ctx, 'orderLines', { orderId: order._id, kind: 'appointment', appointmentId, name: 'Massage', unitPrice: 120000, currency: 'THB', qty: 1, createdAt: now });
    return order._id;
  });
  const branch = () => f.t.run(ctx => appointmentStockBranch(ctx, appointmentId));
  expect(await branch()).toBe(f.branchId);
  await f.t.run(ctx => ctx.db.patch(orderId, { status: 'void' }));
  expect(await branch()).toBe(f.branchId);
  await f.t.run(ctx => ctx.db.patch(orderId, { status: 'paid' }));
  expect(await branch()).toBe(f.otherBranchId);
  await f.complete(appointmentId);
  expect((await f.level(f.oil, f.otherBranchId))?.onHand).toBe(-20);
  expect((await f.level(f.oil))?.onHand).toBe(50);
});

it.each(['off', 'warn', 'block'] as const)('records a shortage in %s mode even before go-live', async sellMode => {
  const f = await setup();
  await f.t.run(ctx => ctx.db.insert('stockBranchPolicies', {
    branchId: f.branchId, sellMode, revision: 1, changedBy: 'seed', changedAt: now, directOrder: false, directReceipt: false,
  }));
  await f.save([{ variantId: f.oil, quantity: 60 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  expect((await f.t.run(ctx => ctx.db.get(appointmentId)))?.status).toBe('completed');
  expect(await f.level(f.oil)).toMatchObject({ onHand: -10, needsRecount: true });
  const [exception] = await f.exceptions();
  expect(exception).toMatchObject({ appointmentId, mode: sellMode, kind: 'service_shortage', quantity: 60, unpostedQuantity: 0, sellableSeen: 50, status: 'open' });
  const [movement] = await f.movements();
  expect(movement.delta).toBe(-60);
  expect(await f.outcomes()).toEqual([{ variantId: f.oil, postedQuantity: 60, movementId: movement._id, exceptionId: exception._id }]);
});

it('leaves bins intact and lets the next write-off use newly received free units', async () => {
  const f = await setup();
  const { branchId, oil: variantId, lead, t } = f;
  const bin = await lead.mutation(api.commerce.stock.addBin, { branchId, name: 'Back room' });
  await lead.mutation(api.commerce.stock.relocateBinStock, { branchId, variantId, from: null, to: bin, quantity: 40, requestKey: 'store' });
  await f.save([{ variantId, quantity: 20 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  expect(await f.level(variantId)).toMatchObject({ onHand: 40, needsRecount: true });
  expect(await f.movements()).toMatchObject([{ kind: 'service_use', delta: -10 }]);
  expect(await f.exceptions()).toMatchObject([{ appointmentId, quantity: 20, unpostedQuantity: 10, sellableSeen: 10, status: 'open' }]);
  await t.run(async ctx => {
    await writeStockMovement(ctx, { branchId, variantId, delta: 1, kind: 'opening', actor: 'staff', sourceKey: 'received' });
    await writeStockMovement(ctx, { branchId, variantId, delta: -1, kind: 'write_off', actor: 'staff', sourceKey: 'damaged' });
  });
  expect(await f.level(variantId)).toMatchObject({ onHand: 40 });
  expect(await t.run(ctx => ctx.db.query('stockBinPositions').unique())).toMatchObject({ binId: bin, quantity: 40 });
});

it('leaves another order’s live reservation fully backed even without lot tracking', async () => {
  const f = await setup();
  const { t, branchId, oil: variantId } = f;
  const order = await t.run(ctx => insertOrder(ctx, 'staff', { stockBranchId: branchId }));
  const hold = await t.run(ctx => reserveStock(ctx, {
    branchId, variantId, orderId: order._id, quantity: 45, expiresAt: now + 60_000, actor: 'till', sourceKey: 'pickup',
  }));
  await f.save([{ variantId, quantity: 20 }]);
  await f.complete(await f.book());
  expect(await f.level(variantId)).toMatchObject({ onHand: 45, needsRecount: true });
  expect(await f.movements()).toMatchObject([{ delta: -5 }]);
  expect(await f.exceptions()).toMatchObject([{ quantity: 20, unpostedQuantity: 15, sellableSeen: 5 }]);
  expect(await t.run(ctx => ctx.db.get(hold))).toMatchObject({ orderId: order._id, state: 'active', quantity: 45 });
});

it.each(['empty', 'expired'])('flags an %s tracked item without posting or reversing a movement', async scenario => {
  const f = await setup();
  const { branchId, t } = f;
  const variantId = await t.run(async ctx => {
    const category = await ctx.db.insert('productCategories', { name: 'Lots', sort: 2 });
    const id = await seedCountItem(ctx, branchId, category, { name: 'Cream', tracked: [] });
    if (scenario === 'expired') await writeStockMovement(ctx, {
      branchId, variantId: id, delta: 4, kind: 'opening', actor: 'seed', sourceKey: 'expired', lotReceipt: { code: 'Old', expiresAt: now - 86_400_000 },
    });
    return id;
  });
  await f.save([{ variantId, quantity: 3 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  expect(await f.level(variantId)).toMatchObject({ onHand: scenario === 'empty' ? 0 : 4, needsRecount: true });
  const [exception] = await f.exceptions();
  expect(exception).toMatchObject({ appointmentId, kind: 'service_shortage', quantity: 3, unpostedQuantity: 3, sellableSeen: 0, status: 'open' });
  expect(await f.outcomes()).toEqual([{ variantId, postedQuantity: 0, exceptionId: exception._id }]);
  const used = api.services.admin.appointmentSupplies;
  await expect(f.lead.query(used, { appointmentId })).rejects.toThrow();
  expect(await f.owner.query(used, { appointmentId })).toEqual([
    { variantId, productName: 'Cream', label: expect.any(String), postedQuantity: 0, shortage: { quantity: 3, unpostedQuantity: 3 } },
  ]);
  await f.reopen(appointmentId);
  expect(await f.owner.query(used, { appointmentId })).toEqual([]);
  expect(await f.movements()).toEqual([]);
  expect(await f.exceptions()).toMatchObject([{ _id: exception._id, status: 'resolved' }]);
  expect(await f.outcomes()).toBeNull();
});

it('reopens, changes service and completes again using original evidence, including a visit entered as completed', async () => {
  const f = await setup();
  await f.save([f.lines[0]]);
  const replacement = await f.create('replacement', [f.lines[1]]);
  const appointmentId = await f.book(start - 86_400_000);
  const [original] = await f.movements();
  await f.save([], 1);
  await f.reopen(appointmentId, 0);
  await f.owner.mutation(commands.updateAppointmentDetails.updateAppointmentDetails, {
    appointmentId, expectedRevision: 1, guestName: 'Ann', guestPhone: '', serviceId: replacement,
  });
  await f.complete(appointmentId);
  expect(await f.movements()).toMatchObject([
    { delta: -20 }, { delta: 20, originalMovementId: original._id }, { delta: -1, variantId: f.towel },
  ]);
  expect((await f.level(f.oil))?.onHand).toBe(50);
  expect((await f.level(f.towel))?.onHand).toBe(1);
});

it('uses earliest expiry, reports only physical lots and reverses exactly the partial post', async () => {
  const f = await setup();
  const { t, branchId } = f;
  const variantId = await t.run(async ctx => {
    const category = await ctx.db.insert('productCategories', { name: 'Lots', sort: 2 });
    const id = await seedCountItem(ctx, branchId, category, { name: 'Cream', tracked: [{ code: 'Late', quantity: 5 }] });
    await reserveStock(ctx, { branchId, variantId: id, quantity: 2, expiresAt: now + 60_000, actor: 'till', sourceKey: 'hold' });
    await writeStockMovement(ctx, { branchId, variantId: id, delta: 4, kind: 'opening', actor: 'seed', sourceKey: 'early', lotReceipt: { code: 'Early', expiresAt: now + 86_400_000 } });
    return id;
  });
  const check = async () => t.run(async ctx => {
    const onHand = (await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', branchId)).unique())!.onHand;
    const { lots, sellable, held } = await readStockAvailability(ctx, { branchId, variantId, onHand });
    return { onHand, sellable, held, lots: lots.map(row => row.onHand) };
  });
  await f.save([{ variantId, quantity: 3 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  expect(await check()).toEqual({ onHand: 6, sellable: 4, held: 2, lots: [1, 5] });
  await f.reopen(appointmentId);
  await f.save([{ variantId, quantity: 10 }], 1);
  await f.complete(appointmentId);
  expect(await check()).toEqual({ onHand: 2, sellable: 0, held: 2, lots: [2] });
  expect(await f.level(variantId)).toMatchObject({ needsRecount: true });
  const [exception] = await f.exceptions();
  expect(exception).toMatchObject({ status: 'open', quantity: 10, sellableSeen: 7, unpostedQuantity: 3 });
  const [original, , partial] = await f.movements();
  expect(partial).toMatchObject({ kind: 'service_use', delta: -7 });
  expect(await f.outcomes()).toEqual([{ variantId, postedQuantity: 7, movementId: partial._id, exceptionId: exception._id }]);
  expect(await t.run(ctx => ctx.db.query('stockLots').take(3))).toHaveLength(2);
  expect(await f.lead.query(api.commerce.stockExpansion.lotBalances, { branchId, variantId })).toMatchObject({
    expired: 0, lots: [{ code: 'Late', onHand: 2, reserved: 2, available: 0 }],
  });
  expect(await f.lead.query(api.commerce.stockExpansion.branchExpiryCounts, { branchId })).toMatchObject({ expired: 0 });
  const count = await f.lead.mutation(api.commerce.stockCount.startCount, { branchId, operationKey: 'count', scope: { kind: 'branch' } });
  // Prepare the count without advancing through the reservation and lot expiries.
  vi.advanceTimersToNextTimer();
  await t.finishInProgressScheduledFunctions();
  expect((await f.countLines(count)).filter(row => row.variantId === variantId)).toMatchObject([{ lotCode: 'Late' }]);
  await f.reopen(appointmentId, 3);
  expect(await f.movements()).toMatchObject([
    { delta: -3 }, { kind: 'correction', delta: 3, originalMovementId: original._id },
    { delta: -7 }, { kind: 'correction', delta: 7, originalMovementId: partial._id },
  ]);
  expect(await check()).toEqual({ onHand: 9, sellable: 7, held: 2, lots: [4, 5] });
  expect(await f.exceptions()).toMatchObject([{ _id: exception._id, status: 'resolved' }]);
});

it('can reopen a visit after its untracked supplies have been converted to lot tracking', async () => {
  const f = await setup();
  const { branchId, oil: variantId, owner } = f;
  await f.t.run(async ctx => {
    const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'owner@example.com')).unique();
    await ctx.db.insert('stockGrants', {
      branchId, staffGrantId: grant!._id, roles: { ...emptyStockRoles, lead: true }, revision: 1, changedBy: 'seed', changedAt: now,
    });
  });
  await f.save([{ variantId, quantity: 20 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  await owner.mutation(api.commerce.stockExpansion.convertLotTracking, {
    branchId, variantId, requestId: 'convert', branches: [{ branchId, expectedRevision: 2,
      lots: [{ code: 'Known', quantity: 30, expiresAt: now + 86_400_000 }] }],
  });
  await f.reopen(appointmentId);
  expect(await owner.query(api.commerce.stockExpansion.lotBalances, { branchId, variantId })).toMatchObject({
    onHand: 50, sellable: 30, lots: [{ unidentified: true, onHand: 20 }, { code: 'Known', onHand: 30 }],
  });
});

it('replaces supplies on a completed service change but ignores an end-time correction', async () => {
  const f = await setup();
  await f.save(f.lines);
  const replacement = await f.create('replacement', [{ variantId: f.oil, quantity: 5 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  await f.t.run(async ctx => {
    const visit = (await ctx.db.get(appointmentId))!;
    await recordAppointmentChange(ctx, visit, { end: visit.end + 60_000 }, { kind: 'details', actor: 'owner' });
  });
  expect(await f.movements()).toHaveLength(2);
  await f.t.run(async ctx => {
    const visit = (await ctx.db.get(appointmentId))!;
    await recordAppointmentChange(ctx, visit, { serviceId: replacement }, { kind: 'service', actor: 'owner' });
  });
  const rows = await f.movements();
  expect(rows).toMatchObject([
    { delta: -20 }, { delta: -1 }, { delta: 20, originalMovementId: rows[0]._id },
    { delta: 1, originalMovementId: rows[1]._id }, { delta: -5, variantId: f.oil },
  ]);
  expect((await f.level(f.oil))?.onHand).toBe(45);
  expect((await f.level(f.towel))?.onHand).toBe(2);
});

it('moves the recount time on a second shortage that posts nothing, so lots counted before it are counted again', async () => {
  const f = await setup();
  const { branchId, t, lead } = f;
  const variantId = await t.run(async ctx => {
    const category = await ctx.db.insert('productCategories', { name: 'Lots', sort: 2 });
    const id = await seedCountItem(ctx, branchId, category, { name: 'Cream', tracked: [] });
    for (const [code, quantity] of [['Old', 4], ['Older', 2]] as const) await writeStockMovement(ctx, {
      branchId, variantId: id, delta: quantity, kind: 'opening', actor: 'seed', sourceKey: code, lotReceipt: { code, expiresAt: now - 86_400_000 },
    });
    return id;
  });
  await f.save([{ variantId, quantity: 3 }]);
  let requests = 0;
  const countLot = async (code: string) => {
    vi.setSystemTime(Date.now() + 1000);
    const position = await t.run(async ctx => {
      const lot = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', variantId).eq('code', code)).unique())!;
      return (await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lot._id)).unique())!;
    });
    await lead.mutation(api.commerce.stockExpansion.countLot, {
      branchId, variantId, lotId: position.lotId, expectedRevision: position.revision ?? 0, expectedOnHand: position.onHand,
      quantity: position.onHand, requestId: `count-${++requests}`, reason: 'Shelf count',
    });
  };
  const visit = async (time: number) => {
    const appointmentId = await f.book(time);
    vi.setSystemTime(Date.now() + 1000);
    await f.complete(appointmentId);
  };
  await visit(start);
  const first = (await f.level(variantId))!.recountSince;
  expect(first).toBe(Date.now());
  await countLot('Old');
  await visit(start + 2 * 3_600_000);
  expect((await f.level(variantId))!.recountSince).toBeGreaterThan(first!);
  await countLot('Older');
  expect((await f.level(variantId))!.needsRecount).toBe(true);
  await countLot('Old');
  expect((await f.level(variantId))!.needsRecount).toBe(false);
  expect((await f.movements()).map(row => row.kind)).toEqual(['count', 'count', 'count']);
});

it('lists an item as low when a write-off that posts nothing makes its first balance', async () => {
  const f = await setup();
  const { branchId, t, lead } = f;
  const variantId = await t.run(async ctx => {
    const category = await ctx.db.insert('productCategories', { name: 'Lots', sort: 2 });
    return seedCountItem(ctx, branchId, category, { name: 'Cream', tracked: [] });
  });
  await lead.mutation(api.commerce.stock.setReorderPoint, { branchId, variantId, quantity: 2, expectedRevision: 0 });
  await f.save([{ variantId, quantity: 3 }]);
  const appointmentId = await f.book();
  await f.complete(appointmentId);
  expect((await f.level(variantId))?.onHand).toBe(0);
  const list = await lead.query(api.commerce.stock.listBalances, { branchId, lowOnly: true, paginationOpts });
  expect(list.page).toMatchObject([{ variantId }]);
});
