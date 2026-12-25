// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FunctionArgs, WithoutSystemFields } from 'convex/server';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import type { DirectoryFilters } from './shared/customerFilters';
import { CUSTOMER_PERMISSIONS, type CustomerPermission } from './shared/customerPermissions';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { insertFixture } from './testing/completeFixture.test-support';
import { fixtureGuestTokenHash } from './testing/fixtures.test-support';
import { seedTestBranch } from './testing/staff.test-support';
import { resortDateTime } from './shared/time';

/**
 * What a permission list closes when a record leads to a customer from the side: a bill, a stay, an appointment, an
 * assignment, a filter. tests/unit/customer-leaks.test.ts measures every public function for one customer who is away;
 * these are the rules themselves, with what stays open beside what closes.
 */
const modules = import.meta.glob('./**/*.ts');
vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type World = Awaited<ReturnType<typeof visitWorld>>;
type Client = World['owner'];
const TOMORROW = '2026-11-11';
const ASK = 'Ask someone who can open any customer';
const TILL: CustomerPermission[] = ['book', 'money', 'refund'];
const PAGE = { numItems: 20, cursor: null };
const ALL_DAY = [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '08:00', end: '22:00' }));
/** The next change is a moment later, as it always is. */
const tick = () => vi.setSystemTime(Date.now() + 1000);

/** The fixture with a second customer: someone else is here today, `away` has only a visit and a stay ahead. */
async function world() {
  const base = await visitWorld(modules);
  const away = await base.t.run(ctx => ctx.db.insert('customers', { name: 'Away Example', phone: '081 000 0002', phoneDigits: '0810000002', phoneLast4: '0002', email: 'away@example.com', emailNormalized: 'away@example.com', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  const visits = { today: await base.appointment({ customerId: base.customerId }), tomorrow: await base.appointment({ customerId: away, date: TOMORROW }) };
  const stays = { today: await base.stay(TODAY, '2026-11-12', { customerId: base.customerId }), ahead: await base.stay('2026-11-12', '2026-11-14', { customerId: away }) };
  let keys = 0;
  const pay = async (orderId: Id<'orders'>) => {
    const view = (await base.owner.query(api.pos.orders.getOrder, { orderId }))!;
    await base.owner.mutation(api.pos.commands.settleOrder.settleOrder, { orderId, idempotencyKey: `payment-${++keys}`, expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: [{ method: 'cash', amount: view.totals.due }] });
  };
  /** A paid bill with one service on it that isn't linked to any visit yet. */
  const paidService = async () => {
    const { orderId, lineId } = await base.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: base.massage } });
    await pay(orderId!);
    return { orderId: orderId!, lineId: lineId! };
  };
  const link = async (client: Client, bill: { orderId: Id<'orders'>; lineId: Id<'orderLines'> }, appointmentId: Id<'appointments'>) =>
    client.mutation(api.pos.commands.linkPaidLine.linkPaidLine, { ...bill, appointmentId, expectedTargetRevision: 0, expectedCorrectionRevision: 0, idempotencyKey: `link-${++keys}-attempt`, reason: 'Booked the prepaid service' });
  return { ...base, away, visits, stays, pay, paidService, link };
}

describe('a bill for a stay or a visit', () => {
  it('is opened only for one the person can reach; the stored customer decides', async () => {
    const { person, visits, stays, t } = await world();
    const till = await person('till', TILL), all = await person('all', [...TILL, 'openAll']), before = await person('before');
    const open = (client: Client, source: { appointmentId: string } | { bookingId: string }) => client.mutation(api.pos.commands.openOrderForLink.openOrderForLink, source);
    await expect(open(till, { appointmentId: visits.tomorrow })).rejects.toThrow(ASK);
    await expect(open(till, { bookingId: stays.ahead })).rejects.toThrow(ASK);
    expect(await t.run(ctx => ctx.db.query('orders').take(5))).toEqual([]);
    for (const source of [{ appointmentId: visits.today }, { bookingId: stays.today }]) expect((await open(till, source)).orderId).toBeTruthy();
    expect((await open(all, { appointmentId: visits.tomorrow })).orderId).toBeTruthy();
    expect((await open(before, { bookingId: stays.ahead })).orderId).toBeTruthy();
  });

  it('takes a paid row only for a visit the person can reach, and changes nothing otherwise', async () => {
    const { person, visits, paidService, link, t } = await world();
    const till = await person('till', TILL), all = await person('all', [...TILL, 'openAll']);
    const bill = await paidService(), paid = async (id: Id<'appointments'>) => (await t.run(ctx => ctx.db.get(id)))!.paymentStatus;
    await expect(link(till, bill, visits.tomorrow)).rejects.toThrow(ASK);
    expect(await paid(visits.tomorrow)).toBe('unpaid');
    await link(till, bill, visits.today);
    expect(await paid(visits.today)).toBe('paid');
    await link(all, await paidService(), visits.tomorrow);
    expect(await paid(visits.tomorrow)).toBe('paid');
  });

  it('is neither asked for nor approved by someone who can\'t reach the visit', async () => {
    const { person, visits, paidService, t } = await world();
    const { orderId, lineId } = await paidService();
    const request = (client: Client, appointmentId: Id<'appointments'>) => client.mutation(api.pos.staffApprovals.create, { orderId, reason: 'Belongs to this visit', payload: { kind: 'paymentFix', action: 'linkPaidLine', lineId, appointmentId, expectedTargetRevision: 0 } });
    await expect(request(await person('till', TILL), visits.tomorrow)).rejects.toThrow(ASK);
    const { requestId } = await request(await person('all', [...TILL, 'openAll']), visits.tomorrow);
    const approve = (client: Client) => client.mutation(api.pos.staffApprovals.approve, { requestId });
    await expect(approve(await person('near', [], { role: 'manager' }))).rejects.toThrow(ASK);
    expect((await t.run(ctx => ctx.db.get(visits.tomorrow)))!.paymentStatus).toBe('unpaid');
    await approve(await person('far', ['openAll'], { role: 'manager' }));
    expect((await t.run(ctx => ctx.db.get(visits.tomorrow)))!.paymentStatus).toBe('paid');
  });

  it('keeps names and totals, and shows a phone and email only of someone they reach, with "book"', async () => {
    const { person, away, customerId, owner, t, paidService } = await world();
    const bill = async (payer: Id<'customers'>) => {
      const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { customerId: payer, item: { kind: 'extra', name: 'Airport car', price: 50_000 } });
      return orderId!;
    };
    const [hers, theirs] = [await bill(customerId), await bill(away)], receipt = (await paidService()).orderId;
    await t.run(ctx => ctx.db.patch(receipt, { customerId: away, customerSnapshot: { name: 'Away Example', phone: '081 000 0002', email: 'away@example.com' } }));
    const seen = async (client: Client, orderId: Id<'orders'>) => {
      const view = (await client.query(api.pos.orders.getOrder, { orderId }))!;
      return { name: (view.receiptCustomer ?? view.customer)?.name, total: view.order.total, contact: /081 ?000|@example\.com/.test(JSON.stringify({ customer: view.customer, receipt: view.receiptCustomer, sources: view.lines })) };
    };
    const near = await person('near', ['money', 'book']), noBook = await person('noBook', ['money', 'openAll']), before = await person('before');
    for (const orderId of [theirs, receipt]) {
      const real = await seen(before, orderId);
      expect(real).toMatchObject({ name: 'Away Example', contact: true });
      expect(await seen(near, orderId)).toEqual({ ...real, contact: false });
      expect(await seen(noBook, orderId)).toEqual({ ...real, contact: false });
    }
    expect(await seen(near, hers)).toMatchObject({ name: 'Example Customer', contact: true });
  });
});

describe('the directory without "money"', () => {
  it('has no sum in any row, whichever list, filter or search it comes from', async () => {
    const { t, person, customerId, owner } = await world();
    const tag = await owner.mutation(api.pos.customerTags.createTag, { name: 'Quiet room', color: 'blue' });
    await owner.mutation(api.pos.customerTags.addTag, { customerId, tagId: tag });
    await t.run(async ctx => {
      await ctx.db.patch(customerId, { birthday: '11-20', phoneLast4: '0001' });
      const metrics = await ctx.db.query('customerMetrics').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
      const value = { active: true, stale: false, computedAt: 1, spend: 123_456, basis: 167_890, partial: false, otherCurrency: false, tier: 'bronze' as const, vip: true, stays: 1, autoStays: 0, visitDays: 1, checkedIn: true, heldIn: TODAY, heldOut: '2026-11-12', houseUntil: '2026-11-12', nextIn: TODAY, lastStay: '2025-01-02', quietFrom: '2025-01-02', serviceRevenue: 0, serviceCost: 0, coveredRevenue: 0 };
      if (metrics) await ctx.db.patch(metrics._id, value); else await ctx.db.insert('customerMetrics', { customerId, ...value });
    });
    const care = await person('care', CUSTOMER_PERMISSIONS.filter(key => key !== 'money' && key !== 'refund'));
    const filters: (DirectoryFilters | undefined)[] = [undefined, { tiers: ['bronze'] }, { tags: [tag] }, { tags: [tag], tagMode: 'all' }, { birthdayMonth: 11 }, { tiers: ['bronze'], tags: [tag] }, { consent: ['email'] }];
    const lists: [string, FunctionArgs<typeof api.pos.customers.listCustomers>][] = filters.flatMap(filter => ['', 'Example', '0001', 'customer@example.com', '081 000 0001'].map(query =>
      [`${query} ${JSON.stringify(filter)}`, { query, archived: false, today: TODAY, paginationOpts: PAGE, ...(filter ? { filters: filter } : {}) }] as [string, FunctionArgs<typeof api.pos.customers.listCustomers>]));
    let rows = 0;
    const check = (label: string, page: { name: string; value: unknown }[]) => { for (const row of page) { rows++; expect([label, JSON.stringify(row)]).toEqual([label, expect.not.stringMatching(/123456|167890|"(spend|tierSpend|basis)"/)]); } };
    for (const [label, args] of lists) {
      check(label, (await care.query(api.pos.customers.listCustomers, args)).page);
      expect(JSON.stringify((await owner.query(api.pos.customers.listCustomers, args)).page).includes('123456')).toBe((await care.query(api.pos.customers.listCustomers, args)).page.some(row => row.name === 'Example Customer'));
    }
    for (const view of ['inHouse', 'arriving', 'lapsed', 'byLastStay'] as const) for (const filter of filters) {
      check(`${view} ${JSON.stringify(filter)}`, (await care.query(api.pos.customerValue.listCustomerValues, { view, today: TODAY, paginationOpts: PAGE, ...(filter ? { filters: filter } : {}) })).page);
    }
    expect(rows).toBeGreaterThan(25);
    // What sorts or filters by money is refused, so an order of rows tells nothing either.
    for (const view of ['bySpend', 'vip'] as const) await expect(care.query(api.pos.customerValue.listCustomerValues, { view, today: TODAY, paginationOpts: PAGE })).rejects.toThrow();
    await expect(care.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: PAGE, filters: { unpaid: true } })).rejects.toThrow('money');
    expect(JSON.stringify(await care.query(api.pos.customerSearch.customerSuggest, { query: 'Example' }))).not.toMatch(/123456|spend/);
  });
});

