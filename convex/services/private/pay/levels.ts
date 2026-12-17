import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { budgetPage } from '../../../lib/readBudget';
import { monthBounds, monthOf, shiftMonth } from '../../../shared/calendar';
import { roundRatio } from '../../../shared/money';
import { refuse } from '../../../shared/refuse';
import { METRICS_FINAL_DAY, onTeam } from '../../../shared/staffPay/metrics';
import { firstOfNextMonth, foldPlan } from '../../../shared/staffPay/plans';
import {
  METRIC_META,
  SYSTEM_GROUP_ID,
  nextLevel,
  prevLevel,
  type Challenge,
  type KeepRule,
  type Level,
  type MetricId,
  type PayProgramme,
  type UpRule,
} from '../../../shared/staffPay/programme';
import {
  challengeValue,
  conditionMet,
  consecutiveFinalWindow,
  firstNameOf,
  formatMonthList,
  formatMonthListShort,
  fullMonthName,
  isLeaderboardMetric,
  keepFailed,
  monthsRunning,
  rankBoard,
  ruleMet,
  shortMonthName,
  suggestSalary,
  upDue,
  type LeaderboardMetric,
  type MetricSnapshot,
  type MetricValues,
} from '../../../shared/staffPay/rules';
import { resortMidnight, resortTodayIso } from '../../../shared/time';
import { monthMetrics } from './metrics';
import { payPlanAt, planAt, planRows, teamStaff, writePlanRow } from './plans';
import { payProgrammeAt, payProgrammeVersion, type PayProgrammeInForce } from './programme';

/** Active staff evaluated per scheduled cron batch. */
export const EVAL_PAGE_SIZE = 20;
/** Max pending or per-staff requests returned in one query. */
export const REQUEST_LIST_LIMIT = 50;
/** Max snapshot rows scanned for one month's leaderboard or challenges. */
const MONTH_SNAPSHOT_SCAN = 250;
/** Max historical snapshots read per person during rule evaluation or progress checks. */
const PERSON_SNAPSHOT_SCAN = 24;
/** Max historical requests scanned per person for idempotence and superseding. */
const PERSON_REQUEST_SCAN = 100;

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

export function assertMonthKey(month: string): void {
  if (!MONTH_KEY.test(month)) refuse('INVALID_MONTH', 'Pick a valid month (YYYY-MM).');
}

export function validRequestReason(text: string): string {
  const reason = text.trim();
  if (!reason || reason.length > 300) refuse('INVALID_REASON', 'Give a reason of 1–300 characters.');
  return reason;
}

/** Strips undefined keys so values match `v.record(v.string(), v.number())`. */
function definedMetricRecord(values: MetricValues): Record<string, number> {
  const clean: Record<string, number> = {};
  for (const [key, val] of Object.entries(values)) {
    if (typeof val === 'number' && Number.isFinite(val)) clean[key] = val;
  }
  return clean;
}

function asSnapshots(rows: readonly Doc<'staffMonthMetrics'>[]): MetricSnapshot[] {
  return rows.map(row => ({
    month: row.month,
    final: row.final,
    partial: row.partial,
    values: row.values,
  }));
}

/**
 * Evaluates one active staff member against the programme's up and keep rules for `evaluatedMonth`.
 * Idempotent per (staffId, ruleId, effectiveFrom). Returns 1 if a request was created, else 0.
 */
