// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { metricSettings, monthMetrics } from './services/private/pay/metrics';
import { commissionSetup, paidAt, resetCommission } from './testing/staffCommission.test-support';

/** Where staff pay meets the customer visit page. All data is invented. */
afterEach(resetCommission);
/** Payments, the ledger and the erasing job run through the harness. */
const SLOW = 30_000;

async function setup() {
  const s = await commissionSetup();
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
  const customer = (name: string) => s.t.run(ctx => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 1, updatedAt: 1 }));
  /** A paid appointment of `attendeeId` with the therapist `staffId`, `hour` hours after noon minus two. */
  const booking = (staffId: Id<'staff'>, attendeeId: Id<'customers'>, hour: number) => s.visit({
    staffId, attendeeId, status: 'arrived', paymentStatus: 'paid', paidAt,
    start: paidAt + hour * 3_600_000, end: paidAt + (hour + 1) * 3_600_000, blockedUntil: paidAt + (hour + 1) * 3_600_000,
  });
  let operation = 0;
  const onPage = async (id: Id<'appointments'>) => {
    const key = `a_${id}`;
    const change = async () => {
      const view = (await s.owner.query(api.visits.visit.open, { visit: key })).visit!;
      return { visit: key, seen: { customerId: view.customerId, booking: view.booking, revision: view.revision }, operationKey: `op-${++operation}`, expectedAppointmentRevision: view.appointmentRevision! };
    };
    const started = await s.owner.mutation(api.visits.visit.start, { ...await change(), startWithout: ['massageq', 'massagec'], startAnyway: 2 });
    expect(started).toMatchObject({ kind: 'started' });
    await s.owner.mutation(api.visits.visit.finish, await change());
  };
  const inCalendar = async (id: Id<'appointments'>) => {
    for (const status of ['in_service', 'completed'] as const) await s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status });
  };
  /** The ledger of one appointment, without what names the row itself. */
  const earned = async (id: Id<'appointments'>) => (await s.rows(`appointment:${id}`)).map(({ _id: _row, _creationTime: _at, sourceKey: _key, appointmentId: _visit, ...entry }) => {
    void _row; void _at; void _key; void _visit;
    return entry;
  });
  const metrics = (staffId: Id<'staff'>) => s.t.run(async ctx => monthMetrics(ctx, { staff: (await ctx.db.get(staffId))!, month: '2026-12', settings: await metricSettings(ctx) }));
  const report = async () => {
    const found = await s.owner.query(api.services.pay.months.report, { month: '2026-12' });
    if (!found.enabled) throw new Error('Staff pay is off');
    return { totals: found.totals, people: found.people };
  };
  return { ...s, customer, booking, onPage, inCalendar, earned, metrics, report };
}