describe('assigned work', () => {
  it('opens for a visit of today at their own branch, in the list and by its link', async () => {
    const { t, person, visits, staffId } = await world();
    const elsewhere = await t.run(ctx => seedTestBranch(ctx, 'beach-shop'));
    await t.run(async ctx => { for (const appointmentId of Object.values(visits)) await insertAnswers(ctx, appointmentId); });
    const assign = (name: string) => t.run(async ctx => {
      for (const row of await ctx.db.query('serviceStaffIdentities').take(5)) await ctx.db.delete(row._id);
      await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier: `issuer|${name}` });
    });
    const work = async (client: Client) => ({
      list: (await client.query(api.services.intake.listAssignedFulfillment, {}))?.map(row => row.id) ?? null,
      today: (await client.query(api.services.intake.assignedFulfillment, { appointmentId: visits.today }))?.answers.map(answer => answer.value) ?? null,
      tomorrow: (await client.query(api.services.intake.assignedFulfillment, { appointmentId: visits.tomorrow }))?.answers.map(answer => answer.value) ?? null,
    });
    const care: CustomerPermission[] = ['care'];
    const here = await person('here', care), away = await person('away', care, { branchIds: [elsewhere] }), all = await person('all', ['care', 'openAll']);
    await assign('here');
    expect(await work(here)).toEqual({ list: [visits.today], today: ['Villa A'], tomorrow: null });
    await assign('away');
    expect(await work(away)).toEqual({ list: [], today: null, tomorrow: null });
    await assign('all');
    expect(await work(all)).toEqual({ list: [visits.today, visits.tomorrow], today: ['Villa A'], tomorrow: ['Villa A'] });
  });
});

/** The questions of a visit, answered with where to pick the guest up. */
async function insertAnswers(ctx: MutationCtx, appointmentId: Id<'appointments'>) {
  const pickup = { key: 'pickup', label: 'Pickup', type: 'text' as const, purpose: 'Where to meet', subject: 'activity' as const, audience: [], required: false, stage: 'booking' as const, visibility: 'standard' as const, fulfillmentAudience: 'assigned' as const };
  await ctx.db.insert('appointmentIntakeAnswers', { appointmentId, subject: 'activity', snapshot: { revision: '1', fields: [pickup] }, bookingAnswers: { pickup: 'Villa A' }, revision: 1 });
}

describe('hotel work of a manager with a list', () => {
  it('finds a stay by name and date, and shows phone, email and notes only with "book" and reach', async () => {
    const { t, person, stays } = await world();
    await t.run(async ctx => { for (const id of Object.values(stays)) await ctx.db.patch(id, { guestName: 'Guest Example', guestPhone: '080 111 2222', guestPhoneDigits: '0801112222', guestEmail: 'guest@example.com', guestEmailNormalized: 'guest@example.com', adminNotes: 'Late arrival' }); });
    const find = async (client: Client, query: string) => (await client.query(api.bookings.admin.searchBookings, { query })).map(row => ({ id: row._id, name: row.guestName, from: row.checkIn, contact: /2222|guest@/.test(JSON.stringify(row)) }))
      .sort((a, b) => a.from.localeCompare(b.from));
    const row = (id: Id<'bookings'>, from: string, contact: boolean) => ({ id, name: 'Guest Example', from, contact });
    const manager = (name: string, access?: CustomerPermission[]) => person(name, access, { role: 'manager' });
    const none = await manager('none', []), open = await manager('open', ['openAll']), desk = await manager('desk', ['book']), both = await manager('both', ['book', 'openAll']), before = await manager('before');
    /** Who sees the contact of the stay of today, and of the one ahead. */
    for (const [client, today, ahead] of [[none, false, false], [open, false, false], [desk, true, false], [both, true, true], [before, true, true]] as const) {
      const rows = [row(stays.today, TODAY, today), row(stays.ahead, '2026-11-12', ahead)];
      expect(await find(client, 'Guest Ex')).toEqual(rows);
      // A phone or email they may not see doesn't confirm itself by finding the stay.
      for (const query of ['0801112222', 'guest@example.com']) expect(await find(client, query)).toEqual(rows.filter(found => found.contact));
      for (const [bookingId, contact] of [[stays.today, today], [stays.ahead, ahead]] as const) {
        const opened = await client.query(api.bookings.admin.getForAdmin, { bookingId });
        expect(opened).toMatchObject({ guestName: 'Guest Example' });
        expect([opened!.contactHidden ?? false, /2222|guest@|Late arrival/.test(JSON.stringify(opened))]).toEqual([!contact, contact]);
      }
    }
  });

  it('shows an appointment\'s contact and notes, and their history, only with "book" and reach', async () => {
    const { t, person, visits, stays } = await world();
    await t.run(async ctx => {
      for (const id of Object.values(visits)) await ctx.db.patch(id, { guestPhone: '080 111 2222', guestEmail: 'guest@example.com', notes: 'Late arrival' });
      for (const [entityType, entityId] of [...Object.values(stays).map(id => ['booking', id] as const), ...Object.values(visits).map(id => ['appointment', id] as const)]) {
        await ctx.db.insert('recordChanges', { entityType, entityId, actor: 'test', kind: 'edited', recordedAt: 1, effectiveAt: 1, before: { guestPhone: '080 000 0000' }, after: { guestPhone: '080 111 2222', notes: 'Late arrival' } });
      }
    });
    const seen = async (client: Client) => {
      const has = (value: unknown) => /2222|guest@|Late arrival/.test(JSON.stringify(value));
      const day = await client.query(api.services.admin.listSchedule, { from: NOON - 86_400_000, to: NOON + 3 * 86_400_000, appointmentsOnly: true });
      const history = (entityType: 'booking' | 'appointment', entityId: string) => client.query(api.settings.recordHistory.list, { entityType, entityId, paginationOpts: PAGE });
      const of = async (visit: Id<'appointments'>, stay: Id<'bookings'>) => [
        has(day.appointments.find(row => row._id === visit)), has((await history('appointment', visit)).page), has((await history('booking', stay)).page), has((await client.query(api.bookings.admin.bookingHistory, { bookingId: stay, paginationOpts: PAGE })).page),
      ];
      expect(day.appointments.map(row => row.guestName)).toEqual(['Guest', 'Guest']);
      return { today: await of(visits.today, stays.today), ahead: await of(visits.tomorrow, stays.ahead) };
    };
    const [all, none] = [[true, true, true, true], [false, false, false, false]];
    for (const [name, access, today, ahead] of [['none', [], none, none], ['open', ['openAll'], none, none], ['desk', ['book'], all, none], ['both', ['book', 'openAll'], all, all], ['before', undefined, all, all]] as [string, CustomerPermission[] | undefined, boolean[], boolean[]][]) {
      expect([name, await seen(await person(name, access, { role: 'manager' }))]).toEqual([name, { today, ahead }]);
    }
  });

  it('saves a stay without touching the contact they can\'t see', async () => {
    const { t, person, stays } = await world();
    const near = await person('near', ['book'], { role: 'manager' });
    await t.run(ctx => ctx.db.patch(stays.ahead, { guestEmail: 'guest@example.com', adminNotes: 'Late arrival' }));
    const before = (await t.run(ctx => ctx.db.get(stays.ahead)))!;
    const edit = (guest: { guestPhone: string; guestEmail?: string }) => near.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: stays.ahead, propertyId: before.propertyId, checkIn: before.checkIn, checkOut: before.checkOut, guests: 2, guestName: 'New Name', expectedRevision: before.revision ?? 0, ...guest } as never);
    await expect(edit({ guestPhone: '080 999 9999' })).rejects.toThrow('phone or email');
    await edit({ guestPhone: '' });
    expect(await t.run(ctx => ctx.db.get(stays.ahead))).toMatchObject({ guestName: 'New Name', guests: 2, guestPhone: before.guestPhone, guestEmail: 'guest@example.com', adminNotes: 'Late arrival' });
    await expect(near.mutation(api.bookings.commands.updateNotes.updateNotes, { bookingId: stays.ahead, notes: 'Mine' } as never)).rejects.toThrow('notes');
  });
});

