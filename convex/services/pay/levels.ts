import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import { internalMutation, staffMutation, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { budgetPage } from '../../lib/readBudget';
import { monthOf, shiftMonth } from '../../shared/calendar';
import { METRICS_FINAL_DAY } from '../../shared/staffPay/metrics';
import { firstOfNextMonth } from '../../shared/staffPay/plans';
import { resortTodayIso } from '../../shared/time';
import { requirePayOn } from '../private/pay/access';
import {
  EVAL_PAGE_SIZE,
  REQUEST_LIST_LIMIT,
  approvePayRequest,
  buildPendingRequestView,
  challengesForMonth,
  declinePayRequest,
  evaluateStaffMember,
  progressFor,
} from '../private/pay/levels';
import { monthsMissingFinal } from '../private/pay/metrics';
import { payProgrammeAt } from '../private/pay/programme';

/**
 * Staff pay level engine: monthly evaluation cron, pay change requests, owner approve/decline,
 * challenge progress and staff level progress. Owner only (`manageTeam`).
 */

/**
 * Daily at 00:20 resort time (after metric snapshots at 00:05). Runs once last month's snapshots
 * are final (from `METRICS_FINAL_DAY`, the 3rd), paging 20 active staff at a time and recording a
 * `payEvaluations` row when finished. Catches up on a later day if skipped or if snapshots weren't
 * final yet. Idempotent per (staff, rule, effectiveFrom). A no-op while staff pay is off.
 */
export const evaluate = internalMutation({
  args: {
    cursor: v.union(v.string(), v.null()),
    month: v.optional(v.string()),
    runAt: v.optional(v.number()),
    requests: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return null;
    const now = args.runAt ?? Date.now();
    const today = resortTodayIso(now);
    const evaluatedMonth = args.month ?? shiftMonth(monthOf(today), -1);

    if (args.cursor === null) {
      if (Number(today.slice(8)) < METRICS_FINAL_DAY) return null;
      const done = await ctx.db.query('payEvaluations')
        .withIndex('by_month', q => q.eq('month', evaluatedMonth))
        .unique();
      if (done) return null;
      const missing = await monthsMissingFinal(ctx, [evaluatedMonth]);
      if (missing.length > 0) return null;
    } else {
      const done = await ctx.db.query('payEvaluations')
        .withIndex('by_month', q => q.eq('month', evaluatedMonth))
        .unique();
      if (done) return null;
    }

    const inForce = await payProgrammeAt(ctx, now);
    const effectiveFrom = firstOfNextMonth(today);
    const page = await ctx.db.query('staff')
      .withIndex('by_status', q => q.eq('status', 'active'))
      .paginate({ numItems: EVAL_PAGE_SIZE, cursor: args.cursor });

    let created = args.requests ?? 0;
    for (const staff of page.page) {
      created += await evaluateStaffMember(ctx, { staff, evaluatedMonth, today, effectiveFrom, inForce, now });
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.services.pay.levels.evaluate, {
        cursor: page.continueCursor,
        month: evaluatedMonth,
        runAt: now,
        requests: created,
      });
      return null;
    }

    const alreadyRecorded = await ctx.db.query('payEvaluations')
      .withIndex('by_month', q => q.eq('month', evaluatedMonth))
      .unique();
    if (!alreadyRecorded) {
      await ctx.db.insert('payEvaluations', {
        month: evaluatedMonth,
        evaluatedAt: Date.now(),
        requests: created,
      });
    }
    return null;
  },
});

export const approve = staffMutation({
  capability: 'manageTeam',
  args: {
    requestId: v.id('payChangeRequests'),
    salary: v.optional(v.number()),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    requirePayOn();
    return approvePayRequest(ctx, { ...args, actor: ctx.staff.email });
  },
});

export const decline = staffMutation({
  capability: 'manageTeam',
  args: {
    requestId: v.id('payChangeRequests'),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    requirePayOn();
    await declinePayRequest(ctx, { ...args, actor: ctx.staff.email });
    return null;
  },
});

export const pending = staffQuery({
  capability: 'manageTeam',
  args: {},
  handler: async ctx => {
    if (!flags.staffPay()) return { enabled: false as const };
    const now = Date.now();
    const today = resortTodayIso(now);
    const { programme } = await payProgrammeAt(ctx, now);
    const rows = budgetPage(ctx, {
      page: await ctx.db.query('payChangeRequests')
        .withIndex('by_status_and_createdAt', q => q.eq('status', 'pending'))
        .order('desc')
        .take(REQUEST_LIST_LIMIT),
    }).page;

    const requests = [];
    for (const row of rows) {
      const view = await buildPendingRequestView(ctx, row, programme, today);
      if (view) requests.push(view);
    }
    return { enabled: true as const, requests };
  },
});

export const forStaff = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  handler: async (ctx, { staffId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const requests = budgetPage(ctx, {
      page: await ctx.db.query('payChangeRequests')
        .withIndex('by_staffId_and_createdAt', q => q.eq('staffId', staffId))
        .order('desc')
        .take(REQUEST_LIST_LIMIT),
    }).page;
    return { enabled: true as const, requests };
  },
});

export const challenges = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  handler: async (ctx, { month }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const items = await challengesForMonth(ctx, month);
    return { enabled: true as const, month, challenges: items };
  },
});

export const progress = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  handler: async (ctx, { staffId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    return { enabled: true as const, progress: await progressFor(ctx, staffId) };
  },
});
