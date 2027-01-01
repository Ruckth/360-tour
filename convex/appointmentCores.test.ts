// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { STALE_APPOINTMENT, changeAppointmentStatus, createDeskAppointment, localDateTimeUtc } from './services/model';
import { openGate, type VisitGate } from './shared/visitGate';
import schema from './schema';
import { asTestOwner } from './testing/staff.test-support';

/** Pins what each command allows and refuses, and in which order, so the shared model functions keep it. */
const modules = import.meta.glob('./**/*.ts');
const at = (date: string, time = '10:00') => localDateTimeUtc(date, time);
const now = at('2026-11-01', '09:00');
const past = at('2020-01-02');
const future = at('2026-11-02');
type Status = Doc<'appointments'>['status'];
const FROM: Status[] = ['booked', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show'];
const TO = ['arrived', 'in_service', 'completed', 'no_show'] as const;
const update = api.services.commands.updateAppointmentStatus.updateAppointmentStatus;
const correct = api.services.commands.correctAppointmentStatus.correctAppointmentStatus;
const create = api.services.commands.createAppointment.createAppointment;
const link = api.services.commands.setAppointmentAttendee.setAppointmentAttendee;
const move = api.services.commands.rescheduleAppointment.rescheduleAppointment;
const saveAnswers = api.services.intake.saveBeforeServiceAnswers;

async function setup() {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'admin@example.com', tokenIdentifier: 'admin' });
  const staffId = await admin.mutation(api.services.commands.createStaff.createStaff, {
    name: 'Mali', role: 'Therapist', color: '#abc',
    workingHours: [0, 1, 2, 3, 4, 5, 6].map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [],
  });
  const serviceId = await admin.mutation(api.services.commands.createService.createService, {
    slug: 'massage', name: 'Thai massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [staffId],
  });
  const book = async (start = future) => (await admin.mutation(create, { staffId, serviceId, start, guestName: 'Ann', guestPhone: '' })).appointmentId;
  const get = async (id: Id<'appointments'>) => (await t.run(ctx => ctx.db.get(id)))!;
  const patch = (id: Id<'appointments'>, value: Partial<Doc<'appointments'>>) => t.run(ctx => ctx.db.patch(id, value));
  const needIntake = async (id: Id<'appointments'>) => t.run(async ctx => {
    await ctx.db.patch(id, { intakeRevision: 'r1' });
    await ctx.db.insert('appointmentIntakeAnswers', {
      appointmentId: id, subject: 'activity', bookingAnswers: {}, revision: 1,
      snapshot: { revision: 'r1', fields: [{ key: 'seat', label: 'Seat', type: 'text', purpose: 'care', subject: 'activity', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: true }] },
    } as never);
  });
  const ranged = async (id: Id<'appointments'>, value: Partial<Doc<'appointments'>> = {}) => {
    const row = await get(id);
    await patch(id, {
      rangeOffer: { version: 'v', serviceId: row.serviceId, serviceSlug: 'massage', serviceName: 'Thai massage', durationMin: 60, start: row.start, currency: 'THB', minimum: 100000, maximum: 200000, deposit: 50000, dueNow: 50000, conditions: 'c', cancellationPolicy: 'p' },
      ...value,
    });
  };
  return { t, admin, staffId, serviceId, book, get, patch, needIntake, ranged };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); });

const outcome = (promise: Promise<unknown>) => promise.then(() => 'ok', error => (error as Error).message.replace(/^.*?Uncaught \w*Error: /, ''));

