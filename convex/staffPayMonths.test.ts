// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import { monthCommission } from './services/private/pay/ledger';
import { monthPayLines } from './services/private/pay/months';
import type { PlanChange } from './shared/staffPay/plans';
import type { PayProgramme } from './shared/staffPay/programme';
import { resortDateTime } from './shared/time';
import { commissionSetup, nextMonth, resetCommission } from './testing/staffCommission.test-support';

afterEach(resetCommission);

const months = api.services.pay.months;
/** Each case runs payments, the ledger and month closes through the harness; a cold start can pass 5 s on a busy machine. */
const SLOW = 30_000;
const GOOD = { serviceSales: 0, servicesDone: 0, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 1 };
const at = (date: string, time = '10:00') => resortDateTime(date, time);

async function monthSetup() {
  const s = await commissionSetup();
  // Plans that start on the 1st: written directly, as the first row of an existing person may be.
  const plan = (staffId: Id<'staff'>, change: PlanChange, effectiveFrom = '2026-12-01') => s.t.run(ctx => ctx.db.insert('staffPayPlans', {
    staffId, effectiveFrom, recordedAt: Date.now() + 1, change, source: 'manual', reason: 'Opening terms',
    status: 'active', actor: 'owner@example.com',
  }));
  const person = (name: string, over: Partial<Doc<'staff'>> = {}) => s.t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status: 'active',
    createdAt: at('2026-06-01'), updatedAt: at('2026-06-01'), ...over,
  }));
  const snapshot = (staffId: Id<'staff'>, values: Partial<typeof GOOD>, over: { final?: boolean; partial?: boolean } = {}) =>
    s.t.run(ctx => ctx.db.insert('staffMonthMetrics', { staffId, month: '2026-12', values: { ...GOOD, ...values },
      final: over.final ?? true, partial: over.partial ?? false, computedAt: Date.now() }));
  await plan(s.a, { salary: { kind: 'monthly', amount: 1_500_000 } });
  await plan(s.b, { salary: { kind: 'daily', amount: 60_000 } });
  await plan(s.c, { floor: 1_200_000 });
  const saveProgramme = async (mutate: (p: PayProgramme) => PayProgramme, reason: string) => {
    const current = await s.owner.query(api.services.pay.programme.current, {});
    if (!current.enabled) throw new Error('Staff pay is off');
    await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: current.version, expectedInForce: current.inForceVersion,
      expectedScheduled: current.scheduled.map(row => row.version), programme: mutate(current.programme), reason });
  };
  const sale = await s.walkIn();
  await s.pay(sale.orderId);
  await s.drain();
  const report = (month: string) => s.owner.query(months.report, { month }).then(r => {
    if (!r.enabled) throw new Error('Staff pay is off');
    return r;
  });
  const personIn = async (month: string, staffId: Id<'staff'>) => (await report(month)).people.find(p => p.staffId === staffId);
  const exportRows = (month: string) => s.owner.query(months.exportRows, { month }).then(r => {
    if (!r.enabled) throw new Error('Staff pay is off');
    return r;
  });
  const lines = () => s.t.run(ctx => ctx.db.query('payLines').take(100));
  const close = (expectedRevision = 0) => s.owner.mutation(months.close, { month: '2026-12', expectedRevision });
  const challenge = (over: Partial<PayProgramme['challenges'][number]> = {}) => saveProgramme(p => ({ ...p, challenges: [{ id: 'dec-one',
    month: '2026-12', title: 'Do a service', metric: 'servicesDone', target: 1, amount: 100_000, who: { kind: 'everyone' }, mode: 'each', ...over }] }),
  'December challenge');
  return { ...s, sale, plan, person, snapshot, saveProgramme, report, personIn, exportRows, lines, close, challenge };
}

