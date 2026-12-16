import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { appendRecordHistory } from '../../../audit/model';
import { refuse } from '../../../shared/refuse';
import { foldPlan, planChangeProblems, unconsentedDrop, type PlanChange } from '../../../shared/staffPay/plans';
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
  return rows;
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
  const active = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active')).take(TEAM_LIMIT);
  if (!includeArchived || active.length >= TEAM_LIMIT) return active;
  return [...active, ...await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'archived')).take(TEAM_LIMIT - active.length)];
}

/**
 * Levels and groups in use by active people. `usage` counts each person's level and group today (followers count
 * in their level's group); `referenced` holds the ids a plan names itself, today or in a row waiting to start.
 */
export async function planReferences(ctx: QueryCtx, today: string, programme: PayProgramme) {
  const usage = { levels: {} as Record<string, number>, groups: {} as Record<string, number> };
  const referenced = { levels: new Set<string>(), groups: new Set<string>() };
  for (const person of await teamStaff(ctx, false)) {
    const rows = await planRows(ctx, person._id);
    const plan = foldPlan(rows, today);
    const groupId = groupIdFor(programme, plan);
    if (plan.levelId !== null) usage.levels[plan.levelId] = (usage.levels[plan.levelId] ?? 0) + 1;
    usage.groups[groupId] = (usage.groups[groupId] ?? 0) + 1;
    const named = [plan, ...scheduledRows(rows, today).map(row => row.change)];
    for (const change of named) {
      if (typeof change.levelId === 'string') referenced.levels.add(change.levelId);
      if (change.group && 'groupId' in change.group) referenced.groups.add(change.group.groupId);
    }
  }
  return { usage, referenced };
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
  const consent = args.source === 'manual' && args.writtenConsent === true;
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
  const before = foldPlan(rows, args.effectiveFrom);
  const rowId = await ctx.db.insert('staffPayPlans', row);
  await appendRecordHistory(ctx, {
    entityType: 'staffPayPlan', entityId: args.staffId, actor: args.actor,
    kind: args.effectiveFrom > resortTodayIso(now) ? 'scheduled' : 'saved', effectiveAt: resortMidnight(args.effectiveFrom), reason: args.reason,
    before, after: { rowId, effectiveFrom: args.effectiveFrom, change: args.change, source: args.source, ...(consent ? { writtenConsent: true } : {}) },
  });
  return rowId;
}
