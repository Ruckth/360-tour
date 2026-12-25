// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { NOON, TODAY, visitWorld } from '../testing/customerVisit.test-support';
import { insertRow } from '../../tests/support/schema-rows';
import { visitKey } from '../shared/visitKey';
import { appointmentSource, ensureVisit } from './private/visits';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const NAME = 'Example Customer';
const PHONE = '081 000 0001';
const EMAIL = 'customer@example.com';
const OFF = /switched off/;

async function world() {
  const base = await visitWorld(modules);
  const finish = async () => {
    for (let step = 0; step < 2000; step++) {
      const job = await base.t.run(async ctx => (await ctx.db.query('careErasureJobs').order('desc').first())!);
      if (job.status !== 'running') return;
      await base.t.mutation(internal.visits.erasureJob.step, { jobId: job._id, run: job.run });
    }
    throw new Error('The erasure never finished.');
  };
  const look = async () => { await base.owner.mutation(api.visits.erasure.look, { customerId: base.customerId }); await finish(); };
  const start = () => base.owner.mutation(api.visits.erasure.erase, { customerId: base.customerId, confirmName: NAME, operationKey: 'erase-1234' });
  const erase = async () => { await look(); await start(); await finish(); };
  const read = <T>(id: Id<'appointments'> | Id<'bookings'>) => base.t.run(ctx => ctx.db.get(id) as Promise<T>);
  return { ...base, look, start, finish, erase, read };
}

it('takes nothing new on the erased profile, by any staff way in', async () => {
  const at = await world();
  await at.erase();
  const customerId = at.customerId;
  const stayId = await at.stay(TODAY, '2026-11-12');
  const appointmentId = await at.appointment();
  const conversationId = await at.t.run(ctx => insertRow(ctx, 'conversations', {}, new Map()));
  const tagId = await at.t.run(ctx => ctx.db.insert('customerTags', { name: 'Vegan', nameKey: 'vegan', color: 'green', customers: 0, createdBy: 'x', createdAt: 1 }));
  const revision = (await at.t.run(ctx => ctx.db.get(customerId)))!.revision!;
  const ways: [string, () => Promise<unknown>][] = [
    ['a bill opened from their page', () => at.owner.mutation(api.pos.commands.openOrderForLink.openOrderForLink, { bookingId: stayId, customerId })],
    ['a bill at checkout', () => at.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { customerId })],
    ['a stay', () => at.owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: stayId, customerId, expected: { customerId: null, source: null, review: false } })],
    ['a chat', () => at.owner.mutation(api.pos.customerLinks.linkConversation, { conversationId: conversationId as Id<'conversations'>, customerId, expected: { customerId: null } as never })],
    ['an appointment, from the visit', () => at.owner.mutation(api.visits.day.linkCustomer, { visit: visitKey({ kind: 'appointment', appointmentId }), customerId, expectedAppointmentRevision: 0 })
      .then(result => { if (result.kind !== 'linked') throw new Error('Customer not found'); })],
    ['a follow-up', () => at.owner.mutation(api.pos.customerFollowUps.addFollowUp, { customerId, title: 'Call', due: TODAY, assignToMe: false })],
    ['a tag', () => at.owner.mutation(api.pos.customerTags.addTag, { customerId, tagId })],
    ['consent', () => at.owner.mutation(api.pos.customerConsent.recordConsent, { customerId, channels: ['email'], source: 'in_person' as never, wording: 'Yes' })],
    ['credit', () => at.owner.mutation(api.pos.customerCredit.adjustCredit, { customerId, branchId: at.branchId, change: 'add', amount: 100, reasonCode: 'goodwill', reasonText: 'Sorry', clientKey: 'credit-1234' } as never)],
    ['an edit', () => at.owner.mutation(api.pos.customers.updateCustomer, { customerId, expectedRevision: revision, name: NAME, phone: PHONE })],
  ];
  for (const [way, call] of ways) await expect(call(), way).rejects.toThrow();
  const nurse = await at.person('nurse', ['note', 'care', 'openAll']);
  await expect(nurse.query(api.visits.warnings.list, { customerId })).rejects.toThrow();
  expect(await nurse.query(api.visits.pageLink.target, { customerId })).toBeNull();
  await at.t.run(async ctx => {
    for (const table of ['orders', 'followUps', 'customerTagLinks', 'customerConsents', 'vouchers'] as const) {
      expect((await ctx.db.query(table).collect()).filter(row => 'customerId' in row && row.customerId === customerId), table).toEqual([]);
    }
    expect((await ctx.db.get(stayId))!.customerId).toBeUndefined();
    expect((await ctx.db.get(appointmentId))!.attendeeId).toBeUndefined();
  });
}, 30_000);