it('reports the live month from the ledger and plans, and refuses to close it', async () => {
  const s = await monthSetup();
  const ledger = await s.t.run(ctx => monthCommission(ctx, '2026-12'));
  const report = await s.report('2026-12');
  expect(report).toMatchObject({
    month: '2026-12', currentMonth: '2026-12', today: '2026-12-16', closable: false, partial: false, challenges: null,
    status: { state: 'open', revision: 0 },
    totals: { commission: ledger.totals.reduce((sum, row) => sum + row.amount, 0), salaries: 1_500_000, bonusesTopUps: 0,
      adjustments: 0, total: 1_505_000, onSalary: 1, rated: 1 },
  });
  expect(report.totals.commission).toBe(5000);
  expect(report.people.map(p => p.name)).toEqual(['Bee', 'Mali', 'Nok']);
  expect(report.people[0]).toMatchObject({
    staffId: s.a, groupName: 'junior', level: null, salary: { kind: 'monthly', amount: 1_500_000, monthFigure: 1_500_000 },
    commission: { service: 5000, product: 0 }, commissionTotal: 5000, bonus: 0, topUp: 0, total: 1_505_000, underFloor: null,
  });
  expect(report.people[1]).toMatchObject({ staffId: s.b, salary: { kind: 'daily', amount: 60_000, monthFigure: null }, total: 0 });
  // Under the minimum while the month is open; the top-up waits for the close.
  expect(report.people[2]).toMatchObject({ staffId: s.c, floor: 1_200_000, topUp: 0, pendingTopUp: 0, underFloor: { now: 0, floor: 1_200_000 } });
  await expect(s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 })).rejects.toThrow('Only a month that has ended');
  await expect(s.owner.query(months.report, { month: '2027-01' })).rejects.toThrow('this month or an earlier one');
  await expect(s.owner.query(months.report, { month: '2026-13' })).rejects.toThrow('Choose a month');
}, SLOW);

it('closes a past month with top-ups and challenge bonuses, then keeps it fixed while later changes land in the current month', async () => {
  const s = await monthSetup();
  await s.saveProgramme(p => ({ ...p, challenges: [{ id: 'dec-one', month: '2026-12', title: 'Do a service', metric: 'servicesDone',
    target: 1, amount: 100_000, who: { kind: 'everyone' }, mode: 'each' }] }), 'December challenge');
  // Before the 3rd, results are still settling.
  vi.setSystemTime(at('2027-01-02'));

  const ready = await s.report('2026-12');
  expect(ready).toMatchObject({ closable: true, challenges: { count: 1, final: false }, status: { state: 'open', revision: 0 } });
  await expect(s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 }))
    .rejects.toThrow('Challenge results for December are final on 3 January');
  await s.t.run(async ctx => {
    for (const [staffId, servicesDone] of [[s.a, 1], [s.b, 0], [s.c, 0]] as const) {
      await ctx.db.insert('staffMonthMetrics', { staffId, month: '2026-12', values: { ...GOOD, servicesDone }, final: true, partial: false, computedAt: nextMonth });
    }
  });
  vi.setSystemTime(nextMonth);
  const preview = await s.report('2026-12');
  expect(preview.challenges).toEqual({ count: 1, final: true });
  expect(preview.people.find(p => p.staffId === s.a)).toMatchObject({ bonus: 100_000, pendingBonuses: [{ challengeId: 'dec-one', label: 'Do a service', amount: 100_000 }] });
  expect(preview.people.find(p => p.staffId === s.c)).toMatchObject({ topUp: 1_200_000, pendingTopUp: 1_200_000, total: 1_200_000 });
  await expect(s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 3 })).rejects.toThrow('This month changed');

  expect(await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 })).toEqual({
    revision: 1, totals: { commission: 5000, salaries: 1_500_000, bonuses: 100_000, topUps: 1_200_000, adjustments: 0 },
  });
  expect((await s.lines()).map(({ staffId, kind, amount, fromClose, status, challengeId }) => ({ staffId, kind, amount, fromClose, status, challengeId })))
    .toEqual(expect.arrayContaining([
      { staffId: s.a, kind: 'bonus', amount: 100_000, fromClose: true, status: 'active', challengeId: 'dec-one' },
      { staffId: s.c, kind: 'top_up', amount: 1_200_000, fromClose: true, status: 'active', challengeId: undefined },
    ]));
  expect(await s.lines()).toHaveLength(2);
  await expect(s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 1 })).rejects.toThrow('already closed');

  const closed = await s.report('2026-12');
  expect(closed).toMatchObject({ closable: false, challenges: null,
    status: { state: 'closed', revision: 1, closedAt: nextMonth, closedBy: 'owner@example.com' },
    totals: { commission: 5000, salaries: 1_500_000, bonusesTopUps: 1_300_000, adjustments: 0, total: 2_805_000 } });
  expect(closed.people.find(p => p.staffId === s.c)).toMatchObject({ topUp: 1_200_000, underFloor: null, pendingTopUp: 0,
    lines: [{ kind: 'top_up', amount: 1_200_000, label: 'Top-up to guaranteed minimum', fromClose: true }] });

  // A refund on the December bill, made in January, reverses commission in January.
  await s.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId: s.sale.orderId, lineId: s.sale.lineId, amount: 53500,
    method: 'cash', currency: 'THB', reason: 'Partial refund', idempotencyKey: 'month-refund' });
  await s.drain();
  expect(await s.rows(s.sale.sourceKey)).toMatchObject([{ amount: 5000, month: '2026-12' }, { amount: -2500, month: '2027-01' }]);
  expect(await s.report('2026-12')).toEqual(closed);
  expect(await s.personIn('2027-01', s.a)).toMatchObject({ commission: { service: -2500 }, commissionTotal: -2500 });

  const history = await s.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'staffPayMonth').eq('entityId', '2026-12')).take(10));
  expect(history.map(row => row.kind)).toEqual(['closed']);
}, SLOW);