describe('moving a visit or a stay onto today', () => {
  const EVENING = resortDateTime(TODAY, '00:30');
  /** Every staff command that can bring a customer who is away onto today, with the state it starts from. */
  async function moves() {
    const base = await world();
    const { t, away, visits, stays, appointment, stay, customerId, staffId, propertyId } = base;
    // The stay of today is in another villa, so these have free nights to go to.
    await t.run(async ctx => {
      const villa = Object.fromEntries(Object.entries((await ctx.db.get(propertyId))!).filter(([key]) => !key.startsWith('_'))) as WithoutSystemFields<Doc<'properties'>>;
      await ctx.db.patch(stays.today, { propertyId: await ctx.db.insert('properties', { ...villa, slug: 'villa-b' }) });
    });
    const cancelled = { visit: await appointment({ customerId: away, time: '08:00', status: 'cancelled' }), stay: await stay(TODAY, '2026-11-11', { customerId: away, status: 'cancelled' }) };
    const lastNight = await appointment({ customerId: away, date: '2026-11-09', time: '23:30' }), past = await stay('2026-11-05', '2026-11-07', { customerId: away });
    const edit = (bookingId: Id<'bookings'>, checkIn: string, checkOut: string) => async (client: Client) => {
      // As the form does: what this person is shown, sent back.
      const row = (await client.query(api.bookings.admin.getForAdmin, { bookingId }))!;
      await client.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, checkIn, checkOut, guests: 1, guestName: row.guestName, guestPhone: row.guestPhone, expectedRevision: row.revision });
    };
    const correct = (status: 'booked' | 'arrived') => (client: Client) => client.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: cancelled.visit, expectedRevision: 0, status, reason: 'Cancelled by mistake', effectiveAt: NOON });
    const all: [string, (client: Client) => Promise<unknown>][] = [
      ['a visit moved in the calendar', client => client.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId: visits.tomorrow, expectedRevision: 0, staffId, start: resortDateTime(TODAY, '09:00'), historicalReason: 'Came today' })],
      ['a stay with its arrival today', edit(stays.ahead, TODAY, '2026-11-14')],
      ['a stay with its departure today', edit(past, '2026-11-05', TODAY)],
      ['a cancelled stay opened again', client => client.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: cancelled.stay, expectedRevision: 0, confirmed: true, reason: 'Cancelled by mistake' })],
      ['a cancelled visit restored', correct('booked')],
      ['a cancelled visit marked as arrived', correct('arrived')],
    ];
    return { ...base, all, lastNight, customerId };
  }
  const opens = async (client: Client, customerId: Id<'customers'>) => client.query(api.pos.customers.getCustomer, { customerId }).then(Boolean, () => false);

  it('is refused when it is out of reach, in every command that can do it, and writes nothing', async () => {
    const { t, all, away, person } = await moves();
    const rows = () => t.run(async ctx => [await ctx.db.query('appointments').collect(), await ctx.db.query('bookings').collect(), await ctx.db.query('recordChanges').collect()]);
    const before = await rows();
    for (const [name, access] of [['none', []], ['desk', CUSTOMER_PERMISSIONS.filter(key => key !== 'openAll')]] as [string, CustomerPermission[]][]) {
      const client = await person(name, access, { role: 'manager' });
      for (const [move, run] of all) expect([move, await run(client).then(() => 'saved', String)]).toEqual([move, expect.stringContaining(ASK)]);
      expect(await opens(client, away)).toBe(false);
    }
    expect(await rows()).toEqual(before);
  });

  it('works as before without a list, and for someone who may open any customer', async () => {
    for (const access of [undefined, ['book', 'openAll']] as (CustomerPermission[] | undefined)[]) for (let i = 0; i < 6; i++) {
      const { all, person } = await moves(), client = await person('same', access, { role: 'manager' });
      expect([all[i][0], await all[i][1](client).then(() => 'saved', String)]).toEqual([all[i][0], 'saved']);
    }
  });

  it('stays as it is for a customer within reach, and for any day but today', async () => {
    const { t, person, customerId, appointment, staffId, visits, stays, propertyId } = await moves();
    const desk = await person('desk', ['book'], { role: 'manager' });
    const move = (appointmentId: Id<'appointments'>, start: number) => desk.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: 0, staffId, start, historicalReason: 'Asked for it' });
    // Someone who is here today anyway brings a later visit forward.
    await move(await appointment({ customerId, date: '2026-11-20' }), resortDateTime(TODAY, '09:00'));
    await move(visits.tomorrow, resortDateTime('2026-11-08', '09:00'));
    await desk.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: stays.ahead, propertyId, checkIn: '2026-11-13', checkOut: '2026-11-15', guests: 1, guestName: 'Guest', guestPhone: '', expectedRevision: 0 });
    expect(await t.run(ctx => ctx.db.get(stays.ahead))).toMatchObject({ checkIn: '2026-11-13' });
  });

  it('is refused for a visit of last night that is only started now', async () => {
    vi.setSystemTime(EVENING);
    const { t, person, lastNight, away } = await moves();
    const desk = await person('desk', ['book'], { role: 'manager' });
    await expect(desk.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: lastNight, status: 'in_service' })).rejects.toThrow(ASK);
    expect(await opens(desk, away)).toBe(false);
    await (await person('before', undefined, { role: 'manager' })).mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: lastNight, status: 'arrived' });
    expect(await t.run(ctx => ctx.db.get(lastNight))).toMatchObject({ status: 'arrived' });
  });

  it('doesn\'t happen by linking someone who is here to a visit out of reach', async () => {
    const { t, person, visits, customerId, away } = await moves();
    const link = (client: Client, appointmentId: Id<'appointments'>, to: Id<'customers'> | null) => client.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId, expectedRevision: 0, customerId: to, reason: 'Checked by phone' });
    const desk = await person('desk', ['book'], { role: 'manager' });
    for (const to of [customerId, null]) await expect(link(desk, visits.tomorrow, to)).rejects.toThrow(ASK);
    expect(await t.run(ctx => ctx.db.get(visits.tomorrow))).toMatchObject({ attendeeId: away });
    await link(desk, visits.today, null);
    await link(await person('before', undefined, { role: 'manager' }), visits.tomorrow, customerId);
  });
});

describe('a new stay or visit for a customer who is away', () => {
  it('links by their whole phone or email only, says nothing about it, and records who did it', async () => {
    const { t, person, away, propertyId } = await world();
    await t.run(ctx => ctx.db.patch(away, { phone: '081 555 0002', phoneDigits: '0815550002' }));
    const slug = (await t.run(ctx => ctx.db.get(propertyId)))!.slug;
    const desk = await person('desk', ['book'], { role: 'manager' });
    let day = 20;
    const create = async (guest: { guestName: string; guestPhone: string; guestEmail?: string }) => {
      day += 1;
      const answer = await desk.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: slug, checkIn: `2026-11-${day}`, checkOut: `2026-11-${day + 1}`, guests: 1, ...guest });
      return { answer, row: (await t.run(ctx => ctx.db.get(answer)))! };
    };
    for (const guest of [{ guestName: 'Away Example', guestPhone: '089 999 9999' }, { guestName: 'Away Example', guestPhone: '081 555' }, { guestName: 'Away Example', guestPhone: '0002' }]) {
      const made = await create(guest).catch(String);
      if (typeof made !== 'string') expect([guest.guestPhone, made.row.customerId, made.row.customerLinkReview]).toEqual([guest.guestPhone, undefined, undefined]);
    }
    for (const guest of [{ guestName: 'Someone', guestPhone: '+66 81 555 0002' }, { guestName: 'Someone', guestPhone: '089 999 9999', guestEmail: 'Away@example.com' }]) {
      const { answer, row } = await create(guest);
      expect([typeof answer, row.customerId, row.customerLink]).toEqual(['string', away, { source: 'auto', at: NOON, by: 'desk@example.com' }]);
      const history = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'bookingCustomer').eq('entityId', answer)).collect());
      expect(history).toMatchObject([{ actor: 'desk@example.com', kind: 'linked' }]);
      const shown = JSON.stringify([await desk.query(api.bookings.admin.getForAdmin, { bookingId: answer }), (await desk.query(api.bookings.admin.listForAdmin, { from: row.checkIn, to: row.checkOut })).bookings]);
      expect(shown).not.toMatch(new RegExp(`${away}|customerLink|Away Example`));
    }
  });

  it('never links two people\'s number, a merged one\'s, or someone being erased', async () => {
    const { t, person, away, customerId, propertyId } = await world();
    const slug = (await t.run(ctx => ctx.db.get(propertyId)))!.slug;
    const desk = await person('desk', ['book'], { role: 'manager' });
    const stay = async (client: Client, checkIn: string, checkOut: string) => (await t.run(async ctx => ctx.db.get(await client.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: slug, checkIn, checkOut, guests: 1, guestName: 'Someone', guestPhone: '081 000 0002' }))))!;
    // A profile merged into someone else has the same number: two people, so no exact match.
    const alias = await t.run(ctx => ctx.db.insert('customers', { name: 'Alias', phone: '081 000 0002', phoneDigits: '0810000002', archivedAt: 1, mergedInto: customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    expect((await stay(desk, '2026-11-21', '2026-11-22')).customerId).toBeUndefined();
    // Without a list the contact rule is what it was.
    expect((await stay(await person('before', undefined, { role: 'manager' }), '2026-11-22', '2026-11-23')).customerId).toBe(away);
    await t.run(async ctx => { await ctx.db.delete(alias); await ctx.db.patch(away, { erasingAt: NOON }); });
    expect((await stay(desk, '2026-11-23', '2026-11-24')).customerId).toBeUndefined();
  });

  it('follows the same rule when a stay of today gets another guest\'s phone', async () => {
    const { t, person, away, propertyId, stay } = await world();
    const loose = await stay('2026-11-09', TODAY), desk = await person('desk', ['book'], { role: 'manager' });
    await t.run(async ctx => { for (const row of await ctx.db.query('bookings').collect()) if (row._id !== loose && row.checkIn === TODAY) await ctx.db.delete(row._id); });
    const edit = async (guestPhone: string) => {
      const row = (await t.run(ctx => ctx.db.get(loose)))!;
      await desk.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: loose, propertyId, checkIn: row.checkIn, checkOut: row.checkOut, guests: 1, guestName: 'Away Example', guestPhone, expectedRevision: row.revision ?? 0 });
      return (await t.run(ctx => ctx.db.get(loose)))!.customerId;
    };
    expect(await edit('089 999 9999')).toBeUndefined();
    expect(await edit('081 000 0002')).toBe(away);
  });

  it('is never linked by a visit made in the calendar, whatever is typed', async () => {
    const { t, person, away, massage, staffId } = await world();
    await t.run(ctx => ctx.db.patch(massage, { staffIds: [staffId] }));
    const desk = await person('desk', ['book'], { role: 'manager' });
    await desk.mutation(api.services.commands.createAppointment.createAppointment, { serviceId: massage, staffId, start: resortDateTime(TODAY, '08:00'), guestName: 'Away Example', guestPhone: '081 000 0002', guestEmail: 'away@example.com', historicalReason: 'Entered later' } as never);
    const made = (await t.run(ctx => ctx.db.query('appointments').order('desc').first()))!;
    expect(made).toMatchObject({ guestPhone: expect.stringContaining('0002') });
    expect([made.attendeeId, made.reportCustomerId]).toEqual([undefined, undefined]);
    expect(await desk.query(api.pos.customers.getCustomer, { customerId: away }).catch(() => null)).toBeNull();
  });
});

