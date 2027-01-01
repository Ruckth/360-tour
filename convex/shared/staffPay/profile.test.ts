import { describe, expect, it } from 'vitest';
import { resortDateTime, resortTodayIso } from '../time';
import type { PlanChange } from './plans';
import { PAY_DEFAULTS, type PayProgramme } from './programme';
import {
  amountThrough, byType, dailySeries, datedInMonth, isNewLevel, levelSince, payHistory, rateChangeText,
  samePointLastMonth, tenureText, typeSubtitle,
} from './profile';

const row = (effectiveFrom: string, change: PlanChange, recordedAt = 1, status: 'active' | 'cancelled' = 'active') =>
  ({ effectiveFrom, recordedAt, status, change });
const monthly = (amount: number) => ({ kind: 'monthly', amount }) as const;

describe('levelSince', () => {
  it('is the start of the current run of the level', () => {
    const rows = [
      row('2025-03-03', { levelId: 'trainee' }),
      row('2025-06-01', { levelId: 'therapist' }),
      row('2026-03-01', { salary: monthly(1) }),
      row('2026-04-01', { levelId: 'therapist' }),
      row('2027-01-01', { levelId: 'senior' }),
    ];
    expect(levelSince(rows, '2026-12-16', 'therapist')).toBe('2025-06-01');
    expect(levelSince(rows, '2027-01-02', 'senior')).toBe('2027-01-01');
    expect(levelSince(rows, '2026-12-16', 'senior')).toBeNull();
    expect(levelSince([], '2026-12-16', 'senior')).toBeNull();
  });
});

describe('small rules', () => {
  it('writes tenure, the same point last month and new-level days', () => {
    expect(tenureText('2025-03-03', '2026-12-16')).toBe('1 yr 9 mo');
    expect(tenureText('2025-12-16', '2026-12-16')).toBe('1 yr');
    expect(tenureText('2026-12-10', '2026-12-16')).toBe('Under a month');
    expect(samePointLastMonth('2026-12-16')).toBe('2026-11-16');
    expect(samePointLastMonth('2026-03-31')).toBe('2026-02-28');
    expect(isNewLevel('2027-01-01', '2027-01-07')).toBe(true);
    expect(isNewLevel('2027-01-01', '2027-01-08')).toBe(false);
    expect(isNewLevel('2027-01-01', '2026-12-31')).toBe(false);
    expect(isNewLevel(null, '2027-01-01')).toBe(false);
  });

  it('writes the per-type subtitles', () => {
    expect(typeSubtitle('service', 44, 6_840_000)).toBe('44 treatments · ฿68,400 after discounts');
    expect(typeSubtitle('product', 1, 69_000)).toBe('1 item · ฿690');
    expect(typeSubtitle('session', 9, 0)).toBe('9 prepaid sessions');
    expect(typeSubtitle('stayAddon', 0, 0)).toBe('None this month');
  });

  it('says what a level-up changed in the rates', () => {
    const none = { kind: 'none' } as const;
    const before = { service: { kind: 'percent', bps: 1000 }, product: none, package: none, session: { kind: 'fixed', amount: 10_000 }, stayAddon: none } as const;
    const after = { ...before, service: { kind: 'percent', bps: 1200 }, session: { kind: 'fixed', amount: 12_000 } } as const;
    expect(rateChangeText(before, after)).toBe('Services now earn 12% and each prepaid session now earns ฿120.');
    expect(rateChangeText(before, before)).toBeNull();
  });
});

describe('commission sums', () => {
  const entry = (saleType: 'service' | 'product', amount: number, date: string, base = amount * 10, units = 1) =>
    ({ saleType, amount, base, units, eventAt: resortDateTime(date, '23:30') });
  const entries = [entry('service', 28_000, '2026-12-16'), entry('product', 6_900, '2026-12-15'), entry('service', -28_000, '2026-12-16', -280_000, -1),
    entry('service', 16_000, '2026-11-10'), entry('service', 9_000, '2026-11-20')];

  it('totals by type, and by resort day from the 1st of last month to today, oldest first', () => {
    expect(byType(entries).service).toEqual({ amount: 25_000, base: 250_000, units: 2 });
    const series = dailySeries(entries, '2026-12-16');
    expect(series).toHaveLength(30 + 16);
    expect(series[0]!.date).toBe('2026-11-01');
    expect(series[45]).toEqual({ date: '2026-12-16', parts: [0, 0, 0, 0, 0] });
    expect(series[44]).toEqual({ date: '2026-12-15', parts: [0, 6_900, 0, 0, 0] });
  });

  it('reaches the 1st of last month on the last day of a long month', () => {
    const series = dailySeries([entry('service', 5_000, '2026-12-01')], '2027-01-31');
    expect(series).toHaveLength(62);
    expect(series[0]).toEqual({ date: '2026-12-01', parts: [5_000, 0, 0, 0, 0] });
  });

  it('dates an entry inside the month it counts in', () => {
    const on = (date: string) => resortDateTime(date, '10:00');
    const dated = (month: string, eventAt: string, paidAt: string, createdAt: string) =>
      resortTodayIso(datedInMonth({ month, eventAt: on(eventAt), paidAt: on(paidAt), createdAt: on(createdAt) }).eventAt);
    // It happened in its month.
    expect(dated('2026-12', '2026-12-09', '2026-12-08', '2026-12-09')).toBe('2026-12-09');
    // A seller put right in December on a bill paid in November counts in November, on the day it was paid.
    expect(dated('2026-11', '2026-12-04', '2026-11-20', '2026-12-04')).toBe('2026-11-20');
    // November was closed, so the same change counts in December: the day it was written.
    expect(dated('2026-12', '2026-11-20', '2026-11-20', '2026-12-04')).toBe('2026-12-04');
    // None of them: still inside its month, so the days add up to the month.
    expect(dated('2026-12', '2026-10-01', '2026-10-02', '2026-10-03')).toBe('2026-12-01');
  });

  it('sums last month up to the same day', () => {
    expect(amountThrough(entries, '2026-11-16')).toBe(16_000);
  });
});

