// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { resolveCommerceSettings } from './commerce/model';
import { insertFixture } from './testing/completeFixture.test-support';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';

/** One "Balance due" for a stay: the villa and its unpaid spa, the same amount wherever it shows and at the till. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  /** A ฿100 villa with ฿60 paid, in house today, and a ฿10 massage tomorrow booked from the stay. */
  const stay = async (more: Partial<Doc<'bookings'>> = {}, [checkIn, checkOut] = ['2026-11-09', '2026-11-12']) => {
    const id = await world.stay(checkIn, checkOut, { customerId });
    await t.run(ctx => ctx.db.patch(id, { amountPaid: 6000, stayStatus: 'checked_in', ...more }));
    return id;
  };
  const spa = async (bookingId: Id<'bookings'>, more: Partial<Doc<'appointments'>> = {}, date = '2026-11-11') => {
    const id = await world.appointment({ customerId, date });
    await t.run(ctx => ctx.db.patch(id, { bookingId, ...more }));
    return id;
  };
  /** The guest holds a membership with 10% off services. */
  const member = () => t.run(async ctx => {
    await ctx.db.insert('commerceSettings', { key: 'default', ...resolveCommerceSettings(null), saleSwitches: { products: 'off', vouchers: 'off', sessionPackages: 'off', mixedPackages: 'off', memberships: 'everyone' } });
    const terms = { name: 'Gold', price: 300000, durationMonths: 12, discountPercent: 1000, categories: ['services' as const] };
    const planId = await ctx.db.insert('membershipPlans', { ...terms, createdBy: 'test', createdAt: 1, updatedAt: 1 });
    const orderId = await insertFixture(ctx, 'orders', { status: 'paid', hasItems: true, itemCount: 1, total: 300000, currency: 'THB', customerId, revision: 1, createdBy: 'test', createdAt: 1, updatedAt: 1 });
    const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'extra', membershipPlanId: planId, name: 'Gold', qty: 1, unitPrice: 300000, currency: 'THB', createdAt: 1 });
    await ctx.db.insert('customerMemberships', { ...terms, planId, customerId, startsOn: '2026-01-01', endsOn: '2026-12-31', orderId, lineId, soldAt: 1, soldBy: 'test' });
  });
  const listed = async (bookingId: Id<'bookings'>) => {
    const { bookings } = await owner.query(api.bookings.admin.listForAdmin, { from: TODAY, to: '2026-11-11', bookingsOnly: true, includeRecordedStays: true });
    const row = bookings.find(booking => booking._id === bookingId)!;
    return row.owed + row.spaDue;
  };
  const sheet = async (bookingId: Id<'bookings'>) => {
    const detail = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
    const spa = await owner.query(api.bookings.admin.stayAppointments, { bookingId });
    expect(spa.spaDue).toBe(detail.spaDue);
    return detail.money.owed + detail.spaDue;
  };
  const unpaid = () => owner.query(api.pos.customerHistory.customerUnpaid, { customerId, today: TODAY });
  const till = async (bookingId: Id<'bookings'>) => {
    const { orderId } = await owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId });
    return (await owner.query(api.pos.orders.getOrder, { orderId }))!;
  };
  const chase = async () => {
    await t.mutation(internal.pos.customerFollowUps.refreshChaseOne, { customerId });
    return await t.run(ctx => ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique());
  };
  return { ...world, stay, spa, member, listed, sheet, unpaid, till, chase };
}