/** Someone who books a stay online with the phone of a customer who is away. Nobody checked who they are. */
describe('an unpaid online stay with the phone of someone who is away', () => {
  const PHONE = '081 000 0002';
  async function online() {
    const base = await world();
    const { t, away, propertyId } = base;
    await t.run(async ctx => {
      await ctx.db.patch(away, { notes: 'quill words' });
      const villa = Object.fromEntries(Object.entries((await ctx.db.get(propertyId))!).filter(([key]) => !key.startsWith('_'))) as WithoutSystemFields<Doc<'properties'>>;
      for (const slug of ['villa-b', 'villa-c', 'villa-d']) await ctx.db.insert('properties', { ...villa, slug });
    });
    const row = async (id: Id<'bookings'>) => (await t.run(ctx => ctx.db.get(id)))!;
    const web = async (guest: { propertySlug?: string; guestPhone?: string; guestEmail?: string; checkIn?: string; checkOut?: string } = {}) => row((await t.mutation(api.bookings.bookings.create, {
      propertySlug: 'villa-b', checkIn: TODAY, checkOut: TOMORROW, guests: 1, guestName: 'Walk In', guestPhone: PHONE, guestEmail: 'walkin@example.com', ...guest,
    })).bookingId);
    const chat = async (channel: 'web' | 'line') => {
      const sessionId = await t.run(ctx => ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel, visitorId: `chat-${channel}`, visitorName: 'Walk In', createdAt: NOON }));
      await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, propertySlug: channel === 'web' ? 'villa-c' : 'villa-d', checkIn: TODAY, checkOut: TOMORROW, guests: 1, guestName: 'Walk In', guestPhone: PHONE });
      const made = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
      if (made.needsReview) throw new Error('Expected a stay');
      return row(made.bookingId);
    };
    const opens = (client: Client) => client.query(api.pos.customers.getCustomer, { customerId: away }).then(Boolean, () => false);
    const update = (client: Client, bookingId: Id<'bookings'>, action: 'confirm' | 'cancel' | 'markPaid') => client.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action, notifyGuest: false });
    const checkIn = async (client: Client, bookingId: Id<'bookings'>) => client.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId, expectedRevision: (await row(bookingId)).revision ?? 0, status: 'checked_in' });
    /** Nobody but the profile's own data: what the attacker didn't type. */
    const profile = new RegExp(`${away}|Away Example|away@example|quill words`);
    return { ...base, row, web, chat, opens, update, checkIn, profile };
  }
  type Three = [string, CustomerPermission[], ('manager' | 'cashier')?];
  const PEOPLE: Three[] = [['care', ['care']], ['money', ['money']], ['near', [], 'manager']];

  it('opens nobody: not for "care" alone, not for "money" alone, not for a manager with an empty list', async () => {
    const { t, person, web, chat, away, opens, stays, profile } = await online();
    const made = [await web(), await chat('web'), await chat('line')];
    // The contact rule links all three by the typed phone, as it always did.
    expect(made.map(row => [row.source, row.status, row.customerId, row.customerLink?.source])).toEqual([['web', 'pending', away, 'auto'], ['web', 'pending', away, 'auto'], ['line', 'pending', away, 'auto']]);
    for (const [name, access, role] of PEOPLE) {
      const client = await person(name, access, { role });
      expect([name, await opens(client)]).toEqual([name, false]);
      const lists = JSON.stringify(await Promise.all([client.query(api.pos.customers.browseCustomers, { query: '', archived: false, paginationOpts: PAGE }), client.query(api.pos.customerSearch.customerSuggest, { query: 'Example' }), client.query(api.pos.customers.searchCustomers, { query: 'Example' })].map(answer => answer.catch(() => null))));
      expect(lists).not.toMatch(/Away/);
      if (access.length) expect(lists).toMatch(/Example Customer/);
      for (const row of made) await expect(client.query(api.visits.visit.open, { visit: `b_${row._id}_${TODAY}` })).rejects.toThrow('isn\'t open to you');
    }
    // The page of a stay staff made for someone who is here opens as before, and so does one with nobody linked.
    const care = await person('care2', ['care']), page = async (id: Id<'bookings'>) => JSON.stringify(await care.query(api.visits.visit.open, { visit: `b_${id}_${TODAY}` }));
    expect(await page(stays.today)).toContain('Example Customer');
    await t.run(ctx => ctx.db.patch(made[0]._id, { customerId: undefined, customerLink: undefined }));
    expect(await page(made[0]._id)).toContain('"customer":null');
    expect(await page(made[0]._id)).not.toMatch(profile);
  });

  it('still shows in the calendar and is paid like any other, with nothing of the profile; paying opens it', async () => {
    const { person, web, opens, row, profile } = await online();
    const stay = await web(), near = await person('near', [], { role: 'manager' }), till = await person('till', ['money']), care = await person('care', ['care']);
    const { bookings } = await near.query(api.bookings.admin.listForAdmin, { from: TODAY, to: TOMORROW });
    const shown = bookings.find(booking => booking._id === stay._id)!;
    expect(shown).toMatchObject({ guestName: 'Walk In', checkIn: TODAY, checkOut: TOMORROW, total: stay.total });
    const attachable = await till.query(api.pos.sourceReads.listAttachable, { query: PHONE });
    expect(attachable).toMatchObject([{ id: stay._id, guestName: 'Walk In', price: stay.total }]);
    const { orderId } = await till.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: stay._id });
    const view = (await till.query(api.pos.orders.getOrder, { orderId: orderId! }))!;
    expect(view.totals.due).toBe(stay.total);
    const seen = [bookings, attachable, view, await near.query(api.bookings.admin.getForAdmin, { bookingId: stay._id }), await till.query(api.pos.sourceReads.listStayReferences, { query: PHONE })];
    expect(JSON.stringify(seen)).not.toMatch(profile);
    expect([await opens(till), await opens(care)]).toEqual([false, false]);
    await till.mutation(api.pos.commands.settleOrder.settleOrder, { orderId: orderId!, idempotencyKey: 'online-stay-payment', expectedDue: view.totals.due, expectedRevision: view.order.revision, tenders: [{ method: 'cash', amount: view.totals.due }] });
    expect(await row(stay._id)).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect([await opens(till), await opens(care)]).toEqual([true, true]);
  });

  it('is confirmed and checked in without a payment only with "book" and that customer\'s own phone', async () => {
    const { person, web, opens, update, checkIn, row, customerId, t } = await online();
    const stay = await web(), near = await person('near', [], { role: 'manager' }), desk = await person('desk', ['book'], { role: 'manager' });
    await expect(update(near, stay._id, 'confirm')).rejects.toThrow(ASK);
    await expect(checkIn(near, stay._id)).rejects.toThrow('Not authorized');
    // The number belongs to two people: a merged profile has it too, so it names nobody exactly.
    const alias = await t.run(ctx => ctx.db.insert('customers', { name: 'Alias', phone: PHONE, phoneDigits: '0810000002', archivedAt: 1, mergedInto: customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    for (const change of [update(desk, stay._id, 'confirm'), checkIn(desk, stay._id)]) await expect(change).rejects.toThrow(ASK);
    expect(await row(stay._id)).toEqual(stay);
    expect(await opens(desk)).toBe(false);
    await t.run(ctx => ctx.db.delete(alias));
    // Still pending: checking in waits for the confirmation, as for everyone.
    await expect(checkIn(desk, stay._id)).rejects.toThrow('Only confirmed');
    await update(desk, stay._id, 'confirm');
    await checkIn(desk, stay._id);
    expect(await row(stay._id)).toMatchObject({ status: 'confirmed', stayStatus: 'checked_in' });
    expect([await opens(desk), await opens(near)]).toEqual([true, true]);
  });

  it('is confirmed by anyone who manages stays while nobody is linked, and by everyone without a list', async () => {
    const { person, web, update, row, away } = await online();
    const loose = await web({ guestPhone: '089 999 9999' }), linked = await web({ propertySlug: 'villa-c' });
    expect([loose.customerId, linked.customerId]).toEqual([undefined, away]);
    await update(await person('near', [], { role: 'manager' }), loose._id, 'confirm');
    await update(await person('before', undefined, { role: 'manager' }), linked._id, 'confirm');
    expect([(await row(loose._id)).status, (await row(linked._id)).status]).toEqual(['confirmed', 'confirmed']);
  });

  it('opens the customer once staff linked them, and a pending stay staff made always does', async () => {
    const { person, web, opens, t, away } = await online();
    const near = await person('near', [], { role: 'manager' }), stay = await web();
    await t.run(ctx => ctx.db.patch(stay._id, { customerLink: { source: 'staff', at: NOON, by: 'owner@example.com' } }));
    expect(await opens(near)).toBe(true);
    await t.run(ctx => ctx.db.patch(stay._id, { customerLink: { source: 'auto', at: NOON, by: 'desk@example.com' } }));
    expect(await opens(near)).toBe(false);
    await t.run(ctx => ctx.db.patch(stay._id, { source: 'admin', customerId: away }));
    expect(await opens(near)).toBe(true);
  });

  it('closes nobody else when its hold runs out', async () => {
    const { person, web, opens, row, customerId, t } = await online();
    const stay = await web(), near = await person('near', [], { role: 'manager' });
    const here = () => near.query(api.pos.customers.getCustomer, { customerId }).then(Boolean, () => false);
    expect([await here(), await opens(near)]).toEqual([true, false]);
    vi.setSystemTime(stay.unpaidHoldExpiresAt! + 1);
    await t.mutation(internal.bookings.maintenance.expireBookingHold, { bookingId: stay._id, expectedRevision: 0 });
    expect((await row(stay._id)).status).toBe('cancelled');
    expect([await here(), await opens(near)]).toEqual([true, false]);
  });

  it('brings no visit of another day along, and none of today is ever theirs by a typed name or phone', async () => {
    const { person, web, opens, t, visits, massage, staffId, away } = await online();
    const stay = await web(), till = await person('till', TILL);
    // Their visit of tomorrow was booked for this stay: it names them, so it comes only once the stay counts.
    await t.run(ctx => ctx.db.patch(visits.tomorrow, { bookingId: stay._id, guestPhone: PHONE, guestPhoneDigits: '0810000002' }));
    const found = async () => (await till.query(api.pos.sourceReads.listAttachable, { query: PHONE })).map(row => row.id).sort();
    expect(await found()).toEqual([stay._id]);
    await expect(till.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId: visits.tomorrow })).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.patch(stay._id, { status: 'confirmed' }));
    expect(await found()).toEqual([stay._id, visits.tomorrow].sort());
    await t.run(ctx => ctx.db.delete(stay._id));

    await t.run(async ctx => {
      await ctx.db.patch(massage, { staffIds: [staffId] });
      await ctx.db.patch(staffId, { workingHours: ALL_DAY });
    });
    for (const [channel, time] of [['web', '16:00'], ['whatsapp', '18:00'], ['line', '20:00']] as const) {
      // The typed name and number are theirs, and the chat even gave their email.
      const sessionId = await t.run(ctx => ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel, visitorId: `service-${channel}`, visitorName: 'Away Example', visitorEmail: 'away@example.com', visitorPhone: channel === 'whatsapp' ? '66956823432' : PHONE, createdAt: NOON }));
      expect(await t.mutation(internal.services.serviceBookings.prepareChatServiceBooking, { sessionId, serviceSlug: 'thai-massage', date: TODAY, time, guestName: 'Away Example', guestPhone: PHONE })).not.toHaveProperty('error');
      expect(await t.mutation(internal.services.serviceBookings.confirmChatServiceBooking, { sessionId })).toHaveProperty('appointmentId');
      const made = (await t.run(ctx => ctx.db.query('appointments').withIndex('by_chatSession', q => q.eq('chatSessionId', sessionId)).unique()))!;
      expect([channel, made.guestName, made.attendeeId, made.reportCustomerId]).toEqual([channel, 'Away Example', undefined, undefined]);
    }
    for (const [name, access, role] of PEOPLE) expect([name, await opens(await person(name, access, { role }))]).toEqual([name, false]);
    expect(await t.run(ctx => ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', away)).collect())).toHaveLength(1);
  });
});