export async function evaluateStaffMember(
  ctx: MutationCtx,
  args: {
    staff: Doc<'staff'>;
    evaluatedMonth: string;
    today: string;
    effectiveFrom: string;
    inForce: PayProgrammeInForce;
    now: number;
  },
): Promise<number> {
  const { staff, evaluatedMonth, today, effectiveFrom, inForce, now } = args;
  const programme = inForce.programme;
  const rows = await planRows(ctx, staff._id);
  const plan = planAt(rows, today, programme);
  // A manual change already due by the start date takes precedence over a rule for today's level.
  if (plan.levelId === null || foldPlan(rows, effectiveFrom).levelId !== plan.levelId) return 0;
  if (!programme.levels.some(level => level.id === plan.levelId)) return 0;

  const metricRows = budgetPage(ctx, {
    page: await ctx.db.query('staffMonthMetrics')
      .withIndex('by_staffId_and_month', q => q.eq('staffId', staff._id).lte('month', evaluatedMonth))
      .order('desc')
      .take(PERSON_SNAPSHOT_SCAN),
  }).page;
  const snapshots = asSnapshots(metricRows);

  const existingRequests = budgetPage(ctx, {
    page: await ctx.db.query('payChangeRequests')
      .withIndex('by_staffId_and_createdAt', q => q.eq('staffId', staff._id))
      .order('desc')
      .take(PERSON_REQUEST_SCAN),
  }).page;

  const supersedePending = async () => {
    for (const prior of existingRequests) {
      if (prior.status === 'pending') await ctx.db.patch(prior._id, { status: 'superseded' });
    }
  };

  // 1. Check level-up rule for the person's current level.
  const upRule = programme.rules.find((rule): rule is UpRule => rule.kind === 'up' && rule.fromLevelId === plan.levelId);
  if (upRule && upDue(upRule, snapshots, evaluatedMonth)) {
    const toLevel = programme.levels.find(level => level.id === upRule.toLevelId);
    if (!toLevel) return 0;
    if (existingRequests.some(req => req.ruleId === upRule.id && req.effectiveFrom === effectiveFrom)) return 0;

    const window = consecutiveFinalWindow(snapshots, upRule.months, evaluatedMonth);
    const months = window.map(snap => ({
      month: snap.month,
      values: definedMetricRecord(snap.values),
      met: ruleMet(upRule, snap.values),
    }));
    const monthsList = formatMonthListShort(months.map(m => m.month));
    const salary = suggestSalary(plan.salary, toLevel);
    const isAuto = upRule.groupChange === 'auto';
    const bornApproved = isAuto && salary === null;
    const ruleReason = `Level-up rule met: ${monthsList}`;

    await supersedePending();

    const requestId = await ctx.db.insert('payChangeRequests', {
      staffId: staff._id,
      kind: 'level_up',
      ruleId: upRule.id,
      fromLevelId: upRule.fromLevelId,
      toLevelId: upRule.toLevelId,
      effectiveFrom,
      months,
      groupChange: upRule.groupChange,
      applied: isAuto,
      salary,
      status: bornApproved ? 'approved' : 'pending',
      ...(bornApproved ? { decision: { reason: ruleReason, by: 'rule', at: now } } : {}),
      programmeVersion: inForce.version,
      createdAt: now,
    });

    if (isAuto) {
      await writePlanRow(ctx, {
        staffId: staff._id,
        change: { levelId: upRule.toLevelId },
        effectiveFrom,
        source: 'rule',
        requestId: String(requestId),
        reason: ruleReason,
        actor: 'rule',
      });
    }

    await appendRecordHistory(ctx, {
      entityType: 'staffPayRequest',
      entityId: staff._id,
      actor: 'rule',
      kind: bornApproved ? 'auto_approved' : 'created',
      effectiveAt: resortMidnight(effectiveFrom),
      reason: ruleReason,
      after: {
        requestId,
        kind: 'level_up',
        ruleId: upRule.id,
        fromLevelId: upRule.fromLevelId,
        toLevelId: upRule.toLevelId,
        effectiveFrom,
        applied: isAuto,
        salary,
        status: bornApproved ? 'approved' : 'pending',
      },
    });
    return 1;
  }

  // 2. Check keep rule for the person's current level (only when above the first level).
  const keepRule = programme.rules.find((rule): rule is KeepRule => rule.kind === 'keep' && rule.levelId === plan.levelId);
  const previous = prevLevel(programme, plan.levelId);
  if (keepRule && previous && keepFailed(keepRule, snapshots, evaluatedMonth)) {
    if (existingRequests.some(req => req.ruleId === keepRule.id && req.effectiveFrom === effectiveFrom)) return 0;

    const window = consecutiveFinalWindow(snapshots, keepRule.graceMonths + 1, evaluatedMonth);
    const months = window.map(snap => ({
      month: snap.month,
      values: definedMetricRecord(snap.values),
      met: ruleMet(keepRule, snap.values),
    }));
    const monthsList = formatMonthListShort(months.map(m => m.month));
    const keepReason = `Below keep bar: ${monthsList}`;

    await supersedePending();

    const requestId = await ctx.db.insert('payChangeRequests', {
      staffId: staff._id,
      kind: 'step_down',
      ruleId: keepRule.id,
      fromLevelId: plan.levelId,
      toLevelId: previous.id,
      effectiveFrom,
      months,
      groupChange: 'ask',
      applied: false,
      salary: null,
      status: 'pending',
      programmeVersion: inForce.version,
      createdAt: now,
    });

    await appendRecordHistory(ctx, {
      entityType: 'staffPayRequest',
      entityId: staff._id,
      actor: 'rule',
      kind: 'created',
      effectiveAt: resortMidnight(effectiveFrom),
      reason: keepReason,
      after: {
        requestId,
        kind: 'step_down',
        ruleId: keepRule.id,
        fromLevelId: plan.levelId,
        toLevelId: previous.id,
        effectiveFrom,
        applied: false,
        salary: null,
        status: 'pending',
      },
    });
    return 1;
  }

  return 0;
}