it('waits only for people on the team that month before closing on challenge results', async () => {
  const s = await monthSetup();
  const gone = await s.person('Gone', { status: 'archived', archivedAt: at('2026-11-20'), updatedAt: at('2026-11-20') });
  const later = await s.person('Later', { hireDate: '2027-01-05', createdAt: at('2027-01-05'), updatedAt: at('2027-01-05') });
  await s.challenge({ id: 'dec-named', who: { kind: 'people', staffIds: [s.a, s.b, gone, later] } });
  vi.setSystemTime(at('2027-01-02'));
  await s.snapshot(s.a, { servicesDone: 1 });
  // Mali was on the team: wait for her result until the 3rd.
  expect((await s.report('2026-12')).challenges).toEqual({ count: 1, final: false });
  await s.snapshot(s.b, { servicesDone: 0 });
  // Gone (archived in November) and Later (hired in January) have no December results and never will.
  expect(await s.report('2026-12')).toMatchObject({ challenges: { count: 1, final: true }, challengeWarnings: [], partial: false });
  await s.close();
  expect((await s.lines()).filter(line => line.kind === 'bonus').map(line => line.staffId)).toEqual([s.a]);
}, SLOW);

it('counts a missing result as 0 after the 3rd, and awards from incomplete results with a warning instead of blocking', async () => {
  const s = await monthSetup();
  await s.challenge();
  // Bee's result is incomplete but already reaches the target; Mali's is final; Nok has none.
  await s.snapshot(s.a, { servicesDone: 1 }, { partial: true });
  await s.snapshot(s.b, { servicesDone: 0 });
  vi.setSystemTime(at('2027-01-03', '23:00'));
  expect((await s.report('2026-12')).challenges).toEqual({ count: 1, final: false });
  await expect(s.close()).rejects.toThrow('Challenge results for December are final on 3 January');
  vi.setSystemTime(at('2027-01-04'));
  expect(await s.report('2026-12')).toMatchObject({
    partial: false, closable: true, challenges: { count: 1, final: true },
    challengeWarnings: [{ challengeId: 'dec-one', title: 'Do a service', people: ['Bee', 'Nok'] }],
  });
  await s.close();
  expect((await s.lines()).filter(line => line.kind === 'bonus').map(line => [line.staffId, line.amount])).toEqual([[s.a, 100_000]]);
}, SLOW);

it('prorates a leaver to their archive day and the guaranteed minimum to the days it was in force', async () => {
  const s = await monthSetup();
  // Archived in the evening of the 10th: paid for 10 of 31 days.
  const fon = await s.person('Fon', { status: 'archived', archivedAt: at('2026-12-10', '18:00'), updatedAt: at('2026-12-10', '18:00') });
  await s.plan(fon, { salary: { kind: 'monthly', amount: 3_100_000 }, floor: 6_200_000 });
  // Nok's minimum ends on the 16th: in force 15 of 31 days.
  await s.plan(s.c, { floor: null }, '2026-12-16');
  vi.setSystemTime(nextMonth);
  const report = await s.report('2026-12');
  expect(report.people.find(p => p.staffId === fon)).toMatchObject({
    onTeam: true, salary: { kind: 'monthly', amount: 3_100_000, monthFigure: 1_000_000 }, floor: 2_000_000,
    topUp: 1_000_000, pendingTopUp: 1_000_000, total: 2_000_000,
  });
  expect(report.people.find(p => p.staffId === s.c)).toMatchObject({ floor: 580_645, topUp: 580_645, total: 580_645 });
  expect(report.totals).toMatchObject({ salaries: 2_500_000, bonusesTopUps: 1_580_645 });
}, SLOW);

