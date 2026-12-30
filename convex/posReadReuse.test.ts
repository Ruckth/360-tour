import { asTestOwner } from './testing/staff.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import type { RegisteredQuery } from 'convex/server';
import type { QueryCtx } from './_generated/server';
import { TransactionMetricsTracker } from 'convex-test/dist/transactionMetrics.js';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { getOrder } from './pos/orders';
import { stableCatalog, recentCatalogRanking } from './pos/catalog';
import { internal } from './_generated/api';
import schema from './schema';
// Convex hides _handler from its public declaration; the test invokes it with a real local DB
// so reads can be counted without substituting database behavior.
function handler<A extends Record<string, unknown>, R>(fn: RegisteredQuery<'public', A, R>): (ctx: QueryCtx, args: A) => R {
  return Reflect.get(fn, '_handler');
}
const modules = import.meta.glob('./**/*.ts');
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
async function fixture() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'reads@example.com', tokenIdentifier: 'reads' });
  const ids = await t.run(async ctx => {
    const propertyId = await ctx.db.insert('properties', { slug: 'villa', name: 'Villa', tagline: 'Pool', description: '', pricePerNight: 10000, currency: 'THB', maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 30, images: ['/villa.jpg'], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active' });
    const bookingId = await insertFixture(ctx, 'bookings', { propertyId, guestName: 'Guest', guestPhone: '0800000000', checkIn: '2026-11-01', checkOut: '2026-11-02', guests: 1, nights: 1, subtotal: 10000, discountAmount: 0, total: 10000, currency: 'THB', amountPaid: 0, paymentStatus: 'pending', status: 'confirmed', confirmationCode: 'READS', createdAt: 1 });
    const staffId = await ctx.db.insert('staff', { name: 'Current therapist', role: 'Therapist', color: '#abc', workingHours: [], breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    const serviceId = await ctx.db.insert('services', { slug: 'massage', name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 10000, currency: 'THB', staffIds: [staffId], imageUrl: '/service.jpg', status: 'active', createdAt: 1, updatedAt: 1 });
    const appointmentId = await insertFixture(ctx, 'appointments', { serviceId, staffId, start: 1, end: 2, blockedUntil: 2, guestName: 'Guest', guestPhone: '0800000000', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 10000, currency: 'THB', confirmationCode: 'APPT', accessToken: 'test-only', createdAt: 1 });
    return { propertyId, bookingId, staffId, serviceId, appointmentId };
  });
  const read = (orderId: Id<'orders'>, view?: 'checkout') => admin.run(async ctx => {
    const gets = vi.spyOn(ctx.db, 'get'), queries = vi.spyOn(ctx.db, 'query');
    const result = await handler(getOrder)(ctx, { orderId, ...(view ? { view } : {}) });
    const calls = { gets: gets.mock.calls.map(args => args[args.length - 1]), queries: queries.mock.calls.map(args => args[0]) };
    gets.mockRestore(); queries.mockRestore();
    return { result, ...calls };
  });
  return { t, admin, read, ...ids };
}

it('reads a linked stay and property once, including nulls, and observes later edits without changing money', async () => {
  const { t, admin, read, propertyId, bookingId } = await fixture();
  const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
  const initial = await read(orderId);
  expect(initial.gets).toEqual([orderId, bookingId, propertyId]);
  expect(initial.queries).toHaveLength(1 + 6);
  expect(initial.result?.lines[0]).toMatchObject({ imageUrl: '/villa.jpg', sourceIssue: null });
  await t.run(ctx => ctx.db.patch(propertyId, { name: 'Renamed villa', images: ['/new.jpg'] }));
  const renamed = await read(orderId);
  expect(renamed.result?.source?.name).toBe('Stay · Renamed villa');
  expect(renamed.result?.lines[0]).toMatchObject({ imageUrl: '/new.jpg', sourceIssue: { kind: 'changed' } });
  expect(renamed.result?.totals).toEqual(initial.result?.totals);
  await t.run(ctx => ctx.db.delete(propertyId));
  const missingProperty = await read(orderId);
  expect(missingProperty.gets).toEqual([orderId, bookingId, propertyId]);
  expect(missingProperty.result?.source?.name).toBe('Stay · Villa');
  expect(missingProperty.result?.lines[0].imageUrl).toBeUndefined();
  await t.run(ctx => ctx.db.delete(bookingId));
  const missingBooking = await read(orderId);
  expect(missingBooking.gets).toEqual([orderId, bookingId]);
  expect(missingBooking.result?.source?.reference).toBe('Deleted booking');
  expect(missingBooking.result?.lines[0].sourceIssue?.kind).toBe('gone');
  expect(missingBooking.result?.totals).toEqual(initial.result?.totals);
});

it('skips four history ranges at the till and keeps full receipts after settlement', async () => {
  const { t, admin, read, propertyId, bookingId } = await fixture();
  const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId });
  await t.run(async ctx => {
    for (let i = 0; i < 50; i++) {
      await ctx.db.insert('orderAudit', {
        orderId, at: i, actor: 'reads@example.com', kind: 'price_override', fromPrice: 10000, toPrice: 11000,
        note: `Historical price override ${i}`
      });
    }
    await ctx.db.patch(propertyId, { name: 'Renamed villa' });
  });

  const receipt = await read(orderId);
  const till = await read(orderId, 'checkout');
  expect(receipt.queries).toHaveLength(1 + 6);
  expect(till.queries).toEqual(['staffGrants', 'orderLines', 'orderPayments']);
  expect(till.gets).toEqual(receipt.gets);
  expect(receipt.result?.audit).toHaveLength(50);
  expect(till.result).toEqual({ ...receipt.result, audit: [], corrections: [], refunds: [] });
  expect(till.result?.lines[0]?.sourceIssue?.kind).toBe('changed');
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
  expect(bytes(receipt.result) - bytes(till.result)).toBeGreaterThan(7000);

  await expect(t.query(api.pos.orders.getOrder, { orderId, view: 'checkout' })).rejects.toThrow('Not authenticated');
  await t.run(ctx => ctx.db.patch(orderId, { status: 'paid', paidAt: Date.now() }));
  const settled = await read(orderId, 'checkout');
  expect(settled.result).toEqual((await read(orderId)).result);
  expect(settled.queries).toEqual(expect.arrayContaining(['orderAudit', 'orderCorrections', 'bookingRefunds', 'appointmentRefunds', 'orderRefunds']));
});

it('reads each appointment join once and preserves the booked name as live service and staff details change', async () => {
  const { t, admin, read, appointmentId, serviceId, staffId } = await fixture();
  const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId });
  const initial = await read(orderId);
  expect([...initial.gets].sort()).toEqual([orderId, appointmentId, serviceId, staffId].sort());
  expect(initial.result?.lines[0]).toMatchObject({ imageUrl: '/service.jpg', staffName: 'Current therapist', sourceIssue: null });
  await t.run(async ctx => {
    await ctx.db.patch(serviceId, { name: 'New service', imageUrl: '/new-service.jpg' });
    await ctx.db.patch(staffId, { name: 'Renamed therapist' });
    await ctx.db.patch(appointmentId, { price: 20000 });
  });
  const edited = await read(orderId);
  expect(edited.result?.source?.name).toBe('Massage');
  expect(edited.result?.lines[0]).toMatchObject({ imageUrl: '/new-service.jpg', staffName: 'Renamed therapist', sourceIssue: { kind: 'changed' } });
  expect(edited.result?.totals).toEqual(initial.result?.totals);
  await t.run(async ctx => { await ctx.db.delete(serviceId); await ctx.db.delete(staffId); });
  const deleted = await read(orderId);
  expect(deleted.gets.filter(id => id === serviceId)).toHaveLength(1);
  expect(deleted.result?.source?.name).toBe('Massage');
  expect(deleted.result?.lines[0]).toMatchObject({ staffName: 'Former staff member' });
  expect(deleted.result?.lines[0].imageUrl).toBeUndefined();
  await t.run(ctx => ctx.db.delete(appointmentId));
  const missing = await read(orderId);
  expect(missing.gets.filter(id => id === appointmentId)).toHaveLength(1);
  expect(missing.result?.source?.reference).toBe('Deleted appointment');
  expect(missing.result?.lines[0].sourceIssue?.kind).toBe('gone');
});