/** Resolves a pending request row into the owner's Needs-you / Approve sheet view. */
export async function buildPendingRequestView(
  ctx: QueryCtx,
  request: Doc<'payChangeRequests'>,
  programme: PayProgramme,
  today: string,
) {
  const staff = await ctx.db.get(request.staffId);
  if (!staff) return null;
  const fallbackProgramme = (await payProgrammeVersion(ctx, request.programmeVersion))?.programme ?? programme;

  const findLevel = (id: string): Level =>
    programme.levels.find(level => level.id === id)
    ?? fallbackProgramme.levels.find(level => level.id === id)
    ?? { id, name: id, metal: 'bronze', salary: 0, groupId: SYSTEM_GROUP_ID };

  const fromLevel = findLevel(request.fromLevelId);
  const toLevel = findLevel(request.toLevelId);

  const rows = await planRows(ctx, request.staffId);
  const startDate = request.effectiveFrom > today ? request.effectiveFrom : firstOfNextMonth(today);
  const currentPlan = planAt(rows, today, programme);
  const startPlan = foldPlan(rows, startDate);

  const findGroup = (id: string) => {
    const found = programme.groups.find(group => group.id === id)
      ?? fallbackProgramme.groups.find(group => group.id === id)
      ?? programme.groups.find(group => group.id === SYSTEM_GROUP_ID)!;
    return { id: found.id, name: found.name, rates: found.rates };
  };

  const follows = currentPlan.followsLevel;
  const fromGroupId = follows ? fromLevel.groupId : currentPlan.groupId;
  const toGroupId = follows ? toLevel.groupId : currentPlan.groupId;

  const matchedRule = fallbackProgramme.rules.find(rule => rule.id === request.ruleId);
  const ruleMetrics: MetricId[] = matchedRule
    ? [...new Set(matchedRule.conditions.map(c => c.metric))]
    : [];

  const liveSalary = startPlan.salary.kind === 'monthly'
    ? Math.max(startPlan.salary.amount, currentPlan.salary.kind === 'monthly' ? currentPlan.salary.amount : 0)
    : currentPlan.salary.kind === 'monthly'
      ? currentPlan.salary.amount
      : null;

  const monthKeys = request.months.map(m => m.month);
  return {
    request,
    staff: {
      name: staff.name,
      avatarUrl: staff.avatarUrl ?? null,
      color: staff.color,
    },
    fromLevel: { id: fromLevel.id, name: fromLevel.name, metal: fromLevel.metal },
    toLevel: { id: toLevel.id, name: toLevel.name, metal: toLevel.metal, salary: toLevel.salary },
    group: {
      from: findGroup(fromGroupId),
      to: findGroup(toGroupId),
      follows,
    },
    ruleMetrics,
    monthsText: formatMonthList(monthKeys),
    monthsShortText: formatMonthListShort(monthKeys),
    startDate,
    liveSalary,
  };
}