it('keeps a closed month’s report and payroll CSV exactly as closed', async () => {
  const s = await monthSetup();
  const fon = await s.person('Fon', { status: 'archived', archivedAt: at('2026-12-10', '18:00'), updatedAt: at('2026-12-10', '18:00') });
  await s.plan(fon, { salary: { kind: 'monthly', amount: 3_100_000 } });
  await s.saveProgramme(p => ({ ...p, levels: [{ id: 'star', name: 'Star', metal: 'gold', salary: 1_500_000, groupId: 'junior' }] }), 'Add a level');
  await s.plan(s.a, { levelId: 'star' });
  vi.setSystemTime(nextMonth);
  await s.close();
  const closed = await s.report('2026-12');
  const csv = await s.exportRows('2026-12');
  expect(closed.people.find(p => p.staffId === s.a)).toMatchObject({ level: { id: 'star', name: 'Star', metal: 'gold' }, salary: { monthFigure: 1_500_000 } });
  expect(closed.people.find(p => p.staffId === fon)).toMatchObject({ salary: { monthFigure: 1_000_000 }, total: 1_000_000 });
  expect(csv.rows.map(row => [row[0], row[1], row[5]])).toEqual([['Bee', 'Star', 15000], ['Nok', '', 0], ['Fon', '', 10000], ['Mali', '', '']]);

  // Restore Fon, give Bee a December raise and rename the level: December stays as it closed.
  await s.t.run(ctx => ctx.db.patch(fon, { status: 'active', archivedAt: undefined, updatedAt: Date.now() }));
  await s.plan(s.a, { salary: { kind: 'monthly', amount: 9_000_000 } });
  await s.saveProgramme(p => ({ ...p, levels: p.levels.map(level => ({ ...level, name: 'Gold star' })) }), 'Rename the level');
  expect(await s.report('2026-12')).toEqual(closed);
  expect(await s.exportRows('2026-12')).toEqual(csv);
  // January, still open, follows the changes.
  expect(await s.personIn('2027-01', s.a)).toMatchObject({ level: { name: 'Gold star' }, salary: { monthFigure: 9_000_000 } });
  expect(await s.personIn('2027-01', fon)).toMatchObject({ salary: { monthFigure: 3_100_000 } });
}, SLOW);

it('finds everyone who left during the month however many left before it, and never pays an archived record with no date', async () => {
  const s = await monthSetup();
  await s.t.run(async ctx => {
    for (let i = 0; i < 500; i++) {
      await ctx.db.insert('staff', { name: `Former ${i}`, role: 'Therapist', color: '#336699', workingHours: [], breaks: [], status: 'archived',
        archivedAt: at('2025-01-01'), createdAt: at('2024-01-01'), updatedAt: at('2025-01-01') });
    }
  });
  const fon = await s.person('Fon', { status: 'archived', archivedAt: at('2026-12-10', '18:00'), updatedAt: at('2026-12-10', '18:00') });
  await s.plan(fon, { salary: { kind: 'monthly', amount: 3_100_000 } });
  // Archived before archive dates were kept: left before any pay month, even though the record changed this month.
  const legacy = await s.person('Legacy', { status: 'archived', updatedAt: at('2026-12-12') });
  await s.plan(legacy, { salary: { kind: 'monthly', amount: 1_000_000 } });
  const report = await s.report('2026-12');
  expect(report.partial).toBe(false);
  expect(report.people.map(p => [p.name, p.salary.monthFigure])).toEqual([['Bee', 1_500_000], ['Fon', 1_000_000], ['Mali', null], ['Nok', 0]]);
}, SLOW);

