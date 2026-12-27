// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { resortDateTime, resortMidnight } from './shared/time';

/* Ask AI task: change one day's shift through the roster's own rules, with Undo and redo. */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };
const changes = api.concierge.staffTasks.changes;
const refusal = (code: string, extra: Record<string, unknown> = {}) => expect.objectContaining({ data: expect.objectContaining({ code, ...extra }) });
const NOW = Date.UTC(2026, 11, 21, 5);
/** A Monday. */
const DAY = '2027-01-04';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllEnvs(); });

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const branchId = await t.run(ctx => seedTestBranch(ctx));
  const nok = await t.run(ctx => ctx.db.insert('staff', {
    name: 'Nok', role: 'Therapist', color: '#abc', status: 'active',
    workingHours: [{ weekday: 1, start: '09:00', end: '17:00' }], breaks: [{ weekday: 1, start: '12:00', end: '13:00', label: 'Lunch' }],
    createdAt: NOW, updatedAt: NOW,
  }));
  return { t, owner, branchId, nok };
}
type Fx = Awaited<ReturnType<typeof setup>>;

async function confirmed(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  expect(await fx.owner.mutation(changes.confirm, { changeId })).toMatchObject({ status: 'confirmed' });
}

async function undo(fx: Fx, changeId: Id<'staffTaskChanges'>) {
  const card = await fx.owner.mutation(changes.prepareUndo, { changeId });
  await confirmed(fx, card.changeId);
  return card;
}

const asManager = async (fx: Fx) => {
  await fx.t.run(ctx => ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [fx.branchId], createdAt: NOW, updatedAt: NOW, updatedByEmail: 'system:test' }));
  return { ...fx, owner: fx.t.withIdentity(MANAGER) as Fx['owner'] };
};

// ---------- Shift ----------

type Shift = Partial<{ date: string; shifts: string[]; breaks: string[] }>;
const shift = (fx: Fx, over: Shift = {}) => fx.owner.mutation(changes.prepare, {
  request: { kind: 'change_shift', args: { staff_id: fx.nok, date: DAY, shifts: ['10:00-18:00'], ...over } },
});
const day = (fx: Fx) => fx.t.run(async ctx => {
  const row = await ctx.db.query('staffDays').withIndex('by_staff_date', q => q.eq('staffId', fx.nok).eq('date', DAY)).unique();
  return row && { shifts: row.shifts, breaks: row.breaks };
});
const lunch = { start: '12:00', end: '13:00', label: 'Lunch' };

const addAppointment = (fx: Fx, time: string, keptMin = 0) => fx.t.run(async ctx => {
  const serviceId = await ctx.db.insert('services', {
    slug: `massage-${time}`, name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 0, price: 1000, currency: 'THB',
    staffIds: [fx.nok], status: 'active', createdAt: NOW, updatedAt: NOW,
  });
  const start = resortDateTime(DAY, time);
  await ctx.db.insert('appointments', {
    serviceId, staffId: fx.nok, start, end: start + 3_600_000, blockedUntil: start + 3_600_000 + keptMin * 60_000, guestName: 'Secret Guest', guestPhone: '0812345678',
    guestPhoneDigits: '0812345678', source: 'admin', status: 'booked', paymentStatus: 'unpaid', price: 1000, currency: 'THB', confirmationCode: 'SPA',
    accessToken: 'test-only', revision: 0, createdAt: NOW, amountPaid: 0, amountRefunded: 0, serviceNameSnapshot: 'Massage', staffNameSnapshot: 'Nok',
  });
});

