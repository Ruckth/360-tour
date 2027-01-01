// @vitest-environment edge-runtime
import type { WithoutSystemFields } from 'convex/server';
import { afterEach, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { insertRow } from '../tests/support/schema-rows';
import { nextMonth, resetCommission } from './testing/staffCommission.test-support';
import { asTestOwner } from './testing/staff.test-support';
import { at, months, monthSetup } from './testing/staffPayMonths.test-support';

vi.setConfig({ testTimeout: 60_000 });
afterEach(resetCommission);

const DEC = '2026-12';
type Setup = Awaited<ReturnType<typeof monthSetup>>;

const history = (s: Setup) => s.t.run(ctx => ctx.db.query('recordChanges')
  .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'staffPayMonth').eq('entityId', DEC)).take(50));
const paidBy = async (s: Setup) => Object.fromEntries((await s.report(DEC)).people.map(person => [person.name, person.paid]));
const opening = async (s: Setup) => {
  const report = await s.owner.query(months.report, {});
  return report.enabled ? report.month : null;
};

// 210
it('opens on last month until it is closed, then on this one', async () => {
  const s = await monthSetup();
  // In December nothing was ever paid for November, but the salaries of November are due: it opens there.
  expect(await opening(s)).toBe(DEC);
  vi.setSystemTime(nextMonth);
  expect(await opening(s)).toBe(DEC);
  await s.close();
  expect(await opening(s)).toBe('2027-01');
  await s.owner.mutation(months.reopen, { month: DEC, reason: 'A late bonus', expectedRevision: 1 });
  expect(await opening(s)).toBe(DEC);
  // A month asked for wins, whatever is open.
  expect((await s.report('2027-01')).month).toBe('2027-01');
});

// 402
it('ticks people one by one, and the month is paid with the last of them', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  const tick = (staffId: Id<'staff'>, closedAt = nextMonth) => s.owner.mutation(months.markPersonPaid, { month: DEC, staffId, closedAt });
  await expect(tick(s.a)).rejects.toThrow('Close December 2026 before marking it paid');
  await s.close();
  const before = await s.report(DEC);
  await expect(tick(s.a, nextMonth - 1)).rejects.toThrow('This month changed');
  expect(await tick(s.a)).toEqual({ paidAt: nextMonth, monthPaid: false });
  await expect(tick(s.a)).rejects.toThrow('Bee is already marked paid');
  expect(await paidBy(s)).toEqual({ Bee: { at: nextMonth, by: 'owner@example.com' }, Mali: null, Nok: null });
  // A tick changes no figure, and somebody already paid keeps the month from being opened again.
  const ticked = await s.report(DEC);
  expect([ticked.totals, ticked.people.map(person => person.total), ticked.status]).toEqual([before.totals, before.people.map(person => person.total), before.status]);
  await expect(s.owner.mutation(months.reopen, { month: DEC, reason: 'Fix', expectedRevision: 1 })).rejects.toThrow('Bee is marked paid for December 2026');
  await expect(s.owner.mutation(months.addAdjustment, { staffId: s.a, month: DEC, amount: 1000, label: 'Late', reason: 'Late' })).rejects.toThrow('December 2026 is closed');

  // A slip of the finger: while others still wait, any owner takes it back, also days later. The month can be opened again then.
  vi.setSystemTime(nextMonth + 3 * 86_400_000);
  const undo = (staffId: Id<'staff'>, paidAt: number) => s.owner.mutation(months.undoPersonPaid, { month: DEC, staffId, paidAt });
  await expect(undo(s.a, nextMonth - 1)).rejects.toThrow('changed since');
  expect(await undo(s.a, nextMonth)).toBeNull();
  expect((await paidBy(s)).Bee).toBeNull();
  const second = await asTestOwner(s.t, { emailVerified: true, email: 'second@example.com', tokenIdentifier: 'issuer|second' });
  await second.mutation(months.undoPersonPaid, { month: DEC, staffId: s.a, paidAt: (await tick(s.a)).paidAt });

  const first = (await tick(s.a)).paidAt, last = first + 120_000;
  vi.setSystemTime(last);
  await tick(s.b);
  expect(await tick(s.c)).toEqual({ paidAt: last, monthPaid: true });
  expect((await s.report(DEC)).status).toMatchObject({ state: 'paid', paidAt: last, paidBy: 'owner@example.com' });
  // Everybody paid: only a tick of the last minute, by whoever made it, comes back. That closes the month again; the others stay ticked.
  await expect(undo(s.a, first)).rejects.toThrow('within a minute');
  await expect(second.mutation(months.undoPersonPaid, { month: DEC, staffId: s.c, paidAt: last })).rejects.toThrow('by the person who marked it');
  vi.setSystemTime(last + 61_000);
  await expect(undo(s.c, last)).rejects.toThrow('within a minute');
  vi.setSystemTime(last + 59_000);
  await undo(s.c, last);
  expect((await s.report(DEC)).status.state).toBe('closed');
  expect(Object.entries(await paidBy(s)).filter(([, paid]) => paid).map(([name]) => name).sort()).toEqual(['Bee', 'Mali']);
  expect((await history(s)).map(row => row.kind)).toEqual(['closed', 'person_paid', 'person_paid_undone', 'person_paid', 'person_paid_undone', 'person_paid', 'person_paid', 'person_paid', 'paid', 'person_paid_undone', 'paid_undone']);
});

