import { ConvexError, v, type Infer } from 'convex/values';
import type { QueryCtx } from '../_generated/server';
import { staffQuery } from '../auth/model';
import { listBranches } from '../branches/model';
import { branchesNotCounted, itemsWithoutCost } from '../commerce/model';
import { flags } from '../lib/env';
import { daysWithoutCount, papersMissing, unpaidBills, withoutErasing } from '../pos/model';
import { linesWithoutSeller, openVisitsOf, payOf } from '../services/model';
import { monthEnd } from '../shared/marketingReport';
import { isMonthKey } from '../shared/staffPay/month';
import { monthWindow } from '../shared/staffPay/metrics';
import { resortTodayIso } from '../shared/time';
import { reportHealth } from './private/reportHealth';

/** Counted up to here; past it a row says "+". */
const MOST = 100;
/** Unpaid bills are looked through by their last change. */
const BILLS = 300;

const row = v.object({
  key: v.union(
    v.literal('visits'), v.literal('bills'), v.literal('sellers'), v.literal('payClosed'), v.literal('payPaid'), v.literal('partners'),
    v.literal('stock'), v.literal('costs'), v.literal('papers'), v.literal('counts'),
  ),
  /** How many are left; 0: done. */
  left: v.number(), more: v.boolean(),
  /** What its page opens on: a day, or a bill. */
  at: v.optional(v.string()),
  /** The branches it is about, where there is more than one. */
  branches: v.optional(v.array(v.string())),
});
type Row = Infer<typeof row>;

/** Partners' statements up to the month's end that wait for their money. Null while the programme is off, and when the month had none. */
async function partnersToPay(ctx: QueryCtx, month: string): Promise<number | null> {
  if (!flags.affiliateProgramme()) return null;
  const last = monthEnd(`${month}-01`);
  const waiting = await ctx.db.query('affiliateStatements').withIndex('by_status_and_periodTo', q => q.eq('status', 'closed').lte('periodTo', last)).take(MOST + 1);
  if (waiting.length) return waiting.length;
  return await ctx.db.query('affiliateStatements').withIndex('by_status_and_periodTo', q => q.eq('status', 'paid').gte('periodTo', `${month}-01`).lte('periodTo', last)).first() ? 0 : null;
}

/**
 * What is left to do for a month that has ended, for Today in the first weeks of the next one: one row for each thing, done
 * or not, and none for what is switched off or not in use. It is about the whole company's money and pay, so only the owner
 * asks. It decides and writes nothing: each row is done on its own page.
 */
export const left = staffQuery({
  capability: 'manageTeam',
  args: { month: v.string() },
  returns: v.array(row),
  handler: async (ctx, { month }): Promise<Row[]> => {
    if (!isMonthKey(month)) throw new ConvexError('Choose a month.');
    const window = monthWindow(month), pay = flags.staffPay();
    const rows: Row[] = [];
    const add = (key: Row['key'], count: number | null, more: Partial<Row> = {}) => {
      if (count !== null) rows.push({ key, left: Math.min(count, MOST), more: count > MOST, ...more });
    };

    // A visit of somebody being erased is in no list, so in no count either. An unpaid bill is, whoever it is for: it still has to be closed, and nothing here names anybody.
    const visits = await withoutErasing(ctx, await openVisitsOf(ctx, month, MOST), visit => visit.attendeeId);
    add('visits', visits.length, visits[0] ? { at: resortTodayIso(visits[0].start) } : {});
    const bills = await unpaidBills(ctx, window, BILLS);
    add('bills', bills.count, { ...(bills.oldest ? { at: bills.oldest } : {}), more: bills.more || bills.count > MOST });
    if (pay) {
      if ((await reportHealth(ctx, 'missingSeller', false)).ready) add('sellers', await linesWithoutSeller(ctx, month, MOST));
      const status = await payOf(ctx, month);
      add('payClosed', status && Number(status === 'open'));
      add('payPaid', status && Number(status !== 'paid'));
    }
    add('partners', await partnersToPay(ctx, month));
    const branches = (await listBranches(ctx)).filter(branch => branch.state !== 'archived');
    const notCounted = await branchesNotCounted(ctx, branches, window.from);
    // One branch needs no name.
    add('stock', notCounted && notCounted.length, branches.length > 1 && notCounted?.length ? { branches: notCounted } : {});
    add('costs', await itemsWithoutCost(ctx, branches, MOST));
    add('papers', await papersMissing(ctx, window));
    const days = await daysWithoutCount(ctx, month, monthEnd(`${month}-01`));
    add('counts', days && days.length, days?.[0] ? { at: days[0] } : {});
    return rows;
  },
});
