import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { staffEmailForToken, staffMutation, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { monthOf } from '../../shared/calendar';
import { addDays, isIsoDate } from '../../shared/dates';
import { monthsAtShop } from '../../shared/staffPay/metrics';
import { readRangeWithinBudget } from '../../lib/readBudget';
import { refuse } from '../../shared/refuse';
import { firstOfNextMonth, hireDateProblem, planChangeValidator, unconsentedDrop } from '../../shared/staffPay/plans';
import type { PayProgramme } from '../../shared/staffPay/programme';
import { resortTodayIso } from '../../shared/time';
import { requirePayOn } from '../private/pay/access';
import { supersedeUnappliedRequests } from '../private/pay/levels';
import { latestRow, planAt, planRows, scheduledRows, teamStaff, writePlanRow } from '../private/pay/plans';
import { payProgrammeAt } from '../private/pay/programme';

/**
 * Per-person pay plans (Staff › Pay and the staff profile): level, commission group, salary and guaranteed minimum,
 * each an append-only row with a start date and a reason; plus the hire date. Owner only (`manageTeam`). Every write
 * refuses while STAFF_PAY_ENABLED is off; reads return nothing.
 */

/** Rows shown on a profile. */
const SHOWN_ROWS = 100;

/** The resort date someone started; without one, the day their staff record was created. */
const hireDateOf = (person: Doc<'staff'>) => person.hireDate ?? resortTodayIso(person.createdAt);

const rowView = (row: Doc<'staffPayPlans'>) => ({
  rowId: row._id, effectiveFrom: row.effectiveFrom, recordedAt: row.recordedAt, change: row.change, source: row.source,
  reason: row.reason, writtenConsent: row.writtenConsent === true, status: row.status, actor: row.actor,
  ...(row.requestId !== undefined ? { requestId: row.requestId } : {}),
});

/** The plan in force today with its level and group names. */
function currentView(rows: Doc<'staffPayPlans'>[], today: string, programme: PayProgramme) {
  const plan = planAt(rows, today, programme);
  return {
    ...plan,
    levelName: programme.levels.find(level => level.id === plan.levelId)?.name ?? null,
    groupName: programme.groups.find(group => group.id === plan.groupId)?.name ?? null,
  };
}

/** The login linked to a staff record (services/intake setFulfillmentAccount), or null. */
async function loginEmail(ctx: QueryCtx, staffId: Id<'staff'>) {
  const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', staffId)).first();
  return link ? staffEmailForToken(ctx, link.tokenIdentifier) : null;
}

const staffView = (person: Doc<'staff'>) => ({
  staffId: person._id, name: person.name, avatarUrl: person.avatarUrl ?? null, color: person.color, role: person.role,
  status: person.status, hireDate: hireDateOf(person),
});

function validReason(text: string) {
  const reason = text.trim();
  if (!reason || reason.length > 300) refuse('INVALID_REASON', 'Give a reason of 1–300 characters.');
  return reason;
}

export const team = staffQuery({
  capability: 'manageTeam',
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return [];
    // eslint-disable-next-line convex-queries/no-clock -- pay: each person's plan in force today, and the next one
    const now = Date.now();
    const today = resortTodayIso(now);
    const { programme } = await payProgrammeAt(ctx, now);
    const people = await teamStaff(ctx, args.includeArchived === true);
    // Read in order so the shared budget can stop the scan before more histories are fetched.
    const team = [];
    for (const person of people) {
      const rows = await planRows(ctx, person._id);
      const next = scheduledRows(rows, today)[0];
      team.push({
        ...staffView(person),
        current: currentView(rows, today, programme),
        next: next ? rowView(next) : null,
        loginEmail: await loginEmail(ctx, person._id),
      });
    }
    return team;
  },
});

export const forStaff = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  handler: async (ctx, { staffId }) => {
    if (!flags.staffPay()) return null;
    const person = await ctx.db.get(staffId);
    if (!person) return null;
    // eslint-disable-next-line convex-queries/no-clock -- pay: the plan in force today, and the next one
    const now = Date.now();
    const today = resortTodayIso(now);
    const { programme } = await payProgrammeAt(ctx, now);
    const rows = await planRows(ctx, staffId);
    const newestFirst = [...rows].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b._creationTime - a._creationTime);
    return {
      staff: { ...staffView(person), loginEmail: await loginEmail(ctx, staffId) },
      current: currentView(rows, today, programme),
      rows: newestFirst.slice(0, SHOWN_ROWS).map(rowView),
      scheduled: scheduledRows(rows, today).map(rowView),
    };
  },
});

/**
 * Adds a plan change. It starts on `effectiveFrom` (default the 1st of next month; today to a year ahead), and a
 * person's first change may also start on the 1st of this month. Lowering a salary needs `writtenConsent`.
 * Send current.latestRowId and current.cancellations from the plan being edited. Cancelling a row keeps its ID.
 */