it('marks everybody left with Mark paid, and its undo leaves earlier ticks alone', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.close();
  await s.owner.mutation(months.markPersonPaid, { month: DEC, staffId: s.b, closedAt: nextMonth });
  vi.setSystemTime(nextMonth + 5_000);
  const { revision } = await s.owner.mutation(months.markPaid, { month: DEC, expectedRevision: 1 });
  expect(await paidBy(s)).toEqual({ Bee: { at: nextMonth + 5_000, by: 'owner@example.com' }, Mali: { at: nextMonth, by: 'owner@example.com' }, Nok: { at: nextMonth + 5_000, by: 'owner@example.com' } });
  await s.owner.mutation(months.undoPaid, { month: DEC, expectedRevision: revision });
  expect(await paidBy(s)).toEqual({ Bee: null, Mali: { at: nextMonth, by: 'owner@example.com' }, Nok: null });
});

it('reads a month marked paid before there were ticks as everybody paid', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.close();
  await s.t.run(async ctx => {
    const row = (await ctx.db.query('payMonths').first())!;
    await ctx.db.patch(row._id, { status: 'paid', paidAt: nextMonth, paidBy: 'owner@example.com' });
  });
  const paid = { at: nextMonth, by: 'owner@example.com' };
  expect(await paidBy(s)).toEqual({ Bee: paid, Mali: paid, Nok: paid });
});

// 399, the owner's side
it('says what of a month’s commission corrects an earlier month, the same once it is closed', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.close();
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId: s.sale.orderId, lineId: s.sale.lineId, amount: 53500,
    method: 'cash', currency: 'THB', reason: 'Partial refund', idempotencyKey: 'earlier-refund' });
  await s.drain();
  expect(await s.personIn('2027-01', s.a)).toMatchObject({ commissionTotal: -2500, earlier: [{ month: DEC, amount: -2500 }] });
  expect((await s.personIn(DEC, s.a))!.earlier).toEqual([]);
  vi.setSystemTime(at('2027-02-10'));
  await s.owner.mutation(months.close, { month: '2027-01', expectedRevision: 0 });
  expect((await s.personIn('2027-01', s.a))!.earlier).toEqual([{ month: DEC, amount: -2500 }]);
});

