// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { requestStayStripeRefund } from './bookings/private/rangeRefunds';
import schema from './schema';
import { NOON, TODAY, visitWorld } from './testing/customerVisit.test-support';
import { PREVIOUS_SCHEMA } from './testing/previous-schema.test-support';
import { resortDateTime } from './shared/time';
import { testGrantVersion } from './testing/staff.test-support';

/**
 * A rollback deploys the old schema over the rows of today's app, and Convex refuses the deploy when one row of a
 * table it knows holds a field or value it doesn't. With every switch off, no write may leave such a row.
 */
const modules = import.meta.glob('./**/*.ts');
const SWITCHES = ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED', 'TAX_DOCUMENTS_ENABLED', 'CUSTOMER_ERASE_ENABLED'];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  for (const name of SWITCHES) vi.stubEnv(name, '');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

type Field = { fieldType: Validator; optional: boolean };
type Validator =
  | { type: 'null' | 'number' | 'bigint' | 'boolean' | 'string' | 'bytes' | 'any' } | { type: 'id'; tableName: string } | { type: 'literal'; value: unknown }
  | { type: 'array'; value: Validator } | { type: 'union'; value: Validator[] } | { type: 'object'; value: Record<string, Field> } | { type: 'record'; keys: Validator; values: Field };

/** Where `value` is not what `validator` accepts; null when it is. */
function refused(validator: Validator, value: unknown, path: string): string | null {
  switch (validator.type) {
    case 'any': return null;
    case 'null': return value === null ? null : path;
    case 'number': return typeof value === 'number' ? null : path;
    case 'bigint': return typeof value === 'bigint' ? null : path;
    case 'boolean': return typeof value === 'boolean' ? null : path;
    case 'string': case 'id': return typeof value === 'string' ? null : path;
    case 'bytes': return value instanceof ArrayBuffer ? null : path;
    case 'literal': return value === validator.value ? null : path;
    case 'array': return !Array.isArray(value) ? path : value.map((item, index) => refused(validator.value, item, `${path}[${index}]`)).find(Boolean) ?? null;
    case 'union': {
      const found = validator.value.map(member => refused(member, value, path));
      return found.includes(null) ? null : found.sort((a, b) => b!.length - a!.length)[0];
    }
    case 'object': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return path;
      const row = value as Record<string, unknown>;
      for (const key of Object.keys(row)) if (row[key] !== undefined && !(key in validator.value)) return `${path}.${key}`;
      for (const [key, field] of Object.entries(validator.value)) {
        const problem = row[key] === undefined ? field.optional ? null : `${path}.${key}` : refused(field.fieldType, row[key], `${path}.${key}`);
        if (problem) return problem;
      }
      return null;
    }
    case 'record': return typeof value !== 'object' || value === null ? path
      : Object.entries(value).map(([key, item]) => refused(validator.keys, key, `${path}.${key}`) ?? refused(validator.values.fieldType, item, `${path}.${key}`)).find(Boolean) ?? null;
  }
}

/** Fields of today's schema that the old one doesn't have, in the tables both know. */
function added(old: Validator, now: Validator, path: string): string[] {
  if (old.type === 'object' && now.type === 'object') {
    return Object.entries(now.value).flatMap(([key, field]) => old.value[key] ? added(old.value[key].fieldType, field.fieldType, `${path}.${key}`) : [`${path}.${key}`]);
  }
  if (old.type === 'union' && now.type === 'union' && old.value.length === now.value.length) return old.value.flatMap((member, index) => added(member, now.value[index], path));
  if (old.type === 'array' && now.type === 'array') return added(old.value, now.value, path);
  return [];
}

const previous = PREVIOUS_SCHEMA as Record<keyof typeof PREVIOUS_SCHEMA, Validator>;
const tables = Object.keys(previous) as (keyof typeof previous)[];

