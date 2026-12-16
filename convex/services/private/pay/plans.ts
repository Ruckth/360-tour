import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { budgetPage } from '../../../lib/readBudget';
import { refuse } from '../../../shared/refuse';
import { foldPlan, isSalaryLower, planChangeProblems, unconsentedDrop, type PlanChange } from '../../../shared/staffPay/plans';
import type { PayProgramme } from '../../../shared/staffPay/programme';
import { groupIdFor } from '../../../shared/staffPay/rates';
import { resortMidnight, resortTodayIso } from '../../../shared/time';
import { payProgrammeAt } from './programme';

/** A person gets a handful of rows a year; more than this is refused rather than folded from a partial read. */
const MAX_ROWS = 500;
/** The Pay screens read at most this many people. */
const TEAM_LIMIT = 200;

type PlanRow = Doc<'staffPayPlans'>;

/** Every plan row of one person, active and cancelled, by start date then save order. */
export async function planRows(ctx: QueryCtx, staffId: Id<'staff'>): Promise<PlanRow[]> {
  const rows = await ctx.db.query('staffPayPlans')
    .withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', staffId))
    .take(MAX_ROWS + 1);
  if (rows.length > MAX_ROWS) refuse('TOO_MANY_PLAN_ROWS', 'This person has too many pay plan changes to read.');
  return budgetPage(ctx, { page: rows }).page;
}

/** The newest row written for a person, whatever its date or status: the concurrency token for `set`. */
export const latestRow = (rows: readonly PlanRow[]) =>
  rows.reduce<PlanRow | null>((latest, row) => (!latest || row._creationTime > latest._creationTime ? row : latest), null);

/** The plan in force on `isoDate`, from rows already read. */
export function planAt(rows: readonly PlanRow[], isoDate: string, programme: PayProgramme) {
  const plan = foldPlan(rows, isoDate);
  return {
    levelId: plan.levelId,
    groupId: groupIdFor(programme, plan),
    followsLevel: 'follow' in plan.group,
    salary: plan.salary,
    floor: plan.floor,
    latestRowId: latestRow(rows)?._id ?? null,
    cancellations: rows.filter(row => row.status === 'cancelled').length,
  };
}

/**
 * The plan in force on `isoDate`: `groupId` is the level's group when the person follows their level ("none"
 * without a level, or when the level or group no longer exists). `latestRowId` is the newest row overall.
 */
export async function payPlanAt(ctx: QueryCtx, staffId: Id<'staff'>, isoDate: string, programme: PayProgramme) {
  return planAt(await planRows(ctx, staffId), isoDate, programme);
}

/** Active rows that start after `today`, soonest first. */
export const scheduledRows = (rows: readonly PlanRow[], today: string) =>
  rows.filter(row => row.status === 'active' && row.effectiveFrom > today);

/** Active people first, then (when asked) archived ones, up to TEAM_LIMIT. */
export async function teamStaff(ctx: QueryCtx, includeArchived: boolean) {
  const people = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(TEAM_LIMIT + 1);
  if (includeArchived && people.length <= TEAM_LIMIT) {
    people.push(...await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'archived')).take(TEAM_LIMIT + 1 - people.length));
  }
  if (people.length > TEAM_LIMIT) refuse('TOO_MANY_STAFF', 'Too many staff to show safely. Narrow the list or contact support.');
  return budgetPage(ctx, { page: people }).page;
}

/** Active people on each level and earning in each group today (followers count in their level's group). */
export async function planUsage(ctx: QueryCtx, today: string, programme: PayProgramme) {
  const usage = { levels: {} as Record<string, number>, groups: {} as Record<string, number> };
  for (const person of await teamStaff(ctx, false)) {
    const plan = foldPlan(await planRows(ctx, person._id), today);
    const groupId = groupIdFor(programme, plan);
    if (plan.levelId !== null) usage.levels[plan.levelId] = (usage.levels[plan.levelId] ?? 0) + 1;
    usage.groups[groupId] = (usage.groups[groupId] ?? 0) + 1;
  }
  return usage;
}

/** Rows naming one level or group that a removal reads; more is refused rather than checked in part. */
const NAMING_SCAN = 500;

