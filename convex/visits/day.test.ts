// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { TransactionMetricsTracker } from 'convex-test/dist/transactionMetrics.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { addDays } from '../shared/dates';
import { HEALTH_CONSENT_VERSION } from '../shared/healthConsent';
import { resortDateTime } from '../shared/time';
import { sendingOn } from '../testing/appointments.test-support';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { seedTestBranch } from '../testing/staff.test-support';

// Vite names this folder's own files './x.ts'; convex-test looks every one up from one root.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED']) vi.stubEnv(name, 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const EVERY_DAY = Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '09:00', end: '18:00' }));
const day = api.visits.day;
const THERAPIST = ['care', 'treat', 'note'] as const;
const DESK = ['care', 'book', 'money'] as const;

async function setup() {
  const world = await visitWorld(modules);
  const second = await world.t.run(async ctx => {
    await ctx.db.patch(world.staffId, { workingHours: EVERY_DAY });
    const id = await ctx.db.insert('staff', { name: 'Second Therapist', role: 'Therapist', color: '#abc', workingHours: EVERY_DAY, breaks: [], status: 'active', createdAt: 1, updatedAt: 1 });
    await ctx.db.patch(world.massage, { staffIds: [world.staffId, id] });
    return id;
  });
  const customer = (name: string, phone: string) => world.t.run(ctx => ctx.db.insert('customers', {
    name, phone, phoneDigits: phone.replace(/\D/g, ''), createdBy: 'test', createdAt: 1, updatedAt: 1,
  }));
  const list = (who: typeof world.owner, source: 'appointments' | 'stays' = 'appointments') => who.query(day.list, { source, limit: 200 });
  return { ...world, second, customer, list };
}
type World = Awaited<ReturnType<typeof setup>>;
const appointmentOf = (world: World, id: Id<'appointments'>) => world.t.run(async ctx => (await ctx.db.get(id))!);
const warn = (world: World, customerId: Id<'customers'>, rule?: 'hold' | 'gentle') => world.t.run(ctx => ctx.db.insert('customerWarnings', {
  customerId, text: 'Words', sensitivity: 'care', source: { kind: 'manual' }, ...(rule ? { rule } : {}), from: TODAY, open: true, revision: 1, operationKey: `w${rule}${customerId}`, by: 'x', at: NOON,
}));

