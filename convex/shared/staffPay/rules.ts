import { shiftMonth } from '../calendar';
import { refuse } from '../refuse';
import type { Salary } from './plans';
import {
  METRIC_META,
  type Challenge,
  type Condition,
  type KeepRule,
  type Level,
  type MetricId,
  type UpRule,
} from './programme';

/**
 * Pure level-engine rules: condition evaluation, consecutive-month windows, keep-bar grace checks,
 * salary suggestions, challenge aggregation and non-money leaderboard ranking.
 */

export type MetricValues = Partial<Record<MetricId, number>>;

export type MetricSnapshot = {
  /** Resort calendar month (`YYYY-MM`). */
  month: string;
  final: boolean;
  /** True when the snapshot's read hit a cap or read budget; partial months never trigger rules. */
  partial?: boolean;
  values: MetricValues;
};

/** Non-money skill metrics permitted on the staff leaderboard (never pay or late cancels). */
export const LEADERBOARD_METRICS = ['rebookRate', 'addOnRate', 'servicesDone', 'packagesSold'] as const;
export type LeaderboardMetric = (typeof LEADERBOARD_METRICS)[number];

export function isLeaderboardMetric(metric: string): metric is LeaderboardMetric {
  return (LEADERBOARD_METRICS as readonly string[]).includes(metric);
}

/**
 * Whether one condition is met by `values`:
 * - `gte`: value ≥ target. A missing (or non-finite) value never meets a `gte`.
 * - `lte`: value ≤ target. A missing value counts as 0, so it always meets an `lte` of 0 or more.
 */
export function conditionMet(condition: Condition, values: MetricValues): boolean {
  const value = values[condition.metric];
  if (value === undefined) return condition.op === 'lte' && condition.value >= 0;
  if (!Number.isFinite(value)) return false;
  return condition.op === 'gte' ? value >= condition.value : value <= condition.value;
}

/** Whether a rule's conditions pass (`all` or `any`). Empty condition lists never pass. */
export function ruleMet(rule: Pick<UpRule | KeepRule, 'match' | 'conditions'>, values: MetricValues): boolean {
  if (rule.conditions.length === 0) return false;
  return rule.match === 'all'
    ? rule.conditions.every(c => conditionMet(c, values))
    : rule.conditions.some(c => conditionMet(c, values));
}

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Up to `limit` consecutive, complete (`final && !partial`) calendar months ending at `throughMonth`
 * (or the latest final month in `snapshots` when `throughMonth` is omitted), returned oldest-first.
 * Any missing calendar month (gap) or partial snapshot ends the window immediately.
 */
export function consecutiveFinalWindow(
  snapshots: readonly MetricSnapshot[],
  limit: number,
  throughMonth?: string,
): MetricSnapshot[] {
  if (limit <= 0 || snapshots.length === 0) return [];
  const byMonth = new Map<string, MetricSnapshot>();
  let latest: string | null = null;
  for (const snap of snapshots) {
    if (!snap.final || !MONTH_KEY.test(snap.month)) continue;
    if (throughMonth !== undefined && snap.month > throughMonth) continue;
    const prev = byMonth.get(snap.month);
    // Preserve partial flag if duplicate rows ever exist for the same month.
    if (!prev || (!prev.partial && snap.partial)) byMonth.set(snap.month, snap);
    if (latest === null || snap.month > latest) latest = snap.month;
  }
  const anchor = throughMonth ?? latest;
  if (!anchor || !MONTH_KEY.test(anchor)) return [];
  const window: MetricSnapshot[] = [];
  let cursor = anchor;
  for (let i = 0; i < limit; i++) {
    const snap = byMonth.get(cursor);
    if (!snap || snap.partial) break;
    window.push(snap);
    cursor = shiftMonth(cursor, -1);
  }
  return window.reverse();
}

/**
 * Consecutive complete final months meeting `rule`, ending with `throughMonth` (or the latest final
 * month), capped at `rule.months`. Non-final, partial and gapped months stop the streak.
 */
export function monthsRunning(
  rule: Pick<UpRule, 'match' | 'conditions' | 'months'>,
  snapshots: readonly MetricSnapshot[],
  throughMonth?: string,
): number {
  if (rule.months <= 0) return 0;
  const window = consecutiveFinalWindow(snapshots, rule.months, throughMonth);
  let count = 0;
  for (let i = window.length - 1; i >= 0; i--) {
    if (!ruleMet(rule, window[i]!.values)) break;
    count++;
  }
  return count;
}

