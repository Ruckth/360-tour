import type { UserIdentity } from 'convex/server';
import { v } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import { accessForIdentity, authenticatedQuery, publicQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { getEffectiveSettings } from '../../settings/model';
import { addDays } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { isNewLevel, rateChangeText } from '../../shared/staffPay/profile';
import { saleTypeValidator } from '../../shared/staffPay/programme';
import { resortTodayIso } from '../../shared/time';
import { personEntries } from '../private/pay/ledger';
import { challengeProgressFor, leaderboardFor } from '../private/pay/levels';
import { planAt } from '../private/pay/plans';
import { payProgrammeAt } from '../private/pay/programme';
import { personLevel, personPay } from '../private/pay/profile';

/**
 * My pay (`/my-pay`): a linked person's own level, pay, commission lines and rates. The staff record always comes from
 * the signed-in login (never from arguments), and nothing here returns anyone else's money, another group's rates or
 * the owner's settings. Available while staff pay and the owner's self-view are on.
 */

/** The active staff record linked to this login, for someone with a team role (as services/intake `assignedStaff`). */
async function me(ctx: QueryCtx, identity: UserIdentity) {
  const access = await accessForIdentity(ctx, identity);
  if (!access.role) return null;
  const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', identity.tokenIdentifier)).unique();
  if (!link) return null;
  const staff = await ctx.db.get(link.staffId);
  return staff?.status === 'active' ? staff : null;
}

async function availableStaff(ctx: QueryCtx, identity: UserIdentity) {
  if (!flags.staffPay()) return null;
  const { programme } = await payProgrammeAt(ctx, Date.now());
  if (!programme.staffView.selfView) return null;
  return me(ctx, identity);
}

async function requireMe(ctx: QueryCtx, identity: UserIdentity) {
  const staff = await availableStaff(ctx, identity);
  if (!staff) refuse('NOT_AVAILABLE', 'My pay is not available.');
  return staff;
}

export const enabled = publicQuery({
  reason: 'Whether /my-pay exists: reads only the staff pay switch, no data.',
  args: {},
  returns: v.boolean(),
  handler: async () => flags.staffPay(),
});

export const available = authenticatedQuery({
  args: {},
  returns: v.boolean(),
  handler: async ctx => (await availableStaff(ctx, ctx.identity)) !== null,
});

const OWN_INFO: Partial<Record<string, (days: number, hours: number) => string>> = {
  rebookRate: days => `Guests you treated this month who had also seen you in the last ${days} days.`,
  lateCancels: (_days, hours) => `Your appointments cancelled by the team less than ${hours} hours before start.`,
};

export const summary = authenticatedQuery({
  args: {},
  handler: async ctx => {
    const staff = await requireMe(ctx, ctx.identity);
    // eslint-disable-next-line convex-queries/no-clock -- pay: this month so far, as of when it was opened
    const now = Date.now();
    const pay = await personPay(ctx, staff, now, { chart: false });
    const { programme, rows, today } = pay;
    const level = await personLevel(ctx, staff, rows, programme, today);
    const { rebookWindowDays, lateCancelHours } = programme.metrics;
    level.conditions = level.conditions.map(condition => {
      const info = OWN_INFO[condition.id]?.(rebookWindowDays, lateCancelHours);
      return info ? { ...condition, info } : condition;
    });

    // Only a step up from an earlier level: a first level or a step down is no celebration.
    let celebrate = null;
    const since = level.since;
    const before = level.current && isNewLevel(since, today) ? planAt(rows, addDays(since, -1), programme) : null;
    const heldBefore = before ? level.ladder.findIndex(item => item.id === before.levelId) : -1;
    if (level.current && since && before && heldBefore >= 0 && level.heldIndex > heldBefore) {
      const beforeRates = programme.groups.find(group => group.id === before.groupId)?.rates ?? null;
      const salaryRow = rows.find(row => row.status === 'active' && row.effectiveFrom === since && row.change.salary && row.change.salary.kind !== 'none');
      celebrate = {
        levelId: level.current.id,
        since,
        rates: rateChangeText(beforeRates, pay.rates.rates),
        salary: salaryRow?.change.salary ?? null,
      };
    }

    return {
      staffId: staff._id,
      name: staff.name,
      business: (await getEffectiveSettings(ctx)).businessName,
      today,
      level,
      celebrate,
      month: { ...pay.month, subtitles: pay.subtitles },
      /** Their own bonuses and deductions this month: label and amount only (never the reason or who added it). */
      payLines: pay.payLines.map(line => ({ id: line._id, kind: line.kind, label: line.label, amount: line.amount })),
      rates: pay.rates,
      lastMonth: pay.lastMonth,
      challenge: await challengeProgressFor(ctx, staff._id, pay.month.month),
      leaderboard: await leaderboardFor(ctx, staff._id, pay.month.month),
      partial: pay.partial || level.partial,
    };
  },
});

export const lines = authenticatedQuery({
  args: { saleType: saleTypeValidator },
  handler: async (ctx, { saleType }) => {
    const staff = await requireMe(ctx, ctx.identity);
    // eslint-disable-next-line convex-queries/no-clock -- pay: this month's entries, as of when they were opened
    const month = resortTodayIso().slice(0, 7);
    const { rows, partial } = await personEntries(ctx, staff._id, month, saleType);
    const lines = [];
    for (const entry of rows) {
      const order = entry.orderId ? await ctx.db.get(entry.orderId) : null;
      const visit = !order && entry.appointmentId ? await ctx.db.get(entry.appointmentId) : null;
      lines.push({
        id: entry._id,
        day: resortTodayIso(entry.eventAt),
        ref: order?.receiptNumber ?? visit?.confirmationCode ?? null,
        label: entry.label,
        base: entry.base,
        rate: entry.rate,
        amount: entry.amount,
      });
    }
    return { lines, partial };
  },
});
