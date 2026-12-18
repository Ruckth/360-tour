import { monthBounds, monthOf, shiftMonth } from '../calendar';
import { addDays } from '../dates';
import { bahtText } from '../referralProgram';
import { resortTodayIso } from '../time';
import { foldPlan, type PlanChange, type Salary } from './plans';
import { SALE_TYPES, SYSTEM_GROUP_ID, rateText, type Group, type PayProgramme, type Rate, type SaleType } from './programme';
import { groupIdFor } from './rates';
import { formatMonthList } from './rules';

/**
 * Pure rules for the staff profile and My pay: monthly salary for a month, when a level started, tenure, commission
 * by sale type and by day, last month at the same point, the per-type subtitles and the merged pay history.
 */

type FoldRow = { effectiveFrom: string; recordedAt: number; status: 'active' | 'cancelled'; change: PlanChange };

export const daysInMonth = (month: string) => Number(monthBounds(month).endDate.slice(8));

/**
 * The salary in force on `asOf` (clamped into `month`), and the month's salary figure: monthly salaries prorated by
 * calendar day over each part of the month a plan was in force, rounded to the satang. Daily and hourly salaries have
 * no month figure (there are no hours or attendance), so `monthFigure` is null when one is in force on `asOf`.
 */
export function monthSalary(rows: readonly FoldRow[], month: string, asOf: string): { salary: Salary; monthFigure: number | null } {
  const { startDate, endDate } = monthBounds(month);
  const on = asOf < startDate ? startDate : asOf > endDate ? endDate : asOf;
  const salary = foldPlan(rows, on).salary;
  if (salary.kind === 'daily' || salary.kind === 'hourly') return { salary, monthFigure: null };
  const starts = [...new Set([startDate, ...rows
    .filter(row => row.status === 'active' && row.effectiveFrom > startDate && row.effectiveFrom <= endDate)
    .map(row => row.effectiveFrom)])].sort();
  const days = daysInMonth(month);
  let total = 0;
  for (const [i, from] of starts.entries()) {
    const segment = foldPlan(rows, from).salary;
    if (segment.kind !== 'monthly') continue;
    const until = starts[i + 1] ?? addDays(endDate, 1);
    const inForce = Math.round((Date.parse(until) - Date.parse(from)) / 86_400_000);
    total += segment.amount * inForce / days;
  }
  return { salary, monthFigure: Math.round(total) };
}

/** The start of the current run of `levelId` up to `today` (the row that set it), or null when no row set it. */
export function levelSince(rows: readonly FoldRow[], today: string, levelId: string): string | null {
  const due = rows.filter(row => row.status === 'active' && row.effectiveFrom <= today)
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.recordedAt - b.recordedAt);
  let held: string | null = null;
  let since: string | null = null;
  for (const row of due) {
    if (row.change.levelId === undefined) continue;
    if (row.change.levelId !== held) since = row.effectiveFrom;
    held = row.change.levelId;
  }
  return held === levelId ? since : null;
}

/** "1 yr 9 mo", "3 mo", "2 yr" or "Under a month" from the hire date to today. */
export function tenureText(hireDate: string, today: string): string {
  const [y1, m1, d1] = hireDate.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = today.split('-').map(Number) as [number, number, number];
  const months = Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0));
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (!years && !rest) return 'Under a month';
  return [years ? `${years} yr` : '', rest ? `${rest} mo` : ''].filter(Boolean).join(' ');
}

type EntryAmounts = { saleType: SaleType; amount: number; base: number; units: number; eventAt: number };
export type TypeTotals = Record<SaleType, { amount: number; base: number; units: number }>;

export function byType(entries: readonly Pick<EntryAmounts, 'saleType' | 'amount' | 'base' | 'units'>[]): TypeTotals {
  const totals = Object.fromEntries(SALE_TYPES.map(type => [type, { amount: 0, base: 0, units: 0 }])) as TypeTotals;
  for (const entry of entries) {
    const total = totals[entry.saleType];
    total.amount += entry.amount;
    total.base += entry.base;
    total.units += entry.units;
  }
  for (const type of SALE_TYPES) totals[type].units = Math.round(totals[type].units * 1e6) / 1e6;
  return totals;
}

/** Days shown by the profile chart: twice its longest period (30 days), oldest first. */
export const DAILY_DAYS = 60;

