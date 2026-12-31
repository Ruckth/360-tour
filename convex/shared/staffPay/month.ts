import type { Doc } from '../../_generated/dataModel';
import { monthBounds, monthOf } from '../calendar';
import { addDays, isIsoDate } from '../dates';
import { roundRatio } from '../money';
import { resortTodayIso } from '../time';
import { onTeam } from './metrics';
import { foldPlan, type Plan, type PlanChange, type Salary } from './plans';
import { challengeValue } from './rules';
import type { Challenge } from './programme';

/**
 * Pure month rules for Pay › Month: who is paid in a month and through which day, salary and the guaranteed minimum
 * for a month, the top-up, a person's total, challenge awards, which months can be closed, and the bounds of a manual
 * bonus or deduction. Money is integer satang.
 */

/** `YYYY-MM` with a real month. */
export function isMonthKey(month: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && isIsoDate(`${month}-01`);
}

/** Days from `from` to `to`, both resort ISO dates, counting both ends; 0 when `to` is before `from`. */
function daysBetween(from: string, to: string): number {
  return to < from ? 0 : Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

type PayStaff = Pick<Doc<'staff'>, 'createdAt' | 'hireDate' | 'status' | 'archivedAt' | 'updatedAt'>;

/**
 * The last day a person is paid for, a resort date, or null while they are on the team: someone archived is paid
 * through the day they were archived on, that day included. An archived record with no `archivedAt` left before the
 * date was kept, which is before staff pay existed; it is never paid (see `onPayTeam`), so it has no day here.
 */
export function paidThrough(staff: Pick<Doc<'staff'>, 'status' | 'archivedAt'>): string | null {
  return staff.status === 'archived' && staff.archivedAt !== undefined ? resortTodayIso(staff.archivedAt) : null;
}

/**
 * On the team for pay in `month`: hired by the month's end and not archived before it started (`onTeam`). An archived
 * record with no `archivedAt` (archived before the date was kept) counts as having left before any pay month.
 */
export function onPayTeam(staff: PayStaff, month: string): boolean {
  return (staff.status === 'active' || staff.archivedAt !== undefined) && onTeam(staff, month);
}

type FoldRow = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange };

/**
 * The plan in force on each stretch of `month`, in date order, up to `through` (included) when the person left during
 * it. Each active row that starts inside the paid days (after the 1st) begins a new stretch. Empty when `through` is
 * before the month.
 */
function planStretches(rows: readonly FoldRow[], month: string, through: string | null): { from: string; to: string; plan: Plan }[] {
  const { startDate, endDate: monthEnd } = monthBounds(month);
  const endDate = through !== null && through < monthEnd ? through : monthEnd;
  if (endDate < startDate) return [];
  const starts = [...new Set(rows.filter(row => row.status === 'active' && row.effectiveFrom > startDate && row.effectiveFrom <= endDate)
    .map(row => row.effectiveFrom))].sort();
  return [startDate, ...starts].map((from, index, all) => ({
    from, to: index + 1 < all.length ? addDays(all[index + 1]!, -1) : endDate, plan: foldPlan(rows, from),
  }));
}

/** One stretch of days, both ends included, with the salary in force on each of them. */
export type SalarySegment = { from: string; to: string; salary: Salary };

/**
 * A person's plan rows folded into the salary stretches of one month, in date order; adjacent stretches with the same
 * salary are merged. `through`: the last paid day (`paidThrough`) of someone who left during the month; no stretch
 * runs past it, so their salary stops that day.
 */
export function salarySegments(rows: readonly FoldRow[], month: string, through: string | null = null): SalarySegment[] {
  const segments: SalarySegment[] = [];
  for (const { from, to, plan: { salary } } of planStretches(rows, month, through)) {
    const last = segments[segments.length - 1];
    if (last && last.salary.kind === salary.kind && last.salary.amount === salary.amount) last.to = to;
    else segments.push({ from, to, salary });
  }
  return segments;
}

/**
 * The guaranteed minimum (floor) for a month, prorated by the days it was in force exactly like a monthly salary:
 * Σ floor × days in force ÷ days in the month, rounded once (`roundRatio`). A minimum that starts, ends or changes
 * mid-month, a mid-month start and a mid-month leave (`through`) all prorate. Null when no minimum was in force on
 * any paid day of the month.
 */
export function floorForMonth(rows: readonly FoldRow[], month: string, through: string | null = null): number | null {
  const { startDate, endDate } = monthBounds(month);
  let numerator = 0n;
  let inForce = false;
  for (const { from, to, plan: { floor } } of planStretches(rows, month, through)) {
    if (floor === null) continue;
    inForce = true;
    numerator += BigInt(floor) * BigInt(daysBetween(from, to));
  }
  return inForce ? roundRatio(numerator, daysBetween(startDate, endDate)) : null;
}

/**
 * A person's salary for a month.
 * - `kind` and `amount`: the rate of the month's last stretch (satang per month, day or hour; 0 for none).
 * - `monthFigure`: monthly salaries prorated by calendar day, Σ amount × days in force ÷ days in the month, rounded
 *   once (`roundRatio`). Daily and hourly rates aren't totalled: a month paid only that way has `null`. No salary is 0.
 *
 * Stable signature: `salaryForMonth(segments, month)` takes `salarySegments(rows, month, paidThrough(staff))` (or any
 * stretches; days outside the month are ignored) and the `YYYY-MM` month. Pay › Month, the staff profile and My pay
 * all take a person's month salary from here.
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

/**
 * P17: the month's guaranteed minimum (`floorForMonth`, prorated) less its monthly salary (prorated) and commission;
 * never below 0, 0 without a minimum.
 */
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

/** Once everybody is paid, that can be undone only this long, and only by the person who marked it. */
export const UNDO_PAID_MS = 60_000;

/** A manual bonus or deduction: at most ฿100,000 either way, in satang. */
export const ADJUSTMENT_MAX = 10_000_000;
export const ADJUSTMENT_LABEL_MAX = 60;
export const PAY_REASON_MAX = 300;

/** The first problem with a bonus or deduction, or null. `amount` is signed satang: negative deducts. Day pay from the roster has its own limit (`dayPayLimit`). */
export function adjustmentProblem({ amount, label, reason, origin }: { amount: number; label: string; reason: string; origin?: 'roster' }): string | null {
  if (!Number.isSafeInteger(amount) || amount === 0) return 'Enter an amount other than ฿0.';
  if (origin !== 'roster' && Math.abs(amount) > ADJUSTMENT_MAX) return 'A bonus or deduction is at most ฿100,000.';
  const name = label.trim();
  if (!name || name.length > ADJUSTMENT_LABEL_MAX) return `Give it a label of 1–${ADJUSTMENT_LABEL_MAX} characters.`;
  return reasonProblem(reason);
}

/** A reason of 1–300 characters, or the sentence to show. */
export function reasonProblem(reason: string): string | null {
  const text = reason.trim();
  return text && text.length <= PAY_REASON_MAX ? null : `Give a reason of 1–${PAY_REASON_MAX} characters.`;
}
