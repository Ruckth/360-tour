// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { localDateTimeUtc } from './services/model';
import schema from './schema';
import { STEP_UNDO_MS } from './shared/stepUndo';
import { asTestOwner } from './testing/staff.test-support';

// The short Undo of check-in, check-out, arrived, in service and no-show (142): the same person, for a moment,
// while nothing else changed, and everything the tap changed goes back or nothing does.
const modules = import.meta.glob('./**/*.ts');
const at = (time: string) => localDateTimeUtc('2026-11-02', time);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at('09:00')); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  const other = await asTestOwner(t, { emailVerified: true, email: 'other@example.com', tokenIdentifier: 'other' });
  const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
    name: 'Mali', role: 'Therapist', color: '#abc',
    workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: []
  });
  const serviceId = await admin.mutation(api.services.commands.createService.createService, {
    slug: 'massage', name: 'Thai massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [staffId]
  });
  const book = async (start = at('10:00')) => (await admin.mutation(api.services.commands.createAppointment.createAppointment, {
    staffId, serviceId, start, guestName: 'Ann', guestPhone: ''
  })).appointmentId;
  const get = async (id: Id<'appointments'>) => (await t.run(ctx => ctx.db.get(id)))!;
  const mark = (appointmentId: Id<'appointments'>, status: 'arrived' | 'in_service' | 'no_show' | 'completed', expectedRevision: number) =>
    admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId, status, expectedRevision });
  const undo = (appointmentId: Id<'appointments'>, expectedRevision: number, as = admin) =>
    as.mutation(api.services.commands.undoAppointmentStep.undoAppointmentStep, { appointmentId, expectedRevision });
  return { t, admin, other, book, get, mark, undo };
}

describe('undo of a spa step', () => {
  it.each(['arrived', 'in_service', 'no_show'] as const)('puts %s back to booked, once, for whoever tapped', async (status) => {
    const { other, book, get, mark, undo } = await setup();
    const id = await book();
    vi.setSystemTime(at('10:05'));
    expect(await mark(id, status, 0)).toEqual({ undo: true });
    await expect(undo(id, 1, other)).rejects.toThrow('Can’t undo');
    await undo(id, 1);
    expect(await get(id)).toMatchObject({ status: 'booked', revision: 2 });
    expect((await get(id)).statusStep).toBeUndefined();
    await expect(undo(id, 2)).rejects.toThrow('Can’t undo');
  });

  it('refuses late, after another change, and offers none for a finished visit', async () => {
    const { admin, book, get, mark, undo } = await setup();
    const id = await book();
    await mark(id, 'arrived', 0);
    vi.setSystemTime(at('09:00') + STEP_UNDO_MS + 1);
    await expect(undo(id, 1)).rejects.toThrow('Can’t undo');
    await mark(id, 'in_service', 1);
    await admin.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: 'completed', expectedRevision: 2 });
    await expect(undo(id, 2)).rejects.toThrow('Can’t undo');
    expect((await get(id)).status).toBe('completed');
    // Nor is who tapped kept on it: every read of the visit would carry it for good.
    expect((await get(id)).statusStep).toBeUndefined();
  });

  it('puts a no-show back on the unpaid bill it came off, or changes nothing', async () => {
    const { t, admin, book, get, mark, undo } = await setup();
    const id = await book();
    const { orderId } = await admin.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { appointmentId: id });
    const bill = async () => (await admin.query(api.pos.orders.getOrder, { orderId }))!.order;
    const due = (await bill()).due;
    expect(due).toBe(120000);
    vi.setSystemTime(at('10:05'));
    await mark(id, 'no_show', (await get(id)).revision ?? 0);
    expect((await bill()).due).toBe(0);
    await undo(id, (await get(id)).revision!);
    expect((await bill()).due).toBe(due);
    expect((await get(id)).status).toBe('booked');
    // The bill went to somebody's payment meanwhile: nothing changes, the status included.
    await mark(id, 'no_show', (await get(id)).revision!);
    await t.run(ctx => ctx.db.patch(orderId, { status: 'paid' }));
    const revision = (await get(id)).revision!;
    await expect(undo(id, revision)).rejects.toThrow('the bill it was on has changed');
    expect(await get(id)).toMatchObject({ status: 'no_show', revision });
  });

  it('refuses once a no-show fee was asked for, paid or not: the visit would be booked with its fee on the bill', async () => {
    const { t, admin, book, get, mark, undo } = await setup();
    const id = await book();
    vi.setSystemTime(at('10:05'));
    await mark(id, 'no_show', 0);
    const { orderId } = await admin.mutation(api.pos.commands.addAppointmentFee.addAppointmentFee, { appointmentId: id, kind: 'no_show', amount: 30000 });
    const revision = (await get(id)).revision!;
    await expect(undo(id, revision)).rejects.toThrow('a no-show fee was added');
    await t.run(ctx => ctx.db.patch(orderId, { status: 'paid' }));
    await expect(undo(id, revision)).rejects.toThrow('a no-show fee was added');
    expect((await get(id)).status).toBe('no_show');
  });

  it('books no massage onto a stay that was cancelled since the no-show; a stay that goes on gets it back', async () => {
    const { t, admin, book, get, mark, undo } = await setup();
    await t.run(ctx => ctx.db.insert('properties', {
      slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
      bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      propertySlug: 'pool-villa', guestName: 'Ann', guestPhone: '66800000000', checkIn: '2026-11-03', checkOut: '2026-11-04', guests: 2, confirmed: true,
    });
    const id = await book();
    await t.run(ctx => ctx.db.patch(id, { bookingId }));
    vi.setSystemTime(at('10:05'));
    await mark(id, 'no_show', 0);
    await undo(id, (await get(id)).revision!);
    expect((await get(id)).status).toBe('booked');
    await mark(id, 'no_show', (await get(id)).revision!);
    await admin.mutation(api.bookings.commands.cancelStay.cancelStay, { bookingId, expectedRevision: (await t.run(ctx => ctx.db.get(bookingId)))!.revision ?? 0, reason: 'Asked' });
    const revision = (await get(id)).revision!;
    await expect(undo(id, revision)).rejects.toThrow('the stay was cancelled since');
    expect(await get(id)).toMatchObject({ status: 'no_show', revision });
  });
});