/** True when the last `rule.months` consecutive complete final months all meet the up rule. */
export function upDue(
  rule: Pick<UpRule, 'match' | 'conditions' | 'months'>,
  snapshots: readonly MetricSnapshot[],
  throughMonth?: string,
): boolean {
  return rule.months >= 1 && monthsRunning(rule, snapshots, throughMonth) >= rule.months;
}

/**
 * True when the last `keep.graceMonths + 1` consecutive complete final months all fail the keep bar.
 * Missing (gapped), non-final or partial months never trigger a step-down.
 */
export function keepFailed(
  keep: Pick<KeepRule, 'match' | 'conditions' | 'graceMonths'>,
  snapshots: readonly MetricSnapshot[],
  throughMonth?: string,
): boolean {
  const needed = keep.graceMonths + 1;
  if (needed < 1) return false;
  const window = consecutiveFinalWindow(snapshots, needed, throughMonth);
  return window.length === needed && window.every(snap => !ruleMet(keep, snap.values));
}

/**
 * Suggested salary for a level-up: for a monthly salary, `{ current, suggested: max(current, toLevel.salary) }`
 * (never lowers pay); for daily, hourly or no salary, `null`.
 */
export function suggestSalary(
  current: Salary,
  toLevel: Pick<Level, 'salary'>,
): { current: number; suggested: number } | null {
  if (current.kind !== 'monthly') return null;
  return { current: current.amount, suggested: Math.max(current.amount, toLevel.salary) };
}

export type ChallengePersonInput<T extends string = string> = { staffId: T; value: number };

export type ChallengeEvaluation<T extends string = string> =
  | { mode: 'each'; people: { staffId: T; value: number; met: boolean }[] }
  | { mode: 'team'; total: number; met: boolean; people: { staffId: T; value: number }[] };

/** Aggregates challenge progress: per-person values in `each` mode, or their sum in `team` mode. */
export function challengeValue<T extends string = string>(
  challenge: Pick<Challenge, 'mode' | 'target'>,
  perPerson: readonly ChallengePersonInput<T>[],
): ChallengeEvaluation<T> {
  if (challenge.mode === 'team') {
    const total = perPerson.reduce((sum, entry) => sum + (Number.isFinite(entry.value) ? entry.value : 0), 0);
    return {
      mode: 'team',
      total,
      met: total >= challenge.target,
      people: perPerson.map(entry => ({ staffId: entry.staffId, value: Number.isFinite(entry.value) ? entry.value : 0 })),
    };
  }
  return {
    mode: 'each',
    people: perPerson.map(entry => {
      const value = Number.isFinite(entry.value) ? entry.value : 0;
      return { staffId: entry.staffId, value, met: value >= challenge.target };
    }),
  };
}

/**
 * Ranks entries descending by `metric`; ties share a rank (1, 2, 2, 4).
 * Refuses money metrics and `lateCancels`.
 */
export function rankBoard<T extends { values: MetricValues }>(
  entries: readonly T[],
  metric: MetricId,
): (T & { value: number; rank: number })[] {
  if (!isLeaderboardMetric(metric) || METRIC_META[metric].unit === 'money') {
    refuse('INVALID_LEADERBOARD_METRIC', `${METRIC_META[metric].label} cannot be used on the leaderboard.`);
  }
  const scored = entries.map(entry => {
    const raw = entry.values[metric];
    return { entry, value: raw !== undefined && Number.isFinite(raw) ? raw : 0 };
  });
  scored.sort((a, b) => b.value - a.value);
  const ranked: (T & { value: number; rank: number })[] = [];
  for (let i = 0; i < scored.length; i++) {
    const item = scored[i]!;
    const prev = ranked[i - 1];
    const rank = prev && prev.value === item.value ? prev.rank : i + 1;
    ranked.push({ ...item.entry, value: item.value, rank });
  }
  return ranked;
}

/* ---------- Pure month & name formatting (shared by backend and UI) ---------- */

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const FULL_MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

export function shortMonthName(month: string): string {
  const index = Number(month.slice(5, 7)) - 1;
  return SHORT_MONTHS[index] ?? month;
}

export function fullMonthName(month: string): string {
  const index = Number(month.slice(5, 7)) - 1;
  return FULL_MONTHS[index] ?? month;
}

/** `['2026-09', '2026-10', '2026-11']` → `"Sep, Oct and Nov"`. */
export function formatMonthList(months: readonly string[]): string {
  const names = months.map(shortMonthName);
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** `['2026-09', '2026-10', '2026-11']` → `"Sep, Oct, Nov"`. */
export function formatMonthListShort(months: readonly string[]): string {
  return months.map(shortMonthName).join(', ');
}

export function firstNameOf(name: string): string {
  const trimmed = name.trim();
  return trimmed.split(/\s+/)[0] ?? trimmed;
}
