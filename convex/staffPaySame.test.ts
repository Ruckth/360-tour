// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { PlanChange } from './shared/staffPay/plans';
import { resortDateTime } from './shared/time';
import { commissionSetup, nextMonth, resetCommission } from './testing/staffCommission.test-support';

/**
 * One month with everything pay can hold: commission, a refund, monthly, daily and no salary, a leaver, a challenge
 * bonus, a top-up, a bonus and a deduction by hand, and after it is closed a refund and a shared treatment that count in
 * the next month. The figures were written down on the code before the month got its bar, its ticks per person and the
 * pay page its two months: none of that may move a satang.
 */
afterEach(resetCommission);
const months = api.services.pay.months;
const DEC = '2026-12', JAN = '2027-01';

async function wholeMonth() {
  const s = await commissionSetup();
  const plan = (staffId: Id<'staff'>, change: PlanChange, effectiveFrom = '2026-12-01') => s.t.run(ctx => ctx.db.insert('staffPayPlans', {
    staffId, effectiveFrom, recordedAt: Date.now() + 1, change, source: 'manual', reason: 'Opening terms', status: 'active', actor: 'owner@example.com',
  }));
  await plan(s.a, { salary: { kind: 'monthly', amount: 1_500_000 } });
  await plan(s.b, { salary: { kind: 'daily', amount: 60_000 } });
  await plan(s.c, { salary: { kind: 'monthly', amount: 700_001 }, floor: 1_200_000 }, '2026-12-08');
  const leftAt = resortDateTime('2026-12-10', '18:00');
  const fon = await s.t.run(ctx => ctx.db.insert('staff', { name: 'Fon', role: 'Therapist', color: '#336699', workingHours: [], breaks: [],
    status: 'archived', archivedAt: leftAt, createdAt: resortDateTime('2026-06-01', '10:00'), updatedAt: leftAt }));
  await plan(fon, { salary: { kind: 'monthly', amount: 1_000_000 } });
  const current = await s.owner.query(api.services.pay.programme.current, {});
  if (!current.enabled) throw new Error('Staff pay is off');
  await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: current.version, expectedInForce: current.inForceVersion,
    expectedScheduled: current.scheduled.map(row => row.version), reason: 'December challenge',
    programme: { ...current.programme, challenges: [{ id: 'dec', month: DEC, title: 'Do a service', metric: 'servicesDone', target: 1, amount: 100_000,
      who: { kind: 'everyone' }, mode: 'each' }] } });

  // Bee: two sales, one of them partly given back in December. Mali: one.
  const kept = await s.walkIn(), refunded = await s.walkIn(), shared = await s.walkIn();
  await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: shared.lineId, staffId: s.b });
  for (const sale of [kept, refunded, shared]) await s.pay(sale.orderId);
  await s.drain();
  const refund = (sale: typeof kept, amount: number, idempotencyKey: string) => s.owner.mutation(api.pos.commands.refundLine.refundLine, {
    orderId: sale.orderId, lineId: sale.lineId, amount, method: 'cash', currency: 'THB', reason: 'Partial refund', idempotencyKey });
  await refund(refunded, 33_333, 'december-refund');
  await s.drain();
  const add = (staffId: Id<'staff'>, amount: number, label: string) => s.owner.mutation(months.addAdjustment, { staffId, month: DEC, amount, label, reason: label });
  await add(s.a, -50_000, 'Advance');
  await add(s.a, 12_345, 'Sunday cover');
  await add(s.b, 960_000, 'Day pay');

  const figures = async (month: string) => {
    const report = await s.owner.query(months.report, { month });
    const csv = await s.owner.query(months.exportRows, { month });
    if (!report.enabled || !csv.enabled) throw new Error('Staff pay is off');
    return {
      state: report.status.state,
      totals: [report.totals.salaries, report.totals.commission, report.totals.bonusesTopUps, report.totals.adjustments, report.totals.total],
      people: Object.fromEntries(report.people.map(p => [p.name, [p.salary.monthFigure, p.commissionTotal, p.bonus, p.topUp, p.adjustments, p.total]])),
      csv: Object.fromEntries(csv.rows.map(row => [row[0], [row[5], row[11], row[12], row[13], row[14], row[15]]])),
    };
  };
  /** The same person on their profile: this month so far, and the month before. */
  const profile = async (staffId: Id<'staff'>) => {
    const view = await s.owner.query(api.services.pay.profile.profile, { staffId });
    if (!view.enabled || !view.found) throw new Error('No profile');
    return [view.month.paySoFar, view.lastMonth.total, view.lastMonth.status];
  };
  return { ...s, fon, kept, shared, refund, figures, profile };
}