describe('undo of check-in and check-out', () => {
  async function stay() {
    const { t, admin, other } = await setup();
    await t.run(ctx => ctx.db.insert('properties', {
      slug: 'pool-villa', name: 'Pool Villa', tagline: '', description: '', pricePerNight: 1000000, currency: 'THB', maxGuests: 4,
      bedrooms: 2, bathrooms: 2, area: 180, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status: 'active',
    }));
    const bookingId = await admin.mutation(api.bookings.commands.createBooking.createBooking, {
      propertySlug: 'pool-villa', guestName: 'Ann', guestPhone: '66800000000', checkIn: '2026-11-02', checkOut: '2026-11-04', guests: 2, confirmed: true,
    });
    const get = async () => (await t.run(ctx => ctx.db.get(bookingId)))!;
    const record = async (status: 'checked_in' | 'checked_out') =>
      admin.mutation(api.bookings.commands.updateBooking.recordStayStatus, { bookingId, expectedRevision: (await get()).revision ?? 0, status, reason: 'Asked' });
    const undo = async (as = admin, expectedRevision?: number) =>
      as.mutation(api.bookings.commands.updateBooking.undoStayStatus, { bookingId, expectedRevision: expectedRevision ?? (await get()).revision ?? 0 });
    return { t, other, bookingId, get, record, undo };
  }

  it('puts back the status, who recorded it and when, and says so in the history', async () => {
    const { t, bookingId, get, record, undo } = await stay();
    await record('checked_in');
    const checkedIn = (await get()).stayStatusTransition!;
    vi.setSystemTime(at('11:00'));
    await record('checked_out');
    await undo();
    expect(await get()).toMatchObject({ stayStatus: 'checked_in', stayStatusTransition: { actor: 'admin', at: checkedIn.at, reason: 'Asked' } });
    // One step back only.
    await expect(undo()).rejects.toThrow('Can’t undo');
    const history = await t.run(async ctx => (await ctx.db.query('recordChanges').collect()).filter(row => row.entityId === bookingId && row.kind === 'stay_status_changed'));
    expect(history.map(row => row.reason)).toEqual(['Asked', 'Asked', 'Undone right after the tap']);
  });

  it('puts a first check-in back to nothing, only for whoever tapped, for a moment', async () => {
    const { other, get, record, undo } = await stay();
    await record('checked_in');
    await expect(undo(other)).rejects.toThrow('Can’t undo');
    await undo();
    expect(await get()).not.toHaveProperty('stayStatus');
    expect((await get()).stayStatusTransition).toBeUndefined();
    await record('checked_in');
    vi.setSystemTime(at('09:00') + STEP_UNDO_MS + 1);
    await expect(undo()).rejects.toThrow('Can’t undo');
  });
});
