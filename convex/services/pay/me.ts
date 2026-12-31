import type { UserIdentity } from 'convex/server';
import { v } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import { authenticatedQuery, publicQuery } from '../../auth/model';
import { flags } from '../../lib/env';
import { getEffectiveSettings } from '../../settings/model';
import { monthOf } from '../../shared/calendar';
import { seenOnArg } from '../../shared/customerToday';
import { addDays } from '../../shared/dates';
import { refuse } from '../../shared/refuse';
import { lineDates, openingMonth } from '../../shared/staffPay/mine';
import { isNewLevel, rateChangeText } from '../../shared/staffPay/profile';
import { saleTypeValidator } from '../../shared/staffPay/programme';
import { resortTodayIso } from '../../shared/time';
import { personEntries } from '../private/pay/ledger';
import { challengeProgressFor, leaderboardFor } from '../private/pay/levels';
import { ownMonths, ownPay } from '../private/pay/mine';
import { planAt, planRows } from '../private/pay/plans';
import { ownRatesOn, personLevel, personMonth } from '../private/pay/profile';

/**
 * My pay (`/my-pay`): a linked person's own level, pay, commission lines and rates. The staff record always comes from
 * the signed-in login (never from arguments), and nothing here returns anyone else's money, another group's rates or
 * the owner's settings. Available while staff pay and the owner's self-view are on; who that is, and which months, is
 * private/pay/mine.
 */

async function requireMe(ctx: QueryCtx, identity: UserIdentity, now: number) {
  const own = await ownPay(ctx, identity, now);
  if (!own) refuse('NOT_AVAILABLE', 'My pay is not available.');
  return own;
}

export const enabled = publicQuery({
  reason: 'Whether /my-pay exists: reads only the staff pay switch, no data.',
  args: {},
  returns: v.boolean(),
  handler: async () => flags.staffPay(),
});

export const available = authenticatedQuery({
  args: seenOnArg,
  returns: v.boolean(),
  // eslint-disable-next-line convex-queries/no-clock -- access: the rules in force now, and how long it stays after someone left; the page asks again each day
  handler: async ctx => (await ownPay(ctx, ctx.identity, Date.now())) !== null,
});

const OWN_INFO: Partial<Record<string, (days: number, hours: number) => string>> = {
  rebookRate: days => `Guests you treated this month who had also seen you in the last ${days} days.`,
  lateCancels: (_days, hours) => `Your appointments cancelled by the team less than ${hours} hours before start.`,
};

type OwnLine = { id: string; kind: 'bonus' | 'top_up' | 'adjustment'; label: string; amount: number; origin?: 'roster'; atClose?: true };
/** What closing an open past month would still add for them, listed with their lines so the parts add up to the total. */
const pendingLines = ({ topUp, bonuses }: { topUp: number; bonuses: { challengeId: string; label: string; amount: number }[] }): OwnLine[] => [
  ...(topUp ? [{ id: 'top-up', kind: 'top_up' as const, label: 'Top-up to guaranteed minimum', amount: topUp, atClose: true as const }] : []),
  ...bonuses.map(({ challengeId, label, amount }) => ({ id: challengeId, kind: 'bonus' as const, label, amount, atClose: true as const })),
];

/**
 * One of the person's own two months: this month and the one before. Without `month` it is the one the page opens on.
 * The level road, rates, challenge and leaderboard are about now, so they come with this month only.
 */
export const summary = authenticatedQuery({
  args: { month: v.optional(v.string()), ...seenOnArg },
  handler: async (ctx, args) => {
    // eslint-disable-next-line convex-queries/no-clock -- pay: the month so far, as of when it was opened; asked again each day through `seenOn`
    const now = Date.now();
    const own = await requireMe(ctx, ctx.identity, now);
    const { staff } = own;
    const months = await ownMonths(ctx, own, now);
    const shown = args.month ?? openingMonth(months);
    if (!months.some(row => row.month === shown)) refuse('INVALID_MONTH', 'Choose this month or the one before.');
    const today = resortTodayIso(now);
    const rows = await planRows(ctx, staff._id);
    const pay = await personMonth(ctx, staff, shown, { now, rows });
    const result = {
      staffId: staff._id,
      name: staff.name,
      business: (await getEffectiveSettings(ctx)).businessName,
      today,
      months,
      month: { ...pay.figures, subtitles: pay.subtitles, status: pay.status, closedAt: pay.closedAt, paidAt: pay.paidAt },
      /** Their own bonuses and deductions in the month: label and amount only (never the reason or who added it). */
      payLines: [
        ...pay.payLines.map((line): OwnLine => ({ id: line._id, kind: line.kind, label: line.label, amount: line.amount, ...(line.origin ? { origin: line.origin } : {}) })), ...pendingLines(pay.pending),
      ],
    };
    if (staff.status !== 'active') {
      return { ...result, level: null, celebrate: null, rates: null, challenge: [], leaderboard: null, partial: pay.partial };
    }

    const { programme, rates } = await ownRatesOn(ctx, rows, today, now);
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
        rates: rateChangeText(beforeRates, rates.rates),
        salary: salaryRow?.change.salary ?? null,
      };
    }

    const thisMonth = shown === monthOf(today);
    return {
      ...result,
      level,
      celebrate,
      rates: thisMonth ? rates : null,
      challenge: thisMonth ? await challengeProgressFor(ctx, staff._id, shown) : [],
      leaderboard: thisMonth ? await leaderboardFor(ctx, staff._id, shown) : null,
      partial: pay.partial || (thisMonth && level.partial),
    };
  },
});

export const lines = authenticatedQuery({
  args: { saleType: saleTypeValidator, month: v.string(), ...seenOnArg },
  handler: async (ctx, { saleType, month }) => {
    // eslint-disable-next-line convex-queries/no-clock -- pay: which two months are theirs now; asked again each day through `seenOn`
    const now = Date.now();
    const own = await requireMe(ctx, ctx.identity, now);
    if (!(await ownMonths(ctx, own, now)).some(row => row.month === month)) refuse('INVALID_MONTH', 'Choose this month or the one before.');
    const { rows, partial } = await personEntries(ctx, own.staff._id, month, saleType);
    const lines = [];
    for (const entry of rows) {
      const order = entry.orderId ? await ctx.db.get(entry.orderId) : null;
      const visit = entry.appointmentId ? await ctx.db.get(entry.appointmentId) : null;
      lines.push({
        id: entry._id,
        day: resortTodayIso(entry.eventAt),
        ref: order?.receiptNumber ?? visit?.confirmationCode ?? null,
        label: entry.label,
        base: entry.base,
        rate: entry.rate,
        amount: entry.amount,
        ...lineDates({ month, paidAt: entry.paidAt, start: visit?.start }),
      });
    }
    return { lines, partial };
  },
});