it('treats a stay or visit still linked to them as having nobody, so someone new can be linked', async () => {
  const at = await world();
  await at.erase();
  // Rows that reach an erased profile afterwards, however they got there.
  const stayId = await at.stay(TODAY, '2026-11-12', { customerId: at.customerId });
  const appointmentId = await at.appointment({ customerId: at.customerId });
  const stayVisit = visitKey({ kind: 'stay', bookingId: stayId, date: TODAY });
  const visit = visitKey({ kind: 'appointment', appointmentId });
  expect(await at.owner.query(api.visits.pageLink.target, { visit })).toEqual({ customerId: null, name: null });
  expect(await at.owner.query(api.visits.pageLink.target, { visit: stayVisit })).toEqual({ customerId: null, name: null });
  const rows = (await at.owner.query(api.visits.day.list, { source: 'appointments', limit: 50 })).rows;
  expect(rows.map(row => [row.name, row.customerId])).toEqual([['Guest', null]]);

  // The same person books again with the same number and address: a new profile.
  const made = await at.owner.mutation(api.visits.day.createCustomer, { name: NAME, phone: PHONE, email: EMAIL, anyway: false });
  expect(made.kind).toBe('created');
  const next = (made as { customerId: Id<'customers'> }).customerId;
  expect(next).not.toBe(at.customerId);
  await at.owner.mutation(api.visits.day.linkCustomer, { visit, customerId: next, expectedAppointmentRevision: (await at.read<{ revision?: number }>(appointmentId)).revision ?? 0 });
  await at.owner.mutation(api.visits.day.linkCustomer, { visit: stayVisit, customerId: next, expectedBookingRevision: (await at.read<{ revision?: number }>(stayId)).revision ?? 0 });
  expect((await at.read<{ attendeeId?: string }>(appointmentId)).attendeeId).toBe(next);
  expect((await at.read<{ customerId?: string }>(stayId)).customerId).toBe(next);
});

it('writes nothing for them on a visit record made from their old appointment', async () => {
  const at = await world();
  await at.erase();
  const appointmentId = await at.appointment({ customerId: at.customerId });
  // As the start check does: the source is built from the appointment itself, attendee and all.
  const written = await at.t.run(async ctx => {
    const source = appointmentSource((await ctx.db.get(appointmentId))!);
    expect(source.customerId).toBe(at.customerId);
    return ensureVisit(ctx, source, 'owner@example.com', 'no-page');
  });
  expect(written.customerId).toBeUndefined();
});

// ---------------------------------------------------------------- the page switched off again

const note = (at: Awaited<ReturnType<typeof world>>) => at.t.run(ctx => insertRow(ctx, 'careNotes', { customerId: at.customerId, text: 'Kept from when the page was on' }, new Map()));

it('lets the owner erase someone with records from when the page was on', async () => {
  const at = await world();
  await note(at);
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  expect(await at.owner.query(api.visits.erasure.available, { customerId: at.customerId })).toBe(true);
  await at.erase();
  expect(await at.owner.query(api.visits.erasure.status, { customerId: at.customerId })).toMatchObject({ state: 'completed' });
  await at.t.run(async ctx => {
    expect(await ctx.db.query('careNotes').collect()).toEqual([]);
    expect((await ctx.db.get(at.customerId))!.name).toBe('Erased customer');
  });
});

it('leaves a customer without such records as they were while the page is off', async () => {
  const at = await world();
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
  expect(await at.owner.query(api.visits.erasure.available, { customerId: at.customerId })).toBe(false);
  expect(await at.owner.query(api.visits.erasure.status, { customerId: at.customerId })).toMatchObject({ state: 'none' });
  await expect(at.look()).rejects.toThrow(OFF);
  await expect(at.start()).rejects.toThrow(OFF);
  const manager = await at.person('manager', undefined, { role: 'manager' });
  await note(at);
  await expect(manager.query(api.visits.erasure.available, { customerId: at.customerId })).rejects.toThrow();
  await expect(manager.mutation(api.visits.erasure.erase, { customerId: at.customerId, confirmName: NAME, operationKey: 'erase-1234' })).rejects.toThrow();
});

// ---------------------------------------------------------------- its own switch

const revisionOf = (at: Awaited<ReturnType<typeof world>>) => at.t.run(async ctx => (await ctx.db.get(at.customerId))!.revision ?? 0);

it.each(['', 'false', '1', 'TRUE'])('with its switch at "%s" nothing is offered or started, and archiving works as before', async value => {
  const at = await world();
  await note(at);
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', value);
  expect(await at.owner.query(api.visits.erasure.available, { customerId: at.customerId })).toBe(false);
  await expect(at.owner.query(api.visits.erasure.preview, { customerId: at.customerId })).rejects.toThrow(OFF);
  await expect(at.look()).rejects.toThrow(OFF);
  await expect(at.start()).rejects.toThrow(OFF);
  await at.t.run(async ctx => {
    expect(await ctx.db.query('careErasureJobs').collect()).toEqual([]);
    expect((await ctx.db.get(at.customerId))!).toMatchObject({ name: NAME, phone: PHONE });
  });
  await at.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: at.customerId, archived: true, expectedRevision: await revisionOf(at) });
  await at.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: at.customerId, archived: false, expectedRevision: await revisionOf(at) });
  expect((await at.t.run(ctx => ctx.db.get(at.customerId)))!).toMatchObject({ name: NAME, phone: PHONE });
});

it('switched off on the way, an erasing already begun is read and finished, and none starts after it', async () => {
  const at = await world();
  await note(at);
  await at.look();
  // Looked only: switched off, that doesn't start any more.
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', '');
  await expect(at.start()).rejects.toThrow(OFF);
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
  await at.start();
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', '');
  const status = () => at.owner.query(api.visits.erasure.status, { customerId: at.customerId });
  expect(await status()).toMatchObject({ state: 'running' });
  await at.t.run(async ctx => ctx.db.patch((await ctx.db.query('careErasureJobs').first())!._id, { status: 'failed' }));
  await at.start();
  await at.finish();
  expect(await status()).toMatchObject({ state: 'completed' });
  expect(await at.t.run(ctx => ctx.db.query('careNotes').collect())).toEqual([]);
  await expect(at.owner.mutation(api.visits.erasure.erase, { customerId: at.customerId, confirmName: '', operationKey: 'erase-again' })).rejects.toThrow(OFF);
});