describe('forward status changes', () => {
  it('allows and refuses every from and to pair', async () => {
    const s = await setup();
    const id = await s.book();
    const table: Record<string, string> = {};
    for (const from of FROM) {
      for (const to of TO) {
        await s.patch(id, { status: from, start: past });
        table[`${from}>${to}`] = await outcome(s.admin.mutation(update, { appointmentId: id, status: to }));
      }
    }
    const allowed = ['booked>arrived', 'booked>in_service', 'booked>completed', 'booked>no_show', 'arrived>in_service', 'arrived>completed', 'arrived>no_show', 'in_service>completed'];
    for (const [pair, result] of Object.entries(table)) {
      expect([pair, result === 'ok']).toEqual([pair, allowed.includes(pair)]);
      if (result !== 'ok') expect(result).toContain('That step no longer fits this appointment. Reload it and choose again.');
    }
  });

  it('checks revision, then transition, then no-show time, then payment, then intake', async () => {
    const s = await setup();
    const id = await s.book();
    await s.patch(id, { status: 'completed' });
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'arrived', expectedRevision: 9 })).rejects.toThrow(STALE_APPOINTMENT);
    await s.patch(id, { status: 'cancelled' });
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'no_show' })).rejects.toThrow('That step no longer fits this appointment. Reload it and choose again.');
    await s.patch(id, { status: 'booked' });
    await s.ranged(id);
    await s.needIntake(id);
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'no_show' })).rejects.toThrow('No-show can only be marked after the start time');
    for (const to of ['arrived', 'in_service', 'completed'] as const) {
      await expect(s.admin.mutation(update, { appointmentId: id, status: to })).rejects.toThrow('Record the required deposit or apply package coverage before proceeding.');
    }
    await s.patch(id, { amountPaid: 50000 });
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'completed' })).rejects.toThrow('Set the final price within the agreed range before completing this appointment.');
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'in_service' })).rejects.toThrow('Complete before-service details first: Seat.');
    await s.admin.mutation(update, { appointmentId: id, status: 'arrived', expectedRevision: 0 });
    expect(await s.get(id)).toMatchObject({ status: 'arrived', revision: 1 });
  });

  it('refuses a straight completion with intake missing and allows it once answered', async () => {
    const s = await setup();
    const id = await s.book();
    await s.needIntake(id);
    await expect(s.admin.mutation(update, { appointmentId: id, status: 'completed' })).rejects.toThrow('Complete before-service details first: Seat.');
    expect(await s.get(id)).toMatchObject({ status: 'booked' });
    await s.admin.mutation(saveAnswers, { appointmentId: id, expectedRevision: 1, answers: { seat: 'x' } });
    await s.admin.mutation(update, { appointmentId: id, status: 'completed' });
    expect(await s.get(id)).toMatchObject({ status: 'completed', revision: 1 });
  });

  it('needs an operations account', async () => {
    const s = await setup();
    const id = await s.book();
    await expect(s.t.mutation(update, { appointmentId: id, status: 'arrived' })).rejects.toThrow('Not authenticated');
  });
});

describe('status corrections', () => {
  it('checks revision, same status, reason, effective time, no-show time, then payment', async () => {
    const s = await setup();
    const id = await s.book();
    await s.patch(id, { status: 'completed' });
    const base = { appointmentId: id, expectedRevision: 0, status: 'arrived' as Status, effectiveAt: now + 1 };
    await expect(s.admin.mutation(correct, { ...base, expectedRevision: 3, status: 'completed' })).rejects.toThrow(STALE_APPOINTMENT);
    await expect(s.admin.mutation(correct, { ...base, status: 'completed' })).rejects.toThrow('Choose a different status');
    await expect(s.admin.mutation(correct, base)).rejects.toThrow('Explain why the recorded status was mistaken');
    await expect(s.admin.mutation(correct, { ...base, reason: 'x'.repeat(501) })).rejects.toThrow('Reason must be at most 500 characters');
    await expect(s.admin.mutation(correct, { ...base, reason: 'r' })).rejects.toThrow('Effective time must be an actual past or current time');
    await expect(s.admin.mutation(correct, { ...base, reason: 'r', effectiveAt: 1.5 })).rejects.toThrow('Effective time');
    await expect(s.admin.mutation(correct, { ...base, reason: 'r', status: 'no_show', effectiveAt: now })).rejects.toThrow('No-show can only be marked after the start time');
    await s.ranged(id);
    await expect(s.admin.mutation(correct, { ...base, reason: 'r', effectiveAt: now })).rejects.toThrow('Record the required deposit');
    await s.patch(id, { status: 'cancelled', createdAt: past, holdExpiresAt: past });
    await expect(s.admin.mutation(correct, { ...base, reason: 'r', status: 'booked', effectiveAt: now })).rejects.toThrow('This appointment hold expired. Please book a new time.');
  });

  it('goes back from completed, and needs intake answers to go forward', async () => {
    const s = await setup();
    const id = await s.book();
    await s.admin.mutation(update, { appointmentId: id, status: 'completed' });
    await s.admin.mutation(correct, { appointmentId: id, expectedRevision: 1, status: 'booked', effectiveAt: now, reason: 'Wrong row' });
    expect(await s.get(id)).toMatchObject({ status: 'booked', revision: 2 });
    await s.needIntake(id);
    for (const status of ['in_service', 'completed'] as const) {
      await expect(s.admin.mutation(correct, { appointmentId: id, expectedRevision: 2, status, effectiveAt: now })).rejects.toThrow('Complete before-service details first: Seat.');
    }
    await s.admin.mutation(correct, { appointmentId: id, expectedRevision: 2, status: 'arrived', effectiveAt: now });
    expect(await s.get(id)).toMatchObject({ status: 'arrived', revision: 3 });
    await expect(s.t.mutation(correct, { appointmentId: id, expectedRevision: 3, status: 'booked', effectiveAt: now })).rejects.toThrow('Not authenticated');
  });
});