it('counts a treatment started and finished on the visit page as one done in the calendar', async () => {
  const s = await setup();
  const guest = await s.customer('Example Guest');
  // Both therapists on the same commission group, one appointment each.
  await s.t.run(async ctx => {
    const plan = (await ctx.db.query('staffPayPlans').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', s.a)).first())!;
    const { _id, _creationTime, ...copy } = plan;
    void _id; void _creationTime;
    for (const row of await ctx.db.query('staffPayPlans').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', s.b)).take(5)) await ctx.db.delete(row._id);
    await ctx.db.insert('staffPayPlans', { ...copy, staffId: s.b });
  });
  const page = await s.booking(s.a, guest, 1), calendar = await s.booking(s.b, guest, 3);
  await s.onPage(page);
  await s.inCalendar(calendar);
  await s.drain();
  expect(await s.t.run(async ctx => [(await ctx.db.get(page))!.status, (await ctx.db.get(calendar))!.status])).toEqual(['completed', 'completed']);
  const byPage = await s.earned(page), byCalendar = await s.earned(calendar);
  expect(byPage).toHaveLength(1);
  expect(byPage[0].amount).toBeGreaterThan(0);
  expect(byPage.map(({ staffId, ...entry }) => (void staffId, entry))).toEqual(byCalendar.map(({ staffId, ...entry }) => (void staffId, entry)));
  const counted = await s.metrics(s.a);
  expect(counted.values.servicesDone).toBe(1);
  expect(counted).toEqual(await s.metrics(s.b));
}, SLOW);

it('changes no commission and no pay figure when a customer is merged or erased', async () => {
  const s = await setup();
  const kept = await s.customer('Zelda Quibble'), double = await s.customer('Zelda Q. Quibble');
  const first = await s.booking(s.a, double, 1), second = await s.booking(s.a, kept, 3);
  await s.onPage(first);
  await s.onPage(second);
  await s.drain();
  await s.owner.mutation(api.services.pay.months.addAdjustment, { staffId: s.a, month: '2026-12', amount: 25_000, label: 'Looked after Zelda Quibble', reason: 'Zelda Quibble asked for Bee' });
  const figures = async () => ({
    report: await s.report().then(({ totals, people }) => ({ totals, people: people.map(({ lines: _lines, ...person }: Record<string, unknown>) => (void _lines, person)) })),
    metrics: await s.metrics(s.a),
    ledger: await s.t.run(async ctx => (await ctx.db.query('commissionEntries').take(20)).map(row => [row.amount, row.base, row.staffId])),
  });
  const before = await figures();

  await s.owner.mutation(api.pos.customers.mergeCustomers, { sourceId: double, destinationId: kept, sourceRevision: 0, destinationRevision: 0, reason: 'Same person', idempotencyKey: 'merge-zelda' });
  await s.drain();
  expect(await figures()).toEqual(before);

  const job = () => s.t.run(async ctx => (await ctx.db.query('careErasureJobs').first())!);
  const run = async () => {
    for (let step = 0; step < 2_000; step++) {
      const row = await job();
      if (row.status !== 'running') return;
      await s.t.mutation(internal.visits.erasureJob.step, { jobId: row._id, run: row.run });
    }
  };
  await s.owner.mutation(api.visits.erasure.look, { customerId: kept });
  await run();
  const lines = await s.t.run(ctx => ctx.db.query('careErasureFinds').take(100));
  await s.owner.mutation(api.visits.erasure.tick, { customerId: kept, lines: lines.map(line => line._id), ticked: true });
  await s.owner.mutation(api.visits.erasure.erase, { customerId: kept, confirmName: (await s.t.run(ctx => ctx.db.get(kept)))!.name, operationKey: 'erase-1234' });
  await run();
  await s.drain();
  expect((await job()).status).toBe('completed');
  const after = await figures();
  expect(after.ledger).toEqual(before.ledger);
  expect(after.metrics).toEqual(before.metrics);
  expect(after.report.totals).toEqual(before.report.totals);
  // The bonus line stays, without the person's name.
  const pay = await s.t.run(async ctx => (await ctx.db.query('payLines').take(5)));
  expect(pay).toMatchObject([{ amount: 25_000, status: 'active' }]);
  expect(JSON.stringify(pay)).not.toMatch(/Zelda|Quibble/);
}, SLOW);

it('shows someone with a customer list of their own their pay, without a customer in it', async () => {
  const s = await setup();
  const guest = await s.customer('Zelda Quibble');
  const booked = await s.booking(s.a, guest, 1);
  await s.t.run(ctx => ctx.db.patch(booked, { guestPhone: '0899999999', guestEmail: 'zelda@example.com', guestName: 'Zelda Quibble' }));
  await s.onPage(booked);
  await s.drain();
  // The owner has turned My pay on.
  const found = await s.owner.query(api.services.pay.programme.current, {});
  if (!found.enabled) throw new Error('Staff pay is off');
  await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: found.version, expectedInForce: found.inForceVersion,
    expectedScheduled: found.scheduled.map(row => row.version), programme: { ...found.programme, staffView: { ...found.programme.staffView, selfView: true } }, reason: 'Show My pay' });
  const identity = { emailVerified: true, email: 'therapist@example.com', tokenIdentifier: 'issuer|therapist' };
  await s.t.run(async ctx => {
    await ctx.db.insert('staffGrants', {
      email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'cashier', branchIds: [(await ctx.db.query('branches').first())!._id],
      displayName: null, customerAccess: ['treat'], createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    });
    await ctx.db.insert('serviceStaffIdentities', { staffId: s.a, tokenIdentifier: identity.tokenIdentifier });
  });
  const therapist = s.t.withIdentity(identity);
  expect(await therapist.query(api.services.pay.me.available, {})).toBe(true);
  const shown = [await therapist.query(api.services.pay.me.summary, {}), await therapist.query(api.services.pay.me.lines, { month: '2026-12', saleType: 'service' })];
  expect(shown[1]).toMatchObject({ lines: [{ label: 'Massage' }] });
  expect(JSON.stringify(shown)).not.toMatch(/Zelda|Quibble|0899999999|zelda@/);
}, SLOW);

it('counts a finish held by a Yes nobody read only once the treatment has really finished', async () => {
  const s = await setup();
  vi.stubEnv('HEALTH_RECORDS_ENABLED', 'true');
  const guest = await s.customer('Example Guest');
  const id = await s.booking(s.a, guest, 1);
  // A correction checks the therapist's hours.
  await s.t.run(ctx => ctx.db.patch(s.a, { workingHours: Array.from({ length: 7 }, (_, weekday) => ({ weekday, start: '00:00', end: '23:59' })) }));
  const visit = `a_${id}`;
  const open = async () => (await s.owner.query(api.visits.visit.open, { visit })).visit!;
  let operation = 0;
  const change = async () => {
    const view = await open();
    return { visit, seen: { customerId: view.customerId, booking: view.booking, revision: view.revision }, operationKey: `held-${++operation}` };
  };
  await s.t.run(ctx => ctx.db.insert('healthConsents', { customerId: guest, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', at: 1, by: 'x', operationKey: 'agreed' }));
  const form = await s.owner.query(api.visits.answers.prepare, { visit, formKey: 'massageq' });
  const { answerId } = await s.owner.mutation(api.visits.answers.save, {
    ...await change(), seenAnswer: form.newest, version: form.version, formKey: 'massageq', language: 'en', carried: [], confirmed: [], partial: true, answers: { new: true }, details: { new: 'Invented words' },
  });
  // Put in service with a reason, so the Yes is still unread while it runs.
  await s.owner.mutation(api.services.commands.correctAppointmentStatus.correctAppointmentStatus, {
    appointmentId: id, status: 'in_service', effectiveAt: paidAt, expectedRevision: await s.t.run(async ctx => (await ctx.db.get(id))!.revision ?? 0), reason: 'Already started',
  });
  await expect(s.owner.mutation(api.visits.visit.finish, { ...await change(), expectedAppointmentRevision: (await open()).appointmentRevision! })).rejects.toThrow('read first');
  await expect(s.owner.mutation(api.services.commands.updateAppointmentStatus.updateAppointmentStatus, { appointmentId: id, status: 'completed' })).rejects.toThrow('read first');
  await s.drain();
  expect((await s.metrics(s.a)).values.servicesDone).toBe(0);
  await s.owner.mutation(api.visits.visit.confirmRead, { ...await change(), read: [answerId] });
  await s.owner.mutation(api.visits.visit.finish, { ...await change(), expectedAppointmentRevision: (await open()).appointmentRevision! });
  await s.drain();
  expect((await s.metrics(s.a)).values.servicesDone).toBe(1);
}, SLOW);