describe('taking back one\'s own change of today', () => {
  const correct = (client: Client, appointmentId: Id<'appointments'>, status: 'booked' | 'arrived', expectedRevision = 1) => client.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId, expectedRevision, status, reason: 'They came after all', effectiveAt: Date.now() });
  const opens = (client: Client, customerId: Id<'customers'>) => client.query(api.pos.customers.getCustomer, { customerId }).then(Boolean, () => false);
  async function desks() {
    const base = await world();
    const near = await base.person('near', [], { role: 'manager' }), other = await base.person('other', ['book'], { role: 'manager' });
    const visit = await base.appointment({ customerId: base.away, time: '10:00' });
    await base.t.run(ctx => ctx.db.patch(base.staffId, { workingHours: ALL_DAY }));
    const noShow = (client: Client, appointmentId = visit) => client.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status: 'no_show' });
    const cancel = (client: Client, appointmentId = visit) => client.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId, expectedRevision: 0 });
    return { ...base, near, other, visit, noShow, cancel };
  }

  it('works for a no-show and a cancelled visit, for the person who did it and nobody else', async () => {
    for (const [change, back] of [['noShow', 'arrived'], ['cancel', 'booked']] as const) {
      const base = await desks(), { near, other, visit, away, t } = base;
      await base[change](near);
      expect(await opens(near, away)).toBe(false);
      await expect(correct(other, visit, back)).rejects.toThrow(ASK);
      await correct(near, visit, back);
      expect(await t.run(ctx => ctx.db.get(visit))).toMatchObject({ status: back });
      expect(await opens(near, away)).toBe(true);
    }
  });

  it('is refused for someone else\'s change, also when their own came first', async () => {
    const { near, owner, visit, noShow, t } = await desks();
    await noShow(near);
    await correct(owner, visit, 'arrived');
    await owner.mutation(api.services.commands.cancelAppointment.cancelAppointment, { appointmentId: visit, expectedRevision: 2 });
    await expect(correct(near, visit, 'booked', 3)).rejects.toThrow(ASK);
    // Two of their own in a row are both theirs to take back.
    const again = await desks();
    await again.noShow(again.near);
    await again.near.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, { appointmentId: again.visit, expectedRevision: 1, status: 'cancelled', reason: 'They called', effectiveAt: NOON });
    await correct(again.near, again.visit, 'arrived', 2);
    expect(await t.run(ctx => ctx.db.get(visit))).toMatchObject({ status: 'cancelled' });
  });

  it('is refused once the visit is for someone else, wasn\'t on today, or was cancelled yesterday', async () => {
    const swapped = await desks();
    const { near, owner, visit, away, customerId, t } = swapped;
    await t.run(ctx => ctx.db.patch(visit, { attendeeId: customerId }));
    await swapped.noShow(near);
    await owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId: visit, expectedRevision: 1, customerId: away, reason: 'It was the other guest' });
    await expect(correct(near, visit, 'arrived', 2)).rejects.toThrow(ASK);

    // Moved to another day by someone else after the change.
    const moved = await desks(), later = await moved.appointment({ customerId: moved.away, time: '16:00' });
    await moved.t.run(ctx => ctx.db.delete(moved.visit));
    await moved.cancel(moved.near, later);
    await moved.t.run(async ctx => {
      const row = (await ctx.db.get(later))!, before = { start: row.start - 86_400_000 }, after = { start: row.start };
      await ctx.db.insert('recordChanges', { entityType: 'appointment', entityId: later, recordedAt: NOON + 1, effectiveAt: NOON + 1, actor: 'owner@example.com', kind: 'moved', before, after });
    });
    await expect(correct(moved.near, later, 'booked')).rejects.toThrow(ASK);

    const night = await desks(), ahead = night.visits.tomorrow;
    await night.cancel(night.near, ahead);
    vi.setSystemTime(resortDateTime(TOMORROW, '09:00'));
    await expect(correct(night.near, ahead, 'booked')).rejects.toThrow(ASK);
  });

  it('works for a stay of today with the customer it had, and for nobody else\'s cancellation', async () => {
    const { t, person, owner, away, propertyId, stays, near, other, visit } = await desks();
    await t.run(async ctx => { await ctx.db.delete(stays.today); await ctx.db.delete(visit); });
    const slug = (await t.run(ctx => ctx.db.get(propertyId)))!.slug;
    const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: slug, checkIn: TODAY, checkOut: TOMORROW, guests: 1, guestName: 'Away Example', guestPhone: '081 000 0002' });
    const row = async () => (await t.run(ctx => ctx.db.get(bookingId)))!;
    const cancel = (client: Client) => { tick(); return client.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel', reason: 'By mistake' }); };
    const reopen = async (client: Client) => client.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: (await row()).revision ?? 0, confirmed: true, reason: 'Cancelled by mistake', notifyGuest: false });
    expect(await opens(near, away)).toBe(true);
    await cancel(near);
    expect([(await row()).customerId, await opens(near, away)]).toEqual([undefined, false]);
    await expect(reopen(other)).rejects.toThrow(ASK);
    // Someone else has that phone by now: it would be linked, and opened, for the first time.
    const stranger = await t.run(async ctx => { await ctx.db.patch(away, { phone: '081 777 7777', phoneDigits: '0817777777' }); return await ctx.db.insert('customers', { name: 'New Owner', phone: '081 000 0002', phoneDigits: '0810000002', createdBy: 'test', createdAt: 1, updatedAt: 1 }); });
    await expect(reopen(near)).rejects.toThrow(ASK);
    await t.run(async ctx => { await ctx.db.delete(stranger); await ctx.db.patch(away, { phone: '081 000 0002', phoneDigits: '0810000002' }); });
    await reopen(near);
    expect(await row()).toMatchObject({ status: 'confirmed', customerId: away });
    expect(await opens(near, away)).toBe(true);
    await cancel(await person('before', undefined, { role: 'manager' }));
    await expect(reopen(near)).rejects.toThrow(ASK);
  });

  it('doesn\'t turn an unpaid online stay into one that opens its customer', async () => {
    const { t, near, other, away, propertyId, stays, customerId, visit } = await desks();
    await t.run(async ctx => { await ctx.db.delete(stays.today); await ctx.db.delete(visit); });
    const slug = (await t.run(ctx => ctx.db.get(propertyId)))!.slug;
    const { bookingId } = await t.mutation(api.bookings.bookings.create, { propertySlug: slug, checkIn: TODAY, checkOut: TOMORROW, guests: 1, guestName: 'Walk In', guestPhone: '081 000 0002', guestEmail: 'walkin@example.com' });
    const revision = async () => (await t.run(ctx => ctx.db.get(bookingId)))!.revision ?? 0;
    const cancel = (client: Client) => { tick(); return client.mutation(api.bookings.commands.updateBooking.updateBooking, { bookingId, action: 'cancel' }); };
    const reopen = async (client: Client) => client.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId, expectedRevision: await revision(), confirmed: true, reason: 'Cancelled by mistake', notifyGuest: false });
    await cancel(near);
    await expect(reopen(near)).rejects.toThrow(ASK);
    expect(await opens(near, away)).toBe(false);
    // With "book" it is the same as confirming it: their own cancellation, and exactly that customer's phone.
    await expect(reopen(other)).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.patch(bookingId, { status: 'pending', customerId: away, customerLink: { source: 'auto', at: NOON, by: 'system:web' } }));
    await cancel(other);
    const alias = await t.run(ctx => ctx.db.insert('customers', { name: 'Alias', phone: '081 000 0002', phoneDigits: '0810000002', archivedAt: 1, mergedInto: customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await expect(reopen(other)).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.delete(alias));
    await reopen(other);
    expect(await opens(other, away)).toBe(true);
  });
});