describe('list', () => {
  it('groups today\'s visits with their step, whose turn it is and warnings, only for people who may', async () => {
    const world = await setup();
    const running = await world.appointment({ customerId: world.customerId, time: '11:00', status: 'in_service' });
    const here = await world.appointment({ customerId: await world.customer('Here Example', '0820000002'), time: '13:00', status: 'arrived' });
    await world.appointment({ time: '15:00' });
    await world.appointment({ time: '16:00', status: 'cancelled' });
    await world.appointment({ date: addDays(TODAY, 1) });
    await warn(world, world.customerId);
    const desk = await world.person('desk', [...DESK]), therapist = await world.person('therapist', [...THERAPIST]);
    const seen = await world.list(desk);
    expect(seen.rows.map(row => [row.group, row.step?.label])).toEqual([['inProgress', 'Massage'], ['here', 'Body map'], ['coming', 'Arrived']]);
    expect(seen).toMatchObject({ date: TODAY, count: 3, more: false });
    // The desk books people in; the therapist does the body map.
    expect(seen.rows.map(row => row.myTurn)).toEqual([false, false, true]);
    expect((await world.list(therapist)).rows.map(row => row.myTurn)).toEqual([true, true, false]);
    expect(seen.rows.map(row => row.warnings)).toEqual([1, 0, 0]);
    expect(seen.rows.map(row => row.toPay)).toEqual([true, true, true]);
    expect((await world.list(therapist)).rows[0].toPay).toBeUndefined();
    const noCare = await world.list(await world.person('keys', ['book']));
    expect(noCare.rows.every(row => row.warnings === undefined)).toBe(true);
    expect(seen.rows[0].visit).toBe(`a_${running}`);
    expect(seen.rows[1].visit).toBe(`a_${here}`);
  });

  it('keeps a held treatment from being anyone\'s turn', async () => {
    const world = await setup();
    await world.appointment({ customerId: world.customerId, status: 'arrived' });
    const visit = (await world.list(world.owner)).rows[0];
    await world.t.run(ctx => ctx.db.insert('visits', {
      appointmentId: visit.visit.slice(2) as Id<'appointments'>, serviceId: world.massage, date: TODAY, customerId: world.customerId, activityKey: 'massage', activityRevision: 0, forms: [],
      steps: [{ id: 'body', state: 'done', by: 'x@example.com', at: NOON }], revision: 1, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
    }));
    const therapist = await world.person('therapist', [...THERAPIST]);
    expect((await world.list(therapist)).rows[0]).toMatchObject({ step: { id: 'run' }, myTurn: true });
    await warn(world, world.customerId, 'hold');
    expect((await world.list(therapist)).rows[0]).toMatchObject({ step: { id: 'run' }, myTurn: false });
  });

  it('marks the visits booked with this login\'s own staff member', async () => {
    const world = await setup();
    await world.appointment({ status: 'arrived' });
    await world.person('therapist', [...THERAPIST]);
    await world.t.run(ctx => ctx.db.insert('serviceStaffIdentities', { staffId: world.staffId, tokenIdentifier: 'issuer|therapist' }));
    const therapist = world.t.withIdentity({ email: 'therapist@example.com', emailVerified: true, tokenIdentifier: 'issuer|therapist' });
    expect((await world.list(therapist)).rows[0].yours).toBe(true);
    expect((await world.list(world.owner)).rows[0].yours).toBe(false);
  });

  it('asks for the switch, a list and this branch; with the page off refuses', async () => {
    const world = await setup();
    await world.appointment({ customerId: world.customerId });
    await expect(world.list(await world.person('nobody'))).rejects.toThrow('Not authorized');
    await expect(world.list(await world.person('empty', []))).rejects.toThrow('Not authorized');
    const elsewhere = await world.t.run(ctx => seedTestBranch(ctx, 'second'));
    const away = await world.person('away', [...DESK], { branchIds: [elsewhere] });
    expect((await world.list(away)).rows).toEqual([]);
    expect(await away.query(day.next, {})).toBeNull();
    await expect(world.owner.query(day.list, { source: 'appointments', limit: 1001 })).rejects.toThrow('1 to 1000');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(world.list(world.owner)).rejects.toThrow('switched off');
    await expect(world.owner.query(day.next, {})).rejects.toThrow('switched off');
  });

  it('leaves out someone being erased, and names a merged profile by the kept one', async () => {
    const world = await setup();
    const alias = await world.t.run(ctx => ctx.db.insert('customers', { name: 'Old Name', mergedInto: world.customerId, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    await world.appointment({ customerId: alias });
    expect((await world.list(world.owner)).rows[0]).toMatchObject({ name: 'Example Customer', customerId: world.customerId });
    await world.t.run(ctx => ctx.db.patch(alias, { erasingAt: 1 }));
    expect((await world.list(world.owner)).rows).toEqual([]);
  });

  it('lists stays covering today, and turns over at midnight', async () => {
    const world = await setup();
    await world.stay(addDays(TODAY, -1), TODAY, { customerId: world.customerId });
    await world.stay(addDays(TODAY, 1), addDays(TODAY, 2));
    await world.appointment({ time: '23:00' });
    expect((await world.list(world.owner, 'stays')).rows.map(row => [row.kind, row.what, row.group])).toEqual([['stay', 'Stay, 1 night', 'coming']]);
    expect((await world.list(world.owner)).rows).toHaveLength(1);
    vi.setSystemTime(resortDateTime(addDays(TODAY, 1), '00:00'));
    expect((await world.list(world.owner)).rows).toEqual([]);
    expect((await world.list(world.owner, 'stays')).rows.map(row => row.name)).toEqual(['Guest']);
  });

  /** Prints what the handoff reports: documents one list reads with this many visits, each their own customer. */
  it.each([20, 60, 200])('reads %i visits without a read per row for shared records', async count => {
    const world = await setup();
    for (let index = 0; index < count; index++) {
      const customerId = await world.customer(`Customer ${index}`, `08${String(index).padStart(8, '0')}`);
      await world.appointment({ customerId, time: `${String(8 + index % 12).padStart(2, '0')}:00` });
    }
    const reads = vi.spyOn(TransactionMetricsTracker.prototype, 'trackRead');
    const answer = await world.list(world.owner);
    console.info(`day:list, ${count} visits: ${reads.mock.calls.length} documents`);
    expect(answer.rows).toHaveLength(count);
    // Appointment, customer and the few shared records; nothing grows faster than the visits.
    expect(reads.mock.calls.length).toBeLessThanOrEqual(3 * count + 20);
    reads.mockRestore();
  });
});

describe('an online stay nobody paid', () => {
  async function typed() {
    const world = await setup();
    const bookingId = await world.stay(TODAY, addDays(TODAY, 2), { customerId: world.customerId });
    await world.t.run(ctx => ctx.db.patch(bookingId, { status: 'pending', source: 'web' }));
    await warn(world, world.customerId);
    return { ...world, bookingId };
  }

  it('shows only the typed name, with no customer and no warnings, until something opens them', async () => {
    const world = await typed();
    const cashier = await world.person('cashier', ['care']), all = await world.person('all', ['care', 'book', 'openAll']);
    const seen = await world.list(cashier, 'stays');
    expect(seen).toMatchObject({ count: 1, rows: [{ name: 'Guest', customerId: null, unconfirmed: true }] });
    expect(seen.rows[0].warnings).toBeUndefined();
    expect(JSON.stringify(seen)).not.toContain('Example Customer');
    for (const who of [cashier, await world.person('desk', [...DESK])]) {
      expect(JSON.stringify(await who.query(day.next, {}))).not.toContain('Example Customer');
    }
    expect((await world.list(all, 'stays')).rows[0]).toMatchObject({ name: 'Example Customer', customerId: world.customerId, warnings: 1 });
    await world.t.run(ctx => ctx.db.patch(world.bookingId, { status: 'confirmed' }));
    expect((await world.list(cashier, 'stays')).rows[0]).toMatchObject({ name: 'Example Customer', customerId: world.customerId, warnings: 1 });
  });

  it('names the customer when another visit of today opens them', async () => {
    const world = await typed();
    await world.appointment({ customerId: world.customerId });
    const row = (await world.list(await world.person('cashier', ['care']), 'stays')).rows[0];
    expect(row).toMatchObject({ name: 'Example Customer', customerId: world.customerId });
    expect(row.unconfirmed).toBeUndefined();
  });
});

describe('more than a page', () => {
  it('gives a cancelled booking no place, says there is more, and reaches the rest', async () => {
    const world = await setup();
    for (const status of ['cancelled', 'no_show', 'cancelled', 'booked', 'booked'] as const) await world.appointment({ status });
    const page = (limit: number) => world.owner.query(day.list, { source: 'appointments', limit });
    expect(await page(2)).toMatchObject({ count: 2, more: false });
    expect(await page(1)).toMatchObject({ count: 1, more: true });
  });

  it('finds the next customer past the first 200', async () => {
    const world = await setup();
    for (let n = 0; n < 201; n++) await world.appointment({ time: '09:00' });
    const waiting = await world.appointment({ time: '17:00', status: 'arrived' });
    const therapist = await world.person('therapist', [...THERAPIST]);
    expect((await therapist.query(day.next, {}))?.visit).toBe(`a_${waiting}`);
    expect(await world.list(therapist)).toMatchObject({ count: 200, more: true });
    expect(await therapist.query(day.list, { source: 'appointments', limit: 400 })).toMatchObject({ count: 202, more: false });
  });

  it('keeps a visit still in service after midnight on the list, and drops a finished one', async () => {
    const world = await setup();
    const running = await world.appointment({ customerId: world.customerId, time: '23:00', status: 'in_service' });
    await world.appointment({ time: '23:00', status: 'completed' });
    vi.setSystemTime(resortDateTime(addDays(TODAY, 1), '00:30'));
    expect((await world.list(world.owner)).rows.map(row => [row.visit, row.group])).toEqual([[`a_${running}`, 'inProgress']]);
    vi.setSystemTime(resortDateTime(addDays(TODAY, 1), '11:30'));
    expect((await world.list(world.owner)).rows).toEqual([]);
  });
});

describe('next', () => {
  it('offers who is waiting for this person, never one being treated or begun by a colleague', async () => {
    const world = await setup();
    const running = await world.appointment({ time: '10:00', status: 'in_service' });
    const first = await world.appointment({ time: '12:00', status: 'arrived' });
    const second = await world.appointment({ time: '13:00', status: 'arrived' });
    const therapist = await world.person('therapist', [...THERAPIST]);
    expect((await therapist.query(day.next, {}))?.visit).toBe(`a_${first}`);
    expect((await therapist.query(day.next, { after: `a_${first}` }))?.visit).toBe(`a_${second}`);
    await world.t.run(ctx => ctx.db.patch(first, { status: 'in_service' }));
    expect((await therapist.query(day.next, {}))?.visit).toBe(`a_${second}`);
    await world.t.run(ctx => ctx.db.insert('visits', {
      appointmentId: second, serviceId: world.massage, date: TODAY, activityKey: 'massage', activityRevision: 0, forms: [],
      steps: [{ id: 'body', state: 'done', by: 'colleague@example.com', at: NOON }], revision: 1, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
    }));
    expect(await therapist.query(day.next, {})).toBeNull();
    expect(running).toBeDefined();
  });
});

describe('contact', () => {
  it('gives the ways on file only with book and reach, and changes them by the revision', async () => {
    const world = await setup();
    await world.appointment({ customerId: world.customerId });
    const desk = await world.person('desk', [...DESK]);
    expect(await desk.query(day.contact, { customerId: world.customerId })).toMatchObject({ phone: '081 000 0001', revision: 0, lineUrl: null, whatsappUrl: 'https://wa.me/66810000001' });
    await expect((await world.person('therapist', [...THERAPIST])).query(day.contact, { customerId: world.customerId })).rejects.toThrow('Not authorized');
    const away = await world.customer('Away Example', '0830000003');
    await expect(desk.query(day.contact, { customerId: away })).rejects.toThrow('isn\'t open to you');
    await expect(desk.mutation(day.updateContact, { customerId: away, expectedRevision: 0, phone: '0840000004' })).rejects.toThrow('isn\'t open to you');

    const change = { customerId: world.customerId, expectedRevision: 0, phone: '084 000 0004' };
    expect(await desk.mutation(day.updateContact, change)).toEqual({ kind: 'saved', revision: 1 });
    // Sent again: nothing changes.
    expect(await desk.mutation(day.updateContact, change)).toEqual({ kind: 'saved', revision: 1 });
    await expect(desk.mutation(day.updateContact, { ...change, phone: '0850000005' })).rejects.toThrow('changed');
    expect(await desk.mutation(day.updateContact, { customerId: world.customerId, expectedRevision: 1, email: null })).toEqual({ kind: 'saved', revision: 2 });
    expect(await world.t.run(ctx => ctx.db.get(world.customerId))).toMatchObject({ name: 'Example Customer', phone: '084 000 0004', phoneDigits: '0840000004' });
  });

  it('refuses another customer\'s phone without saying whose, and counts those tries', async () => {
    const world = await setup();
    await world.appointment({ customerId: world.customerId });
    await world.customer('Other Example', '0830000003');
    const desk = await world.person('desk', [...DESK]);
    for (let n = 0; n < 5; n++) expect(await desk.mutation(day.updateContact, { customerId: world.customerId, expectedRevision: 0, phone: '0830000003' })).toEqual({ kind: 'taken' });
    expect(await desk.mutation(day.updateContact, { customerId: world.customerId, expectedRevision: 0, phone: '0899999999' })).toMatchObject({ kind: 'limited' });
    expect((await world.t.run(ctx => ctx.db.get(world.customerId)))!.phone).toBe('081 000 0001');
  });
});

describe('book next', () => {
  const tomorrow = addDays(TODAY, 1);
  async function booking() {
    const world = await setup();
    await world.appointment({ customerId: world.customerId, status: 'completed', time: '09:00' });
    const desk = await world.person('desk', [...DESK]);
    const free = await desk.query(day.freeTimes, { serviceId: world.massage, date: tomorrow, preferStaffId: world.second });
    const book = (who = desk, more: Partial<{ start: number; staffId: Id<'staff'> }> = {}) => who.mutation(day.bookNext, {
      customerId: world.customerId, serviceId: world.massage, staffId: world.staffId, start: resortDateTime(tomorrow, '10:00'), ...more,
    });
    return { ...world, desk, free, book };
  }

  it('offers the roster\'s free starts with the same therapist first, and what was booked last', async () => {
    const world = await booking();
    expect(world.free[0]).toMatchObject({ start: resortDateTime(tomorrow, '09:00') });
    expect(world.free[0].staff.map(person => person.name)).toEqual(['Second Therapist', 'Example Therapist']);
    expect(world.free[world.free.length - 1].start).toBeLessThan(resortDateTime(tomorrow, '18:00'));
    const options = await world.desk.query(day.bookOptions, { customerId: world.customerId });
    expect(options.again).toEqual({ serviceId: world.massage, durationMin: null, staffId: world.staffId });
    expect(options.coming).toEqual([]);
    await expect(world.desk.query(day.freeTimes, { serviceId: world.massage, date: addDays(TODAY, -1) })).rejects.toThrow('today to a year');
    await expect((await world.person('therapist', [...THERAPIST])).query(day.bookOptions, { customerId: world.customerId })).rejects.toThrow('Not authorized');
    // Today's free times are only the coming ones.
    expect((await world.desk.query(day.freeTimes, { serviceId: world.massage, date: TODAY }))[0].start).toBeGreaterThanOrEqual(NOON);
  });

  it('never picks a service they did not have, and leaves the therapist open when theirs no longer does it', async () => {
    const world = await booking();
    const options = () => world.desk.query(day.bookOptions, { customerId: world.customerId });
    await world.t.run(ctx => ctx.db.patch(world.massage, { staffIds: [world.second] }));
    expect((await options()).again).toMatchObject({ serviceId: world.massage, staffId: null });
    await world.t.run(ctx => ctx.db.patch(world.massage, { status: 'archived' }));
    expect(await options()).toMatchObject({ again: null, extras: [] });
  });

  it('keeps the extras still sold, books them, fits the time, and shows prices only with money', async () => {
    const world = await booking();
    const addOn = (name: string, status: 'active' | 'archived') => world.t.run(ctx => ctx.db.insert('serviceAddOns', {
      name, durationMin: 30, price: 500, currency: 'THB', categories: [], serviceIds: [world.massage], status, createdAt: 1, updatedAt: 1,
    }));
    const sold = await addOn('Extra one', 'active'), gone = await addOn('Extra two', 'archived');
    await world.t.run(async ctx => {
      const last = (await ctx.db.query('appointments').collect())[0];
      await ctx.db.patch(last._id, { addOns: [sold, gone].map(addOnId => ({ addOnId, name: 'x', price: 1, minutes: 30 })) });
    });
    const paid = await world.desk.query(day.bookOptions, { customerId: world.customerId });
    expect(paid.extras).toEqual([{ id: sold, name: 'Extra one', minutes: 30, price: 500 }]);
    expect(paid.services[0].durations[0]).toMatchObject({ minutes: 60, price: 1000 });
    const unpaid = await (await world.person('booker', ['book'])).query(day.bookOptions, { customerId: world.customerId });
    expect(unpaid.extras).toEqual([{ id: sold, name: 'Extra one', minutes: 30 }]);
    expect(unpaid.services[0].durations[0]).toEqual({ minutes: 60 });

    const times = (extraMin: number) => world.desk.query(day.freeTimes, { serviceId: world.massage, date: tomorrow, extraMin });
    const latest = async (extraMin: number) => Math.max(...(await times(extraMin)).map(slot => slot.start));
    expect(await latest(30)).toBeLessThan(await latest(0));
    await expect(times(-1)).rejects.toThrow('extras again');
    const made = await world.desk.mutation(day.bookNext, { customerId: world.customerId, serviceId: world.massage, staffId: world.staffId, start: resortDateTime(tomorrow, '10:00'), addOnIds: [sold] });
    expect((await appointmentOf(world, made.appointmentId)).addOns).toMatchObject([{ addOnId: sold }]);
    expect((await world.desk.query(day.bookOptions, { customerId: world.customerId })).coming).toMatchObject([{ durationMin: 60, extraMin: 30 }]);
  });

  it('books for the customer once, and two people taking one time give one booking', async () => {
    const world = await booking();
    const first = await world.book();
    expect(await appointmentOf(world, first.appointmentId)).toMatchObject({ attendeeId: world.customerId, staffId: world.staffId, status: 'booked', guestName: 'Example Customer', guestPhone: '081 000 0001' });
    expect(await world.book()).toEqual(first);
    const other = await world.customer('Other Example', '0830000003');
    await world.appointment({ customerId: other, time: '08:00' });
    await expect(world.desk.mutation(day.bookNext, { customerId: other, serviceId: world.massage, staffId: world.staffId, start: resortDateTime(tomorrow, '10:00') })).rejects.toThrow('just taken');
    const free = await world.desk.query(day.freeTimes, { serviceId: world.massage, date: tomorrow });
    expect(free.find(slot => slot.start === resortDateTime(tomorrow, '10:00'))!.staff.map(person => person.id)).toEqual([world.second]);
    expect((await world.desk.query(day.bookOptions, { customerId: world.customerId })).coming).toMatchObject([{ appointmentId: first.appointmentId, paid: false }]);
  });

  it('refuses a past time and a booking without the required questions', async () => {
    const world = await booking();
    await expect(world.book(world.desk, { start: resortDateTime(TODAY, '11:00') })).rejects.toThrow('already passed');
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    await expect(world.book()).rejects.toThrow('switched off');
  });

  it('moves and cancels with the revision, only that customer\'s coming booking', async () => {
    const world = await booking();
    const told = await sendingOn(world.t);
    const { appointmentId, revision } = await world.book();
    expect(await told()).toEqual([`booked due ${resortDateTime(tomorrow, '10:00')}`]);
    const target = { customerId: world.customerId, appointmentId };
    const moved = { ...target, expectedAppointmentRevision: revision, start: resortDateTime(tomorrow, '11:00'), staffId: world.second };
    await expect(world.desk.mutation(day.moveNext, { ...moved, expectedAppointmentRevision: revision + 5 })).rejects.toThrow();
    const after = await world.desk.mutation(day.moveNext, moved);
    expect(await world.desk.mutation(day.moveNext, moved)).toEqual(after);
    expect(await appointmentOf(world, appointmentId)).toMatchObject({ start: resortDateTime(tomorrow, '11:00'), staffId: world.second });
    // Not told yet: the confirmation that waits now says the new time.
    expect(await told()).toEqual([`booked due ${resortDateTime(tomorrow, '11:00')}`]);
    const other = await world.customer('Other Example', '0830000003');
    await world.appointment({ customerId: other, time: '08:00' });
    await expect(world.desk.mutation(day.cancelNext, { customerId: other, appointmentId, expectedAppointmentRevision: after.appointmentRevision, reason: 'x' })).rejects.toThrow('isn’t this customer’s');
    await expect(world.desk.mutation(day.cancelNext, { ...target, expectedAppointmentRevision: revision, reason: 'Changed plans' })).rejects.toThrow();
    const cancelled = await world.desk.mutation(day.cancelNext, { ...target, expectedAppointmentRevision: after.appointmentRevision, reason: 'Changed plans' });
    expect(await world.desk.mutation(day.cancelNext, { ...target, expectedAppointmentRevision: after.appointmentRevision, reason: 'Changed plans' })).toEqual(cancelled);
    expect((await appointmentOf(world, appointmentId)).status).toBe('cancelled');
    expect(await told({ waited: true })).toEqual([`booked skipped ${resortDateTime(tomorrow, '11:00')}`]);
  });
});

describe('link customer', () => {
  async function unlinked() {
    const world = await setup();
    const appointmentId = await world.appointment({ status: 'arrived' });
    const desk = await world.person('desk', ['book']);
    const link = (more: object, who = desk) => who.mutation(day.linkCustomer, { visit: `a_${appointmentId}`, expectedAppointmentRevision: 0, ...more });
    return { ...world, appointmentId, desk, link };
  }

  it('links by the whole number, with one answer for everything else and a limit on tries', async () => {
    const world = await unlinked();
    const miss = { kind: 'noMatch' };
    expect(await world.link({ match: '0001' })).toEqual(miss);
    expect(await world.link({ match: '0899999999' })).toEqual(miss);
    expect(await world.link({ customerId: world.customerId })).toEqual(miss);
    expect(await world.link({ match: '0899999998' })).toEqual(miss);
    expect(await world.link({ match: '0899999997' })).toEqual(miss);
    // Five failed tries: not even the right number gets through now.
    expect(await world.link({ match: '0810000001' })).toMatchObject({ kind: 'limited' });
    expect((await appointmentOf(world, world.appointmentId)).attendeeId).toBeUndefined();
    vi.setSystemTime(NOON + 61 * 60_000);
    expect(await world.link({ match: '0810000001' })).toEqual({ kind: 'linked', visit: `a_${world.appointmentId}`, customerId: world.customerId, rule: null });
  });

  it('refuses a linked or stale visit before looking anyone up', async () => {
    const world = await unlinked();
    await expect(world.link({ match: '0899999999', expectedAppointmentRevision: 7 })).rejects.toThrow('changed');
    await world.link({ match: '0810000001' });
    for (let n = 0; n < 7; n++) await expect(world.link({ match: '0899999999' })).rejects.toThrow('already has a customer');
    await expect((await world.person('therapist', [...THERAPIST])).mutation(day.linkCustomer, { visit: `a_${world.appointmentId}` })).rejects.toThrow('Not authorized');
    await world.t.run(ctx => ctx.db.patch(world.appointmentId, { attendeeId: undefined, status: 'cancelled' }));
    await expect(world.link({ match: '0810000001', expectedAppointmentRevision: 1 }, world.owner)).rejects.toThrow('cancelled');
  });

  it('links a stay, and lets someone with openAll pick from the search without a limit', async () => {
    const world = await setup();
    const bookingId = await world.stay(TODAY, addDays(TODAY, 2));
    const all = await world.person('all', ['book', 'openAll']);
    for (let n = 0; n < 6; n++) expect(await all.mutation(day.linkCustomer, { visit: `b_${bookingId}_${TODAY}`, match: '0899999999' })).toEqual({ kind: 'noMatch' });
    expect(await all.mutation(day.linkCustomer, { visit: `b_${bookingId}_${TODAY}`, customerId: world.customerId })).toMatchObject({ kind: 'linked' });
    expect((await world.t.run(ctx => ctx.db.get(bookingId)))!.customerId).toBe(world.customerId);
  });

  it('after the start, checks the new person\'s rule and keeps the real start on their record', async () => {
    const world = await setup();
    const other = await world.customer('Other Example', '0830000003');
    const appointmentId = await world.appointment({ customerId: other, status: 'in_service', time: '11:00' });
    const startedAt = resortDateTime(TODAY, '11:07');
    await world.t.run(ctx => ctx.db.insert('visits', {
      appointmentId, serviceId: world.massage, date: TODAY, customerId: other, activityKey: 'massage', activityRevision: 0, forms: [], steps: [], startedAt,
      revision: 1, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
    }));
    await warn(world, world.customerId, 'hold');
    const admin = world.owner;
    const said = await admin.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId, expectedRevision: 0, customerId: world.customerId, reason: 'Wrong person' });
    expect(said).toBe('hold');
    const live = await world.t.run(ctx => ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointmentId).eq('supersededAt', undefined)).unique());
    expect(live).toMatchObject({ customerId: world.customerId, startedAt });
    expect((await appointmentOf(world, appointmentId)).status).toBe('in_service');
    const history = await world.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', appointmentId)).collect());
    expect(JSON.stringify(history)).toContain('Recorded against a rule of the visit page');
    expect(JSON.stringify(history)).not.toContain('doctor');
  });

  it.each([[['book', 'openAll', 'care'], 'gentle'], [['book', 'openAll'], 'doctor']] as const)('says a doctor\'s rule to %j as %s, also for a finished visit', async (permissions, rule) => {
    const world = await setup();
    const done = await world.appointment({ status: 'completed' });
    await warn(world, world.customerId, 'gentle');
    const who = await world.person('all', [...permissions]);
    expect(await who.mutation(day.linkCustomer, { visit: `a_${done}`, customerId: world.customerId, expectedAppointmentRevision: 0 })).toMatchObject({ rule });
  });

  it.each([[['care'], 'hold'], [[], 'doctor']] as const)('tells a calendar user holding %j a new link\'s rule as %s', async (extra, rule) => {
    const world = await setup();
    const appointmentId = await world.appointment();
    await warn(world, world.customerId, 'hold');
    const who = await world.person('desk', ['book', 'money', 'openAll', ...extra], { role: 'manager' });
    expect(await who.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId, expectedRevision: 0, customerId: world.customerId, reason: 'Right person' })).toBe(rule);
  });

  it.each(['in_service', 'completed'] as const)('keeps the real start and who started through Remove link and a new link (%s)', async status => {
    const world = await setup();
    const other = await world.customer('Other Example', '0830000003');
    const appointmentId = await world.appointment({ customerId: other, status, time: '11:00' });
    const startedAt = resortDateTime(TODAY, '11:07');
    await world.t.run(ctx => ctx.db.insert('visits', {
      appointmentId, serviceId: world.massage, date: TODAY, customerId: other, activityKey: 'massage', activityRevision: 0, forms: [], steps: [], startedAt,
      startedWithout: { missing: ['consent'], by: 'starter@example.com', at: startedAt }, revision: 1, createdAt: NOON, createdBy: 'x', updatedAt: NOON,
    }));
    const attendee = async (customerId: Id<'customers'> | null) => world.owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, {
      appointmentId, expectedRevision: (await appointmentOf(world, appointmentId)).revision ?? 0, customerId, reason: 'Wrong person',
    });
    await attendee(null);
    await attendee(world.customerId);
    const live = await world.t.run(ctx => ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointmentId).eq('supersededAt', undefined)).unique());
    expect(live).toMatchObject({ customerId: world.customerId, startedAt });
    if (live!.startedWithout) expect(live!.startedWithout.by).toBe('starter@example.com');
  });
});