/**
 * Approves a pending request: writes the level row (if not already auto-applied) and the monthly
 * salary row (only if strictly raised). Guards against stale plan changes and never lowers salary.
 */
export async function approvePayRequest(
  ctx: MutationCtx,
  args: { requestId: Id<'payChangeRequests'>; salary?: number; reason: string; actor: string },
) {
  const request = await ctx.db.get(args.requestId);
  if (!request) refuse('NOT_FOUND', 'Pay change request not found.');
  if (request.status !== 'pending') refuse('REQUEST_NOT_PENDING', 'This request has already been handled.');
  const reason = validRequestReason(args.reason);
  const staff = await ctx.db.get(request.staffId);
  if (!staff) refuse('NOT_FOUND', 'Staff member not found.');

  const now = Date.now();
  const today = resortTodayIso(now);
  const startDate = request.effectiveFrom > today ? request.effectiveFrom : firstOfNextMonth(today);
  const rows = await planRows(ctx, request.staffId);
  const liveToday = foldPlan(rows, today);
  const liveAtStart = foldPlan(rows, startDate);

  const expectedLevel = request.applied ? request.toLevelId : request.fromLevelId;
  if (staff.status !== 'active' || liveAtStart.levelId !== expectedLevel ||
      (!request.applied && liveToday.levelId !== request.fromLevelId)) {
    refuse('STALE_PAY_PLAN', 'The staff member or their level changed. Review their plan before making another change.');
  }

  let shouldWriteSalary = false;
  let approvedSalary: number | undefined;

  if (args.salary !== undefined) {
    if (request.kind === 'step_down' || request.salary === null) {
      refuse('SALARY_NOT_APPLICABLE', 'This request does not change salary.');
    }
    if (!Number.isSafeInteger(args.salary) || args.salary < 1) {
      refuse('INVALID_SALARY', 'Enter a valid monthly salary.');
    }
    if (args.salary < request.salary.current) {
      refuse('SALARY_DECREASE', "Salary can't go below the current salary.");
    }
    // Guard against stale plan changes made after the request was created.
    if (liveAtStart.salary.kind !== 'monthly') {
      refuse('STALE_PAY_PLAN', 'This person’s pay plan changed since the request was created. Update their salary on their profile instead.');
    }
    const liveCurrent = Math.max(
      request.salary.current,
      liveToday.salary.kind === 'monthly' ? liveToday.salary.amount : 0,
      liveAtStart.salary.amount,
    );
    if (args.salary < liveCurrent) {
      refuse('SALARY_DECREASE', "Salary can't go below the current salary.");
    }
    approvedSalary = args.salary;
    shouldWriteSalary = args.salary > liveCurrent;
  }

  if (!request.applied) {
    await writePlanRow(ctx, {
      staffId: request.staffId,
      change: { levelId: request.toLevelId },
      effectiveFrom: startDate,
      source: 'request',
      requestId: String(request._id),
      reason,
      actor: args.actor,
    });
  }

  if (shouldWriteSalary && approvedSalary !== undefined) {
    await writePlanRow(ctx, {
      staffId: request.staffId,
      change: { salary: { kind: 'monthly', amount: approvedSalary } },
      effectiveFrom: startDate,
      source: 'request',
      requestId: String(request._id),
      reason,
      actor: args.actor,
    });
  }

  await ctx.db.patch(request._id, {
    status: 'approved',
    applied: true,
    decision: {
      ...(approvedSalary !== undefined ? { salary: approvedSalary } : {}),
      reason,
      by: args.actor,
      at: now,
    },
  });

  await appendRecordHistory(ctx, {
    entityType: 'staffPayRequest',
    entityId: request.staffId,
    actor: args.actor,
    kind: 'approved',
    effectiveAt: resortMidnight(startDate),
    reason,
    before: { status: 'pending', applied: request.applied },
    after: {
      requestId: request._id,
      kind: request.kind,
      fromLevelId: request.fromLevelId,
      toLevelId: request.toLevelId,
      effectiveFrom: startDate,
      salary: approvedSalary ?? null,
      salaryChanged: shouldWriteSalary,
    },
  });

  return {
    effectiveFrom: startDate,
    salaryChanged: shouldWriteSalary,
    salary: approvedSalary ?? null,
  };
}