export const set = staffMutation({
  capability: 'manageTeam',
  args: {
    staffId: v.id('staff'),
    expectedLatestRowId: v.union(v.id('staffPayPlans'), v.null()),
    expectedCancellations: v.optional(v.number()),
    change: planChangeValidator,
    effectiveFrom: v.optional(v.string()),
    reason: v.string(),
    writtenConsent: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    requirePayOn();
    if (!await ctx.db.get(args.staffId)) refuse('NOT_FOUND', 'Staff member not found.');
    const rows = await planRows(ctx, args.staffId);
    if ((latestRow(rows)?._id ?? null) !== args.expectedLatestRowId ||
        rows.filter(row => row.status === 'cancelled').length !== (args.expectedCancellations ?? 0))
      refuse('STALE_PAY_PLAN', 'This pay plan changed. Load it again and try again.');
    const reason = validReason(args.reason);
    const today = resortTodayIso(Date.now());
    const effectiveFrom = args.effectiveFrom ?? firstOfNextMonth(today);
    const first = !rows.some(row => row.status === 'active');
    const earliest = first ? `${monthOf(today)}-01` : today;
    if (!isIsoDate(effectiveFrom) || effectiveFrom < earliest || effectiveFrom > addDays(today, 365))
      refuse('INVALID_START', first ? 'Start this month (from the 1st) or on a date within the next year.' : 'Start today or on a date within the next year.');
    const rowId = await writePlanRow(ctx, {
      staffId: args.staffId, change: args.change, effectiveFrom, source: 'manual', reason, actor: ctx.staff.email,
      writtenConsent: args.writtenConsent === true,
    });
    if (args.change.levelId !== undefined) {
      await supersedeUnappliedRequests(ctx, {
        staffId: args.staffId,
        actor: ctx.staff.email,
        reason: `Superseded by manual level change (${reason})`,
      });
    }
    return { rowId };
  },
});

/** Cancels a plan change that hasn't started yet. The row stays, marked cancelled. */
export const cancelScheduled = staffMutation({
  capability: 'manageTeam',
  args: { rowId: v.id('staffPayPlans'), reason: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    const row = await ctx.db.get(args.rowId);
    if (!row || row.status !== 'active' || row.effectiveFrom <= resortTodayIso(Date.now()))
      refuse('NOT_SCHEDULED', 'Only a change that hasn’t started yet can be cancelled.');
    const reason = validReason(args.reason);
    const rows = (await planRows(ctx, row.staffId)).map(other => (other._id === row._id ? { ...other, status: 'cancelled' as const } : other));
    if (unconsentedDrop(rows)) refuse('SALARY_DECREASE_LATER', 'A later salary change would then lower the salary. Change or cancel it first.');
    await ctx.db.patch(row._id, { status: 'cancelled' });
    await appendRecordHistory(ctx, {
      entityType: 'staffPayPlan', entityId: row.staffId, actor: ctx.staff.email, kind: 'cancelled', reason,
      after: { rowId: row._id, effectiveFrom: row.effectiveFrom },
    });
    return null;
  },
});

export const setHireDate = staffMutation({
  capability: 'manageTeam',
  args: { staffId: v.id('staff'), hireDate: v.string() },
  handler: async (ctx, args) => {
    requirePayOn();
    const person = await ctx.db.get(args.staffId);
    if (!person) refuse('NOT_FOUND', 'Staff member not found.');
    const now = Date.now();
    const problem = hireDateProblem(args.hireDate, resortTodayIso(now));
    if (problem) refuse('INVALID_HIRE_DATE', problem);
    const before = hireDateOf(person);
    if (before === args.hireDate && person.hireDate !== undefined) return null;
    await ctx.db.patch(args.staffId, {
      hireDate: args.hireDate, updatedAt: now,
      ...(person.status === 'archived' && person.archivedAt === undefined ? { archivedAt: person.updatedAt } : {}),
    });
    // A corrected start date affects tenure alone, even for months whose visit figures are final.
    const snapshots = await readRangeWithinBudget(ctx, ctx.db.query('staffMonthMetrics')
      .withIndex('by_staffId_and_month', q => q.eq('staffId', args.staffId)));
    for (const row of snapshots) {
      const months = monthsAtShop(args.hireDate, row.month);
      if (months !== row.values.monthsAtShop) await ctx.db.patch(row._id, { values: { ...row.values, monthsAtShop: months } });
    }
    await appendRecordHistory(ctx, {
      entityType: 'staff', entityId: args.staffId, actor: ctx.staff.email, kind: 'updated',
      before: { hireDate: before }, after: { hireDate: args.hireDate },
    });
    return null;
  },
});
