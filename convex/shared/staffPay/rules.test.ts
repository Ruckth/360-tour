import { describe, expect, it } from 'vitest';
import type { Condition, KeepRule, UpRule } from './programme';
import {
  challengeValue,
  conditionMet,
  consecutiveFinalWindow,
  formatMonthList,
  formatMonthListShort,
  fullMonthName,
  keepFailed,
  monthsRunning,
  rankBoard,
  ruleMet,
  shortMonthName,
  suggestSalary,
  upDue,
  type MetricSnapshot,
} from './rules';

const SENIOR_RULE: UpRule = {
  id: 'therapist-senior',
  kind: 'up',
  fromLevelId: 'therapist',
  toLevelId: 'senior',
  match: 'all',
  months: 3,
  conditions: [
    { metric: 'serviceSales', op: 'gte', value: 6_000_000 },
    { metric: 'rebookRate', op: 'gte', value: 4_000 },
    { metric: 'lateCancels', op: 'lte', value: 1 },
  ],
  groupChange: 'auto',
};

const KEEP_SENIOR: KeepRule = {
  id: 'keep-senior',
  kind: 'keep',
  levelId: 'senior',
  match: 'all',
  graceMonths: 1,
  conditions: [{ metric: 'serviceSales', op: 'gte', value: 4_500_000 }],
};

const GOOD = { serviceSales: 6_500_000, rebookRate: 4_200, lateCancels: 0 };
const MISS = { serviceSales: 5_000_000, rebookRate: 4_200, lateCancels: 0 };
const LOW_KEEP = { serviceSales: 3_000_000, rebookRate: 4_000, lateCancels: 0 };

const snap = (month: string, values: MetricSnapshot['values'], extra: Partial<MetricSnapshot> = {}): MetricSnapshot => ({
  month,
  final: true,
  partial: false,
  values,
  ...extra,
});

describe('conditionMet and ruleMet', () => {
  it('handles gte, lte and missing values cleanly', () => {
    const gteZero: Condition = { metric: 'serviceSales', op: 'gte', value: 0 };
    const gteSales: Condition = { metric: 'serviceSales', op: 'gte', value: 6_000_000 };
    const lteOne: Condition = { metric: 'lateCancels', op: 'lte', value: 1 };
    const lteZero: Condition = { metric: 'lateCancels', op: 'lte', value: 0 };

    // Missing values never meet gte, even when target is 0.
    expect(conditionMet(gteZero, {})).toBe(false);
    expect(conditionMet(gteSales, {})).toBe(false);
    expect(conditionMet(gteSales, { serviceSales: 6_000_000 })).toBe(true);
    expect(conditionMet(gteSales, { serviceSales: 5_999_999 })).toBe(false);

    // Missing values always meet lte of 0 or more.
    expect(conditionMet(lteOne, {})).toBe(true);
    expect(conditionMet(lteZero, {})).toBe(true);
    expect(conditionMet(lteOne, { lateCancels: 1 })).toBe(true);
    expect(conditionMet(lteOne, { lateCancels: 2 })).toBe(false);
    expect(conditionMet(gteSales, { serviceSales: Number.NaN })).toBe(false);
  });

  it('evaluates all vs any match modes', () => {
    expect(ruleMet(SENIOR_RULE, GOOD)).toBe(true);
    expect(ruleMet(SENIOR_RULE, MISS)).toBe(false);
    expect(ruleMet({ ...SENIOR_RULE, match: 'any' }, MISS)).toBe(true);
    expect(ruleMet({ ...SENIOR_RULE, match: 'any' }, { serviceSales: 100, rebookRate: 100, lateCancels: 5 })).toBe(false);
    expect(ruleMet({ match: 'all', conditions: [] }, GOOD)).toBe(false);
  });
});

describe('monthsRunning and upDue', () => {
  it('counts consecutive final months, capped at rule.months, ignoring non-final months', () => {
    const rows = [
      snap('2026-08', GOOD),
      snap('2026-09', GOOD),
      snap('2026-10', GOOD),
      snap('2026-11', GOOD),
      snap('2026-12', MISS, { final: false }),
    ];
    expect(monthsRunning(SENIOR_RULE, rows)).toBe(3);
    expect(upDue(SENIOR_RULE, rows)).toBe(true);
    expect(upDue(SENIOR_RULE, rows, '2026-11')).toBe(true);
    expect(upDue(SENIOR_RULE, rows, '2026-12')).toBe(false);
  });

  it('breaks the streak on a miss, a calendar gap, or a partial snapshot', () => {
    expect(monthsRunning(SENIOR_RULE, [
      snap('2026-08', GOOD),
      snap('2026-09', MISS),
      snap('2026-10', GOOD),
      snap('2026-11', GOOD),
    ])).toBe(2);
    expect(upDue(SENIOR_RULE, [
      snap('2026-09', MISS),
      snap('2026-10', GOOD),
      snap('2026-11', GOOD),
    ])).toBe(false);

    // Calendar gap (2026-10 missing) breaks the streak.
    expect(monthsRunning(SENIOR_RULE, [
      snap('2026-08', GOOD),
      snap('2026-09', GOOD),
      snap('2026-11', GOOD),
    ], '2026-11')).toBe(1);
    expect(upDue(SENIOR_RULE, [
      snap('2026-08', GOOD),
      snap('2026-09', GOOD),
      snap('2026-11', GOOD),
    ], '2026-11')).toBe(false);

    // Partial snapshot breaks the streak and never qualifies as due.
    expect(monthsRunning(SENIOR_RULE, [
      snap('2026-09', GOOD),
      snap('2026-10', GOOD, { partial: true }),
      snap('2026-11', GOOD),
    ], '2026-11')).toBe(1);
    expect(monthsRunning(SENIOR_RULE, [
      snap('2026-09', GOOD),
      snap('2026-10', GOOD),
      snap('2026-11', GOOD, { partial: true }),
    ], '2026-11')).toBe(0);
    expect(consecutiveFinalWindow([snap('2026-11', GOOD)], 3, '2026-12')).toEqual([]);
  });
});