type World = Awaited<ReturnType<typeof visitWorld>>;
/** Rows of the old version's tables it would not accept, as `table.field`. */
async function unknownRows(w: World) {
  const rows = await w.t.run(async ctx => Promise.all(tables.map(async table => ({ table, rows: await ctx.db.query(table).collect() }))));
  const own = (row: object) => Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith('_')));
  return { rows, problems: rows.flatMap(({ table, rows: found }) => found.map(row => refused(previous[table], own(row), table)).filter(Boolean)) };
}
/** A desk booking with questions: booked, answered, then its customer linked, changed and removed, and answered again each time. */
async function questions(w: World, next: Id<'customers'>) {
  const serviceId = await w.t.run(async ctx => {
    const days = [0, 1, 2, 3, 4, 5, 6];
    const staffId = await ctx.db.insert('staff', { name: 'Example Driver', role: 'Driver', color: '#def', status: 'active', workingHours: days.map(weekday => ({ weekday, start: '09:00', end: '18:00' })), breaks: [], createdAt: 1, updatedAt: 1 });
    return ctx.db.insert('services', { slug: 'airport-transfer', name: 'Airport transfer', description: '', category: 'Transport', durationMin: 60, bufferMin: 0, price: 1000, currency: 'THB', staffIds: [staffId], status: 'active', createdAt: 1, updatedAt: 1 });
  });
  const profile = await w.owner.query(api.settings.intakeProfiles.getServiceProfile, { serviceId });
  await w.owner.mutation(api.settings.intakeProfiles.publishServiceProfile, {
    serviceId, expectedRevision: profile!.revision, preferences: { party: 'required', pickup: 'required' }, placements: { pickup: 'beforeService' },
  });
  const { appointmentId } = await w.owner.mutation(api.services.commands.createAppointment.createAppointment, {
    serviceId, start: resortDateTime(TODAY, '14:00'), guestName: 'Guest', guestPhone: '0812345678', intakeAnswers: { party: 2 },
  });
  const answer = async (pickup: string) => {
    const { revision, appointmentRevision, snapshot } = (await w.owner.query(api.services.intake.appointmentDetails, { appointmentId }))!;
    const party: Record<string, number> = snapshot.fields.some(field => field.key === 'party' && field.stage === 'beforeService') ? { party: 2 } : {};
    await w.owner.mutation(api.services.intake.saveBeforeServiceAnswers, {
      appointmentId, expectedRevision: revision, ...(appointmentRevision === undefined ? {} : { expectedAppointmentRevision: appointmentRevision }), answers: { pickup, ...party },
    });
  };
  await answer('Villa reception');
  for (const customerId of [w.customerId, next, null]) {
    vi.setSystemTime(Date.now() + 1000);
    const appointment = await w.t.run(async ctx => (await ctx.db.get(appointmentId))!);
    await w.owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId, customerId, expectedRevision: appointment.revision ?? 0, reason: 'Checked at the desk' });
    await answer('Main gate');
  }
  return appointmentId;
}