it('keeps one photo lookup for 100 rows, skips fully frozen settled staff, and resolves mixed legacy and open rows live', async () => {
  const { t, admin, read, serviceId, staffId } = await fixture();
  const { orderId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
  const lineIds = await t.run(async ctx => {
    await ctx.db.patch(orderId, { status: 'paid' });
    const line = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).first())!;
    await ctx.db.patch(line._id, { staffId, staffName: 'Frozen therapist' });
    const ids = [line._id];
    for (let i = 1; i < 100; i++) ids.push(await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'service', serviceId, staffId, staffName: 'Frozen therapist', name: 'Massage', unitPrice: 10000, qty: 1, currency: 'THB', createdAt: i }));
    return ids;
  });
  const frozen = await read(orderId);
  expect(frozen.gets).toEqual([orderId, serviceId]);
  expect(frozen.result?.lines).toHaveLength(100);
  expect(frozen.result?.lines.every(l => l.staffName === 'Frozen therapist' && l.imageUrl === '/service.jpg')).toBe(true);
  await t.run(ctx => ctx.db.patch(lineIds[0], { staffName: undefined }));
  const mixed = await read(orderId);
  expect(mixed.gets.filter(id => id === staffId)).toHaveLength(1);
  expect(mixed.result?.lines[0].staffName).toBe('Current therapist');
  expect(mixed.result?.lines.slice(1).every(l => l.staffName === 'Frozen therapist')).toBe(true);
  await t.run(async ctx => { await ctx.db.patch(orderId, { status: 'draft' }); await ctx.db.patch(staffId, { name: 'Live edit' }); });
  const open = await read(orderId);
  expect(open.gets.filter(id => id === staffId)).toHaveLength(1);
  expect(open.result?.lines.every(l => l.staffName === 'Live edit')).toBe(true);
  expect(open.result?.totals).toEqual(frozen.result?.totals);
  await t.run(ctx => ctx.db.patch(orderId, { status: 'discarded' }));
  expect((await read(orderId)).gets.filter(id => id === staffId)).toHaveLength(1);
});