describe('payHistory', () => {
  const programme: PayProgramme = {
    ...PAY_DEFAULTS,
    groups: [...PAY_DEFAULTS.groups,
      { id: 'starter', name: 'Starter', rates: PAY_DEFAULTS.groups[0]!.rates, overrides: [] },
      { id: 'therapist', name: 'Therapist', rates: PAY_DEFAULTS.groups[0]!.rates, overrides: [] }],
    levels: [
      { id: 'trainee', name: 'Trainee', metal: 'bronze', salary: 0, groupId: 'starter' },
      { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 0, groupId: 'therapist' },
    ],
  };
  const plan = (id: string, effectiveFrom: string, change: PlanChange, extra: { source?: 'manual' | 'rule' | 'request'; reason?: string; actor?: string; recordedAt?: number } = {}) =>
    ({ _id: id, ...row(effectiveFrom, change, extra.recordedAt), source: extra.source ?? 'manual', reason: extra.reason ?? 'New hire', actor: extra.actor ?? 'owner@example.com' });

  it('merges plan changes, decided requests and the hire date, newest first', () => {
    const history = payHistory({
      rows: [
        plan('a', '2025-03-03', { levelId: 'trainee', salary: monthly(1_400_000) }),
        plan('b', '2025-06-01', { levelId: 'therapist' }, { source: 'request', reason: 'Rule met' }),
        plan('c', '2026-03-01', { salary: monthly(1_500_000) }, { reason: 'Yearly review' }),
      ],
      requests: [
        { _id: 'r1', kind: 'level_up', status: 'approved', fromLevelId: 'trainee', toLevelId: 'therapist', effectiveFrom: '2025-06-01',
          createdAt: resortDateTime('2025-06-03', '00:20'), months: [{ month: '2025-03', met: true }, { month: '2025-04', met: true }, { month: '2025-05', met: true }],
          decision: { by: 'owner@example.com', at: resortDateTime('2025-06-04', '10:00'), reason: 'Well done' } },
        { _id: 'r2', kind: 'level_up', status: 'pending', fromLevelId: 'therapist', toLevelId: 'senior', effectiveFrom: '2027-01-01',
          createdAt: 0, months: [] },
      ],
      hireDate: '2025-03-03', role: 'Therapist', programme, today: '2026-12-16',
    });
    expect(history.map(h => [h.date, h.what, h.why])).toEqual([
      ['2026-03-01', 'Salary ฿14,000 → ฿15,000', 'Yearly review · owner@example.com'],
      ['2025-06-04', 'Level-up Trainee → Therapist approved', 'Rule met in Mar, Apr and May · approved by owner@example.com'],
      ['2025-06-01', 'Level Trainee → Therapist', 'Rule met · owner@example.com'],
      ['2025-06-01', 'Commission group Starter → Therapist', 'Automatic with the level'],
      ['2025-03-03', 'Level set to Trainee', 'New hire · owner@example.com'],
      ['2025-03-03', 'Commission group No commission → Starter', 'Automatic with the level'],
      ['2025-03-03', 'Salary set to ฿14,000', 'New hire · owner@example.com'],
      ['2025-03-03', 'Started as Trainee', 'Hire date'],
    ]);
    expect(history.every(h => !h.scheduled)).toBe(true);
    expect(payHistory({ rows: [], requests: [], hireDate: '2025-03-03', role: 'Therapist', programme, today: '2026-12-16' }, 100))
      .toEqual([{ key: 'hired', date: '2025-03-03', what: 'Started as Therapist', why: 'Hire date', scheduled: false }]);
  });

  it('puts the latest of several changes on one day first, by when each was recorded or decided', () => {
    const day = (time: string) => resortDateTime('2026-12-10', time);
    const history = payHistory({
      rows: [
        plan('first', '2026-12-10', { salary: monthly(1_500_000) }, { recordedAt: day('09:00') }),
        plan('second', '2026-12-10', { salary: monthly(1_600_000) }, { recordedAt: day('15:00') }),
      ],
      requests: [{ _id: 'r1', kind: 'level_up', status: 'declined', fromLevelId: 'trainee', toLevelId: 'therapist', effectiveFrom: '2027-01-01',
        createdAt: day('08:00'), months: [], decision: { by: 'owner@example.com', at: day('12:00'), reason: 'Not yet' } }],
      hireDate: '2026-12-10', role: 'Therapist', programme, today: '2026-12-10',
    });
    expect(history.map(h => h.what)).toEqual([
      'Salary ฿15,000 → ฿16,000', 'Level-up Trainee → Therapist declined', 'Salary set to ฿15,000', 'Started as Therapist',
    ]);
  });

  it('marks changes that start after today as scheduled', () => {
    const history = payHistory({
      rows: [plan('now', '2026-12-16', { salary: monthly(1_500_000) }), plan('next', '2027-01-01', { salary: monthly(1_800_000) })],
      requests: [], hireDate: '2025-03-03', role: 'Therapist', programme, today: '2026-12-16',
    });
    expect(history.map(h => [h.date, h.scheduled])).toEqual([['2027-01-01', true], ['2026-12-16', false], ['2025-03-03', false]]);
  });
});