describe('Ask AI: change a shift', () => {
  it('shows the hours before and after, saves that day only, and Undo and redo move it back and forth', async () => {
    const fx = await setup();
    const card = await shift(fx);
    expect(card.card.rows).toEqual([
      { label: 'staffMember', value: { type: 'text', text: 'Nok' } },
      { label: 'shiftDay', value: { type: 'date', date: DAY } },
      { label: 'shiftHours', value: { type: 'text', text: '10:00–18:00' }, before: { type: 'text', text: '09:00–17:00' } },
      { label: 'shiftBreaks', value: { type: 'text', text: '12:00–13:00' } },
    ]);
    expect(await day(fx)).toBeNull();
    await confirmed(fx, card.changeId);
    const saved = { shifts: [{ start: '10:00', end: '18:00' }], breaks: [lunch] };
    expect(await day(fx)).toEqual(saved);
    const undone = await undo(fx, card.changeId);
    expect(await day(fx)).toBeNull();
    await undo(fx, undone.changeId);
    expect(await day(fx)).toEqual(saved);
  });

  it('makes a day off', async () => {
    const fx = await setup();
    const card = await shift(fx, { shifts: [] });
    expect(card.card.rows).toContainEqual({ label: 'shiftHours', value: { type: 'choice', choice: 'dayOff' }, before: { type: 'text', text: '09:00–17:00' } });
    await confirmed(fx, card.changeId);
    expect(await day(fx)).toEqual({ shifts: [], breaks: [] });
  });

  it("gives the roster's own refusal for overlaps, hours past midnight and a break left outside", async () => {
    const fx = await setup();
    await expect(shift(fx, { shifts: ['09:00-14:00', '13:00-18:00'] })).rejects.toEqual(refusal('shifts_overlap'));
    await expect(shift(fx, { shifts: ['22:00-02:00'] })).rejects.toEqual(refusal('shift_end_before_start'));
    await expect(shift(fx, { shifts: ['14:00-22:00'] })).rejects.toEqual(refusal('break_outside_shift'));
    await expect(shift(fx, { shifts: ['09:00-17:00'] })).rejects.toEqual(refusal('shift_unchanged'));
    await expect(shift(fx, { shifts: ['2pm'] })).rejects.toEqual(refusal('invalid_args'));
    await confirmed(fx, (await shift(fx, { shifts: ['14:00-22:00'], breaks: [] })).changeId);
    expect(await day(fx)).toEqual({ shifts: [{ start: '14:00', end: '22:00' }], breaks: [] });
  });

  it('never schedules over a booked appointment: it says how many and when, at prepare and at Confirm', async () => {
    const fx = await setup();
    const card = await shift(fx);
    await addAppointment(fx, '09:00');
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'shift_has_appointments' });
    await expect(shift(fx)).rejects.toEqual(refusal('shift_has_appointments', { count: 1, times: '09:00–10:00' }));
    expect(await day(fx)).toBeNull();
  });

  it('refuses an Undo that would leave an appointment booked since outside', async () => {
    const fx = await setup();
    const card = await shift(fx);
    await confirmed(fx, card.changeId);
    await addAppointment(fx, '17:00');
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId })).rejects.toEqual(refusal('shift_has_appointments', { count: 1 }));
  });

  it('warns on the card when the hours sit over time off, and saves them as the Roster does', async () => {
    const fx = await setup();
    await fx.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: fx.nok, start: resortMidnight(DAY), end: resortMidnight('2027-01-05'), label: 'Sick' }));
    const card = await shift(fx);
    expect(card.card.rows).toContainEqual({ label: 'shiftOverTimeOff', value: { type: 'choice', choice: 'awayThen' } });
    // The reason is theirs: neither the card nor what the AI reads about it says it.
    expect(JSON.stringify(card)).not.toContain('Sick');
    await confirmed(fx, card.changeId);
    expect(await day(fx)).not.toBeNull();
  });

  const awayThatDay = (fx: Fx) => fx.t.run(ctx => ctx.db.insert('staffTimeOff', { staffId: fx.nok, start: resortMidnight(DAY), end: resortMidnight('2027-01-05'), label: 'Sick' }));

  it('goes stale when time off was added after the card, so it is never saved over unseen', async () => {
    const fx = await setup();
    const card = await shift(fx);
    await awayThatDay(fx);
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toEqual({ status: 'stale', refusal: 'changed_since' });
    expect(await day(fx)).toBeNull();
  });

  it('shows time off on an Undo that brings working hours back, not on a day off', async () => {
    const fx = await setup();
    await awayThatDay(fx);
    const card = await shift(fx, { shifts: [] });
    expect(card.card.rows.some(row => row.label === 'shiftOverTimeOff')).toBe(false);
    await confirmed(fx, card.changeId);
    const back = await fx.owner.mutation(changes.prepareUndo, { changeId: card.changeId });
    expect(back.card.rows).toContainEqual({ label: 'shiftOverTimeOff', value: { type: 'choice', choice: 'awayThen' } });
  });

  it('says how long is kept free after an appointment that would be outside', async () => {
    const fx = await setup();
    await addAppointment(fx, '16:00', 30);
    await expect(shift(fx, { shifts: ['09:00-17:00'], breaks: [] })).rejects.toEqual(refusal('shift_has_appointments', { count: 1, times: '16:00–17:00 +30 min' }));
  });

  it("keeps each named break's own label, and calls a new one Break", async () => {
    const fx = await setup();
    const two = [lunch, { start: '15:00', end: '15:15', label: 'Prayer' }];
    await fx.owner.mutation(api.services.roster.applyCells, { cells: [{ staffId: fx.nok, date: DAY }], shifts: [{ start: '09:00', end: '17:00' }], breaks: two });
    await confirmed(fx, (await shift(fx, { breaks: ['15:30-15:45', '12:00-13:00'] })).changeId);
    expect((await day(fx))?.breaks).toEqual([lunch, { start: '15:30', end: '15:45', label: 'Prayer' }]);
    await confirmed(fx, (await shift(fx, { breaks: ['11:00-11:15'] })).changeId);
    expect((await day(fx))?.breaks).toEqual([{ start: '11:00', end: '11:15', label: 'Break' }]);
  });

  it('goes stale when the day changed since, and refuses Undo after a later change', async () => {
    const fx = await setup();
    const card = await shift(fx);
    const other = () => fx.owner.mutation(api.services.roster.applyCells, { cells: [{ staffId: fx.nok, date: DAY }], shifts: [{ start: '08:00', end: '15:00' }], breaks: [] });
    await other();
    expect(await fx.owner.mutation(changes.confirm, { changeId: card.changeId })).toMatchObject({ status: 'stale' });
    const second = await shift(fx);
    await confirmed(fx, second.changeId);
    await other();
    await expect(fx.owner.mutation(changes.prepareUndo, { changeId: second.changeId })).rejects.toEqual(refusal('changed_since'));
  });

  it('is for owners only', async () => {
    const fx = await asManager(await setup());
    await expect(shift(fx)).rejects.toThrow('Not authorized');
  });

  it("gives the chat one day's hours, with no guest or contact", async () => {
    const fx = await setup();
    await addAppointment(fx, '10:00');
    vi.stubEnv('ASK_AI_ENABLED', '1');
    const threadId = await fx.t.run(ctx => ctx.db.insert('staffAssistantThreads', { tokenIdentifier: OWNER.tokenIdentifier, email: OWNER.email, title: 'Roster', createdAt: NOW, updatedAt: NOW }));
    const answer = await fx.t.query(internal.concierge.staffAssistantTurn.readTool, { threadId, name: 'find_shifts', args: { query: 'no', date: DAY } });
    expect(JSON.parse(answer)).toEqual({
      today: '2026-12-21', date: DAY, next_day: '2027-01-05', more: false,
      staff: [{ staff_id: fx.nok, name: 'Nok', shifts: ['09:00-17:00'], breaks: ['12:00-13:00'], appointments: 1, time_off: false }],
    });
    for (const secret of ['Secret', '0812345678', '@']) expect(answer).not.toContain(secret);
  });
});