// 374
it('adds the same bonus to several people, all or none, and once however often it is pressed', async () => {
  const s = await monthSetup();
  const add = (over: Partial<{ staffIds: Id<'staff'>[]; amount: number; reason: string; requestKey: string }> = {}) => s.owner.mutation(months.addAdjustments,
    { staffIds: [s.a, s.b, s.c], month: DEC, amount: 50_000, label: 'New year', reason: 'Same for everyone', requestKey: 'press-1', ...over });
  const gone = await s.person('Gone');
  await s.t.run(ctx => ctx.db.delete(gone));
  await expect(add({ staffIds: [s.a, gone] })).rejects.toThrow('Staff member not found');
  await expect(add({ staffIds: [s.a, s.a] })).rejects.toThrow('each once');
  await expect(add({ staffIds: [] })).rejects.toThrow('Choose 1–100 people');
  await expect(add({ amount: 0 })).rejects.toThrow('other than ฿0');
  await expect(add({ reason: ' ' })).rejects.toThrow('reason');
  // Mali already has as many as one person may have: nobody gets one.
  await s.t.run(async ctx => {
    for (let i = 0; i < 50; i++) await ctx.db.insert('payLines', { staffId: s.b, month: DEC, kind: 'adjustment', amount: 100, label: 'Tip', fromClose: false, status: 'active', actor: 'owner@example.com', createdAt: 1 });
  });
  await expect(add()).rejects.toThrow('at most 50');
  expect((await s.lines()).filter(line => line.label === 'New year')).toEqual([]);

  expect(await add({ staffIds: [s.a, s.c] })).toEqual({ added: 2 });
  expect(await add({ staffIds: [s.a, s.c] })).toEqual({ added: 0 });
  await expect(add({ staffIds: [s.a, s.c], amount: 60_000 })).rejects.toThrow('already have this one');
  // An answer that got lost, and people changed since: nobody gets it twice, whoever is named first.
  const kan = await s.person('Kan');
  await expect(add({ staffIds: [kan, s.a] })).rejects.toThrow('already have this one');
  expect((await s.lines()).filter(line => line.label === 'New year').map(line => [line.staffId, line.amount, line.reason, line.actor]))
    .toEqual([[s.a, 50_000, 'Same for everyone', 'owner@example.com'], [s.c, 50_000, 'Same for everyone', 'owner@example.com']]);
  expect((await history(s)).map(row => [row.kind, (row.after as { staffId: string }).staffId])).toEqual([['adjustment_added', s.a], ['adjustment_added', s.c]]);
  vi.setSystemTime(nextMonth);
  await s.close();
  await expect(add({ requestKey: 'press-2' })).rejects.toThrow('December 2026 is closed');
});

// 395
const WEEKDAYS = [1, 2, 3, 4, 5];
const shift = (weekday: number, start = '10:00', end = '18:00') => ({ weekday, start, end });

async function rostered(s: Setup, staffId: Id<'staff'>, knownSince = '2026-06-01') {
  await s.t.run(async ctx => {
    await ctx.db.insert('staffPatternVersions', { staffId, workingHours: WEEKDAYS.map(day => shift(day)), breaks: WEEKDAYS.map(day => ({ ...shift(day, '13:00', '14:00'), label: 'Lunch' })),
      effectiveFrom: knownSince, recordedAt: 1, actor: 'owner@example.com', provenance: 'created' });
    const timeOff = (start: number, end: number) => ctx.db.insert('staffTimeOff', { staffId, start, end, label: 'Leave' });
    // Two whole days, and the last three hours of a third.
    await timeOff(at('2026-12-07', '00:00'), at('2026-12-09', '00:00'));
    await timeOff(at('2026-12-10', '15:00'), at('2026-12-10', '18:00'));
  });
}

it('suggests day pay from the roster, and adds it only when it is confirmed, once', async () => {
  const s = await monthSetup();
  await rostered(s, s.b);
  const dayPay = (staffId = s.b, month = DEC) => s.owner.query(months.dayPay, { staffId, month });
  expect(await dayPay()).toBeNull(); // December is still running.
  vi.setSystemTime(nextMonth);
  expect(await dayPay(s.a)).toBeNull(); // A monthly salary.
  // 23 weekdays in December 2026, two of them off; an afternoon off still counts as a day.
  const stretch = { from: '2026-12-01', to: '2026-12-31', unit: 'day', rate: 60_000, rostered: 2300, off: 200, quantity: 2100 };
  expect(await dayPay()).toEqual({ stretches: [stretch], unknown: 0, added: false });
  // Nothing is added by looking, or by closing.
  expect((await s.personIn(DEC, s.b))!.total).toBe(0);

  const add = (over: Partial<{ quantity: number; rate: number; from: string }> = {}) => s.owner.mutation(months.addDayPayLine,
    { staffId: s.b, month: DEC, stretches: [{ from: '2026-12-01', unit: 'day', rate: 60_000, quantity: 2050, ...over }] });
  await expect(add({ rate: 70_000 })).rejects.toThrow('rate changed');
  await expect(add({ from: '2026-12-02' })).rejects.toThrow('rate changed');
  await expect(add({ quantity: 3101 })).rejects.toThrow('Enter 0–31 days');
  await expect(add({ quantity: 1.5 })).rejects.toThrow('Enter 0–31 days');
  await expect(add({ quantity: 0 })).rejects.toThrow('other than ฿0');
  await add();
  expect(await s.personIn(DEC, s.b)).toMatchObject({ total: 1_230_000, adjustments: 1_230_000,
    lines: [{ kind: 'adjustment', origin: 'roster', amount: 1_230_000, label: 'Day pay · 20.5 days', reason: '20.5 × ฿600 = ฿12,300' }] });
  expect((await dayPay())!.added).toBe(true);
  await expect(add()).rejects.toThrow('Day pay for December 2026 is already added');
  // Removed, it can be added again; a closed month takes none.
  const [line] = await s.lines();
  await s.owner.mutation(months.removeAdjustment, { lineId: line!._id, reason: 'Wrong count' });
  await add({ quantity: 2100 });
  await s.close();
  expect(await dayPay()).toBeNull();
  await expect(add()).rejects.toThrow('December 2026 is closed');
  expect((await s.report(DEC)).totals).toMatchObject({ adjustments: 1_260_000 });
});

