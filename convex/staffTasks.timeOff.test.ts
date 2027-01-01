// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resortDateTime, resortMidnight } from './shared/time';

/* Ask AI task: record a staff member's time off, with Undo and redo. */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const NOW = Date.UTC(2026, 11, 21, 5);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const nok = await t.run(ctx => ctx.db.insert('staff', {
    name: 'Nok', role: 'Therapist', color: '#abc', status: 'active', workingHours: [], breaks: [], createdAt: NOW, updatedAt: NOW,
  }));
  return { t, owner, nok };
}
type Fx = Awaited<ReturnType<typeof setup>>;
type Over = Partial<{ first_day: string; last_day: string; start_time: string; end_time: string; reason: string }>;

const prepare = (fx: Fx, over: Over = {}) => fx.owner.mutation(changes.prepare, {
  request: { kind: 'record_time_off', args: { staff_id: fx.nok, first_day: '2027-01-04', reason: 'Annual leave', ...over } },
});

async function confirmed(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  expect(await fx.owner.mutation(changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
}

async function undo(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  const card = await fx.owner.mutation(changes.prepareUndo, { changeId });
  await confirmed(fx, card.changeId);
  return card;
}

const timeOff = (fx: Fx) => fx.t.run(async ctx => (await ctx.db.query('staffTimeOff').collect()).map(({ start, end, label }) => ({ start, end, label })));

const addAppointment = (fx: Fx, date: string) => fx.t.run(async ctx => {
  const serviceId = await ctx.db.insert('services', {
    slug: `massage-${date}`, name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 1000, currency: 'THB',
    staffIds: [fx.nok], status: 'active', createdAt: NOW, updatedAt: NOW,
  });
  const start = resortDateTime(date, '10:00');
  await ctx.db.insert('appointments', {
    serviceId, staffId: fx.nok, start, end: start + 3_600_000, blockedUntil: start + 3_600_000, guestName: 'Secret Guest', guestPhone: '0812345678',
    guestPhoneDigits: '0812345678', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 1000, currency: 'THB', confirmationCode: 'SPA',
    accessToken: 'test-only', revision: 0, createdAt: NOW, amountPaid: 0, amountRefunded: 0, serviceNameSnapshot: 'Massage', staffNameSnapshot: 'Nok',
  });
});

describe('Ask AI: record time off', () => {
  it('records whole days, and Undo and redo take it off and put it back', async () => {
    const fx = await setup();
    const card = await prepare(fx, { last_day: '2027-01-06' });
    expect(card.card.rows).toEqual([
      { label: 'staffMember', value: { type: 'text', text: 'Nok' } },
      { label: 'firstDay', value: { type: 'date', date: '2027-01-04' } },
      { label: 'lastDay', value: { type: 'date', date: '2027-01-06' } },
      { label: 'hours', value: { type: 'choice', choice: 'allDay' } },
      { label: 'reason', value: { type: 'text', text: 'Annual leave' } },
      { label: 'appointmentsInWay', value: { type: 'count', count: 0 } },
    ]);
    expect(await timeOff(fx)).toEqual([]);
    await confirmed(fx, card.changeId);
    const saved = [{ start: resortMidnight('2027-01-04'), end: resortMidnight('2027-01-07'), label: 'Annual leave' }];
    expect(await timeOff(fx)).toEqual(saved);
    const undone = await undo(fx, card.changeId);
    expect(await timeOff(fx)).toEqual([]);
    await undo(fx, undone.changeId);
    expect(await timeOff(fx)).toEqual(saved);
  });

  it('records a few hours', async () => {
    const fx = await setup();
    const card = await prepare(fx, { start_time: '13:00', end_time: '15:30' });
    expect(card.card.rows).toContainEqual({ label: 'hours', value: { type: 'text', text: '13:00–15:30' } });
    await confirmed(fx, card.changeId);
    expect(await timeOff(fx)).toEqual([{ start: resortDateTime('2027-01-04', '13:00'), end: resortDateTime('2027-01-04', '15:30'), label: 'Annual leave' }]);
    await expect(prepare(fx, { start_time: '15:00', end_time: '13:00' })).rejects.toEqual(refusal('invalid_date_range'));
    await expect(prepare(fx, { last_day: '2028-02-01' })).rejects.toEqual(refusal('range_too_long'));
    await expect(prepare(fx, { start_time: '9am' })).rejects.toEqual(refusal('invalid_args'));
  });

  it('saves over booked appointments and says how many need cover; one more since the card was made is another card', async () => {
    const fx = await setup();
    const card = await prepare(fx);
    await addAppointment(fx, '2027-01-04');
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    const again = await prepare(fx);
    expect(again.card.rows).toContainEqual({ label: 'appointmentsInWay', value: { type: 'count', count: 1 } });
    await confirmed(fx, again.changeId);
    expect(await timeOff(fx)).toHaveLength(1);
  });

  it('refuses Undo once the time off was edited; redo saves it also when an appointment took the time', async () => {
    const fx = await setup();
    const card = await prepare(fx);
    await confirmed(fx, card.changeId);
    const row = await fx.t.run(async ctx => (await ctx.db.query('staffTimeOff').first())!);
    const pending = await fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    await fx.owner.mutation(api.services.commands.updateTimeOff.updateTimeOff, { timeOffId: row._id, start: row.start, end: row.end, label: 'Sick' });
    expect(await fx.owner.mutation(changes.confirm, { changeId: pending.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('changed_since'));

    await fx.t.run(ctx => ctx.db.patch(row._id, { label: 'Annual leave' }));
    const undone = await undo(fx, card.changeId);
    await addAppointment(fx, '2027-01-04');
    const redo = await undo(fx, undone.changeId);
    expect(redo.card.rows).toContainEqual({ label: 'appointmentsInWay', value: { type: 'count', count: 1 } });
    expect(await timeOff(fx)).toHaveLength(1);
  });

  it('is for owners only', async () => {
    const fx = await setup();
    await fx.t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
    });
    await expect(prepare({ ...fx, owner: fx.t.withIdentity(MANAGER) as Fx['owner'] })).rejects.toThrow('Not authorized');
  });

  it('finds staff and their upcoming time off, with no guest or contact', async () => {
    const fx = await setup();
    await addAppointment(fx, '2027-02-01');
    await fx.t.run(async ctx => {
      await ctx.db.insert('staffTimeOff', { staffId: fx.nok, start: resortMidnight('2026-11-01'), end: resortMidnight('2026-11-02'), label: 'Past' });
      await ctx.db.insert('staffTimeOff', { staffId: fx.nok, start: resortMidnight('2027-01-04'), end: resortMidnight('2027-01-05'), label: 'Call 0898765432' });
    });
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await fx.t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Leave', createdAt: NOW, updatedAt: NOW }));
    const answer = await fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'find_staff_time_off', args: { query: 'no' } });
    expect(JSON.parse(answer)).toEqual({
      today: '2026-12-21', more: false,
      staff: [{ staff_id: fx.nok, name: 'Nok', time_off: [{ first_day: '2027-01-04', last_day: '2027-01-04', reason: 'Call [redacted-number]' }] }],
    });
    for (const secret of ['Secret', '0812345678', '0898765432', '@']) expect(answer).not.toContain(secret);
  });
});