it('separately authorizes stable catalog and ranking, with disjoint reads, bounded ranking ties and live edits', async () => {
  const { t, admin, propertyId, serviceId } = await fixture();
  const measure = <T>(read: (ctx: QueryCtx, args: Record<string, never>) => Promise<T>) => admin.run(async ctx => {
    const query = vi.spyOn(ctx.db, 'query');
    const result = await read(ctx, {});
    const tables = query.mock.calls.map(args => args[0]); query.mockRestore();
    return { result, tables };
  });
  const stable = await measure(handler(stableCatalog)), empty = await measure(handler(recentCatalogRanking));
  expect(stable.tables).toEqual(['staffGrants', 'services', 'properties', 'stayAddOns', 'staff']);
  // Before the first refresh (a fresh deploy) the ranking is computed live.
  expect(empty).toEqual({ result: [], tables: ['staffGrants', 'posCatalogRanking', 'orderLines'] });
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  const { orderId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
  await t.run(async ctx => {
    // Older than the recent-300 cutoff; quantity never contributes to frequency.
    await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'extra', name: 'Outside', qty: 99, unitPrice: 100, currency: 'THB', createdAt: 0 });
    for (let i = 0; i < 300; i++) await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'extra', name: `Tie ${i % 10}`, qty: i % 99 + 1, unitPrice: 100, currency: 'THB', createdAt: i });
  });
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  const ranked = await measure(handler(recentCatalogRanking));
  expect(ranked.tables).toEqual(['staffGrants', 'posCatalogRanking']);
  expect(ranked.result).toEqual(Array.from({ length: 8 }, (_, i) => `extra:Tie ${9 - i}`));
  expect((await measure(handler(stableCatalog))).result).toEqual(stable.result);
  await t.run(async ctx => {
    await ctx.db.patch(serviceId, { price: 20000, imageUrl: '/edited.jpg' });
    await ctx.db.patch(propertyId, { currency: 'USD' });
  });
  const edited = await admin.query(api.pos.catalog.stableCatalog, {});
  expect(edited.services[0]).toMatchObject({ price: 20000, imageUrl: '/edited.jpg' });
  expect(edited.rooms).toEqual([]);
  expect(await admin.query(api.pos.catalog.recentCatalogRanking, {})).toEqual(ranked.result);
  await t.run(ctx => ctx.db.patch(serviceId, { status: 'archived' }));
  expect((await admin.query(api.pos.catalog.stableCatalog, {})).services).toEqual([]);
  await expect(t.query(api.pos.catalog.stableCatalog, {})).rejects.toThrow('Not authenticated');
  await expect(t.query(api.pos.catalog.recentCatalogRanking, {})).rejects.toThrow('Not authenticated');
  await expect(t.withIdentity({ emailVerified: true, email: 'outsider@example.com' }).query(api.pos.catalog.stableCatalog, {})).rejects.toThrow('Not authorized');
  await expect(t.withIdentity({ emailVerified: true, email: 'outsider@example.com' }).query(api.pos.catalog.recentCatalogRanking, {})).rejects.toThrow('Not authorized');
});