it('pays by the hour without breaks and time off, over each rate, and says where the roster has gaps', async () => {
  const s = await monthSetup();
  const nid = await s.person('Nid', { workingHours: WEEKDAYS.map(day => shift(day)), breaks: [] });
  await rostered(s, nid, '2026-12-14');
  await s.plan(nid, { salary: { kind: 'hourly', amount: 10_050 } });
  await s.plan(nid, { salary: { kind: 'hourly', amount: 12_000 } }, '2026-12-14');
  vi.setSystemTime(nextMonth);
  // 1–13 December: 9 weekdays of 7 paid hours, less two days and three hours. From the 14th: 14 weekdays.
  expect(await s.owner.query(months.dayPay, { staffId: nid, month: DEC })).toEqual({
    stretches: [
      { from: '2026-12-01', to: '2026-12-13', unit: 'hour', rate: 10_050, rostered: 6300, off: 1700, quantity: 4600 },
      { from: '2026-12-14', to: '2026-12-31', unit: 'hour', rate: 12_000, rostered: 9800, off: 0, quantity: 9800 },
    ],
    unknown: 13, added: false,
  });
  await s.owner.mutation(months.addDayPayLine, { staffId: nid, month: DEC, stretches: [
    { from: '2026-12-01', unit: 'hour', rate: 10_050, quantity: 4625 }, { from: '2026-12-14', unit: 'hour', rate: 12_000, quantity: 9800 },
  ] });
  // 46.25 × ฿100.50 = ฿4,648.125, rounded once; and 98 × ฿120.
  expect((await s.personIn(DEC, nid))!.lines).toMatchObject([{ amount: 464_813 + 1_176_000, label: 'Hour pay · 46.25 hours + 98 hours', reason: '46.25 × ฿100.50 = ฿4,648.13; 98 × ฿120 = ฿11,760' }]);
});

it('counts a leaver’s days only up to the day they left', async () => {
  const s = await monthSetup();
  await rostered(s, s.b);
  await s.t.run(ctx => ctx.db.patch(s.b, { status: 'archived', archivedAt: at('2026-12-11', '18:00') }));
  vi.setSystemTime(nextMonth);
  expect(await s.owner.query(months.dayPay, { staffId: s.b, month: DEC })).toMatchObject({ stretches: [{ to: '2026-12-11', rostered: 900, off: 200, quantity: 700 }] });
});