const LEFT = { Fon: [322_581, 0, 0, 0, 0, 322_581] };
const DECEMBER = {
  totals: [2_364_517, 18_442, 487_096, 922_345, 3_792_400],
  people: { Bee: [1_500_000, 8_442, 100_000, 0, -37_655, 1_570_787], Mali: [null, 10_000, 0, 0, 960_000, 970_000], Nok: [541_936, 0, 0, 387_096, 0, 929_032], ...LEFT },
  csv: { Bee: [15_000, 84.42, 1_000, 0, -376.55, 15_707.87], Mali: ['', 100, 0, 0, 9_600, 9_700], Nok: [5_419.36, 0, 0, 3_870.96, 0, 9_290.32], Fon: [3_225.81, 0, 0, 0, 0, 3_225.81] },
};
const JANUARY = {
  state: 'open', totals: [2_200_001, -7_500, 0, 0, 2_192_501],
  people: { Bee: [1_500_000, -2_500, 0, 0, 0, 1_497_500], Mali: [null, -5_000, 0, 0, 0, -5_000], Nok: [700_001, 0, 0, 0, 0, 700_001] },
  csv: { Bee: [15_000, -25, 0, 0, 0, 14_975], Mali: ['', -50, 0, 0, 0, -50], Nok: [7_000.01, 0, 0, 0, 0, 7_000.01] },
};

it('pays the same to the satang while open, at the close, once paid, and for what is corrected afterwards', async () => {
  const s = await wholeMonth();
  expect(await s.figures(DEC)).toEqual({
    state: 'open', totals: [2_364_517, 18_442, 0, 922_345, 3_305_304],
    people: { Bee: [1_500_000, 8_442, 0, 0, -37_655, 1_470_787], Mali: [null, 10_000, 0, 0, 960_000, 970_000], Nok: [541_936, 0, 0, 0, 0, 541_936], ...LEFT },
    csv: { ...DECEMBER.csv, Bee: [15_000, 84.42, 0, 0, -376.55, 14_707.87], Nok: [5_419.36, 0, 0, 0, 0, 5_419.36] },
  });
  expect(await s.profile(s.a)).toEqual([1_470_787, 0, 'open']);

  await s.t.run(async ctx => {
    for (const [staffId, servicesDone] of [[s.a, 2], [s.b, 0], [s.c, 0], [s.fon, 0]] as const) {
      await ctx.db.insert('staffMonthMetrics', { staffId, month: DEC, final: true, partial: false, computedAt: nextMonth,
        values: { serviceSales: 0, servicesDone, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 1 } });
    }
  });
  vi.setSystemTime(nextMonth);
  expect(await s.figures(DEC)).toEqual({ state: 'open', ...DECEMBER });
  expect([await s.profile(s.a), await s.profile(s.c)]).toEqual([[1_500_000, 1_570_787, 'open'], [700_001, 929_032, 'open']]);

  await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
  // After the close: money given back on a December bill, and a December treatment that two people did.
  await s.refund(s.kept, 53_500, 'january-refund');
  await s.owner.mutation(api.services.pay.commission.setShares, { sourceKey: s.shared.sourceKey, expectedRevision: 0, reason: 'Nok did half of it',
    shares: [{ staffId: s.b, bps: 5000 }, { staffId: s.c, bps: 5000 }] });
  await s.drain();
  expect(await s.figures(DEC)).toEqual({ state: 'closed', ...DECEMBER });
  expect(await s.figures(JAN)).toEqual(JANUARY);
  expect(await s.profile(s.a)).toEqual([1_497_500, 1_570_787, 'closed']);

  await s.owner.mutation(months.markPaid, { month: DEC, expectedRevision: 1 });
  expect(await s.figures(DEC)).toEqual({ state: 'paid', ...DECEMBER });
  expect(await s.figures(JAN)).toEqual(JANUARY);
  expect([await s.profile(s.a), await s.profile(s.b), await s.profile(s.c)])
    .toEqual([[1_497_500, 1_570_787, 'paid'], [-5_000, 970_000, 'paid'], [700_001, 929_032, 'paid']]);
}, 60_000);