/**
 * Whether anyone, archived people included, has a plan that names one of these levels (or groups) itself: in force
 * today, or in a row waiting to start. Rows that name it but were overtaken by a later row don't count.
 */
export async function plansNaming(ctx: QueryCtx, today: string, kind: 'level' | 'group', ids: readonly string[]) {
  const people = new Set<Id<'staff'>>();
  for (const id of ids) {
    const rows = kind === 'level'
      ? await ctx.db.query('staffPayPlans').withIndex('by_change_levelId_and_status', q => q.eq('change.levelId', id).eq('status', 'active')).take(NAMING_SCAN + 1)
      : await ctx.db.query('staffPayPlans').withIndex('by_change_group_groupId_and_status', q => q.eq('change.group.groupId', id).eq('status', 'active')).take(NAMING_SCAN + 1);
    if (rows.length > NAMING_SCAN) refuse('TOO_MANY_PLAN_ROWS', 'Too many pay plans name this to check. Move people off it first.');
    budgetPage(ctx, { page: rows });
    if (rows.some(row => row.effectiveFrom > today)) return true;
    for (const row of rows) people.add(row.staffId);
  }
  for (const staffId of people) {
    const plan = foldPlan(await planRows(ctx, staffId), today);
    const named = kind === 'level' ? plan.levelId : 'groupId' in plan.group ? plan.group.groupId : null;
    if (named !== null && ids.includes(named)) return true;
  }
  return false;
}

/**
 * Appends one plan row. Validates it against the programme in force when it starts (or now, for a row starting today
 * or earlier). A salary cut needs the employee's written consent, which only a manual change can carry: rules and
 * requests never lower a salary. The whole sequence is checked, so a new row can't turn a later one into a cut.
 */
export async function writePlanRow(ctx: MutationCtx, args: {
  staffId: Id<'staff'>; change: PlanChange; effectiveFrom: string; source: 'manual' | 'rule' | 'request';
  requestId?: string; reason: string; actor: string; writtenConsent?: boolean;
}): Promise<Id<'staffPayPlans'>> {
  const now = Date.now();
  const { programme } = await payProgrammeAt(ctx, Math.max(now, resortMidnight(args.effectiveFrom)));
  const problems = planChangeProblems(args.change, programme);
  if (problems.length) refuse('INVALID_PAY_PLAN', problems[0]!, { problems });
  const rows = await planRows(ctx, args.staffId);
  if (rows.length >= MAX_ROWS) refuse('TOO_MANY_PLAN_ROWS', 'This person has reached the limit of 500 pay plan changes.');
  const before = foldPlan(rows, args.effectiveFrom);
  // A checked box on a raise must never authorize a cut after an intervening change.
  const consent = args.source === 'manual' && args.writtenConsent === true
    && args.change.salary !== undefined && isSalaryLower(before.salary, args.change.salary);
  const row = {
    staffId: args.staffId, effectiveFrom: args.effectiveFrom, recordedAt: now, change: args.change, source: args.source,
    ...(args.requestId !== undefined ? { requestId: args.requestId } : {}), reason: args.reason,
    ...(consent ? { writtenConsent: true as const } : {}), status: 'active' as const, actor: args.actor,
  };
  const drop = unconsentedDrop<Pick<PlanRow, 'effectiveFrom' | 'recordedAt' | 'status' | 'change' | 'writtenConsent'>>([...rows, row]);
  if (drop === row) {
    refuse('SALARY_DECREASE', args.source === 'manual'
      ? 'Lowering a salary needs the employee’s written agreement. Tick “The employee agreed in writing”.'
      : 'A rule or request never lowers a salary.');
  }
  if (drop) refuse('SALARY_DECREASE_LATER', 'A later salary change would then lower the salary. Change or cancel it first.');
  const rowId = await ctx.db.insert('staffPayPlans', row);
  await appendRecordHistory(ctx, {
    entityType: 'staffPayPlan', entityId: args.staffId, actor: args.actor,
    kind: args.effectiveFrom > resortTodayIso(now) ? 'scheduled' : 'saved', effectiveAt: resortMidnight(args.effectiveFrom), reason: args.reason,
    before, after: { rowId, effectiveFrom: args.effectiveFrom, change: args.change, source: args.source, ...(consent ? { writtenConsent: true } : {}) },
  });
  return rowId;
}
