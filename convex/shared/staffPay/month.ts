import { monthBounds, monthOf } from '../calendar';
import { addDays, isIsoDate } from '../dates';
import { roundRatio } from '../money';
import { foldPlan, type PlanChange, type Salary } from './plans';
import { challengeValue } from './rules';
import type { Challenge } from './programme';

/**
 * Pure month rules for Pay › Month: salary for a month, the guaranteed-minimum top-up, a person's total, challenge
 * awards, which months can be closed, and the bounds of a manual bonus or deduction. Money is integer satang.
 */

/** `YYYY-MM` with a real month. */
export function isMonthKey(month: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && isIsoDate(`${month}-01`);
}

/** Days from `from` to `to`, both resort ISO dates, counting both ends; 0 when `to` is before `from`. */
function daysBetween(from: string, to: string): number {
  return to < from ? 0 : Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** One stretch of days, both ends included, with the salary in force on each of them. */
export type SalarySegment = { from: string; to: string; salary: Salary };

type FoldRow = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange };

/**
 * A person's plan rows folded into the salary stretches of one month, in date order. Each active row that starts
 * inside the month (after its 1st) begins a new stretch; adjacent stretches with the same salary are merged.
 */
export function salarySegments(rows: readonly FoldRow[], month: string): SalarySegment[] {
  const { startDate, endDate } = monthBounds(month);
  const starts = [...new Set(rows.filter(row => row.status === 'active' && row.effectiveFrom > startDate && row.effectiveFrom <= endDate)
    .map(row => row.effectiveFrom))].sort();
  const segments: SalarySegment[] = [];
  [startDate, ...starts].forEach((from, index, all) => {
    const to = index + 1 < all.length ? addDays(all[index + 1]!, -1) : endDate;
    const salary = foldPlan(rows, from).salary;
    const last = segments[segments.length - 1];
    if (last && last.salary.kind === salary.kind && last.salary.amount === salary.amount) last.to = to;
    else segments.push({ from, to, salary });
  });
  return segments;
}

/**
 * A person's salary for a month.
 * - `kind` and `amount`: the rate of the month's last stretch (satang per month, day or hour; 0 for none).
 * - `monthFigure`: monthly salaries prorated by calendar day, Σ amount × days in force ÷ days in the month, rounded
 *   once (`roundRatio`). Daily and hourly rates aren't totalled: a month paid only that way has `null`. No salary is 0.
 *
 * Stable signature: `salaryForMonth(segments, month)` takes `salarySegments(rows, month)` (or any stretches; days
 * outside the month are ignored) and the `YYYY-MM` month.
 */
export function salaryForMonth(segments: readonly SalarySegment[], month: string): { kind: Salary['kind']; amount: number; monthFigure: number | null } {
  const { startDate, endDate } = monthBounds(month);
  let numerator = 0n;
  let monthly = false;
  let rated = false;
  let last: Salary = { kind: 'none', amount: 0 };
  for (const segment of [...segments].sort((a, b) => a.from.localeCompare(b.from))) {
    const days = daysBetween(segment.from > startDate ? segment.from : startDate, segment.to < endDate ? segment.to : endDate);
    if (!days) continue;
    last = segment.salary;
    if (segment.salary.kind === 'monthly') {
      monthly = true;
      numerator += BigInt(segment.salary.amount) * BigInt(days);
    } else if (segment.salary.kind !== 'none') rated = true;
  }
  return {
    kind: last.kind,
    amount: last.amount,
    monthFigure: monthly ? roundRatio(numerator, daysBetween(startDate, endDate)) : rated ? null : 0,
  };
}

/** P17: the guaranteed minimum less the month's monthly salary and commission; never below 0, 0 without a minimum. */
export function topUp(floor: number | null, monthlySalary: number, commission: number): number {
  return floor === null ? 0 : Math.max(0, floor - (monthlySalary + commission));
}

/** What the month pays a person. Daily and hourly salaries aren't totalled (`monthFigure` null counts as 0). */
export function personTotal(parts: { monthFigure: number | null; commission: number; bonus: number; topUp: number; adjustments: number }): number {
  return (parts.monthFigure ?? 0) + parts.commission + parts.bonus + parts.topUp + parts.adjustments;
}

/**
 * Who earns a challenge's bonus. A person is eligible when the challenge names everyone (or them) and they were on
 * the team that month. `each`: every eligible person who reaches the target. `team`: every eligible person, once
 * their values together reach it. Returns their ids in input order.
 */
export function challengeAwards<T extends string>(
  challenge: Pick<Challenge, 'mode' | 'target' | 'who'>,
  people: readonly { staffId: T; value: number; onTeam: boolean }[],
): T[] {
  const named = challenge.who.kind === 'people' ? new Set<string>(challenge.who.staffIds) : null;
  const eligible = people.filter(person => person.onTeam && (!named || named.has(person.staffId)));
  const result = challengeValue(challenge, eligible);
  if (result.mode === 'team') return result.met ? eligible.map(person => person.staffId) : [];
  return result.people.filter(person => person.met).map(person => person.staffId);
}

/** Only a month before the current resort month can be closed. */
export function closable(month: string, today: string): boolean {
  return isMonthKey(month) && month < monthOf(today);
}

/** A manual bonus or deduction: at most ฿100,000 either way, in satang. */
export const ADJUSTMENT_MAX = 10_000_000;
export const ADJUSTMENT_LABEL_MAX = 60;
export const PAY_REASON_MAX = 300;

/** The first problem with a bonus or deduction, or null. `amount` is signed satang: negative deducts. */
export function adjustmentProblem({ amount, label, reason }: { amount: number; label: string; reason: string }): string | null {
  if (!Number.isSafeInteger(amount) || amount === 0) return 'Enter an amount other than ฿0.';
  if (Math.abs(amount) > ADJUSTMENT_MAX) return 'A bonus or deduction is at most ฿100,000.';
  const name = label.trim();
  if (!name || name.length > ADJUSTMENT_LABEL_MAX) return `Give it a label of 1–${ADJUSTMENT_LABEL_MAX} characters.`;
  return reasonProblem(reason);
}

/** A reason of 1–300 characters, or the sentence to show. */
export function reasonProblem(reason: string): string | null {
  const text = reason.trim();
  return text && text.length <= PAY_REASON_MAX ? null : `Give a reason of 1–${PAY_REASON_MAX} characters.`;
}