describe('moving one\'s own booking to today', () => {
  async function made() {
    const base = await world();
    const { t, owner, person, propertyId, staffId, massage } = base;
    await t.run(async ctx => { await ctx.db.delete(base.stays.today); await ctx.db.patch(massage, { staffIds: [staffId] }); await ctx.db.patch(staffId, { workingHours: ALL_DAY }); });
    const slug = (await t.run(ctx => ctx.db.get(propertyId)))!.slug;
    const desk = await person('desk', ['book'], { role: 'manager' });
    const stay = (client: Client, guestPhone: string) => client.mutation(api.bookings.commands.createBooking.createBooking, { propertySlug: slug, checkIn: '2026-11-20', checkOut: '2026-11-21', guests: 1, guestName: 'Someone', guestPhone });
    const toToday = async (client: Client, bookingId: Id<'bookings'>) => {
      const row = (await client.query(api.bookings.admin.getForAdmin, { bookingId }))!;
      await client.mutation(api.bookings.commands.editBooking.editBooking, { bookingId, propertyId, checkIn: TODAY, checkOut: TOMORROW, guests: 1, guestName: row.guestName, guestPhone: row.guestPhone, expectedRevision: row.revision, notifyGuest: false });
    };
    const visit = async (client: Client) => (await client.mutation(api.services.commands.createAppointment.createAppointment, { serviceId: massage, staffId, start: resortDateTime('2026-11-20', '09:00'), guestName: 'Someone', guestPhone: '081 000 0002', historicalReason: 'Asked for it' } as never) as { appointmentId: Id<'appointments'> }).appointmentId;
    const visitToToday = async (client: Client, appointmentId: Id<'appointments'>) => client.mutation(api.services.commands.rescheduleAppointment.rescheduleAppointment, { appointmentId, expectedRevision: (await t.run(ctx => ctx.db.get(appointmentId)))!.revision ?? 0, staffId, start: resortDateTime(TODAY, '09:00'), historicalReason: 'Came today' });
    const opens = (client: Client) => client.query(api.pos.customers.getCustomer, { customerId: base.away }).then(Boolean, () => false);
    return { ...base, owner, desk, stay, toToday, visit, visitToToday, opens };
  }

  it('works for a stay without a customer, and for one with exactly that customer\'s phone', async () => {
    for (const phone of ['089 999 9999', '081 000 0002']) {
      const { t, desk, stay, toToday, away, opens } = await made(), id = await stay(desk, phone);
      expect((await t.run(ctx => ctx.db.get(id)))!.customerId).toBe(phone.endsWith('2') ? away : undefined);
      await toToday(desk, id);
      expect(await t.run(ctx => ctx.db.get(id))).toMatchObject({ checkIn: TODAY });
      // The same as making it for today.
      expect(await opens(desk)).toBe(phone.endsWith('2'));
    }
  });

  it('is refused for a stay someone else made, linked to someone the phone doesn\'t name, or without "book"', async () => {
    const { t, desk, owner, person, stay, toToday, away, opens } = await made();
    const theirs = await stay(owner, '089 999 9999');
    await expect(toToday(desk, theirs)).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.delete(theirs));
    const mine = await stay(desk, '089 999 9999');
    await t.run(ctx => ctx.db.patch(mine, { customerId: away, customerLink: { source: 'staff', at: NOON, by: 'owner@example.com' } }));
    await expect(toToday(desk, mine)).rejects.toThrow(ASK);
    const near = await person('near', [], { role: 'manager' });
    await t.run(ctx => ctx.db.patch(mine, { customerId: undefined, customerLink: undefined, createdBy: 'near@example.com' }));
    await expect(toToday(near, mine)).rejects.toThrow(ASK);
    // Their own, cancelled by someone else: moving is not bringing back.
    await t.run(ctx => ctx.db.patch(mine, { createdBy: 'desk@example.com', checkIn: TODAY, checkOut: TOMORROW, status: 'cancelled', cancelledBy: 'owner@example.com', cancelledAt: NOON }));
    await expect(desk.mutation(api.bookings.commands.reopenBooking.reopenBooking, { bookingId: mine, expectedRevision: 0, confirmed: true, reason: 'They came' })).rejects.toThrow(ASK);
    expect(await opens(desk)).toBe(false);
  });

  it('follows the same rule for a visit', async () => {
    const { t, desk, owner, visit, visitToToday, away, opens } = await made();
    const theirs = await visit(owner);
    await expect(visitToToday(desk, theirs)).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.delete(theirs));
    const mine = await visit(desk);
    await t.run(ctx => ctx.db.patch(mine, { attendeeId: away, guestPhone: '089 999 9999' }));
    await expect(visitToToday(desk, mine)).rejects.toThrow(ASK);
    await t.run(ctx => ctx.db.patch(mine, { attendeeId: undefined }));
    await visitToToday(desk, mine);
    expect(await t.run(ctx => ctx.db.get(mine))).toMatchObject({ start: resortDateTime(TODAY, '09:00') });
    expect(await opens(desk)).toBe(false);
  });
});