describe('keepFailed', () => {
  it('requires graceMonths + 1 consecutive complete final months failing', () => {
    // 1 month below bar is still inside 1 grace month.
    expect(keepFailed(KEEP_SENIOR, [snap('2026-10', GOOD), snap('2026-11', LOW_KEEP)], '2026-11')).toBe(false);
    // 2 consecutive months below bar -> keepFailed.
    expect(keepFailed(KEEP_SENIOR, [snap('2026-10', LOW_KEEP), snap('2026-11', LOW_KEEP)], '2026-11')).toBe(true);
    // Non-final latest month is ignored when anchored to it.
    expect(keepFailed(KEEP_SENIOR, [
      snap('2026-10', LOW_KEEP),
      snap('2026-11', LOW_KEEP, { final: false }),
    ], '2026-11')).toBe(false);
    // Gap between failing months does not trigger step-down.
    expect(keepFailed(KEEP_SENIOR, [snap('2026-09', LOW_KEEP), snap('2026-11', LOW_KEEP)], '2026-11')).toBe(false);
    // Partial snapshot does not trigger step-down.
    expect(keepFailed(KEEP_SENIOR, [
      snap('2026-10', LOW_KEEP, { partial: true }),
      snap('2026-11', LOW_KEEP),
    ], '2026-11')).toBe(false);
  });
});

describe('suggestSalary', () => {
  it('suggests max(current, level.salary) for monthly plans and null otherwise', () => {
    expect(suggestSalary({ kind: 'monthly', amount: 1_500_000 }, { salary: 1_800_000 })).toEqual({
      current: 1_500_000,
      suggested: 1_800_000,
    });
    expect(suggestSalary({ kind: 'monthly', amount: 2_000_000 }, { salary: 1_800_000 })).toEqual({
      current: 2_000_000,
      suggested: 2_000_000,
    });
    expect(suggestSalary({ kind: 'daily', amount: 50_000 }, { salary: 1_800_000 })).toBeNull();
    expect(suggestSalary({ kind: 'hourly', amount: 10_000 }, { salary: 1_800_000 })).toBeNull();
    expect(suggestSalary({ kind: 'none', amount: 0 }, { salary: 1_800_000 })).toBeNull();
  });
});

describe('challengeValue and rankBoard', () => {
  it('computes each-person progress and team totals', () => {
    const each = challengeValue({ mode: 'each', target: 5 }, [
      { staffId: 'a', value: 5 },
      { staffId: 'b', value: 3 },
    ]);
    expect(each).toEqual({
      mode: 'each',
      people: [
        { staffId: 'a', value: 5, met: true },
        { staffId: 'b', value: 3, met: false },
      ],
    });

    const team = challengeValue({ mode: 'team', target: 10 }, [
      { staffId: 'a', value: 6 },
      { staffId: 'b', value: 4 },
    ]);
    expect(team).toEqual({
      mode: 'team',
      total: 10,
      met: true,
      people: [
        { staffId: 'a', value: 6 },
        { staffId: 'b', value: 4 },
      ],
    });
  });

  it('ranks descending with shared tie ranks and refuses lateCancels and money metrics', () => {
    const board = rankBoard([
      { id: 'ying', values: { rebookRate: 4_500 } },
      { id: 'kanya', values: { rebookRate: 3_700 } },
      { id: 'malee', values: { rebookRate: 5_200 } },
      { id: 'somsri', values: { rebookRate: 4_500 } },
    ], 'rebookRate');
    expect(board.map(row => [row.id, row.rank, row.value])).toEqual([
      ['malee', 1, 5_200],
      ['ying', 2, 4_500],
      ['somsri', 2, 4_500],
      ['kanya', 4, 3_700],
    ]);

    expect(() => rankBoard([], 'lateCancels')).toThrow('cannot be used on the leaderboard');
    expect(() => rankBoard([], 'serviceSales')).toThrow('cannot be used on the leaderboard');
    expect(() => rankBoard([], 'retailSales')).toThrow('cannot be used on the leaderboard');
  });

  it('formats month lists cleanly', () => {
    expect(shortMonthName('2026-09')).toBe('Sep');
    expect(fullMonthName('2026-09')).toBe('September');
    expect(formatMonthList(['2026-11'])).toBe('Nov');
    expect(formatMonthList(['2026-10', '2026-11'])).toBe('Oct and Nov');
    expect(formatMonthList(['2026-09', '2026-10', '2026-11'])).toBe('Sep, Oct and Nov');
    expect(formatMonthListShort(['2026-09', '2026-10', '2026-11'])).toBe('Sep, Oct, Nov');
  });
});