// 356
it('says since when sales were counted and how many of the month were missed', async () => {
  const s = await monthSetup();
  const counting = (month = DEC) => s.owner.query(months.counting, { month });
  expect(await counting()).toBeNull(); // Nothing kept yet: nothing claimed.
  // Two bills paid before staff pay counted anything, one of them with nobody named on it.
  const [early, unnamed] = [await s.walkIn(), await s.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'service', serviceId: s.serviceId } })];
  await s.t.run(async ctx => {
    for (const { orderId } of [early, unnamed]) await ctx.db.patch(orderId, { status: 'paid', paymentEffectiveAt: at('2026-12-05') });
  });
  vi.setSystemTime(at('2026-12-17', '03:00'));
  await s.t.mutation(internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
  await s.drain();
  // It started two days before the first nightly check, on the 15th.
  expect(await counting()).toEqual({ spans: [{ from: at('2026-12-01', '00:00'), to: at('2026-12-15', '03:00') }], missing: 1, more: false });
  expect(await s.rows(early.sourceKey)).toEqual([]); // Never counted later by itself.

  // Checked every night, it is one run; January is whole.
  for (const day of ['18', '19', '20']) {
    vi.setSystemTime(at(`2026-12-${day}`, '03:00'));
    await s.t.mutation(internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
  }
  expect(await s.t.run(ctx => ctx.db.query('payCounting').take(10))).toHaveLength(1);
  vi.setSystemTime(at('2027-01-20', '03:00'));
  expect(await counting('2027-01')).toBeNull();
  // Off for longer than the two days it looks back: the pause is a gap of its own.
  await s.t.mutation(internal.services.pay.commission.sweep, { phase: 'orders', cursor: null, since: 0 });
  expect((await counting('2027-01'))!.spans).toEqual([{ from: at('2027-01-01', '00:00'), to: at('2027-01-18', '03:00') }]);
  expect((await counting())!.spans).toEqual([
    { from: at('2026-12-01', '00:00'), to: at('2026-12-15', '03:00') }, { from: at('2026-12-20', '03:00'), to: at('2027-01-01', '00:00') },
  ]);
});

it('also misses visits paid without a bill and used sessions, each once, and nothing that has nobody to pay', async () => {
  const s = await monthSetup();
  const missing = async () => (await s.owner.query(months.counting, { month: DEC }))!.missing;
  await s.t.run(ctx => ctx.db.insert('payCounting', { from: at('2026-12-10'), through: at('2026-12-16') }));
  expect(await missing()).toBe(0);
  // Taken on the calendar, no bill: the sweep counts these by the visit's own payment.
  const visit = await s.visit({ start: at('2026-12-05'), status: 'completed', paymentStatus: 'paid', paidAt: at('2026-12-05'), amountPaid: 107_000 });
  await s.visit({ start: at('2026-12-06'), status: 'cancelled', paymentStatus: 'paid', paidAt: at('2026-12-06'), amountPaid: 107_000 });
  await s.visit({ start: at('2026-12-12'), status: 'completed', paymentStatus: 'paid', paidAt: at('2026-12-12'), amountPaid: 107_000 });
  expect(await missing()).toBe(1);
  // With a session of a package: no money came in that day, the therapist earns on it all the same.
  const covered = await s.visit({ start: at('2026-12-07'), status: 'completed', paymentStatus: 'paid' });
  await s.t.run(async ctx => {
    const grantId = await insertRow(ctx, 'sessionGrants', {});
    const useId = await insertRow(ctx, 'sessionUses', { kind: 'use', bucket: 'paid', unit: 1, grantId, activeAppointmentId: covered, before: { paid: 1, goodwill: 0 }, after: { paid: 0, goodwill: 0 }, createdAt: at('2026-12-07') });
    await ctx.db.patch(covered, { coverage: { grantId, useId, priceBefore: 107_000 } });
  });
  expect(await missing()).toBe(2);
  // Given back in full: nobody earns on it.
  const back = await s.walkIn();
  await s.pay(back.orderId);
  await s.t.run(ctx => ctx.db.patch(back.orderId, { paymentEffectiveAt: at('2026-12-08') }));
  expect(await missing()).toBe(3);
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId: back.orderId, lineId: back.lineId, amount: 107_000, method: 'cash', currency: 'THB', reason: 'All back', idempotencyKey: 'refund-all' });
  expect(await missing()).toBe(2);
  // Counted after all, it is not missing.
  await s.sync(`appointment:${visit}`);
  expect(await missing()).toBe(1);
});