/** Declines a pending request; any auto-applied level row stays untouched. */
export async function declinePayRequest(
  ctx: MutationCtx,
  args: { requestId: Id<'payChangeRequests'>; reason: string; actor: string },
) {
  const request = await ctx.db.get(args.requestId);
  if (!request) refuse('NOT_FOUND', 'Pay change request not found.');
  if (request.status !== 'pending') refuse('REQUEST_NOT_PENDING', 'This request has already been handled.');
  const reason = validRequestReason(args.reason);
  const now = Date.now();

  await ctx.db.patch(request._id, {
    status: 'declined',
    decision: { reason, by: args.actor, at: now },
  });

  await appendRecordHistory(ctx, {
    entityType: 'staffPayRequest',
    entityId: request.staffId,
    actor: args.actor,
    kind: 'declined',
    reason,
    before: { status: 'pending', applied: request.applied },
    after: {
      requestId: request._id,
      kind: request.kind,
      fromLevelId: request.fromLevelId,
      toLevelId: request.toLevelId,
    },
  });
}

/* ---------- Progress, challenges and leaderboard helpers ---------- */

export type ProgressCondition = {
  id: MetricId;
  label: string;
  op: 'gte' | 'lte';
  target: number;
  now: number;
  unit: 'money' | 'percent' | 'count';
  met: boolean;
  info?: string;
};

export type StaffProgressView = {
  level: Level | null;
  next: Level | null;
  rule: UpRule | null;
  monthsMet: number;
  monthsNeeded: number;
  conditions: ProgressCondition[];
  note: string | null;
  partial: boolean;
};

function conditionInfo(metric: MetricId, programme: PayProgramme): string | undefined {
  if (metric === 'rebookRate') {
    return `Guests treated this month who had also seen this person in the ${programme.metrics.rebookWindowDays} days before.`;
  }
  if (metric === 'lateCancels') {
    return `Appointments cancelled by the team less than ${programme.metrics.lateCancelHours} hours before start.`;
  }
  return undefined;
}

function progressNote(args: {
  rule: UpRule;
  next: Level;
  monthsMet: number;
  currentMonth: string;
}): string {
  const { rule, next, monthsMet, currentMonth } = args;
  const monthName = fullMonthName(currentMonth);
  const condPhrase = rule.conditions.length === 1
    ? 'this condition'
    : rule.match === 'all'
      ? `all ${rule.conditions.length}`
      : 'any condition';
  if (monthsMet + 1 >= rule.months) {
    const startMonth = shiftMonth(currentMonth, 2);
    const outcome = rule.groupChange === 'auto' ? 'starts' : 'can start with approval';
    return `If ${monthName} meets ${condPhrase}, ${next.name} ${outcome} on 1 ${shortMonthName(startMonth)} (checked on the ${METRICS_FINAL_DAY}rd of next month).`;
  }
  const remaining = Math.max(1, rule.months - monthsMet);
  return `Meet ${condPhrase} for ${remaining} more ${remaining === 1 ? 'month' : 'months'} running to reach ${next.name}.`;
}

