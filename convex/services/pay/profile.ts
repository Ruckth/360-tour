import { v } from 'convex/values';
import type { Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { staffEmailForToken, staffQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { budgetPage } from '../../lib/readBudget';
import { getEffectiveSettings } from '../../settings/model';
import { payHistory, tenureText } from '../../shared/staffPay/profile';
import { resortTodayIso } from '../../shared/time';
import { challengeProgressFor } from '../private/pay/levels';
import { planRows } from '../private/pay/plans';
import { payProgrammeAt } from '../private/pay/programme';
import { hireDateOf, personLevel, personPay } from '../private/pay/profile';

/**
 * The owner's view of one person (Staff › Therapists › profile): level, this month's pay, commission by type and
 * day, own rates and pay history. Owner only (`manageTeam`); `{ enabled: false }` while staff pay is off.
 */

/** Requests read for one person's history. */
const HISTORY_REQUESTS = 100;

/** The login linked to a staff record (services/intake setFulfillmentAccount), or null. */
async function loginEmail(ctx: QueryCtx, staffId: Id<'staff'>) {
  const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', staffId)).first();
  return link ? staffEmailForToken(ctx, link.tokenIdentifier) : null;
}

export const profile = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  handler: async (ctx, { staffId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const staff = await ctx.db.get(staffId);
    if (!staff) return { enabled: true as const, found: false as const };
    // eslint-disable-next-line convex-queries/no-clock -- pay: this month so far, as of when it was opened
    const now = Date.now();
    const pay = await personPay(ctx, staff, now);
    const hireDate = hireDateOf(staff);
    return {
      enabled: true as const,
      found: true as const,
      business: (await getEffectiveSettings(ctx)).businessName,
      today: pay.today,
      header: {
        name: staff.name, avatarUrl: staff.avatarUrl ?? null, color: staff.color, role: staff.role,
        hireDate, tenureText: tenureText(hireDate, pay.today), loginEmail: await loginEmail(ctx, staffId),
      },
      level: await personLevel(ctx, staff, pay.rows, pay.programme, pay.today),
      month: { ...pay.month, challenge: await challengeProgressFor(ctx, staffId, pay.month.month) },
      /** This month's bonuses and deductions, as Pay › Month lists them (challenge bonuses and top-ups come at close). */
      payLines: pay.payLines.map(line => ({
        id: line._id, kind: line.kind, label: line.label, amount: line.amount, ...(line.origin ? { origin: line.origin } : {}), ...(line.reason !== undefined ? { reason: line.reason } : {}),
      })),
      lastMonth: pay.lastMonth,
      daily: pay.daily,
      rates: pay.rates,
      subtitles: pay.subtitles,
      partial: pay.partial,
    };
  },
});

export const history = staffQuery({
  capability: 'manageTeam',
  args: { staffId: v.id('staff') },
  handler: async (ctx, { staffId }) => {
    if (!flags.staffPay()) return { enabled: false as const };
    const staff = await ctx.db.get(staffId);
    if (!staff) return { enabled: true as const, rows: [] };
    // eslint-disable-next-line convex-queries/no-clock -- pay: the rules in force now
    const now = Date.now();
    const { programme } = await payProgrammeAt(ctx, now);
    const requests = budgetPage(ctx, {
      page: await ctx.db.query('payChangeRequests')
        .withIndex('by_staffId_and_createdAt', q => q.eq('staffId', staffId))
        .order('desc')
        .take(HISTORY_REQUESTS),
    }).page;
    const rows = payHistory({
      rows: await planRows(ctx, staffId),
      requests,
      hireDate: hireDateOf(staff),
      role: staff.role,
      programme,
      today: resortTodayIso(now),
    });
    return { enabled: true as const, rows };
  },
});
