// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { resolveCommerceSettings } from './commerce/model';
import { insertFixture } from './testing/completeFixture.test-support';
import { resortDateTime } from './shared/time';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { takePayment } from './testing/takePayment.test-support';

/** One "Balance due" for a stay: the villa and its unpaid spa, the same amount wherever it shows and at the till. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const world = await visitWorld(modules);
  const { t, owner, customerId } = world;
  /** A ฿100 villa with ฿60 paid, in house today, and a ฿10 massage today booked from the stay. */
  const stay = async (more: Partial<Doc<'bookings'>> = {}, [checkIn, checkOut] = ['2026-11-09', '2026-11-12']) => {
    const id = await world.stay(checkIn, checkOut, { customerId });
    await t.run(ctx => ctx.db.patch(id, { amountPaid: 6000, stayStatus: 'checked_in', ...more }));
    return id;
  };
  const spa = async (bookingId: Id<'bookings'>, more: Partial<Doc<'appointments'>> = {}, date = TODAY) => {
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
    return row.villaDue + row.spaDue;
  };
  const sheet = async (bookingId: Id<'bookings'>) => {
    const detail = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
    const spa = await owner.query(api.bookings.admin.stayAppointments, { bookingId });
    expect(spa.spaDue).toBe(detail.spaDue);
    expect(spa.appointments.reduce((sum, visit) => sum + visit.due, 0)).toBe(detail.spaDue);
    return detail.villaDue + detail.spaDue;
  };
  /** What Take payment says beside a stay: the balance, less what is paid on the appointment, and what the bill has booked ahead. */
  const button = async (bookingId: Id<'bookings'>) => {
    const { villaDue, spaDue, spaApart, stillBooked } = (await owner.query(api.bookings.admin.getForAdmin, { bookingId }))!;
    return stillBooked.reduce((sum, visit) => visit.counted ? sum : sum + visit.due, villaDue + spaDue - spaApart);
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
  return { ...world, stay, spa, member, listed, sheet, button, unpaid, till, chase };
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

  it('is nothing once the stay is cancelled', async () => {
    const s = await setup();
    const bookingId = await s.stay({ status: 'cancelled' });
    await s.spa(bookingId);
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.spaDue).toBe(0);
  });
});

