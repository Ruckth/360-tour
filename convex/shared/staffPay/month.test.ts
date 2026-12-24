import { describe, expect, it } from 'vitest';
import { resortDateTime } from '../time';
import {
  ADJUSTMENT_MAX, adjustmentProblem, challengeAwards, closable, floorForMonth, isMonthKey, onPayTeam, paidThrough, personTotal,
  reasonProblem, salaryForMonth, salarySegments, topUp,
} from './month';
import type { PlanChange } from './plans';

type Row = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange };
const row = (effectiveFrom: string, change: PlanChange, recordedAt = 1, status: Row['status'] = 'active'): Row =>
  ({ effectiveFrom, recordedAt, status, change });
const monthly = (amount: number) => ({ salary: { kind: 'monthly', amount } }) as const;

describe('salary for a month', () => {
  it('prorates a monthly salary that starts mid-month by calendar day', () => {
    // 15 Dec to 31 Dec is 17 of 31 days.
    const rows = [row('2026-12-15', monthly(1_500_000))];
    expect(salarySegments(rows, '2026-12')).toEqual([
      { from: '2026-12-01', to: '2026-12-14', salary: { kind: 'none', amount: 0 } },
      { from: '2026-12-15', to: '2026-12-31', salary: { kind: 'monthly', amount: 1_500_000 } },
    ]);
    expect(salaryForMonth(salarySegments(rows, '2026-12'), '2026-12')).toEqual({ kind: 'monthly', amount: 1_500_000, monthFigure: 822_581 });
  });

  it('sums the stretches around a salary change on the 15th, rounding once', () => {
    const rows = [row('2026-10-01', monthly(1_500_000)), row('2026-11-15', monthly(1_800_000), 2)];
    // 14 days at ฿15,000 and 16 at ฿18,000 of 30: (14 × 1,500,000 + 16 × 1,800,000) / 30.
    expect(salaryForMonth(salarySegments(rows, '2026-11'), '2026-11')).toEqual({ kind: 'monthly', amount: 1_800_000, monthFigure: 1_660_000 });
    expect(salaryForMonth(salarySegments(rows, '2026-10'), '2026-10').monthFigure).toBe(1_500_000);
    expect(salaryForMonth(salarySegments(rows, '2026-12'), '2026-12').monthFigure).toBe(1_800_000);
  });

  it('ignores cancelled rows and merges stretches that keep the same salary', () => {
    const rows = [row('2026-12-01', monthly(1_500_000)), row('2026-12-10', { floor: 1_200_000 }, 2),
      row('2026-12-20', monthly(9_000_000), 3, 'cancelled')];
    expect(salarySegments(rows, '2026-12')).toEqual([{ from: '2026-12-01', to: '2026-12-31', salary: { kind: 'monthly', amount: 1_500_000 } }]);
  });

  it('shows daily and hourly pay as a rate with no month figure, and no salary as 0', () => {
    expect(salaryForMonth(salarySegments([row('2026-01-01', { salary: { kind: 'daily', amount: 60_000 } })], '2026-12'), '2026-12'))
      .toEqual({ kind: 'daily', amount: 60_000, monthFigure: null });
    expect(salaryForMonth(salarySegments([row('2026-01-01', { salary: { kind: 'hourly', amount: 10_000 } })], '2026-12'), '2026-12'))
      .toEqual({ kind: 'hourly', amount: 10_000, monthFigure: null });
    expect(salaryForMonth(salarySegments([], '2026-12'), '2026-12')).toEqual({ kind: 'none', amount: 0, monthFigure: 0 });
    // Only the monthly stretch is totalled when someone moves from monthly to daily pay.
    const mixed = [row('2026-01-01', monthly(3_100_000)), row('2026-12-11', { salary: { kind: 'daily', amount: 60_000 } }, 2)];
    expect(salaryForMonth(salarySegments(mixed, '2026-12'), '2026-12')).toEqual({ kind: 'daily', amount: 60_000, monthFigure: 1_000_000 });
  });

  it('counts only days inside the month and handles February', () => {
    expect(salaryForMonth([{ from: '2027-01-20', to: '2027-03-05', salary: { kind: 'monthly', amount: 2_800_000 } }], '2027-02').monthFigure).toBe(2_800_000);
    expect(salaryForMonth([{ from: '2027-02-15', to: '2027-02-28', salary: { kind: 'monthly', amount: 2_800_000 } }], '2027-02').monthFigure).toBe(1_400_000);
  });
});