it('reopens, marks paid with a one-minute undo, and refuses changes to a closed or paid month', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 });
  const reopen = (expectedRevision: number, reason = 'Undo close', month = '2026-12') => s.owner.mutation(months.reopen, { month, reason, expectedRevision });
  const markPaid = (expectedRevision: number) => s.owner.mutation(months.markPaid, { month: '2026-12', expectedRevision });
  const undoPaid = (expectedRevision: number) => s.owner.mutation(months.undoPaid, { month: '2026-12', expectedRevision });
  await expect(reopen(1, ' ')).rejects.toThrow('reason');
  await expect(reopen(0, 'Undo close', '2026-11')).rejects.toThrow('isn’t closed');
  // A stale screen (an Undo from before another change) is refused.
  await expect(reopen(0)).rejects.toThrow('This month changed. Review it and try again.');
  expect(await s.t.run(ctx => ctx.db.query('payMonthPeople').take(10))).toHaveLength(3);
  expect(await reopen(1)).toEqual({ revision: 2 });
  expect((await s.lines()).map(line => line.status)).toEqual(['removed']);
  expect(await s.t.run(ctx => ctx.db.query('payMonthPeople').take(10))).toEqual([]);
  expect(await s.report('2026-12')).toMatchObject({ status: { state: 'open', revision: 2 }, closable: true });
  expect(await s.personIn('2026-12', s.c)).toMatchObject({ topUp: 1_200_000, pendingTopUp: 1_200_000, lines: [] });

  await expect(markPaid(2)).rejects.toThrow('Close December 2026 before');
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 2 });
  expect((await s.lines()).filter(line => line.status === 'active')).toHaveLength(1);
  await expect(markPaid(2)).rejects.toThrow('This month changed');
  expect(await markPaid(3)).toEqual({ revision: 4 });
  await expect(markPaid(4)).rejects.toThrow('already marked paid');
  vi.setSystemTime(nextMonth + 30_000);
  await expect(undoPaid(3)).rejects.toThrow('This month changed');
  expect(await undoPaid(4)).toEqual({ revision: 5 });
  const undone = await s.report('2026-12');
  expect(undone.status).toEqual({ state: 'closed', revision: 5, closedAt: nextMonth, closedBy: 'owner@example.com' });
  await markPaid(5);
  expect((await s.report('2026-12')).status).toMatchObject({ state: 'paid', paidAt: nextMonth + 30_000, paidBy: 'owner@example.com' });
  vi.setSystemTime(nextMonth + 91_000);
  await expect(undoPaid(6)).rejects.toThrow('within a minute');
  await expect(reopen(6, 'Fix')).rejects.toThrow('marked paid');
  await expect(s.owner.mutation(months.addAdjustment, { staffId: s.a, month: '2026-12', amount: 1000, label: 'Late', reason: 'Late' }))
    .rejects.toThrow('December 2026 is paid. Reopen it to change it.');

  const kinds = await s.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'staffPayMonth').eq('entityId', '2026-12')).take(20));
  expect(kinds.map(row => row.kind)).toEqual(['closed', 'reopened', 'closed', 'paid', 'paid_undone', 'paid']);
  expect(kinds[1]).toMatchObject({ reason: 'Undo close', actor: 'owner@example.com' });
}, SLOW);

it('adds and removes bonuses or deductions only in open months', async () => {
  const s = await monthSetup();
  const add = (over: Partial<{ month: string; amount: number; label: string; reason: string }> = {}) => s.owner.mutation(months.addAdjustment,
    { staffId: s.a, month: '2026-12', amount: -50_000, label: 'Advance', reason: 'Cash advance on the 10th', ...over });
  await expect(add({ amount: 0 })).rejects.toThrow('other than ฿0');
  await expect(add({ amount: 10_000_001 })).rejects.toThrow('฿100,000');
  await expect(add({ label: 'x'.repeat(61) })).rejects.toThrow('1–60');
  await expect(add({ reason: '' })).rejects.toThrow('reason');
  await expect(add({ month: '2027-01' })).rejects.toThrow('this month or an earlier one');
  const lineId = await add();
  await add({ amount: 200_000, label: 'Extra shift', reason: 'Covered Sunday' });
  expect(await s.t.run(ctx => monthPayLines(ctx, s.a, '2026-12'))).toMatchObject({
    rows: [{ _id: lineId, kind: 'adjustment', amount: -50_000, label: 'Advance', reason: 'Cash advance on the 10th', fromClose: false }, { amount: 200_000 }],
    lineTotals: { bonus: 0, topUp: 0, adjustments: 150_000 }, partial: false,
  });
  expect(await s.personIn('2026-12', s.a)).toMatchObject({ adjustments: 150_000, total: 1_655_000 });

  await expect(s.owner.mutation(months.removeAdjustment, { lineId, reason: '' })).rejects.toThrow('reason');
  expect(await s.owner.mutation(months.removeAdjustment, { lineId, reason: 'Entered twice' })).toBeNull();
  await expect(s.owner.mutation(months.removeAdjustment, { lineId, reason: 'Again' })).rejects.toThrow('already gone');
  expect((await s.t.run(ctx => monthPayLines(ctx, s.a, '2026-12'))).lineTotals).toEqual({ bonus: 0, topUp: 0, adjustments: 200_000 });

  vi.setSystemTime(nextMonth);
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 });
  const topUpLine = (await s.lines()).find(line => line.kind === 'top_up')!;
  const kept = (await s.lines()).find(line => line.kind === 'adjustment' && line.status === 'active')!;
  await expect(s.owner.mutation(months.removeAdjustment, { lineId: kept._id, reason: 'Late fix' })).rejects.toThrow('is closed');
  await expect(s.owner.mutation(months.removeAdjustment, { lineId: topUpLine._id, reason: 'No' })).rejects.toThrow('added by hand');
  // A December line kept through close and January's own adjustments stay separate.
  await add({ month: '2027-01', amount: 30_000, label: 'Training', reason: 'Course day' });
  expect((await s.t.run(ctx => monthPayLines(ctx, s.a, '2027-01'))).lineTotals.adjustments).toBe(30_000);
  expect((await s.report('2026-12')).totals.adjustments).toBe(200_000);
}, SLOW);