/** Commission per resort day of `eventAt`, one part per sale type in SALE_TYPES order, for the `days` ending today. */
export function dailySeries(entries: readonly Pick<EntryAmounts, 'saleType' | 'amount' | 'eventAt'>[], today: string, days = DAILY_DAYS) {
  const first = addDays(today, -(days - 1));
  const series = Array.from({ length: days }, (_, i) => ({ date: addDays(first, i), parts: SALE_TYPES.map(() => 0) }));
  const index = new Map(series.map((point, i) => [point.date, i]));
  for (const entry of entries) {
    const at = index.get(resortTodayIso(entry.eventAt));
    if (at !== undefined) series[at]!.parts[SALE_TYPES.indexOf(entry.saleType)]! += entry.amount;
  }
  return series;
}

/** The months the 60-day chart touches, newest first. */
export function chartMonths(today: string, days = DAILY_DAYS): string[] {
  const months = [monthOf(today)];
  for (let month = shiftMonth(months[0]!, -1); month >= monthOf(addDays(today, -(days - 1))); month = shiftMonth(month, -1)) months.push(month);
  return months;
}

/** Last month's same day as `today`, clamped to its last day (31 Mar → 28 Feb). */
export function samePointLastMonth(today: string): string {
  const month = shiftMonth(monthOf(today), -1);
  const day = Math.min(Number(today.slice(8)), daysInMonth(month));
  return `${month}-${String(day).padStart(2, '0')}`;
}

/** Commission from `entries` with an event on or before `through` (a resort date). */
export function amountThrough(entries: readonly Pick<EntryAmounts, 'amount' | 'eventAt'>[], through: string): number {
  return entries.reduce((sum, entry) => sum + (resortTodayIso(entry.eventAt) <= through ? entry.amount : 0), 0);
}

const UNIT_WORD: Record<SaleType, [string, string]> = {
  service: ['treatment', 'treatments'],
  product: ['item', 'items'],
  package: ['package', 'packages'],
  session: ['prepaid session', 'prepaid sessions'],
  stayAddon: ['add-on', 'add-ons'],
};

/** "44 treatments · ฿68,400 after discounts", "9 prepaid sessions" or "None this month". */
export function typeSubtitle(saleType: SaleType, units: number, base: number): string {
  if (!units && !base) return 'None this month';
  const count = Math.round(units * 10) / 10;
  const [one, many] = UNIT_WORD[saleType];
  const words = `${count} ${count === 1 ? one : many}`;
  if (saleType === 'session' && !base) return words;
  return `${words} · ${bahtText(base)}${saleType === 'service' ? ' after discounts' : ''}`;
}

/** Whether a level that started on `since` is new enough to celebrate on `today` (within 7 days, not ahead). */
export function isNewLevel(since: string | null, today: string, days = 7): since is string {
  return since !== null && since <= today && addDays(since, days) > today;
}

const TYPE_NOW: Record<SaleType, string> = {
  service: 'Services now earn', product: 'Products now earn', package: 'Packages now earn',
  session: 'Each prepaid session now earns', stayAddon: 'Stay add-ons now earn',
};