describe('one balance due', () => {
  it('is villa and unpaid spa on Today and Hotel, the stay, the customer and at the till', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    await s.spa(bookingId);
    await s.spa(bookingId, { status: 'cancelled' });
    await s.spa(bookingId, { paymentStatus: 'paid', amountPaid: 1000 });
    expect(await s.listed(bookingId)).toBe(5000);
    expect(await s.sheet(bookingId)).toBe(5000);
    expect((await s.unpaid()).owed).toBe(5000);
    expect((await s.till(bookingId)).totals.due).toBe(5000);
    // On the bill it is still the same, and nobody counts it twice.
    expect([await s.listed(bookingId), await s.sheet(bookingId), (await s.unpaid()).owed]).toEqual([5000, 5000, 5000]);
  });

  it('counts a member\'s spa at the price the till asks', async () => {
    const s = await setup();
    await s.member();
    const bookingId = await s.stay();
    await s.spa(bookingId);
    expect([await s.listed(bookingId), await s.sheet(bookingId), (await s.unpaid()).owed]).toEqual([4900, 4900, 4900]);
    const bill = await s.till(bookingId);
    expect(bill.totals.due).toBe(4900);
    expect(bill.order.customerId).toBe(s.customerId);
    expect([await s.listed(bookingId), await s.sheet(bookingId), (await s.unpaid()).owed]).toEqual([4900, 4900, 4900]);
  });

  it('keeps the list price when a visit is somebody else\'s, as the till does', async () => {
    const s = await setup();
    await s.member();
    const bookingId = await s.stay();
    await s.spa(bookingId, { attendeeId: undefined });
    expect(await s.sheet(bookingId)).toBe(5000);
    const bill = await s.till(bookingId);
    expect(bill.totals.due).toBe(5000);
    expect(bill.order.customerId).toBeUndefined();
  });

  it('counts a discount given on the open bill', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const { order } = await s.till(bookingId);
    await s.t.run(async ctx => {
      const line = await ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', visit)).unique();
      await ctx.db.patch(line!._id, { discount: { type: 'amount', value: 300 } });
    });
    expect(await s.sheet(bookingId)).toBe((await s.owner.query(api.pos.orders.getOrder, { orderId: order._id }))!.totals.due);
    expect(await s.sheet(bookingId)).toBe(4700);
  });

  it('is nothing once the stay is cancelled', async () => {
    const s = await setup();
    const bookingId = await s.stay({ status: 'cancelled' });
    await s.spa(bookingId);
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.spaDue).toBe(0);
  });
});

describe('guests who left without paying', () => {
  it('are in To chase, Has unpaid and Unpaid, by name and with one total, until they pay', async () => {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus: 'checked_out', total: 10000, amountPaid: 9000 }, ['2026-11-07', '2026-11-09']);
    await s.spa(bookingId, { status: 'completed' }, '2026-11-08');
    expect(await s.unpaid()).toMatchObject({ owed: 2000, bills: [], unbilled: [
      { kind: 'visit', title: 'Thai Massage', owed: 1000, from: '2026-11-08' }, { kind: 'stay', title: 'Stay at Villa', owed: 1000, from: '2026-11-09' },
    ] });
    expect(await s.chase()).toMatchObject({ balance: 2000, bills: 2, balanceFrom: '2026-11-08', balanceDue: '2026-11-08', balanceLabel: 'Thai Massage' });
    const owing = await s.owner.query(api.pos.customers.listCustomers, { query: '', archived: false, filters: { unpaid: true }, today: TODAY, paginationOpts: { numItems: 10, cursor: null } });
    expect(owing.page.map(row => row._id)).toEqual([s.customerId]);
    await s.t.run(async ctx => {
      await ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid' });
      for (const visit of await ctx.db.query('appointments').collect()) await ctx.db.patch(visit._id, { paymentStatus: 'paid', amountPaid: visit.price });
    });
    expect(await s.unpaid()).toMatchObject({ owed: 0, unbilled: [] });
    expect(await s.chase()).toMatchObject({ balance: 0, bills: 0 });
    expect((await s.chase())!.balanceDue).toBeUndefined();
  });

  it('do not include a stay still to come, which is looked at again on the day it starts', async () => {
    const s = await setup();
    await s.stay({ stayStatus: undefined, amountPaid: 0 }, ['2026-11-20', '2026-11-22']);
    expect(await s.unpaid()).toMatchObject({ owed: 0, unbilled: [] });
    expect(await s.chase()).toMatchObject({ balance: 0, refreshOn: '2026-11-20' });
  });

  it('are due from the day they really left', async () => {
    const s = await setup();
    await s.stay({ stayStatus: 'checked_out', stayStatusTransition: { revision: 1, actor: 'test', at: NOON } }, ['2026-11-08', '2026-11-14']);
    expect(await s.chase()).toMatchObject({ balance: 4000, balanceFrom: TODAY });
  });

  it('count once on their own bill, and still count on a bill nobody pays', async () => {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus: 'checked_out' }, ['2026-11-07', '2026-11-09']);
    const { order } = await s.till(bookingId);
    expect(order.customerId).toBeUndefined();
    expect(await s.unpaid()).toMatchObject({ owed: 4000, bills: [] });
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: order._id, customerId: s.customerId });
    expect(await s.unpaid()).toMatchObject({ owed: 4000, counted: 1, unbilled: [] });
    expect(await s.chase()).toMatchObject({ balance: 4000, bills: 1 });
  });
});