/** Each case once: what every screen says it costs, beside what the bill opened from the stay asks. In baht. */
describe('every screen says what the bill asks', () => {
  type World = Awaited<ReturnType<typeof setup>>;
  type Case = {
    name: string;
    /** Changes a stay with ฿40 to pay and one visit of ฿10, today and still booked. */
    given: (s: World, bookingId: Id<'bookings'>, visit: Id<'appointments'>) => Promise<unknown>;
    stay: number;
    /** What the guest owes, where it isn't all of the stay: part of it is somebody else's to pay. */
    guest?: number;
    /** Taken on the appointment, so not on the bill. */
    apart?: number;
    /** On the bill for another day, so no debt yet: the button names it. */
    ahead?: number;
  };
  const patch = (s: World, visit: Id<'appointments'>, more: Partial<Doc<'appointments'>>) => s.t.run(ctx => ctx.db.patch(visit, more));
  const at = (date: string) => ({ start: resortDateTime(date, '14:00'), end: resortDateTime(date, '15:00'), blockedUntil: resortDateTime(date, '15:00') });
  /** On an open bill of its own, for `payer`. */
  const bill = async (s: World, sources: Array<{ bookingId: Id<'bookings'> } | { appointmentId: Id<'appointments'> }>, payer?: Id<'customers'>) => {
    const { orderId } = await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Water', price: 0 } });
    for (const source of sources) await s.owner.mutation(api.pos.commands.attach.attach, { orderId, ...source });
    if (payer) await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: payer });
    return orderId;
  };
  const friend = (s: World) => s.t.run(ctx => ctx.db.insert('customers', { name: 'Example Friend', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const discount = (s: World, source: 'bookingId' | 'appointmentId') => s.t.run(async ctx => {
    for (const line of await ctx.db.query('orderLines').collect()) if (line[source]) await ctx.db.patch(line._id, { discount: { type: 'amount', value: 300 } });
  });
  const rangeOffer = (serviceId: Id<'services'>) => ({ version: 'v', serviceId, serviceSlug: 'massage', serviceName: 'Thai massage', durationMin: 60, start: NOON, currency: 'THB', minimum: 500, maximum: 2000, deposit: 300, dueNow: 300, conditions: 'c', cancellationPolicy: 'p' });

  const cases: Case[] = [
    { name: 'a visit still booked, on its own day', given: async () => {}, stay: 50 },
    { name: 'a visit done', given: (s, _, visit) => patch(s, visit, { status: 'completed', ...at('2026-11-09') }), stay: 50 },
    { name: 'a visit booked for tomorrow', given: (s, _, visit) => patch(s, visit, at('2026-11-11')), stay: 40 },
    { name: 'a visit nobody marked, its day over', given: (s, _, visit) => patch(s, visit, at('2026-11-09')), stay: 40 },
    { name: 'a visit booked for after an early check-out', given: (s, bookingId) => s.t.run(ctx => ctx.db.patch(bookingId, { stayStatus: 'checked_out', stayStatusTransition: { revision: 1, actor: 'test', at: NOON } })), stay: 40 },
    ...(['cancelled', 'no_show'] as const).map((status): Case => ({ name: `a visit ${status}`, given: (s, _, visit) => patch(s, visit, { status }), stay: 40 })),
    { name: 'a visit paid', given: (s, _, visit) => patch(s, visit, { paymentStatus: 'paid', amountPaid: 1000 }), stay: 40 },
    { name: 'a visit with a deposit paid on a price range', given: (s, _, visit) => patch(s, visit, { status: 'completed', rangeOffer: rangeOffer(s.massage), rangeFinal: { price: 1000, condition: 'c', at: NOON, by: 'test' }, amountPaid: 300 }), stay: 47, apart: 7 },
    { name: 'both on the stay\'s open bill', given: (s, bookingId) => s.till(bookingId), stay: 50 },
    { name: 'a discount on each row of a bill nobody pays yet', given: async (s, bookingId) => { await s.till(bookingId); await discount(s, 'bookingId'); await discount(s, 'appointmentId'); }, stay: 44 },
    { name: 'a discount on the guest\'s own bill', given: async (s, bookingId, visit) => { await bill(s, [{ bookingId }, { appointmentId: visit }], s.customerId); await discount(s, 'bookingId'); }, stay: 47 },
    { name: 'tomorrow\'s visit on the stay\'s open bill', given: async (s, bookingId, visit) => { await s.till(bookingId); await patch(s, visit, at('2026-11-11')); await s.t.run(async ctx => { for (const line of await ctx.db.query('orderLines').collect()) if (line.appointmentId) await ctx.db.patch(line._id, { startAt: at('2026-11-11').start }); }); }, stay: 40, ahead: 10 },
    { name: 'a member with tomorrow\'s visit on the open bill', given: async (s, bookingId, visit) => {
      const later = await s.spa(bookingId, {}, '2026-11-11');
      await bill(s, [{ bookingId }, { appointmentId: visit }, { appointmentId: later }]);
      await s.member();
    }, stay: 49, ahead: 9 },
    { name: 'the visit on a bill nobody pays yet', given: (s, _, visit) => bill(s, [{ appointmentId: visit }]), stay: 50 },
    { name: 'the visit on a friend\'s bill', given: async (s, _, visit) => bill(s, [{ appointmentId: visit }], await friend(s)), stay: 40 },
    { name: 'the visit on a friend\'s bill, the villa paid', given: async (s, bookingId, visit) => { await s.t.run(ctx => ctx.db.patch(bookingId, { amountPaid: 10000, paymentStatus: 'paid' })); await bill(s, [{ appointmentId: visit }], await friend(s)); }, stay: 0 },
    { name: 'all of the stay on a friend\'s bill', given: async (s, bookingId, visit) => bill(s, [{ bookingId }, { appointmentId: visit }], await friend(s)), stay: 50, guest: 0 },
    { name: 'a member', given: s => s.member(), stay: 49 },
    { name: 'a member, with somebody else\'s visit on the stay', given: async (s, bookingId) => { await s.member(); await s.spa(bookingId, { attendeeId: undefined }); }, stay: 60, guest: 50 },
    { name: 'a member whose friend pays another visit', given: async (s, bookingId) => { await s.member(); await bill(s, [{ appointmentId: await s.spa(bookingId, { attendeeId: undefined }) }], await friend(s)); }, stay: 49 },
  ];

  it.each(cases)('$name', async ({ given, stay, guest = stay, apart = 0, ahead = 0 }) => {
    const s = await setup();
    const bookingId = await s.stay();
    await given(s, bookingId, await s.spa(bookingId));
    const screens = async () => ({ list: await s.listed(bookingId), sheet: await s.sheet(bookingId), unpaid: (await s.unpaid()).owed, chase: (await s.chase())!.balance });
    const say = { list: stay * 100, sheet: stay * 100, unpaid: guest * 100, chase: guest * 100 };
    expect(await screens()).toEqual(say);
    expect(await s.button(bookingId)).toBe((stay - apart + ahead) * 100);
    const asked = await s.till(bookingId);
    expect(asked.totals.due).toBe((stay - apart + ahead) * 100);
    expect(await s.button(bookingId)).toBe(asked.totals.due);
    // On the bill it is still the same, and nobody counts it twice.
    expect(await screens()).toEqual(say);
  });

  it('names today\'s visit still booked, which goes on the bill, and one of another day only when it is on it', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const later = await s.spa(bookingId, {}, '2026-11-11');
    const still = async () => (await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.stillBooked;
    const today = { _id: visit, serviceName: 'Thai Massage', due: 1000, counted: true };
    expect(await still()).toMatchObject([today]);
    const { order } = await s.till(bookingId);
    expect(await still()).toMatchObject([today]);
    await s.owner.mutation(api.pos.commands.attach.attach, { orderId: order._id, appointmentId: later });
    expect((await still()).find(row => row._id === later)).toMatchObject({ due: 1000, counted: false });
    expect(await s.button(bookingId)).toBe((await s.till(bookingId)).totals.due);
  });

  it('asks full price for a member\'s visit that goes on the bill of a friend who pays the villa', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    await s.spa(bookingId);
    await s.member();
    await bill(s, [{ bookingId }], await friend(s));
    expect(await s.button(bookingId)).toBe(5000);
    expect((await s.till(bookingId)).totals.due).toBe(5000);
  });

  it.each(['no_show', 'cancelled'] as const)('still counts the villa while a visit marked %s waits on the bill', async status => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const orderId = await bill(s, [{ bookingId }, { appointmentId: visit }], s.customerId);
    expect([(await s.unpaid()).owed, (await s.chase())!.balance]).toEqual([5000, 5000]);
    await patch(s, visit, { status });
    expect([await s.listed(bookingId), await s.sheet(bookingId), (await s.unpaid()).owed, (await s.chase())!.balance]).toEqual([4000, 4000, 4000, 4000]);
    // The guest leaves, still owing it.
    await s.t.run(ctx => ctx.db.patch(bookingId, { stayStatus: 'checked_out', stayStatusTransition: { revision: 1, actor: 'test', at: NOON } }));
    expect(await s.chase()).toMatchObject({ balance: 4000, bills: 1 });
    // The same on a bill nobody pays yet, where the Money tab lists it.
    await s.owner.mutation(api.pos.commands.unlinkCustomer.unlinkCustomer, { orderId });
    expect([(await s.unpaid()).owed, (await s.chase())!.balance]).toEqual([4000, 4000]);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const { totals } = await s.owner.query(api.pos.customerMoney.unpaid, { customerId: s.customerId, today: TODAY });
    expect(totals).toEqual([{ currency: 'THB', amount: 4000 }]);
  });

  it('queues To chase of the guests on a friend\'s bill when it is discarded, restored, or their row or payer goes', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const friendId = await friend(s);
    const stale = async (customerId = s.customerId) => (await s.t.run(ctx => ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique()))!.stale;
    /** Settled before, then queued by what happens. */
    const queues = async (balance: number, change: () => Promise<unknown>) => {
      await s.chase();
      expect(await stale()).toBe(false);
      await change();
      expect(await stale()).toBe(true);
      expect((await s.chase())!.balance).toBe(balance);
    };
    let orderId!: Id<'orders'>;
    await queues(4000, async () => { orderId = await bill(s, [{ appointmentId: visit }], friendId); });
    const revision = async () => (await s.t.run(ctx => ctx.db.get(orderId)))!.revision;
    await queues(5000, async () => s.owner.mutation(api.pos.commands.discardOrder.discardOrder, { orderId, expectedRevision: await revision(), idempotencyKey: 'discard-friend-bill' }));
    await queues(4000, async () => s.owner.mutation(api.pos.commands.restoreOrder.restoreOrder, { orderId, expectedRevision: await revision(), idempotencyKey: 'restore-friend-bill' }));
    await queues(5000, () => s.owner.mutation(api.pos.commands.unlinkCustomer.unlinkCustomer, { orderId }));
    await queues(4000, () => s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId: friendId }));
    await queues(5000, async () => {
      const line = (await s.t.run(ctx => ctx.db.query('orderLines').collect())).find(row => row.orderId === orderId && row.appointmentId)!;
      await s.owner.mutation(api.pos.commands.removeLine.removeLine, { lineId: line._id });
    });
  });

  it.each(['voidOrder', 'voidUnreceivedOrder'] as const)('queues To chase of the guests on a friend\'s paid bill on %s', async how => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const friendId = await friend(s);
    const orderId = await bill(s, [{ appointmentId: visit }], friendId);
    const order = (await s.t.run(ctx => ctx.db.get(orderId)))!;
    await takePayment(s.owner, { orderId, idempotencyKey: 'settle-friend-bill', expectedRevision: order.revision!, expectedDue: 1000, expectedCustomerRevision: 0, tenders: [{ method: 'cash', amount: 1000 }] });
    expect((await s.t.run(ctx => ctx.db.get(visit)))!.paymentStatus).toBe('paid');
    expect((await s.chase())!.stale).toBe(false);
    if (how === 'voidOrder') await s.owner.mutation(api.pos.commands.voidOrder.voidOrder, { orderId, reason: 'Wrong bill' });
    else await s.owner.mutation(api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder, { orderId, expectedCorrectionRevision: 0, idempotencyKey: 'unreceived-friend', reason: 'Nothing received' });
    expect((await s.t.run(ctx => ctx.db.query('customerChase').withIndex('by_customerId', q => q.eq('customerId', s.customerId)).unique()))!.stale).toBe(true);
    // A void keeps what was paid; one recorded in error leaves the visit to pay again.
    expect((await s.chase())!.balance).toBe(how === 'voidOrder' ? 4000 : 5000);
  });

  it('leaves out a visit still booked on the bill once its day is over, and Take payment asks about it first', async () => {
    const s = await setup();
    const bookingId = await s.stay();
    const visit = await s.spa(bookingId);
    const { order } = await s.till(bookingId);
    await s.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId: order._id, customerId: s.customerId });
    expect((await s.unpaid()).owed).toBe(5000);
    vi.setSystemTime(NOON + 86_400_000);
    const unpaid = await s.owner.query(api.pos.customerHistory.customerUnpaid, { customerId: s.customerId, today: '2026-11-11' });
    expect([await s.listed(bookingId), await s.sheet(bookingId), unpaid.owed, (await s.chase())!.balance]).toEqual([4000, 4000, 4000, 4000]);
    const opened = await s.owner.mutation(api.pos.commands.openStayCheckout.openStayCheckout, { bookingId });
    expect(opened.skipped).toEqual([{ appointmentId: visit, reason: 'Thai Massage on 10 Nov 2026 is on this bill but still booked. Mark it done or no-show first.' }]);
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

  it('are not chased for a visit nobody marked, and one still booked today is no reason to chase yet', async () => {
    const s = await setup();
    const bookingId = await s.stay({ stayStatus: 'checked_out', amountPaid: 10000, paymentStatus: 'paid' }, ['2026-06-01', '2026-06-03']);
    await s.spa(bookingId, {}, '2026-06-02');
    expect(await s.unpaid()).toMatchObject({ owed: 0, unbilled: [] });
    expect(await s.chase()).toMatchObject({ balance: 0, bills: 0 });
    await s.appointment({ customerId: s.customerId, date: '2026-11-15' });
    expect((await s.chase())!.refreshOn).toBe('2026-11-15');
    await s.appointment({ customerId: s.customerId });
    expect(await s.chase()).toMatchObject({ balance: 1000, balanceDue: '2026-11-11', refreshOn: '2026-11-11' });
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

  it('asks whether a visit still booked was done, never for its price, and nothing about a later one', async () => {
    const s = await setup();
    const bookingId = await s.stay({ amountPaid: 10000, paymentStatus: 'paid' }, today);
    const earlier = await s.spa(bookingId, {}, '2026-11-09');
    await s.spa(bookingId);
    const out = { bookingId, expectedRevision: 0, status: 'checked_out' as const };
    await expect(s.owner.mutation(record, out)).rejects.toThrow(/still booked/);
    // Both are in what the screen gets; it asks about those that have started (14:00 today hasn't).
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!).toMatchObject({ spaDue: 1000, spaBooked: 1000, unmarked: [{ _id: earlier, serviceName: 'Thai Massage' }, {}] });
    await s.t.run(ctx => ctx.db.patch(earlier, { status: 'completed' }));
    await expect(s.owner.mutation(record, out)).rejects.toThrow(/still owes money/);
    await s.t.run(ctx => ctx.db.patch(earlier, { status: 'booked' }));
    await s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: earlier, status: 'no_show' });
    await s.owner.mutation(record, out);
    expect((await s.t.run(ctx => ctx.db.get(bookingId)))!.stayStatus).toBe('checked_out');
    expect((await s.unpaid()).owed).toBe(0);
  });

  it('asks nothing on the day itself once everything is paid', async () => {
    const s = await setup();
    const bookingId = await s.stay({ amountPaid: 10000, paymentStatus: 'paid' }, today);
    await s.owner.mutation(record, { bookingId, expectedRevision: 0, status: 'checked_out' });
    expect((await s.t.run(ctx => ctx.db.get(bookingId)))!.stayStatus).toBe('checked_out');
  });
});

describe('nights held for a guest', () => {
  const dates = { checkIn: '2026-11-20', checkOut: '2026-11-22' };
  it('says until when the nights are held, on the stay and for refused dates', async () => {
    const s = await setup();
    const until = NOON + 30 * 60_000;
    const bookingId = await s.stay({ status: 'pending', source: 'web', amountPaid: 0, stayStatus: undefined, unpaidHoldExpiresAt: until }, [dates.checkIn, dates.checkOut]);
    const held = (more = {}) => s.owner.query(api.bookings.admin.datesHeldUntil, { propertyId: s.propertyId, checkIn: '2026-11-21', checkOut: '2026-11-24', ...more });
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.heldUntil).toBe(until);
    expect(await held()).toEqual({ until, payingUntil: null });
    await s.t.run(ctx => ctx.db.patch(bookingId, { stripeCheckoutExpiresAt: until }));
    expect(await held()).toEqual({ until, payingUntil: until });
    expect((await s.owner.query(api.bookings.admin.getForAdmin, { bookingId }))!.payingUntil).toBe(until);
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