describe('what a guest answered and asked for', () => {
  const field = (key: string, visibility: 'standard' | 'restricted', stage: 'booking' | 'beforeService') => ({ key, label: key, type: 'text' as const, purpose: 'Example', subject: 'activity' as const, audience: ['desk' as const], required: false, stage, visibility, fulfillmentAudience: 'assigned' as const });
  it('shows the service answers to "care", the standard ones to "treat", and none to anyone else with a list', async () => {
    const { t, person, visits } = await world();
    const fields = [field('pressure', 'standard', 'booking'), field('condition', 'restricted', 'booking'), field('scent', 'standard', 'beforeService'), field('wound', 'restricted', 'beforeService')];
    await t.run(async ctx => { for (const appointmentId of Object.values(visits)) await ctx.db.insert('appointmentIntakeAnswers', { appointmentId, subject: 'activity', snapshot: { revision: '1', fields }, bookingAnswers: { pressure: 'Soft', condition: 'Private A' }, beforeServiceAnswers: { scent: 'Rose', wound: 'Private B' }, revision: 1 }); });
    const all = [['pressure', 'condition', 'scent', 'wound'], { pressure: 'Soft', condition: 'Private A' }, { scent: 'Rose', wound: 'Private B' }], standard = [['pressure', 'scent'], { pressure: 'Soft' }, { scent: 'Rose' }];
    const people: [string, CustomerPermission[] | undefined, unknown, unknown][] = [
      ['none', [], null, null], ['book', ['book', 'note', 'forms', 'money'], null, null], ['treat', ['treat'], standard, null], ['care', ['care'], all, null],
      ['treatAll', ['treat', 'openAll'], standard, standard], ['careAll', ['care', 'treat', 'openAll'], all, all], ['before', undefined, all, all],
    ];
    for (const [name, access, today, ahead] of people) {
      const client = await person(name, access, { role: 'manager' });
      const seen = async (appointmentId: Id<'appointments'>) => {
        const row = await client.query(api.services.intake.appointmentDetails, { appointmentId });
        return row && [row.snapshot.fields.map(({ key }) => key), row.bookingAnswers, row.beforeServiceAnswers];
      };
      expect([name, await seen(visits.today), await seen(visits.tomorrow)]).toEqual([name, today, ahead]);
      // Who may not read them may not write them either.
      const [revision, booking] = await t.run(async ctx => [(await ctx.db.query('appointmentIntakeAnswers').first())!.revision, (await ctx.db.get(visits.today))!.revision ?? 0]);
      const saved = await client.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: visits.today, expectedRevision: revision, expectedAppointmentRevision: booking, answers: { scent: 'Rose' } }).then(() => true, () => false);
      expect([name, saved]).toEqual([name, today !== null]);
      await t.run(async ctx => { const row = (await ctx.db.query('appointmentIntakeAnswers').first())!; await ctx.db.patch(row._id, { beforeServiceAnswers: { scent: 'Rose', wound: 'Private B' } }); });
    }
  });

  it('shows the answers to the person who does the service only with "care" or "treat"', async () => {
    const { t, person, visits, staffId } = await world();
    await t.run(ctx => insertAnswers(ctx, visits.today));
    for (const [name, access, answers] of [['forms', ['forms'], []], ['treat', ['treat'], ['Villa A']], ['care', ['care'], ['Villa A']], ['before', undefined, ['Villa A']]] as [string, CustomerPermission[] | undefined, string[]][]) {
      const client = await person(name, access);
      await t.run(async ctx => {
        for (const row of await ctx.db.query('serviceStaffIdentities').take(5)) await ctx.db.delete(row._id);
        await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier: `issuer|${name}` });
      });
      const work = await client.query(api.services.intake.assignedFulfillment, { appointmentId: visits.today });
      expect([name, work?.service, work?.answers.map(answer => answer.value)]).toEqual([name, 'Thai Massage', answers]);
    }
  });

  it('shows what they set in their own account: dietary with "care", the pillow and the occasion with "care" or "book"', async () => {
    const { t, person, owner, customerId } = await world();
    await t.run(ctx => ctx.db.insert('guestStayPreferences', { customerId, dietary: 'No nuts', pillow: 'firm', occasion: 'Birthday', messageLanguage: 'en', revision: 1, updatedAt: 5, updatedBy: 'guest' }));
    const all = { dietary: 'No nuts', pillow: 'firm', occasion: 'Birthday', messageLanguage: 'en' };
    for (const [name, access, preferences, hidden] of [['care', ['care'], all, undefined], ['book', ['book'], { ...all, dietary: null }, ['dietary']], ['owner', undefined, all, undefined]] as [string, CustomerPermission[] | undefined, object, string[] | undefined][]) {
      const read = await (access ? await person(name, access, { role: 'manager' }) : owner).query(api.pos.guestProfileOptions.forCustomer, { customerId });
      expect([name, read.preferences, read.hidden]).toEqual([name, expect.objectContaining(preferences), hidden]);
      expect(JSON.stringify(read).includes('No nuts')).toBe(!hidden);
    }
    for (const access of [[], ['treat', 'note', 'money', 'openAll']] as CustomerPermission[][]) {
      await expect((await person(`no${access.length}`, access, { role: 'manager' })).query(api.pos.guestProfileOptions.forCustomer, { customerId })).rejects.toThrow('Not authorized');
    }
  });
});

describe('a visit that goes on past midnight', () => {
  it('stays in reach until it is finished, at most 12 hours after its start', async () => {
    const { t, person, away, appointment } = await world();
    const late = await appointment({ customerId: away, date: '2026-11-09', time: '23:00', status: 'in_service' });
    const care = await person('care', ['care', 'book']);
    const seen = async () => ({
      opens: await care.query(api.pos.customers.getCustomer, { customerId: away }).then(Boolean, () => false),
      listed: (await care.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: PAGE })).page.some(row => row.name === 'Away Example'),
      found: (await care.query(api.pos.customers.listCustomers, { query: 'Away', archived: false, today: TODAY, paginationOpts: PAGE })).page.length === 1,
    });
    const set = (status: Doc<'appointments'>['status']) => t.run(ctx => ctx.db.patch(late, { status }));
    const [yes, no] = [{ opens: true, listed: true, found: true }, { opens: false, listed: false, found: false }];
    for (const [time, open] of [['00:30', yes], ['10:59', yes], ['11:00', no], ['12:00', no]] as const) {
      vi.setSystemTime(resortDateTime(TODAY, time));
      expect([time, await seen()]).toEqual([time, open]);
    }
    vi.setSystemTime(resortDateTime(TODAY, '00:30'));
    for (const status of ['booked', 'arrived', 'completed', 'cancelled'] as const) { await set(status); expect([status, await seen()]).toEqual([status, no]); }
  });
});

describe('the customer on an open bill', () => {
  it('is taken off or replaced only within reach, or on a bill that person opened today', async () => {
    const { t, person, away, customerId, owner } = await world();
    const till = await person('till', TILL), all = await person('all', [...TILL, 'openAll']), before = await person('before');
    const bill = async (payer: Id<'customers'>, by?: string, at = NOON) => {
      const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { customerId: payer, item: { kind: 'extra', name: 'Airport car', price: 50_000 } });
      if (by) await t.run(ctx => ctx.db.patch(orderId!, { createdBy: by, createdAt: at }));
      return orderId!;
    };
    const unlink = (client: Client, orderId: Id<'orders'>) => client.mutation(api.pos.commands.unlinkCustomer.unlinkCustomer, { orderId });
    const replace = (client: Client, orderId: Id<'orders'>) => client.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
    for (const change of [unlink, replace]) {
      for (const orderId of [await bill(away), await bill(away, 'till@example.com', NOON - 86_400_000)]) {
        await expect(change(till, orderId)).rejects.toThrow(ASK);
        expect(await t.run(ctx => ctx.db.get(orderId))).toMatchObject({ customerId: away });
      }
      await change(till, await bill(away, 'till@example.com'));
      for (const client of [all, before]) await change(client, await bill(away));
    }
    await unlink(till, await bill(customerId));
    // Nobody on the bill yet: linking someone in reach is what it was.
    const { orderId } = await owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name: 'Airport car', price: 50_000 } });
    await replace(till, orderId!);
  });
});