describe('new customer', () => {
  it('checks the same phone first, and tells only that someone has it without openAll', async () => {
    const world = await setup();
    const desk = await world.person('desk', ['book']), all = await world.person('all', ['book', 'openAll']);
    const input = { name: 'New Example', phone: '081 000 0001', anyway: false };
    expect(await desk.mutation(day.createCustomer, input)).toEqual({ kind: 'same', customers: [] });
    expect(await all.mutation(day.createCustomer, input)).toMatchObject({ kind: 'same', customers: [{ name: 'Example Customer', contact: { kind: 'phone', last4: '0001' } }] });
    const made = await desk.mutation(day.createCustomer, { ...input, phone: '0840000004' });
    expect(made.kind).toBe('created');
    expect(await desk.mutation(day.createCustomer, { ...input, phone: '0840000004' })).toEqual(made);
    // Without openAll nobody is added beside an existing number, and trying is counted.
    expect(await desk.mutation(day.createCustomer, { ...input, anyway: true })).toEqual({ kind: 'same', customers: [] });
    expect((await all.mutation(day.createCustomer, { ...input, anyway: true })).kind).toBe('created');
    for (let n = 0; n < 3; n++) await desk.mutation(day.createCustomer, { ...input, name: `Try ${n}` });
    expect(await desk.mutation(day.createCustomer, { ...input, name: 'Again' })).toMatchObject({ kind: 'limited' });
    await expect((await world.person('therapist', [...THERAPIST])).mutation(day.createCustomer, input)).rejects.toThrow('Not authorized');
    // Who they just added can be linked without typing the number again.
    const appointmentId = await world.appointment();
    if (made.kind !== 'created') throw new Error('expected a new customer');
    expect(await desk.mutation(day.linkCustomer, { visit: `a_${appointmentId}`, customerId: made.customerId, expectedAppointmentRevision: 0 })).toMatchObject({ kind: 'limited' });
    vi.setSystemTime(NOON + 61 * 60_000);
    expect(await desk.mutation(day.linkCustomer, { visit: `a_${appointmentId}`, customerId: made.customerId, expectedAppointmentRevision: 0 })).toMatchObject({ kind: 'linked' });
  });
});