it('counts rows rather than quantity, excludes appointment fees and source rows, and filters non-THB catalog entries', async () => {
  const { t, admin, serviceId, propertyId, staffId, appointmentId } = await fixture();
  const { orderId } = await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'High quantity', price: 100 } });
  await t.run(async ctx => {
    const original = (await ctx.db.query('orderLines').first())!;
    await ctx.db.patch(original._id, { qty: 99 });
    for (let i = 0; i < 2; i++) await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'room', propertyId, name: 'Villa', unitPrice: 100, currency: 'THB', qty: 1, createdAt: i });
    await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'service', serviceId, name: 'Massage', unitPrice: 100, currency: 'THB', qty: 99, createdAt: 3 });
    await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'extra', name: 'Fee', unitPrice: 100, currency: 'THB', qty: 1, feeAppointmentId: appointmentId, fee: { kind: 'no_show', by: 'cashier', at: 1 }, createdAt: 4 });
    await insertFixture(ctx, 'orderLines', { orderId: orderId, kind: 'appointment', appointmentId, name: 'Appointment', unitPrice: 100, currency: 'THB', qty: 1, createdAt: 5 });
    await ctx.db.patch(serviceId, { currency: 'USD' });
    await ctx.db.patch(staffId, { status: 'archived' });
  });
  const items = await admin.query(api.pos.catalog.stableCatalog, {});
  expect(items.services).toEqual([]); expect(items.staff).toEqual([]); expect(items.rooms).toHaveLength(1);
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  const frequent = await admin.query(api.pos.catalog.recentCatalogRanking, {});
  expect(frequent).toEqual([`room:${propertyId}`, `service:${serviceId}`, 'extra:High quantity']);
});

it('creates no ranking row while there is nothing to rank, so the seed still sees an empty database', async () => {
  const { t } = await fixture();
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  expect(await t.run(ctx => ctx.db.query('posCatalogRanking').first())).toBeNull();
});

it('keeps the stored ranking until the refresh runs, then updates it, and skips unchanged writes', async () => {
  const { t, admin, serviceId } = await fixture();
  const rank = () => admin.query(api.pos.catalog.recentCatalogRanking, {});
  const row = () => t.run(ctx => ctx.db.query('posCatalogRanking').first());
  await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Tea', price: 100 } });
  expect(await rank()).toEqual(['extra:Tea']);
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  const first = await row();
  expect(first?.keys).toEqual(['extra:Tea']);
  await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
  await admin.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId } });
  expect(await rank()).toEqual(['extra:Tea']);
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  const ranked = await rank();
  expect(ranked[0]).toMatch(new RegExp(`^service:${serviceId}`));
  expect(ranked).toContain('extra:Tea');
  const second = await row();
  vi.setSystemTime(Date.now() + 60_000); // an unneeded patch would now change computedAt
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  expect((await row())?._creationTime).toBe(first?._creationTime);
  expect(await row()).toEqual(second);
  // Nothing sold since: the job reads the ranking and one sale line, not the last 300.
  const reads = vi.spyOn(TransactionMetricsTracker.prototype, 'trackRead');
  await t.mutation(internal.pos.catalog.refreshRanking, {});
  expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
  reads.mockRestore();
});