describe('Marketing kept beside a list', () => {
  it('has no sales, spend or statement without "money", and is what it was for everyone else', async () => {
    const { t, person, owner } = await world();
    const grant = async (name: string, role: 'viewer' | 'manager' | 'finance') => t.run(ctx => ctx.db.insert('marketingGrants', { email: `${name}@example.com`, tokenIdentifier: `issuer|${name}`, role, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const campaignId = await t.run(ctx => ctx.db.insert('marketingCampaigns', { name: 'Example', source: 'example', medium: 'social', status: 'active', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }));
    const reads: [string, (client: Client) => Promise<unknown>][] = [
      ['sales report', client => client.query(api.marketing.report.getReport, { from: '2026-11-01', to: '2026-11-30', basis: 'cash' })],
      ['spend', client => client.query(api.marketing.report.listSpend, { campaignId })],
      ['referral credits', client => client.query(api.marketing.affiliates.listCredits, {})],
      ['referral ledger', client => client.query(api.marketing.referralLedger.list, { stage: 'review' })],
      ['programme money', client => client.query(api.marketing.program.current, {})],
      ['programme overview', client => client.query(api.marketing.affiliateOverview.overview, { month: '2026-11' })],
    ];
    /** Which of them turn this person away for their access; any other answer is past that check. */
    const closed = async (client: Client) => (await Promise.all(reads.map(async ([name, read]) => { try { await read(client); return []; } catch (error) { if (/Not authorized/.test(String(error))) return [name]; throw error; } }))).flat();
    const names = reads.map(([name]) => name);
    for (const role of ['viewer', 'manager', 'finance'] as const) {
      const [care, till, before, alone] = [`care-${role}`, `till-${role}`, `before-${role}`, `alone-${role}`];
      const clients = { care: await person(care, ['care', 'openAll']), till: await person(till, ['money', 'openAll']), before: await person(before), alone: t.withIdentity({ email: `${alone}@example.com`, tokenIdentifier: `issuer|${alone}`, emailVerified: true }) as Client };
      for (const name of [care, till, before, alone]) await grant(name, role);
      expect([role, await closed(clients.care)]).toEqual([role, names]);
      const today = await closed(clients.before);
      expect(today).not.toContain('sales report');
      for (const same of [clients.till, clients.alone]) expect([role, await closed(same)]).toEqual([role, today]);
      // Campaigns and links are theirs as before.
      expect(await clients.care.query(api.marketing.queries.listCampaigns, {})).toHaveLength(1);
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'false');
      expect(await closed(clients.care)).toEqual(names);
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    }
    expect(await closed(owner)).toEqual([]);
  });
});

describe('a customer being erased', () => {
  it('is in no list, search, suggestion, preview or count, nor is any profile merged into theirs', async () => {
    const { t, owner, person, customerId, visits, stays } = await world();
    // Their visit of today hangs on a profile that was merged into the kept one, and only that one is marked.
    const alias = await t.run(async ctx => {
      const id = await ctx.db.insert('customers', { name: 'Example Alias', phone: '081 000 0003', phoneDigits: '0810000003', mergedInto: customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.patch(visits.today, { attendeeId: id });
      await ctx.db.patch(stays.today, { customerId: id, guestName: 'Example Alias' });
      return id;
    });
    const care = await person('care', ['care', 'book']), till = await person('till', [...TILL, 'openAll']), everyone: Record<string, Client> = { owner, care, till };
    const found = async (client: Client) => {
      const rows = [
        ...(await client.query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: PAGE })).page,
        ...(await client.query(api.pos.customers.listCustomers, { query: 'Example', archived: false, today: TODAY, paginationOpts: PAGE })).page,
        ...(await client.query(api.pos.customerSearch.customerSuggest, { query: 'Example' })).customers,
        ...(await client.query(api.pos.customers.contactMatches, { phone: '081 000 0001', email: 'customer@example.com' })),
        ...(client === care ? [] : [
          ...await client.query(api.pos.customers.searchCustomers, { query: 'Example' }),
          ...(await client.query(api.pos.customers.browseCustomers, { query: 'Example', archived: false, paginationOpts: PAGE })).page,
          await client.query(api.pos.customers.customerQuickView, { customerId, today: TODAY }).catch(() => null),
        ]),
      ];
      return rows.filter(row => /Example (Customer|Alias)/.test(JSON.stringify(row))).length;
    };
    const counts = async () => Object.fromEntries(await Promise.all(Object.entries(everyone).map(async ([name, client]) => [name, await found(client)] as const)));
    const before = await counts();
    // Every one of the places finds them first: four for someone without the till, seven with it.
    expect(before).toEqual({ owner: expect.any(Number), care: 4, till: expect.any(Number) });
    expect(Math.min(before.owner, before.till)).toBeGreaterThanOrEqual(7);
    for (const marked of [customerId, alias]) {
      await t.run(ctx => ctx.db.patch(marked, { erasingAt: NOON }));
      expect(await counts()).toEqual({ owner: 0, care: 0, till: 0 });
      for (const [name, client] of Object.entries(everyone)) {
        for (const id of [customerId, alias]) expect([name, await client.query(api.pos.customers.getCustomer, { customerId: id }).catch(() => null)]).toEqual([name, null]);
      }
      await t.run(ctx => ctx.db.patch(marked, { erasingAt: undefined }));
    }
    expect(await counts()).toEqual(before);
  });

  it('still answers everyone, without them, while more than 200 people are being erased', async () => {
    const { t, person, owner, customerId, away } = await world();
    const alias = await t.run(async ctx => {
      for (let i = 0; i < 205; i++) await ctx.db.insert('customers', { name: `Leaving ${i}`, archivedAt: 1, erasingAt: 1, createdBy: 'test', createdAt: 1, updatedAt: 1 });
      await ctx.db.insert('customers', { name: 'Staying Example', phone: '081 000 0003', phoneDigits: '0810000003', phoneLast4: '0003', createdBy: 'test', createdAt: 1, updatedAt: 1 });
      return await ctx.db.insert('customers', { name: 'Example Alias', archivedAt: 1, mergedInto: customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 });
    });
    const before = await person('before', undefined, { role: 'manager' }), near = await person('near', ['book', 'care', 'money', 'refund']);
    const names = (rows: readonly { name: string }[]) => rows.map(row => row.name).sort();
    /** Who these three find by name. Without a list, suggestions and the directory are for company-wide staff. */
    const found = async (client: Client) => [
      names(await client.query(api.pos.customers.searchCustomers, { query: 'Example' })),
      ...(client === before ? [] : [names((await client.query(api.pos.customerSearch.customerSuggest, { query: 'Example' })).customers)]),
      ...(client === owner ? [names((await client.query(api.pos.customers.browseCustomers, { query: 'Example', archived: false, paginationOpts: PAGE })).page)] : []),
    ];
    const all = (client: Client, ...people: string[]) => Array(client === owner ? 3 : client === near ? 2 : 1).fill(people);
    for (const client of [owner, before]) expect(await found(client)).toEqual(all(client, 'Away Example', 'Example Customer', 'Staying Example'));
    expect(await found(near)).toEqual(all(near, 'Example Customer'));
    // One of them, and one whose merged profile is marked: gone for everyone, and the rest still answers.
    await t.run(async ctx => { await ctx.db.patch(away, { erasingAt: 1 }); await ctx.db.patch(alias, { erasingAt: 1 }); });
    for (const client of [owner, before]) expect(await found(client)).toEqual(all(client, 'Staying Example'));
    expect(await found(near)).toEqual(all(near));
    expect((await owner.query(api.bookings.admin.findGuests, { phone: '081 000 0002' })).length).toBe(0);
    expect((await owner.query(api.pos.sourceReads.listAttachable, { query: 'Guest' })).map(row => row.id)).toEqual([]);
    expect(await owner.query(api.pos.customers.getCustomer, { customerId: away })).toBeNull();
  });

  it('leaves the queues, the counts and the suggestions of stays, bills and chats too', async () => {
    const { t, owner, away, visits, stays } = await world();
    await t.run(async ctx => {
      const tagId = await ctx.db.insert('customerTags', { name: 'Example tag', nameKey: 'example tag', color: 'grey', customers: 1, createdBy: 'test', createdAt: 1 });
      await ctx.db.insert('customerTagLinks', { customerId: away, tagId, addedBy: 'test', addedAt: 1 });
      await ctx.db.insert('customerChase', { customerId: away, active: true, stale: false, computedAt: 1, partial: false, balance: 100_000, bills: 1, balanceFrom: TODAY, balanceDue: TODAY, opsDue: TODAY, due: TODAY, expiring: 0, followUps: 0 } as never);
      // A stay nobody linked, with the same phone.
      await ctx.db.patch(await insertStay(ctx), { guestPhone: '081 000 0002', guestPhoneDigits: '0810000002', guestName: 'Away Example', customerId: undefined, status: 'completed' });
    });
    async function insertStay(ctx: MutationCtx) {
      const stay = Object.fromEntries(Object.entries((await ctx.db.get(stays.ahead))!).filter(([key]) => !key.startsWith('_'))) as WithoutSystemFields<Doc<'bookings'>>;
      return await ctx.db.insert('bookings', { ...stay, checkIn: '2026-10-01', checkOut: '2026-10-03', confirmationCode: 'LOOSE-1' });
    }
    const seen = async () => ({
      chase: (await owner.query(api.pos.customerFollowUps.chaseQueue, { filter: 'all', today: TODAY, paginationOpts: PAGE })).page.length,
      due: (await owner.query(api.pos.customerFollowUps.chaseDueCount, { today: TODAY })).count,
      tagged: (await owner.query(api.pos.customerTags.listTags, {})).map(tag => tag.customers),
      guests: (await owner.query(api.bookings.admin.findGuests, { phone: '081 000 0002' })).length,
      bills: (await owner.query(api.pos.sourceReads.listAttachable, { query: 'Guest' })).map(row => row.id).sort(),
    });
    const before = await seen();
    expect(before).toEqual({ chase: 1, due: 1, tagged: [1], guests: 1, bills: [visits.today, visits.tomorrow, stays.today, stays.ahead].sort() });
    await t.run(ctx => ctx.db.patch(away, { erasingAt: NOON }));
    expect(await seen()).toEqual({ chase: 0, due: 0, tagged: [0], guests: 0, bills: [visits.today, stays.today].sort() });
    // Nothing new is linked to them either.
    const none = { customerId: null, source: null, review: false } as const;
    const loose = (await t.run(ctx => ctx.db.query('bookings').collect())).find(row => row.confirmationCode === 'LOOSE-1')!;
    await expect(owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: loose._id, customerId: away, expected: none })).rejects.toThrow('Customer not found');
  });
});

describe('a day with more than 500 appointments', () => {
  it('says there are more people, and finds anyone of them by name', async () => {
    const { t, person, massage, staffId } = await world();
    await t.run(async ctx => {
      for (let i = 0; i < 520; i++) {
        const attendeeId = i < 5 || i === 515 ? await ctx.db.insert('customers', { name: i === 515 ? 'Last Example' : `Guest ${i}`, createdBy: 'test', createdAt: 1, updatedAt: 1 }) : undefined;
        await insertFixture(ctx, 'appointments', { ...(attendeeId ? { attendeeId } : {}), serviceId: massage, staffId, start: NOON - 1000 + i, end: NOON + i, blockedUntil: NOON + i, guestName: 'Guest', guestPhone: '', price: 1, currency: 'THB', status: 'booked', paymentStatus: 'unpaid', source: 'admin', confirmationCode: 'V', accessToken: 'v', createdAt: 1 });
      }
    });
    const care = await person('care', ['care']);
    const list = (query: string) => care.query(api.pos.customers.listCustomers, { query, archived: false, today: TODAY, paginationOpts: PAGE });
    const all = await list('');
    expect(all).toMatchObject({ moreToday: true });
    expect(all.page.map(row => row.name)).not.toContain('Last Example');
    expect((await list('Last')).page.map(row => row.name)).toEqual(['Last Example']);
    expect((await care.query(api.pos.customerSearch.customerSuggest, { query: 'Last' })).customers.map(row => row.name)).toEqual(['Last Example']);
    // Still only people of today: someone else's name finds nobody.
    expect((await list('Away')).page).toEqual([]);
    expect(await care.query(api.pos.customers.getCustomer, { customerId: (await list('Last')).page[0]._id })).toMatchObject({ name: 'Last Example' });
  });
  it('says nothing on an ordinary day', async () => {
    const { person } = await world();
    expect(await (await person('care', ['care'])).query(api.pos.customers.listCustomers, { query: '', archived: false, today: TODAY, paginationOpts: PAGE })).not.toHaveProperty('moreToday');
  });
});