describe('withdraw or stop on a day without a visit', () => {
  it('the same request sent again undoes no agreement given since, whether or not it changed something', async () => {
    const world = await setup();
    const standing = async () => (await world.owner.query(api.visits.health.status, { customerId: world.customerId })).consent;
    const agree = async (operationKey: string) => world.owner.mutation(api.visits.health.consent, {
      customerId: world.customerId, state: 'agreed', wordingVersion: HEALTH_CONSENT_VERSION, language: 'en', how: 'said_in_person', operationKey, seen: (await standing())?.id ?? null,
    });
    const stop = (operationKey: string) => world.owner.mutation(day.stopSharing, { match: '081 000 0001', what: 'consent', language: 'en', operationKey });
    await agree('yes-1');
    // The second changes nothing: the first has withdrawn it.
    for (const key of ['stop-1', 'stop-2']) {
      vi.setSystemTime(Date.now() + 1000);
      expect(await stop(key)).toEqual({ kind: 'done' });
      expect((await standing())?.state).toBe('withdrawn');
    }
    vi.setSystemTime(Date.now() + 1000);
    await agree('yes-2');
    for (const key of ['stop-1', 'stop-2']) {
      vi.setSystemTime(Date.now() + 1000);
      expect(await stop(key)).toEqual({ kind: 'done' });
      expect((await standing())?.state).toBe('agreed');
    }
  });

  it('records no withdrawal for a customer who was never asked, a mistyped number\'s too', async () => {
    const world = await setup();
    expect(await world.owner.mutation(day.stopSharing, { match: '081 000 0001', what: 'consent', language: 'en', operationKey: 'stop' })).toEqual({ kind: 'done' });
    expect((await world.owner.query(api.visits.health.status, { customerId: world.customerId })).consent).toBeNull();
    expect(await world.t.run(ctx => ctx.db.query('healthConsents').first())).toBeNull();
  });

  it('stops links and withdraws consent by the whole number, showing nothing, with the same limit', async () => {
    const world = await setup();
    const link = await world.t.run(async ctx => {
      const consentId = await ctx.db.insert('healthConsents', { customerId: world.customerId, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', operationKey: 'a', by: 'x', at: NOON - 1000 });
      return ctx.db.insert('resultLinks', { customerId: world.customerId, tokenHash: 'h', what: { resultIds: [] }, language: 'en', consentId, expiresAt: NOON + 100_000, operationKey: 'l', by: 'x', at: NOON });
    });
    const nurse = await world.person('nurse', ['healthAdd']);
    const stop = (match: string, what: 'consent' | 'links' = 'consent') => nurse.mutation(day.stopSharing, { match, what, language: 'en', operationKey: `stop-${what}` });
    const history = () => world.t.run(ctx => ctx.db.query('recordChanges').withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'customerSharing').eq('entityId', world.customerId)).collect());
    expect(await stop('081 000 0001', 'links')).toEqual({ kind: 'done' });
    expect((await world.t.run(ctx => ctx.db.get(link)))!.revokedAt).toBeDefined();
    expect(await history()).toMatchObject([{ actor: 'nurse@example.com', kind: 'stopped', after: { what: 'links', consentWithdrawn: false, links: 1 } }]);
    expect(await stop('081 000 0001')).toEqual({ kind: 'done' });
    // Nothing left to stop, and nobody, read the same and leave no record.
    expect(await stop('customer@example.com')).toEqual({ kind: 'done' });
    expect(await stop('0899999999')).toEqual({ kind: 'done' });
    expect(await history()).toHaveLength(2);
    expect((await world.t.run(ctx => ctx.db.query('healthConsents').collect())).filter(row => row.state === 'withdrawn')).toHaveLength(1);
    // Someone being erased is not looked into, with the same answer.
    await world.t.run(ctx => ctx.db.patch(world.customerId, { erasingAt: 1 }));
    expect(await stop('081 000 0001', 'links')).toEqual({ kind: 'done' });
    // Five lookups, found or not, then no more.
    expect(await stop('081 000 0001')).toMatchObject({ kind: 'limited' });
    await expect(stop('0001')).rejects.toThrow('whole phone number');
    await expect((await world.person('desk', [...DESK])).mutation(day.stopSharing, { match: '0810000001', what: 'links', language: 'en', operationKey: 'x' })).rejects.toThrow('Not authorized');
  });
});