describe('other appointment commands', () => {
  it('creates with the same refusals', async () => {
    const s = await setup();
    const id = await s.book();
    const args = { staffId: s.staffId, serviceId: s.serviceId, start: at('2026-11-03'), guestName: 'Ann', guestPhone: '' };
    await expect(s.admin.mutation(create, { ...args, rebookedFromId: id })).rejects.toThrow('Only cancelled or no-show appointments can be booked again');
    await s.patch(id, { status: 'cancelled' });
    await s.admin.mutation(create, { ...args, rebookedFromId: id });
    await expect(s.t.mutation(create, args)).rejects.toThrow('Not authenticated');
    await expect(s.admin.mutation(create, { ...args, start: future, staffId: s.staffId })).resolves.toBeTruthy();
    await expect(s.admin.mutation(create, { ...args, start: future })).rejects.toThrow('That time was just taken');
  });

  it('links a customer with the same refusals in the same order', async () => {
    const s = await setup();
    const id = await s.book();
    const customerId = await s.t.run(ctx => ctx.db.insert('customers', { name: 'Guest', createdBy: 'test', createdAt: now, updatedAt: now }));
    const args = { appointmentId: id, expectedRevision: 0, customerId, reason: ' ' };
    await expect(s.t.mutation(link, args)).rejects.toThrow('Not authenticated');
    await expect(s.admin.mutation(link, { ...args, expectedRevision: 5 })).rejects.toThrow(STALE_APPOINTMENT);
    await expect(s.admin.mutation(link, { ...args, customerId: null })).resolves.toBeNull();
    await expect(s.admin.mutation(link, args)).rejects.toThrow('Record how you verified the attendee');
    await s.patch(id, { restoredCoverageAt: now });
    await expect(s.admin.mutation(link, { ...args, reason: 'seen' })).rejects.toThrow('package session in Checkout');
  });

  it('reschedules with the same refusals in the same order', async () => {
    const s = await setup();
    const id = await s.book();
    const args = { appointmentId: id, expectedRevision: 0, staffId: s.staffId, start: future };
    await expect(s.admin.mutation(move, { ...args, expectedRevision: 5 })).rejects.toThrow(STALE_APPOINTMENT);
    await expect(s.admin.mutation(move, args)).rejects.toThrow('Nothing to change');
    await s.admin.mutation(move, { ...args, start: at('2026-11-03') });
    expect(await s.get(id)).toMatchObject({ start: at('2026-11-03'), revision: 1 });
  });

  it('saves before-service answers with the same refusals in the same order', async () => {
    const s = await setup();
    const id = await s.book();
    const args = { appointmentId: id, expectedRevision: 9, answers: { seat: 'x' } };
    await expect(s.admin.mutation(saveAnswers, args)).rejects.toThrow('This appointment is unavailable for intake updates.');
    await s.needIntake(id);
    await expect(s.admin.mutation(saveAnswers, args)).rejects.toThrow('The service answers changed.');
    await expect(s.admin.mutation(saveAnswers, { ...args, expectedRevision: 1, answers: { other: 'x' } })).rejects.toThrow();
    await s.patch(id, { status: 'in_service' });
    await expect(s.admin.mutation(saveAnswers, { ...args, expectedRevision: 1 })).rejects.toThrow('unavailable for intake updates');
    await expect(s.t.mutation(saveAnswers, args)).rejects.toThrow('Not authenticated');
  });
});