/** Live progress toward the next level for one person (used by profile and self-view). */
export async function progressFor(ctx: QueryCtx, staffId: Id<'staff'>): Promise<StaffProgressView | null> {
  const staff = await ctx.db.get(staffId);
  if (!staff) return null;
  const now = Date.now();
  const today = resortTodayIso(now);
  const currentMonth = monthOf(today);
  const prevMonth = shiftMonth(currentMonth, -1);
  const { programme } = await payProgrammeAt(ctx, now);
  const plan = await payPlanAt(ctx, staffId, today, programme);
  const level = plan.levelId ? (programme.levels.find(item => item.id === plan.levelId) ?? null) : null;
  const rule = level ? (programme.rules.find((item): item is UpRule => item.kind === 'up' && item.fromLevelId === level.id) ?? null) : null;
  const next = rule
    ? (programme.levels.find(item => item.id === rule.toLevelId) ?? null)
    : nextLevel(programme, plan.levelId);

  if (!rule) {
    return { level, next, rule: null, monthsMet: 0, monthsNeeded: 0, conditions: [], note: null, partial: false };
  }

  const historyRows = budgetPage(ctx, {
    page: await ctx.db.query('staffMonthMetrics')
      .withIndex('by_staffId_and_month', q => q.eq('staffId', staffId).lte('month', prevMonth))
      .order('desc')
      .take(PERSON_SNAPSHOT_SCAN),
  }).page;
  const hasFinalPrev = historyRows.some(row => row.month === prevMonth && row.final);
  const settling = Number(today.slice(8)) < METRICS_FINAL_DAY;
  const anchorMonth = hasFinalPrev || !settling ? prevMonth : shiftMonth(currentMonth, -2);
  const monthsMet = monthsRunning(rule, asSnapshots(historyRows), anchorMonth);

  const live = await monthMetrics(ctx, { staff, month: currentMonth, settings: programme.metrics });
  const liveValues = live.values;

  const conditions: ProgressCondition[] = rule.conditions.map(condition => {
    const value = liveValues[condition.metric] ?? 0;
    const info = conditionInfo(condition.metric, programme);
    return {
      id: condition.metric,
      label: METRIC_META[condition.metric].label,
      op: condition.op,
      target: condition.value,
      now: value,
      unit: METRIC_META[condition.metric].unit,
      met: conditionMet(condition, liveValues),
      ...(info ? { info } : {}),
    };
  });

  return {
    level,
    next,
    rule,
    monthsMet,
    monthsNeeded: rule.months,
    conditions,
    note: next ? progressNote({ rule, next, monthsMet, currentMonth }) : null,
    partial: live.partial,
  };
}

/** Loads metric values per person for a month: live for current month, final snapshots for past months. */
async function metricValuesForMonth(
  ctx: QueryCtx,
  args: { month: string; people: readonly Doc<'staff'>[]; programme: PayProgramme; now: number },
): Promise<Map<Id<'staff'>, MetricValues>> {
  const currentMonth = monthOf(resortTodayIso(args.now));
  const result = new Map<Id<'staff'>, MetricValues>();

  if (args.month === currentMonth) {
    for (const staff of args.people) {
      const live = await monthMetrics(ctx, { staff, month: args.month, settings: args.programme.metrics });
      if (live.partial) refuse('INCOMPLETE_METRICS', 'Some sales or visits could not be counted. Challenge totals are unavailable.');
      result.set(staff._id, live.values);
    }
    return result;
  }

  if (args.month < currentMonth) {
    const snapshots = budgetPage(ctx, {
      page: await ctx.db.query('staffMonthMetrics')
        .withIndex('by_month_and_staffId', q => q.eq('month', args.month))
        .take(MONTH_SNAPSHOT_SCAN),
    }).page;
    for (const row of snapshots) {
      if (row.final && !row.partial) result.set(row.staffId, row.values);
    }
  }
  return result;
}

/** Resolves eligible staff for a list of challenges in a month. */
async function eligiblePeopleFor(
  ctx: QueryCtx,
  challenge: Challenge,
  month: string,
  allStaff: readonly Doc<'staff'>[],
): Promise<Doc<'staff'>[]> {
  if (challenge.who.kind === 'everyone') {
    return allStaff.filter(person => onTeam(person, month));
  }
  const byId = new Map(allStaff.map(person => [person._id, person]));
  const picked: Doc<'staff'>[] = [];
  for (const id of challenge.who.staffIds) {
    const existing = byId.get(id) ?? await ctx.db.get(id);
    if (existing) picked.push(existing);
  }
  return picked;
}

