import { v, type Infer } from 'convex/values';
import { monthOf, shiftMonth } from '../calendar';
import { isIsoDate } from '../dates';
import type { PayProgramme } from './programme';

/**
 * Per-person pay plans: append-only partial rows, each changing only the fields it names, folded in date order
 * (`effectiveFrom`, then `recordedAt`). No rows = no level, “No commission”, no salary, no guaranteed minimum.
 */

export const salaryValidator = v.object({
  kind: v.union(v.literal('monthly'), v.literal('daily'), v.literal('hourly'), v.literal('none')),
  /** Satang per month, day or hour; 0 for `none`. */
  amount: v.number(),
});
export type Salary = Infer<typeof salaryValidator>;

export const planGroupValidator = v.union(v.object({ follow: v.literal('level') }), v.object({ groupId: v.string() }));
export type PlanGroup = Infer<typeof planGroupValidator>;

export const planChangeValidator = v.object({
  levelId: v.optional(v.union(v.string(), v.null())),
  group: v.optional(planGroupValidator),
  salary: v.optional(salaryValidator),
  /** Guaranteed monthly minimum, satang; null = none. */
  floor: v.optional(v.union(v.number(), v.null())),
});
export type PlanChange = Infer<typeof planChangeValidator>;

export type Plan = { levelId: string | null; group: PlanGroup; salary: Salary; floor: number | null };
type FoldRow = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange };

/** The plan in force on `isoDate`: active rows starting on or before it, by start date and then save time. */
export function foldPlan(rows: readonly FoldRow[], isoDate: string): Plan {
  const due = rows.filter(row => row.status === 'active' && row.effectiveFrom <= isoDate)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.recordedAt - b.recordedAt);
  let plan: Plan = { levelId: null, group: { follow: 'level' }, salary: { kind: 'none', amount: 0 }, floor: null };
  for (const { change } of due) {
    plan = {
      levelId: change.levelId !== undefined ? change.levelId : plan.levelId,
      group: change.group ?? plan.group,
      salary: change.salary ?? plan.salary,
      floor: change.floor !== undefined ? change.floor : plan.floor,
    };
  }
  return plan;
}

/**
 * Whether `after` pays less than `before`: a smaller amount of the same kind, a switch between monthly, daily and
 * hourly (they can't be compared), or no salary where there was one. A first salary is never lower.
 */
export function isSalaryLower(before: Salary, after: Salary): boolean {
  if (before.kind === 'none') return false;
  return after.kind !== before.kind || after.amount < before.amount;
}

/**
 * The first active row, in fold order, that lowers the salary without the employee's written consent; undefined when
 * none does. Checked over all of a person's rows, so a new or cancelled row can't turn a later change into a cut.
 */
export function unconsentedDrop<T extends FoldRow & { writtenConsent?: true }>(rows: readonly T[]): T | undefined {
  const ordered = rows.filter(row => row.status === 'active')
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.recordedAt - b.recordedAt);
  let salary: Salary = { kind: 'none', amount: 0 };
  for (const row of ordered) {
    if (!row.change.salary) continue;
    if (isSalaryLower(salary, row.change.salary) && !row.writtenConsent) return row;
    salary = row.change.salary;
  }
  return undefined;
}

/** 2026-12-16 → 2027-01-01 */
export function firstOfNextMonth(iso: string): string {
  return `${shiftMonth(monthOf(iso), 1)}-01`;
}

const SALARY_MAX = { monthly: 100_000_000, daily: 5_000_000, hourly: 1_000_000 } as const;
const SALARY_TEXT = { monthly: 'A monthly salary is ฿1–1,000,000.', daily: 'A daily rate is ฿1–50,000.', hourly: 'An hourly rate is ฿1–10,000.' } as const;
const isInt = (n: number, min: number, max: number) => Number.isSafeInteger(n) && n >= min && n <= max;

/** User-facing problems with one plan change, against the programme in force when it starts; empty when valid. */
export function planChangeProblems(change: PlanChange, programme: PayProgramme): string[] {
  const problems: string[] = [];
  const { levelId, group, salary, floor } = change;
  if (levelId === undefined && group === undefined && salary === undefined && floor === undefined)
    problems.push('Change the level, group, salary or guaranteed minimum.');
  if (typeof levelId === 'string' && !programme.levels.some(level => level.id === levelId))
    problems.push('Pick a level that exists on the start date.');
  if (group && 'groupId' in group && !programme.groups.some(g => g.id === group.groupId))
    problems.push('Pick a commission group that exists on the start date.');
  if (salary?.kind === 'none' && salary.amount !== 0) problems.push('No salary has no amount.');
  if (salary && salary.kind !== 'none' && !isInt(salary.amount, 1, SALARY_MAX[salary.kind])) problems.push(SALARY_TEXT[salary.kind]);
  if (floor !== undefined && floor !== null && !isInt(floor, 100, 20_000_000)) problems.push('A guaranteed minimum is ฿1–200,000 a month, or none.');
  return problems;
}

const HIRE_DATE_MIN = '1990-01-01';

/** A hire date is a resort ISO date from 1 Jan 1990 to today. */
export function hireDateProblem(hireDate: string, today: string): string | null {
  return isIsoDate(hireDate) && hireDate >= HIRE_DATE_MIN && hireDate <= today ? null : 'Pick a start date between 1 Jan 1990 and today.';
}