describe('leavers and the guaranteed minimum', () => {
  const at = (date: string, time = '12:00') => resortDateTime(date, time);
  const staff = (over: Partial<Parameters<typeof onPayTeam>[0]> = {}) =>
    ({ createdAt: at('2025-01-10'), updatedAt: at('2025-01-10'), status: 'active' as const, ...over });

  it('pays someone archived mid-month through their archive day, then stops', () => {
    const rows = [row('2026-01-01', { salary: { kind: 'monthly', amount: 3_100_000 }, floor: 1_550_000 })];
    // Archived late on the 10th, resort time: 10 of 31 days.
    const leaver = staff({ status: 'archived', archivedAt: at('2026-12-10', '23:30') });
    expect(paidThrough(leaver)).toBe('2026-12-10');
    expect(salarySegments(rows, '2026-12', paidThrough(leaver))).toEqual([
      { from: '2026-12-01', to: '2026-12-10', salary: { kind: 'monthly', amount: 3_100_000 } },
    ]);
    expect(salaryForMonth(salarySegments(rows, '2026-12', '2026-12-10'), '2026-12').monthFigure).toBe(1_000_000);
    expect(floorForMonth(rows, '2026-12', '2026-12-10')).toBe(500_000);
    // A later leave doesn't touch the month; an earlier one leaves nothing.
    expect(salaryForMonth(salarySegments(rows, '2026-12', '2027-01-05'), '2026-12').monthFigure).toBe(3_100_000);
    expect(salarySegments(rows, '2026-12', '2026-11-30')).toEqual([]);
    expect(floorForMonth(rows, '2026-12', '2026-11-30')).toBeNull();
    expect(paidThrough(staff())).toBeNull();
  });

  it('prorates the minimum by the days it was in force: added, changed and removed mid-month', () => {
    // No minimum until the 11th, ฿31,000 to the 20th, ฿62,000 to the 25th, then none: 10 + 5 days of 31.
    const rows = [row('2026-01-01', { salary: { kind: 'monthly', amount: 1_000_000 } }), row('2026-12-11', { floor: 3_100_000 }, 2),
      row('2026-12-21', { floor: 6_200_000 }, 3), row('2026-12-26', { floor: null }, 4)];
    expect(floorForMonth(rows, '2026-12')).toBe(2_000_000);
    expect(floorForMonth(rows, '2026-11')).toBeNull();
    expect(floorForMonth(rows, '2027-01')).toBeNull();
    // A whole month in force is the full amount; a plan that starts on the 15th covers 17 of 31 days.
    expect(floorForMonth([row('2026-06-01', { floor: 1_200_000 })], '2026-12')).toBe(1_200_000);
    expect(floorForMonth([row('2026-12-15', { floor: 3_100_000 })], '2026-12')).toBe(1_700_000);
    // Cancelled rows don't count.
    expect(floorForMonth([row('2026-12-01', { floor: 1_200_000 }, 1, 'cancelled')], '2026-12')).toBeNull();
  });

  it('tops up a leaver to their prorated minimum from their prorated salary', () => {
    const rows = [row('2026-01-01', { salary: { kind: 'monthly', amount: 620_000 }, floor: 3_100_000 })];
    const salary = salaryForMonth(salarySegments(rows, '2026-12', '2026-12-10'), '2026-12').monthFigure!;
    // ฿10,000 of minimum, ฿2,000 of salary and ฿3,000 of commission: ฿5,000 top-up.
    expect(topUp(floorForMonth(rows, '2026-12', '2026-12-10'), salary, 300_000)).toBe(500_000);
  });

  it('pays the team that month only, and never an archived record with no archive date', () => {
    expect(onPayTeam(staff(), '2026-12')).toBe(true);
    expect(onPayTeam(staff({ hireDate: '2027-01-05', createdAt: at('2027-01-05') }), '2026-12')).toBe(false);
    expect(onPayTeam(staff({ status: 'archived', archivedAt: at('2026-12-01', '00:00') }), '2026-12')).toBe(true);
    expect(onPayTeam(staff({ status: 'archived', archivedAt: at('2026-11-30', '23:59') }), '2026-12')).toBe(false);
    // Legacy: archived before the date was kept, so it left before any pay month even if the record changed later.
    const legacy = staff({ status: 'archived', updatedAt: at('2026-12-20') });
    expect(onPayTeam(legacy, '2026-12')).toBe(false);
    expect(paidThrough(legacy)).toBeNull();
  });
});