it('names the month somebody would stop seeing with their sign-in', async () => {
  const s = await monthSetup();
  const unpaid = (staffId = s.a) => s.owner.query(months.unpaid, { staffId });
  vi.setSystemTime(nextMonth);
  expect(await unpaid()).toBeNull(); // My pay is closed to staff.
  const current = await s.owner.query(api.services.pay.programme.current, {});
  if (!current.enabled) throw new Error('Staff pay is off');
  await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: current.version, expectedInForce: current.inForceVersion, expectedScheduled: current.scheduled.map(row => row.version),
    reason: 'Show My pay', programme: { ...current.programme, staffView: { ...current.programme.staffView, selfView: true } } });
  expect(await unpaid()).toBe(DEC);
  await s.close();
  expect(await unpaid()).toBe(DEC);
  await s.owner.mutation(months.markPersonPaid, { month: DEC, staffId: s.a, closedAt: nextMonth });
  expect(await unpaid()).toBe('2027-01'); // The days of this month so far.
  expect(await unpaid(await s.person('New', { hireDate: '2027-01-02' }))).toBeNull();
  await expect(s.manager.query(months.unpaid, { staffId: s.a })).rejects.toThrow('Not authorized');
  vi.stubEnv('STAFF_PAY_ENABLED', '');
  expect(await unpaid()).toBeNull();
});

it('confirms a month of day pay above what a bonus typed by hand may be', async () => {
  const s = await monthSetup();
  const lead = await s.person('Lead', { workingHours: WEEKDAYS.map(day => shift(day)), breaks: [] });
  await s.plan(lead, { salary: { kind: 'daily', amount: 500_000 } });
  vi.setSystemTime(nextMonth);
  const { stretches } = (await s.owner.query(months.dayPay, { staffId: lead, month: DEC }))!;
  await s.owner.mutation(months.addDayPayLine, { staffId: lead, month: DEC, stretches: stretches.map(({ from, unit, rate, quantity }) => ({ from, unit, rate, quantity })) });
  expect((await s.personIn(DEC, lead))!.total).toBe(11_500_000);
  await expect(s.owner.mutation(months.addAdjustment, { staffId: lead, month: DEC, amount: 11_500_000, label: 'Day pay', reason: 'By hand' })).rejects.toThrow('at most ฿100,000');
});

it('stops counting missed bills at sixty and says there are more', async () => {
  const s = await monthSetup();
  const bill = await s.walkIn();
  await s.t.run(async ctx => {
    // A copy without what the database gives each row itself.
    const copy = <Table extends 'orders' | 'orderLines'>(row: Doc<Table>) => {
      const kept: Partial<Doc<Table>> = { ...row };
      delete kept._id;
      delete kept._creationTime;
      return kept as WithoutSystemFields<Doc<Table>>;
    };
    const order = copy<'orders'>((await ctx.db.get(bill.orderId))!), line = copy<'orderLines'>((await ctx.db.get(bill.lineId))!);
    for (let i = 0; i < 61; i++) {
      const orderId = await ctx.db.insert('orders', { ...order, status: 'paid', paymentEffectiveAt: at('2026-12-02') + i });
      await ctx.db.insert('orderLines', { ...line, orderId });
    }
    await ctx.db.insert('payCounting', { from: at('2026-12-10'), through: at('2026-12-16') });
  });
  expect(await s.owner.query(months.counting, { month: DEC })).toMatchObject({ missing: 60, more: true });
});

it('refuses all of it to a manager, and with staff pay off', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.close();
  const calls = (as: Setup['manager']) => ({
    reads: [() => as.query(months.report, {}), () => as.query(months.counting, { month: DEC }), () => as.query(months.dayPay, { staffId: s.b, month: DEC })],
    writes: [
      () => as.mutation(months.markPersonPaid, { month: DEC, staffId: s.a, closedAt: nextMonth }),
      () => as.mutation(months.undoPersonPaid, { month: DEC, staffId: s.a, paidAt: nextMonth }),
      () => as.mutation(months.addAdjustments, { staffIds: [s.a], month: '2027-01', amount: 100, label: 'Tip', reason: 'Tip', requestKey: 'k' }),
      () => as.mutation(months.addDayPayLine, { staffId: s.b, month: DEC, stretches: [{ from: '2026-12-01', unit: 'day', rate: 60_000, quantity: 100 }] }),
    ],
  });
  const manager = calls(s.manager), owner = calls(s.t.withIdentity({ emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' }));
  for (const call of [...manager.reads, ...manager.writes]) await expect(call()).rejects.toThrow('Not authorized');
  vi.stubEnv('STAFF_PAY_ENABLED', '');
  expect(await Promise.all(owner.reads.map(call => call()))).toEqual([{ enabled: false }, null, null]);
  for (const call of owner.writes) await expect(call()).rejects.toThrow('Staff pay is switched off');
});