describe('the shared transition helper', () => {
  const blocked: VisitGate = { kind: 'blocked', code: 'visit_hold', message: 'Ask first.' };
  const runner = async () => {
    const s = await setup();
    const id = await s.book();
    const run = (change: Parameters<typeof changeAppointmentStatus>[2]) => s.t.run(ctx => changeAppointmentStatus(ctx, id, change));
    return { ...s, id, run };
  };

  it('refuses a blocked forward step after the other checks and writes nothing', async () => {
    const { get, id, run } = await runner();
    const forward = { mode: 'forward', to: 'in_service', actor: 'desk', gate: blocked } as const;
    await expect(run({ ...forward, expectedRevision: 4 })).rejects.toThrow(STALE_APPOINTMENT);
    await expect(run({ ...forward, expectedRevision: 0 })).rejects.toThrow('Ask first.');
    expect(await get(id)).toMatchObject({ status: 'booked' });
    expect((await get(id)).revision).toBeUndefined();
    await run({ ...forward, expectedRevision: 0, gate: openGate });
    expect(await get(id)).toMatchObject({ status: 'in_service', revision: 1 });
  });

  it('records a correction against a blocked gate only with a reason, and notes the rule code', async () => {
    const { t, get, id, run } = await runner();
    const correction = { mode: 'correction', to: 'arrived', actor: 'desk', gate: blocked, expectedRevision: 0, effectiveAt: now } as const;
    await expect(run(correction)).rejects.toThrow('Explain why it is recorded.');
    await expect(run({ ...correction, reason: ' ' })).rejects.toThrow('Explain why it is recorded.');
    expect(await get(id)).toMatchObject({ status: 'booked' });
    await run({ ...correction, reason: 'It happened at the desk' });
    expect(await get(id)).toMatchObject({ status: 'arrived', revision: 1 });
    const rows = await t.run(ctx => ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', id)).take(10));
    const last = JSON.stringify(rows[rows.length - 1]);
    expect(last).toContain('Recorded against a rule of the visit page');
    expect(last).not.toContain('visit_hold');
    expect(last).not.toContain('Ask first.');
  });
});

describe('a desk booking through the shared function', () => {
  const input = async () => {
    const s = await setup();
    const args = { serviceId: s.serviceId, staffId: s.staffId, guestName: 'Ann', guestPhone: '' };
    const make = (start: number, past: 'record' | 'refuse', extra: object = {}, actor = 'desk') =>
      s.t.run(ctx => createDeskAppointment(ctx, { ...args, ...extra, start }, { actor, canAttachStay: false, past }));
    return { ...s, args, make };
  };

  it('records an ended time only when the caller says so', async () => {
    const { get, make, t } = await input();
    await expect(make(past, 'refuse')).rejects.toThrow('This time is already over.');
    expect(await t.run(ctx => ctx.db.query('appointments').take(5))).toHaveLength(0);
    const recorded = await make(past, 'record');
    expect(await get(recorded.appointmentId)).toMatchObject({ status: 'completed', createdBy: 'desk' });
    const upcoming = await make(future, 'refuse');
    expect(await get(upcoming.appointmentId)).toMatchObject({ status: 'booked' });
  });

  it('refuses an empty actor and never takes a customer from the input', async () => {
    const { get, make, t } = await input();
    await expect(make(future, 'refuse', {}, ' ')).rejects.toThrow('Not authorized');
    const attendeeId = await t.run(ctx => ctx.db.insert('customers', { name: 'Guest', createdBy: 'test', createdAt: now, updatedAt: now }));
    const created = await make(future, 'refuse', { attendeeId });
    expect((await get(created.appointmentId)).attendeeId).toBeUndefined();
  });
});