describe('top-up and total', () => {
  it('tops up to the guaranteed minimum only when there is one', () => {
    expect(topUp(1_200_000, 0, 987_000)).toBe(213_000);
    expect(topUp(1_200_000, 500_000, 800_000)).toBe(0);
    expect(topUp(null, 0, 0)).toBe(0);
    // A month of refunds can leave commission negative; the minimum still holds.
    expect(topUp(1_200_000, 0, -10_000)).toBe(1_210_000);
  });

  it('totals monthly salary, commission, bonuses, top-ups and adjustments, never a daily rate', () => {
    expect(personTotal({ monthFigure: 1_500_000, commission: 300_000, bonus: 100_000, topUp: 0, adjustments: -50_000 })).toBe(1_850_000);
    expect(personTotal({ monthFigure: null, commission: 300_000, bonus: 0, topUp: 0, adjustments: 0 })).toBe(300_000);
  });
});

describe('challenge awards', () => {
  const people = [
    { staffId: 'kanya', value: 5, onTeam: true },
    { staffId: 'somsri', value: 6, onTeam: true },
    { staffId: 'ying', value: 2, onTeam: true },
    { staffId: 'gone', value: 9, onTeam: false },
  ];
  const everyone = { kind: 'everyone' } as const;

  it('pays everyone eligible who reaches the target in each mode', () => {
    expect(challengeAwards({ mode: 'each', target: 5, who: everyone }, people)).toEqual(['kanya', 'somsri']);
    expect(challengeAwards({ mode: 'each', target: 5, who: { kind: 'people', staffIds: ['somsri' as never, 'ying' as never] } }, people)).toEqual(['somsri']);
  });

  it('pays every eligible person once the team reaches the target together', () => {
    expect(challengeAwards({ mode: 'team', target: 13, who: everyone }, people)).toEqual(['kanya', 'somsri', 'ying']);
    // Someone who left before the month neither counts toward the team nor earns it.
    expect(challengeAwards({ mode: 'team', target: 14, who: everyone }, people)).toEqual([]);
    expect(challengeAwards({ mode: 'team', target: 8, who: { kind: 'people', staffIds: ['ying' as never, 'somsri' as never] } }, people)).toEqual(['somsri', 'ying']);
  });
});

describe('months and adjustments', () => {
  it('closes only months before the current resort month', () => {
    expect(closable('2026-11', '2026-12-01')).toBe(true);
    expect(closable('2026-12', '2026-12-31')).toBe(false);
    expect(closable('2027-01', '2026-12-16')).toBe(false);
    expect(closable('2026-13', '2026-12-16')).toBe(false);
    expect(isMonthKey('2026-02')).toBe(true);
    expect(isMonthKey('2026-2')).toBe(false);
  });

  it('bounds a bonus or deduction and its label and reason', () => {
    const ok = { amount: -50_000, label: 'Advance', reason: 'Paid in cash on the 10th' };
    expect(adjustmentProblem(ok)).toBeNull();
    expect(adjustmentProblem({ ...ok, amount: 0 })).toMatch('other than ฿0');
    expect(adjustmentProblem({ ...ok, amount: 12.5 })).toMatch('other than ฿0');
    expect(adjustmentProblem({ ...ok, amount: ADJUSTMENT_MAX })).toBeNull();
    expect(adjustmentProblem({ ...ok, amount: -ADJUSTMENT_MAX - 1 })).toMatch('฿100,000');
    expect(adjustmentProblem({ ...ok, label: '  ' })).toMatch('label');
    expect(adjustmentProblem({ ...ok, label: 'x'.repeat(61) })).toMatch('1–60');
    expect(adjustmentProblem({ ...ok, reason: '' })).toMatch('reason');
    expect(reasonProblem('x'.repeat(301))).toMatch('1–300');
  });
});