describe('going back to the old version', () => {
  it('has only these fields to keep out of the old tables', () => {
    const now = (JSON.parse((schema as unknown as { export(): string }).export()) as { tables: { tableName: string; documentType: Validator }[] }).tables;
    expect(tables.flatMap(table => added(previous[table], now.find(row => row.tableName === table)!.documentType, table)).sort()).toEqual([
      // Written while the visit page is on, when the owner sets a person's switches.
      'staffGrants.customerAccess', 'staffGrants.pendingStaffId',
      // Written while erasing is on.
      'customers.erasedAt', 'customers.erasingAt',
      // Written while the visit page is on, when a paper is sent to a guest.
      'receiptLinks.documentId', 'receiptLinks.snapshotId',
    ].sort());
  });

  it('accepts every row the app writes with all switches off', async () => {
    const w = await visitWorld(modules);
    const manager = await w.person('manager', undefined, { role: 'manager' });

    // Team: an invitation, a change of role, a resend; the visit page's own team calls refuse.
    const email = 'desk@example.com';
    await w.owner.mutation(api.auth.staffAccess.setGrant, { email, role: 'cashier', branchIds: [w.branchId], expectedGrant: null });
    await w.owner.mutation(api.auth.staffAccess.setGrant, { email, role: 'manager', branchIds: [w.branchId], expectedGrant: await testGrantVersion(w.owner, email) });
    const invited = await testGrantVersion(w.owner, email);
    await w.owner.mutation(api.auth.staffAccess.updateInvitation, { grantId: invited.id, expectedRevision: invited.revision, action: 'resend' });
    await expect(w.owner.mutation(api.visits.access.invite, { email: 'team@example.com', branchIds: [w.branchId], access: ['care'], registrationPropertyIds: [], staffId: null })).rejects.toThrow('switched off');

    // Customers: created, changed, archived, restored and merged.
    const make = async (name: string) => (await manager.mutation(api.pos.customers.createCustomer, { name })) as unknown as Id<'customers'>;
    await make('First Example');
    const [a, b] = await w.t.run(async ctx => [
      await ctx.db.insert('customers', { name: 'One Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }),
      await ctx.db.insert('customers', { name: 'Two Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }),
    ]);
    await manager.mutation(api.pos.customers.mergeCustomers, { sourceId: a, destinationId: b, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: 'rollback-merge-1' });

    // A Stripe refund of a stay's balance: the one write that carried a new field whatever the switches said.
    const bookingId = await w.stay('2026-11-01', '2026-11-03', { customerId: w.customerId });
    await w.t.run(async ctx => {
      const paymentId = await ctx.db.insert('bookingPayments', { bookingId, amount: 5000, refunded: 0, currency: 'THB', method: 'stripe', origin: 'online', providerPaymentIntentId: 'pi_example', status: 'recorded', recordedBy: 'system:stripe', recordedAt: NOON, effectiveAt: NOON });
      await requestStayStripeRefund(ctx, (await ctx.db.get(paymentId))!, 1000, 'Shorter stay');
    });

    await questions(w, await make('Next Example'));

    const { rows, problems } = await unknownRows(w);
    expect(problems).toEqual([]);
    expect(rows.find(row => row.table === 'bookingPayments')!.rows).toHaveLength(1);
    // Noted apart, in a table the old version doesn't know.
    expect(await w.t.run(ctx => ctx.db.query('stayRefundRequests').collect())).toMatchObject([{ requestedAt: NOON }]);
    expect(rows.find(row => row.table === 'appointmentIntakeAnswers')!.rows).toMatchObject([{ beforeServiceAnswers: { pickup: 'Main gate' } }]);
    expect(rows.find(row => row.table === 'staffGrants')!.rows.length).toBeGreaterThanOrEqual(3);
  });

  it.each([true, false])('one row of answers per booking, in the old shape, after use with the page on (switched off meanwhile: %s)', async off => {
    const w = await visitWorld(modules);
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
    const next = await w.t.run(ctx => ctx.db.insert('customers', { name: 'Next Example', createdBy: 'test', createdAt: 1, updatedAt: 1 }));
    const appointmentId = await questions(w, next);
    if (off) {
      vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
      await questions(w, next);
    }
    expect((await unknownRows(w)).problems).toEqual([]);
    // Read as the old version reads it.
    expect(await w.t.run(ctx => ctx.db.query('appointmentIntakeAnswers').withIndex('by_appointmentId', q => q.eq('appointmentId', appointmentId)).unique()))
      .toMatchObject({ beforeServiceAnswers: { pickup: 'Main gate', party: 2 } });
  });

  it('refuses a row of a new field, so the check above can fail', () => {
    expect(refused(previous.customers, { name: 'x', createdBy: 'x', createdAt: 1, updatedAt: 1, erasedAt: 1 }, 'customers')).toBe('customers.erasedAt');
  });
});
