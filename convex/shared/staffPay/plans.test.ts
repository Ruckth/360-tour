import { describe, expect, it } from 'vitest';
import { PAY_DEFAULTS, type PayProgramme } from './programme';
import { firstOfNextMonth, foldPlan, hireDateProblem, isSalaryLower, planChangeProblems, unconsentedDrop, type PlanChange } from './plans';

type Row = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange; writtenConsent?: true };
const row = (effectiveFrom: string, recordedAt: number, change: PlanChange, extra: Partial<Row> = {}): Row =>
  ({ effectiveFrom, recordedAt, status: 'active', change, ...extra });
const monthly = (amount: number) => ({ kind: 'monthly', amount }) as const;

describe('staff pay plans', () => {
  it('starts with no level, the level’s group (so none), no salary and no minimum', () => {
    expect(foldPlan([], '2026-12-16')).toEqual({ levelId: null, group: { follow: 'level' }, salary: { kind: 'none', amount: 0 }, floor: null });
  });

  it('folds active rows by start date, then save time, each changing only what it names', () => {
    const rows = [
      row('2027-01-01', 30, { salary: monthly(1_800_000) }),
      row('2026-12-01', 20, { floor: 1_200_000 }),
      row('2026-12-01', 10, { levelId: 'therapist', salary: monthly(1_500_000), floor: 1_000_000 }),
      row('2026-12-10', 40, { group: { groupId: 'desk' } }),
      row('2026-12-12', 50, { salary: monthly(9_999_999) }, { status: 'cancelled' }),
      row('2026-12-20', 60, { levelId: null, floor: null }),
    ];
    expect(foldPlan(rows, '2026-11-30')).toEqual(foldPlan([], '2026-11-30'));
    expect(foldPlan(rows, '2026-12-01')).toEqual({ levelId: 'therapist', group: { follow: 'level' }, salary: monthly(1_500_000), floor: 1_200_000 });
    expect(foldPlan(rows, '2026-12-15')).toEqual({ levelId: 'therapist', group: { groupId: 'desk' }, salary: monthly(1_500_000), floor: 1_200_000 });
    expect(foldPlan(rows, '2026-12-31')).toEqual({ levelId: null, group: { groupId: 'desk' }, salary: monthly(1_500_000), floor: null });
    expect(foldPlan(rows, '2027-01-01').salary).toEqual(monthly(1_800_000));
  });

  it('calls a smaller amount, a change of pay type or no salary a cut; a first salary or a raise is not', () => {
    const none = { kind: 'none', amount: 0 } as const;
    expect(isSalaryLower(monthly(1_500_000), monthly(1_400_000))).toBe(true);
    expect(isSalaryLower(monthly(1_500_000), monthly(1_500_000))).toBe(false);
    expect(isSalaryLower(monthly(1_500_000), monthly(1_600_000))).toBe(false);
    expect(isSalaryLower(monthly(1_500_000), { kind: 'daily', amount: 100_000 })).toBe(true);
    expect(isSalaryLower({ kind: 'hourly', amount: 10_000 }, none)).toBe(true);
    expect(isSalaryLower(none, monthly(1_500_000))).toBe(false);
    expect(isSalaryLower(none, none)).toBe(false);
  });

  it('finds the first unagreed cut in the whole sequence', () => {
    const raise = row('2026-12-01', 1, { salary: monthly(1_500_000) });
    const cut = row('2027-02-01', 2, { salary: monthly(1_400_000) });
    expect(unconsentedDrop([raise, cut])).toBe(cut);
    expect(unconsentedDrop([raise, { ...cut, writtenConsent: true }])).toBeUndefined();
    // A raise before a later scheduled salary turns that one into a cut.
    const later = row('2027-02-01', 1, { salary: monthly(1_600_000) });
    const sooner = row('2027-01-01', 2, { salary: monthly(1_700_000) });
    expect(unconsentedDrop([later])).toBeUndefined();
    expect(unconsentedDrop([later, sooner])).toBe(later);
    expect(unconsentedDrop([later, { ...sooner, status: 'cancelled' }])).toBeUndefined();
  });

  it('checks a change against the programme in force and the salary and minimum bounds', () => {
    const p: PayProgramme = { ...PAY_DEFAULTS, levels: [{ id: 'therapist', name: 'Therapist', metal: 'silver', salary: 0, groupId: 'none' }] };
    expect(planChangeProblems({}, p)).toEqual(['Change the level, group, salary or guaranteed minimum.']);
    expect(planChangeProblems({ levelId: 'therapist', group: { groupId: 'none' }, floor: null }, p)).toEqual([]);
    expect(planChangeProblems({ levelId: null }, p)).toEqual([]);
    expect(planChangeProblems({ levelId: 'senior' }, p)).toEqual(['Pick a level that exists on the start date.']);
    expect(planChangeProblems({ group: { groupId: 'desk' } }, p)).toEqual(['Pick a commission group that exists on the start date.']);
    expect(planChangeProblems({ salary: monthly(100_000_000) }, p)).toEqual([]);
    expect(planChangeProblems({ salary: monthly(100_000_001) }, p)).toEqual(['A monthly salary is ฿1–1,000,000.']);
    expect(planChangeProblems({ salary: { kind: 'daily', amount: 5_000_001 } }, p)).toEqual(['A daily rate is ฿1–50,000.']);
    expect(planChangeProblems({ salary: { kind: 'hourly', amount: 1_000_001 } }, p)).toEqual(['An hourly rate is ฿1–10,000.']);
    expect(planChangeProblems({ salary: { kind: 'hourly', amount: 0 } }, p)).toEqual(['An hourly rate is ฿1–10,000.']);
    expect(planChangeProblems({ salary: { kind: 'none', amount: 1 } }, p)).toEqual(['No salary has no amount.']);
    expect(planChangeProblems({ floor: 99 }, p)).toEqual(['A guaranteed minimum is ฿1–200,000 a month, or none.']);
    expect(planChangeProblems({ floor: 20_000_001 }, p)).toHaveLength(1);
  });

  it('dates the 1st of next month and bounds hire dates', () => {
    expect(firstOfNextMonth('2026-12-16')).toBe('2027-01-01');
    expect(firstOfNextMonth('2027-01-31')).toBe('2027-02-01');
    expect(hireDateProblem('2026-12-16', '2026-12-16')).toBeNull();
    expect(hireDateProblem('1990-01-01', '2026-12-16')).toBeNull();
    expect(hireDateProblem('1989-12-31', '2026-12-16')).toBe('Pick a start date between 1 Jan 1990 and today.');
    expect(hireDateProblem('2026-12-17', '2026-12-16')).not.toBeNull();
    expect(hireDateProblem('2026-02-30', '2026-12-16')).not.toBeNull();
  });
});
