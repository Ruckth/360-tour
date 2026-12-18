// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { monthCommission } from './services/private/pay/ledger';
import { monthPayLines } from './services/private/pay/months';
import type { PlanChange } from './shared/staffPay/plans';
import type { PayProgramme } from './shared/staffPay/programme';
import { commissionSetup, nextMonth, paidAt, resetCommission } from './testing/staffCommission.test-support';

afterEach(resetCommission);

const months = api.services.pay.months;
/** Each case runs payments, the ledger and month closes through the harness; a cold start can pass 5 s on a busy machine. */
const SLOW = 30_000;
const GOOD = { serviceSales: 0, servicesDone: 0, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 1 };

async function monthSetup() {
  const s = await commissionSetup();
  // Plans that start on the 1st: written directly, as the first row of an existing person may be.
  const plan = (staffId: Id<'staff'>, change: PlanChange) => s.t.run(ctx => ctx.db.insert('staffPayPlans', {
    staffId, effectiveFrom: '2026-12-01', recordedAt: paidAt + 1, change, source: 'manual', reason: 'Opening terms',
    status: 'active', actor: 'owner@example.com',
  }));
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
  const person = async (month: string, staffId: Id<'staff'>) => (await report(month)).people.find(p => p.staffId === staffId);
  const lines = () => s.t.run(ctx => ctx.db.query('payLines').take(100));
  return { ...s, sale, saveProgramme, report, person, lines };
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
  vi.setSystemTime(nextMonth);

  const ready = await s.report('2026-12');
  expect(ready).toMatchObject({ closable: true, challenges: { count: 1, final: false }, status: { state: 'open', revision: 0 } });
  await expect(s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 }))
    .rejects.toThrow('Challenge results for December are final on 3 January');
  await s.t.run(async ctx => {
    for (const [staffId, servicesDone] of [[s.a, 1], [s.b, 0], [s.c, 0]] as const) {
      await ctx.db.insert('staffMonthMetrics', { staffId, month: '2026-12', values: { ...GOOD, servicesDone }, final: true, partial: false, computedAt: nextMonth });
    }
  });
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
  expect(await s.person('2027-01', s.a)).toMatchObject({ commission: { service: -2500 }, commissionTotal: -2500 });

  const history = await s.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'staffPayMonth').eq('entityId', '2026-12')).take(10));
  expect(history.map(row => row.kind)).toEqual(['closed']);
}, SLOW);

it('reopens, marks paid with a one-minute undo, and refuses changes to a closed or paid month', async () => {
  const s = await monthSetup();
  vi.setSystemTime(nextMonth);
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 0 });
  await expect(s.owner.mutation(months.reopen, { month: '2026-12', reason: ' ' })).rejects.toThrow('reason');
  await expect(s.owner.mutation(months.reopen, { month: '2026-11', reason: 'Undo close' })).rejects.toThrow('isn’t closed');
  expect(await s.owner.mutation(months.reopen, { month: '2026-12', reason: 'Undo close' })).toEqual({ revision: 2 });
  expect((await s.lines()).map(line => line.status)).toEqual(['removed']);
  expect(await s.report('2026-12')).toMatchObject({ status: { state: 'open', revision: 2 }, closable: true });
  expect(await s.person('2026-12', s.c)).toMatchObject({ topUp: 1_200_000, pendingTopUp: 1_200_000, lines: [] });

  await expect(s.owner.mutation(months.markPaid, { month: '2026-12' })).rejects.toThrow('Close December 2026 before');
  await s.owner.mutation(months.close, { month: '2026-12', expectedRevision: 2 });
  expect((await s.lines()).filter(line => line.status === 'active')).toHaveLength(1);
  expect(await s.owner.mutation(months.markPaid, { month: '2026-12' })).toEqual({ revision: 4 });
  await expect(s.owner.mutation(months.markPaid, { month: '2026-12' })).rejects.toThrow('already marked paid');
  vi.setSystemTime(nextMonth + 30_000);
  expect(await s.owner.mutation(months.undoPaid, { month: '2026-12' })).toEqual({ revision: 5 });
  const undone = await s.report('2026-12');
  expect(undone.status).toEqual({ state: 'closed', revision: 5, closedAt: nextMonth, closedBy: 'owner@example.com' });
  await s.owner.mutation(months.markPaid, { month: '2026-12' });
  expect((await s.report('2026-12')).status).toMatchObject({ state: 'paid', paidAt: nextMonth + 30_000, paidBy: 'owner@example.com' });
  vi.setSystemTime(nextMonth + 91_000);
  await expect(s.owner.mutation(months.undoPaid, { month: '2026-12' })).rejects.toThrow('within a minute');
  await expect(s.owner.mutation(months.reopen, { month: '2026-12', reason: 'Fix' })).rejects.toThrow('marked paid');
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
  expect(await s.person('2026-12', s.a)).toMatchObject({ adjustments: 150_000, total: 1_655_000 });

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
    () => s.manager.mutation(months.reopen, { ...month, reason: 'No' }),
    () => s.manager.mutation(months.markPaid, month),
    () => s.manager.mutation(months.undoPaid, month),
    () => s.manager.mutation(months.addAdjustment, { staffId: s.a, ...month, amount: 1000, label: 'Tip', reason: 'Tip' }),
    () => s.manager.mutation(months.removeAdjustment, { lineId, reason: 'No' }),
  ];
  for (const call of calls) await expect(call()).rejects.toThrow('Not authorized');

  vi.stubEnv('STAFF_PAY_ENABLED', '');
  expect(await s.owner.query(months.report, month)).toEqual({ enabled: false });
  expect(await s.owner.query(months.exportRows, month)).toEqual({ enabled: false });
  for (const call of [
    () => s.owner.mutation(months.close, { ...month, expectedRevision: 0 }),
    () => s.owner.mutation(months.reopen, { ...month, reason: 'Off' }),
    () => s.owner.mutation(months.markPaid, month),
    () => s.owner.mutation(months.undoPaid, month),
    () => s.owner.mutation(months.addAdjustment, { staffId: s.a, ...month, amount: 1000, label: 'Tip', reason: 'Tip' }),
    () => s.owner.mutation(months.removeAdjustment, { lineId, reason: 'Off' }),
  ]) await expect(call()).rejects.toThrow('Staff pay is switched off');
}, SLOW);