/** What a level-up changed in one person's own rates: "Services now earn 12% and each prepaid session now earns ฿120." */
export function rateChangeText(before: Group['rates'] | null, after: Group['rates']): string | null {
  const changed = SALE_TYPES.filter(type => !before || JSON.stringify(before[type]) !== JSON.stringify(after[type]))
    .filter(type => after[type].kind !== 'none');
  if (!changed.length) return null;
  const parts = changed.map((type, i) => {
    const text = `${TYPE_NOW[type]} ${rateText(after[type])}`;
    return i === 0 ? text : text.charAt(0).toLowerCase() + text.slice(1);
  });
  const joined = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${joined}.`;
}

/* ---------- History ---------- */

export type HistoryRow = { key: string; date: string; what: string; why: string };

type HistoryPlanRow = FoldRow & { _id: string; source: 'manual' | 'rule' | 'request'; reason: string; actor: string };
type HistoryRequest = {
  _id: string; kind: 'level_up' | 'step_down'; status: 'pending' | 'approved' | 'declined' | 'superseded';
  fromLevelId: string; toLevelId: string; effectiveFrom: string; createdAt: number;
  months: { month: string; met: boolean }[]; decision?: { by: string; at: number; reason: string };
};

const salaryShort = (salary: Salary) => salary.kind === 'none' ? 'none'
  : `${bahtText(salary.amount)}${salary.kind === 'monthly' ? '' : salary.kind === 'daily' ? '/day' : '/hour'}`;
const floorShort = (floor: number | null) => floor === null ? 'off' : bahtText(floor);
const by = (actor: string) => actor === 'rule' ? 'automatic' : actor;

/**
 * A person's pay history, newest first and at most `limit` rows: each plan row's level, commission group, salary and
 * guaranteed minimum changes; decided level requests; and the hire date. Names come from `programme`; a removed level
 * or group shows its id.
 */
export function payHistory(input: {
  rows: readonly HistoryPlanRow[];
  requests: readonly HistoryRequest[];
  hireDate: string;
  role: string;
  programme: PayProgramme;
}, limit = 100): HistoryRow[] {
  const { programme } = input;
  const levelName = (id: string | null) => id === null ? 'no level' : programme.levels.find(level => level.id === id)?.name ?? id;
  const groupName = (id: string) => programme.groups.find(group => group.id === id)?.name ?? (id === SYSTEM_GROUP_ID ? 'No commission' : id);
  const out: HistoryRow[] = [];
  const active = input.rows.filter(row => row.status === 'active')
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.recordedAt - b.recordedAt);
  let plan = foldPlan([], '0000-01-01');
  for (const row of active) {
    const after = {
      levelId: row.change.levelId !== undefined ? row.change.levelId : plan.levelId,
      group: row.change.group ?? plan.group,
      salary: row.change.salary ?? plan.salary,
      floor: row.change.floor !== undefined ? row.change.floor : plan.floor,
    };
    const why = `${row.reason} · ${by(row.actor)}`;
    const push = (field: string, what: string, reason = why) =>
      out.push({ key: `${row._id}:${field}`, date: row.effectiveFrom, what, why: reason });
    if (after.levelId !== plan.levelId) {
      push('level', plan.levelId === null ? `Level set to ${levelName(after.levelId)}` : `Level ${levelName(plan.levelId)} → ${levelName(after.levelId)}`);
    }
    const groupBefore = groupIdFor(programme, plan);
    const groupAfter = groupIdFor(programme, after);
    if (groupBefore !== groupAfter) {
      push('group', `Commission group ${groupName(groupBefore)} → ${groupName(groupAfter)}`,
        row.change.group ? why : 'Automatic with the level');
    }
    if (JSON.stringify(after.salary) !== JSON.stringify(plan.salary)) {
      push('salary', plan.salary.kind === 'none' ? `Salary set to ${salaryShort(after.salary)}` : `Salary ${salaryShort(plan.salary)} → ${salaryShort(after.salary)}`);
    }
    if (after.floor !== plan.floor) push('floor', `Guaranteed minimum ${floorShort(plan.floor)} → ${floorShort(after.floor)}`);
    plan = after;
  }
  for (const request of input.requests) {
    if (request.status === 'pending') continue;
    const met = request.months.filter(month => month.met).map(month => month.month);
    const kind = request.kind === 'level_up' ? 'Level-up' : 'Step-down';
    const decided = request.status === 'approved' ? 'approved' : request.status === 'declined' ? 'declined' : 'replaced by a newer request';
    const what = `${kind} ${levelName(request.fromLevelId)} → ${levelName(request.toLevelId)} ${decided}`;
    const parts = [
      met.length ? `Rule met in ${formatMonthList(met)}` : null,
      request.decision && request.status !== 'superseded' ? `${request.status === 'approved' ? 'approved' : 'declined'} by ${by(request.decision.by)}` : null,
    ].filter(Boolean);
    out.push({ key: `request:${request._id}`, date: resortTodayIso(request.decision?.at ?? request.createdAt), what, why: parts.join(' · ') || 'Level rule' });
  }
  const firstLevel = foldPlan(active, input.hireDate).levelId;
  out.push({ key: 'hired', date: input.hireDate, what: `Started as ${firstLevel ? levelName(firstLevel) : input.role}`, why: 'Hire date' });
  return out.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

/** The rates and own overrides of one group, for its members only. */
export function ownRates(group: Group | undefined) {
  const none: Rate = { kind: 'none' };
  return {
    groupId: group?.id ?? SYSTEM_GROUP_ID,
    groupName: group?.name ?? 'No commission',
    rates: group?.rates ?? Object.fromEntries(SALE_TYPES.map(type => [type, none])) as Group['rates'],
    overrides: (group?.overrides ?? []).map(({ saleType, label, rate }) => ({ saleType, label, rate })),
  };
}