/** Owner view of every challenge in `month`, with per-person or team progress. */
export async function challengesForMonth(ctx: QueryCtx, month: string) {
  assertMonthKey(month);
  const now = Date.now();
  const currentMonth = monthOf(resortTodayIso(now));
  const { programme } = await payProgrammeAt(ctx, now);
  const matching = programme.challenges.filter(c => c.month === month);
  if (matching.length === 0) return [];

  const allStaff = await teamStaff(ctx, month < currentMonth);
  const needed = new Map<Id<'staff'>, Doc<'staff'>>();
  const perChallengePeople = new Map<string, Doc<'staff'>[]>();
  for (const challenge of matching) {
    const eligible = await eligiblePeopleFor(ctx, challenge, month, allStaff);
    perChallengePeople.set(challenge.id, eligible);
    for (const person of eligible) needed.set(person._id, person);
  }
  const valuesByStaff = await metricValuesForMonth(ctx, {
    month,
    people: [...needed.values()],
    programme,
    now,
  });

  return matching.map(challenge => {
    const eligible = perChallengePeople.get(challenge.id) ?? [];
    const perPerson = eligible.map(person => ({
      staffId: person._id,
      value: valuesByStaff.get(person._id)?.[challenge.metric] ?? 0,
    }));
    const evaluated = challengeValue(challenge, perPerson);
    const names = new Map(eligible.map(person => [person._id, person.name]));
    if (evaluated.mode === 'team') {
      return {
        challenge,
        mode: 'team' as const,
        target: challenge.target,
        amount: challenge.amount,
        total: evaluated.total,
        met: evaluated.met,
        people: evaluated.people.map(entry => ({
          staffId: entry.staffId,
          name: names.get(entry.staffId) ?? '',
          value: entry.value,
        })),
      };
    }
    return {
      challenge,
      mode: 'each' as const,
      target: challenge.target,
      amount: challenge.amount,
      people: evaluated.people.map(entry => ({
        staffId: entry.staffId,
        name: names.get(entry.staffId) ?? '',
        value: entry.value,
        target: challenge.target,
        met: entry.met,
      })),
    };
  });
}

/** One person's challenge progress for `month` (used by profile and self-view; never leaks others' pay). */
export async function challengeProgressFor(ctx: QueryCtx, staffId: Id<'staff'>, month: string) {
  assertMonthKey(month);
  const staff = await ctx.db.get(staffId);
  if (!staff) return [];
  const now = Date.now();
  const currentMonth = monthOf(resortTodayIso(now));
  const { programme } = await payProgrammeAt(ctx, now);
  const matching = programme.challenges.filter(
    c => c.month === month && (c.who.kind === 'everyone' || c.who.staffIds.includes(staffId)),
  );
  if (matching.length === 0) return [];

  const hasTeam = matching.some(c => c.mode === 'team');
  const allStaff = hasTeam ? await teamStaff(ctx, month < currentMonth) : [staff];
  const needed = new Map<Id<'staff'>, Doc<'staff'>>([[staff._id, staff]]);
  const perChallengePeople = new Map<string, Doc<'staff'>[]>();
  for (const challenge of matching) {
    const eligible = challenge.mode === 'team'
      ? await eligiblePeopleFor(ctx, challenge, month, allStaff)
      : [staff];
    perChallengePeople.set(challenge.id, eligible);
    for (const person of eligible) needed.set(person._id, person);
  }
  const valuesByStaff = await metricValuesForMonth(ctx, {
    month,
    people: [...needed.values()],
    programme,
    now,
  });

  return matching.map(challenge => {
    const ownValue = valuesByStaff.get(staffId)?.[challenge.metric] ?? 0;
    const unit = METRIC_META[challenge.metric].unit;
    if (challenge.mode === 'team') {
      const eligible = perChallengePeople.get(challenge.id) ?? [];
      const evaluated = challengeValue(
        challenge,
        eligible.map(person => ({ staffId: person._id, value: valuesByStaff.get(person._id)?.[challenge.metric] ?? 0 })),
      );
      const total = evaluated.mode === 'team' ? evaluated.total : ownValue;
      return {
        id: challenge.id,
        title: challenge.title,
        month: challenge.month,
        metric: challenge.metric,
        unit,
        mode: 'team' as const,
        value: total,
        ownValue,
        target: challenge.target,
        amount: challenge.amount,
        met: total >= challenge.target,
      };
    }
    return {
      id: challenge.id,
      title: challenge.title,
      month: challenge.month,
      metric: challenge.metric,
      unit,
      mode: 'each' as const,
      value: ownValue,
      target: challenge.target,
      amount: challenge.amount,
      met: ownValue >= challenge.target,
    };
  });
}