it('exports one payroll row per person in baht', async () => {
  const s = await monthSetup();
  const exported = await s.owner.query(months.exportRows, { month: '2026-12' });
  if (!exported.enabled) throw new Error('Staff pay is off');
  expect(exported.header).toEqual([
    'Name', 'Level', 'Group', 'Salary type', 'Salary rate (THB)', 'Month salary (THB)',
    'Services (THB)', 'Products (THB)', 'Packages (THB)', 'Sessions (THB)', 'Stay add-ons (THB)', 'Commission total (THB)',
    'Bonus (THB)', 'Top-up (THB)', 'Adjustments (THB)', 'Total (THB)', 'Month status',
  ]);
  expect(exported.rows).toEqual([
    ['Bee', '', 'junior', 'Monthly', 15000, 15000, 50, 0, 0, 0, 0, 50, 0, 0, 0, 15050, 'Open'],
    ['Mali', '', 'senior', 'Daily', 600, '', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'Open'],
    ['Nok', '', 'No commission', 'None', '', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'Open'],
  ]);
  expect(exported.rows.every(row => row.length === exported.header.length)).toBe(true);
  vi.setSystemTime(nextMonth);
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 });
  const closed = await s.owner.query(months.exportRows, { month: '2026-12' });
  if (!closed.enabled) throw new Error('Staff pay is off');
  expect(closed.rows.map(row => [row[0], row[13], row[15], row[16]])).toEqual([['Bee', 0, 15050, 'Closed'], ['Nok', 12000, 12000, 'Closed'], ['Mali', 0, 0, 'Closed']]);
}, SLOW);

it('is owner only, and off with the switch', async () => {
  const s = await monthSetup();
  const month = { month: '2026-12' };
  const lineId = await s.owner.mutation(months.addAdjustment, { staffId: s.a, ...month, amount: 1000, label: 'Tip share', reason: 'Shared tips' });
  const calls = [
    () => s.manager.query(months.report, month),
    () => s.manager.query(months.exportRows, month),
    () => s.manager.mutation(months.close, { ...month, expectedRevision: 0 }),
    () => s.manager.mutation(months.reopen, { ...month, reason: 'No', expectedRevision: 0 }),
    () => s.manager.mutation(months.markPaid, { ...month, expectedRevision: 0 }),
    () => s.manager.mutation(months.undoPaid, { ...month, expectedRevision: 0 }),
    () => s.manager.mutation(months.addAdjustment, { staffId: s.a, ...month, amount: 1000, label: 'Tip', reason: 'Tip' }),
    () => s.manager.mutation(months.removeAdjustment, { lineId, reason: 'No' }),
  ];
  for (const call of calls) await expect(call()).rejects.toThrow('Not authorized');

  vi.stubEnv('STAFF_PAY_ENABLED', '');
  expect(await s.owner.query(months.report, month)).toEqual({ enabled: false });
  expect(await s.owner.query(months.exportRows, month)).toEqual({ enabled: false });
  for (const call of [
    () => s.owner.mutation(months.close, { ...month, expectedRevision: 0 }),
    () => s.owner.mutation(months.reopen, { ...month, reason: 'Off', expectedRevision: 0 }),
    () => s.owner.mutation(months.markPaid, { ...month, expectedRevision: 0 }),
    () => s.owner.mutation(months.undoPaid, { ...month, expectedRevision: 0 }),
    () => s.owner.mutation(months.addAdjustment, { staffId: s.a, ...month, amount: 1000, label: 'Tip', reason: 'Tip' }),
    () => s.owner.mutation(months.removeAdjustment, { lineId, reason: 'Off' }),
  ]) await expect(call()).rejects.toThrow('Staff pay is switched off');
}, SLOW);