describe('check-out with money still due', () => {
  const record = api.bookings.commands.updateBooking.recordStayStatus;
  const today = ['2026-11-08', TODAY] as [string, string];

  it('asks for a reason, also when only the spa is unpaid, and keeps the reason', async () => {
    const s = await setup();
    const bookingId = await s.stay({ amountPaid: 10000, paymentStatus: 'paid' }, today);
    await s.spa(bookingId, { status: 'completed' }, '2026-11-09');
    const out = { bookingId, expectedRevision: 0, status: 'checked_out' as const };
    await expect(s.owner.mutation(record, out)).rejects.toThrow(/still owes money/);
    expect((await s.t.run(ctx => ctx.db.get(bookingId)))!.stayStatus).toBe('checked_in');
    await s.owner.mutation(record, { ...out, reason: 'Pays by bank transfer' });
    expect((await s.t.run(ctx => ctx.db.get(bookingId)))!).toMatchObject({ stayStatus: 'checked_out', stayStatusTransition: { reason: 'Pays by bank transfer' } });
    // Still owed, so still on the lists.
    expect((await s.unpaid()).owed).toBe(1000);
  });

  it('asks nothing on the day itself once everything is paid', async () => {
    const s = await setup();
    const bookingId = await s.stay({ amountPaid: 10000, paymentStatus: 'paid' }, today);
    await s.owner.mutation(record, { bookingId, expectedRevision: 0, status: 'checked_out' });
    expect((await s.t.run(ctx => ctx.db.get(bookingId)))!.stayStatus).toBe('checked_out');
  });
});

describe('a guest paying on the website', () => {
  const dates = { checkIn: '2026-11-20', checkOut: '2026-11-22' };
  it('says until when the nights are held, on the stay and for refused dates', async () => {
    const s = await setup();
    const until = NOON + 30 * 60_000;
    const bookingId = await s.stay({ status: 'pending', source: 'web', amountPaid: 0, stayStatus: undefined, unpaidHoldExpiresAt: until }, [dates.checkIn, dates.checkOut]);
    const held = (more = {}) => s.owner.query(api.bookings.admin.datesHeldUntil, { propertyId: s.propertyId, checkIn: '2026-11-21', checkOut: '2026-11-24', ...more });
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.heldUntil).toBe(until);
    expect(await held()).toBe(until);
    expect(await held({ excludeBookingId: bookingId })).toBeNull();
    expect(await held({ checkIn: '2026-11-22' })).toBeNull();
    // With a confirmed stay on the same nights they don't come free.
    await s.stay({ stayStatus: undefined }, ['2026-11-22', '2026-11-24']);
    expect(await held()).toBeNull();
  });

  it('is not said of a stay staff entered, or one paid', async () => {
    const s = await setup();
    for (const more of [{ status: 'pending', source: 'admin' }, { status: 'confirmed', source: 'web' }] as Partial<Doc<'bookings'>>[]) {
      const bookingId = await s.stay({ ...more, stayStatus: undefined }, [dates.checkIn, dates.checkOut]);
      expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.heldUntil).toBeNull();
    }
  });
});