export type LeaderboardView =
  | {
    mode: 'top3';
    month: string;
    metric: LeaderboardMetric;
    unit: 'percent' | 'count';
    top: { rank: number; firstName: string; avatarUrl: string | null; color: string; value: number }[];
    own: { rank: number; value: number; gapToThird: number } | null;
  }
  | {
    mode: 'team';
    month: string;
    metric: LeaderboardMetric;
    unit: 'percent' | 'count';
    count: number;
    total: number;
    average: number;
  };

/**
 * Staff leaderboard for `month`, from today's snapshots. Follows `staffView.leaderboard`:
 * `off` → null; `top3` → top 3 plus own rank and gap to 3rd; `team` → team total and average only.
 * Includes only people with a level and `servicesDone ≥ 1`. Never returns money metrics.
 */
export async function leaderboardFor(
  ctx: QueryCtx,
  viewerStaffId: Id<'staff'>,
  month: string,
): Promise<LeaderboardView | null> {
  assertMonthKey(month);
  const now = Date.now();
  const today = resortTodayIso(now);
  const currentMonth = monthOf(today);
  const { programme } = await payProgrammeAt(ctx, now);
  const mode = programme.staffView.leaderboard;
  if (mode === 'off') return null;

  const metric = programme.staffView.leaderboardMetric;
  if (!isLeaderboardMetric(metric) || METRIC_META[metric].unit === 'money') return null;
  const unit = METRIC_META[metric].unit as 'percent' | 'count';

  const snapshots = budgetPage(ctx, {
    page: await ctx.db.query('staffMonthMetrics')
      .withIndex('by_month_and_staffId', q => q.eq('month', month))
      .take(MONTH_SNAPSHOT_SCAN),
  }).page;

  const planDate = month === currentMonth ? today : monthBounds(month).endDate;
  const entries: {
    staffId: Id<'staff'>;
    name: string;
    avatarUrl: string | null;
    color: string;
    values: MetricValues;
  }[] = [];

  for (const snap of snapshots) {
    if (snap.partial || snap.values.servicesDone < 1) continue;
    const staff = await ctx.db.get(snap.staffId);
    if (!staff) continue;
    if (month === currentMonth && staff.status !== 'active') continue;
    const plan = await payPlanAt(ctx, snap.staffId, planDate, programme);
    if (plan.levelId === null) continue;
    // Strip all money fields before ranking.
    const nonMoneyValues: MetricValues = {
      servicesDone: snap.values.servicesDone,
      addOnRate: snap.values.addOnRate,
      rebookRate: snap.values.rebookRate,
      ...(snap.values.packagesSold !== undefined ? { packagesSold: snap.values.packagesSold } : {}),
    };
    entries.push({
      staffId: staff._id,
      name: staff.name,
      avatarUrl: staff.avatarUrl ?? null,
      color: staff.color,
      values: nonMoneyValues,
    });
  }

  if (mode === 'team') {
    const count = entries.length;
    const total = entries.reduce((sum, entry) => sum + (entry.values[metric] ?? 0), 0);
    // Split services and refunded packages can contribute fractional units.
    const average = !count ? 0 : unit === 'percent' ? roundRatio(total, count) : total / count;
    return { mode: 'team', month, metric, unit, count, total, average };
  }

  const ranked = rankBoard(entries, metric);
  const top = ranked.slice(0, 3).map(entry => ({
    rank: entry.rank,
    firstName: firstNameOf(entry.name),
    avatarUrl: entry.avatarUrl,
    color: entry.color,
    value: entry.value,
  }));
  const viewer = ranked.find(entry => entry.staffId === viewerStaffId) ?? null;
  const third = ranked[2];
  const own = viewer
    ? {
      rank: viewer.rank,
      value: viewer.value,
      gapToThird: !third || viewer.rank <= 3 ? 0 : Math.max(0, third.value - viewer.value),
    }
    : null;
  return { mode: 'top3', month, metric, unit, top, own };
}
