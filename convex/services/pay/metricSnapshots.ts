import { v, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { QueryCtx } from '../../_generated/server';
import { internalMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { monthOf, shiftMonth } from '../../shared/calendar';
import { resortTodayIso } from '../../shared/time';
import { metricSettings, monthMetrics, upsertSnapshot } from '../private/pay/metrics';

/** Active people per call; each reads at most `METRIC_BOUNDS` rows. */
const STAFF_PER_CALL = 10;
/** Months of history the first run fills in, so rules that need "N months running" work at launch. */
const BACKFILL_MONTHS = 12;
/** Rows a month's final check reads; one per person. */
const FINAL_CHECK_ROWS = 500;

const queueItem = v.object({ month: v.string(), final: v.boolean() });
type QueueItem = Infer<typeof queueItem>;

/**
 * The months to snapshot today: the 12 months before this one (final) when nothing has been
 * snapshotted yet; otherwise last month (final) on the 1st, or when it has no final rows yet (a missed
 * 1st); and always the current month (not final).
 */
async function snapshotQueue(ctx: Pick<QueryCtx, 'db'>, runAt: number): Promise<QueueItem[]> {
  const today = resortTodayIso(runAt);
  const current = monthOf(today);
  const previous = shiftMonth(current, -1);
  const queue: QueueItem[] = [];
  if (!await ctx.db.query('staffMonthMetrics').first()) {
    for (let back = BACKFILL_MONTHS; back >= 1; back--) queue.push({ month: shiftMonth(current, -back), final: true });
  } else if (today.endsWith('-01') || !await hasFinalRows(ctx, previous)) {
    queue.push({ month: previous, final: true });
  }
  queue.push({ month: current, final: false });
  return queue;
}

async function hasFinalRows(ctx: Pick<QueryCtx, 'db'>, month: string) {
  const rows = await ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', month)).take(FINAL_CHECK_ROWS);
  return rows.some(row => row.final);
}

/**
 * Daily at 00:05 resort time (crons.ts): snapshots each active person's metrics. `start` builds the
 * month queue; each `month` call handles one page of people, then schedules the next page or the next
 * queued month. `runAt` (0 from the cron) is fixed at the start so every page uses the same day.
 * Idempotent: snapshots are keyed by month and person. A no-op while staff pay is off.
 */
export const run = internalMutation({
  args: {
    step: v.union(v.literal('start'), v.literal('month')),
    month: v.optional(v.string()),
    final: v.optional(v.boolean()),
    cursor: v.union(v.string(), v.null()),
    runAt: v.number(),
    queue: v.optional(v.array(queueItem)),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (!flags.staffPay()) return null;
    const runAt = args.runAt || Date.now();
    const schedule = (next: QueueItem & { cursor: string | null; queue: QueueItem[] }) =>
      ctx.scheduler.runAfter(0, internal.services.pay.metricSnapshots.run, { step: 'month', runAt, ...next });
    if (args.step === 'start') {
      const [first, ...rest] = await snapshotQueue(ctx, runAt);
      await schedule({ ...first, cursor: null, queue: rest });
      return null;
    }
    // invariant-only: month steps are scheduled only by this job, always with their month.
    if (!args.month) throw new Error('A month step needs its month.');
    const month = args.month, final = args.final ?? false, queue = args.queue ?? [];
    const settings = await metricSettings(ctx);
    const page = await ctx.db.query('staff').withIndex('by_status', q => q.eq('status', 'active'))
      .paginate({ numItems: STAFF_PER_CALL, cursor: args.cursor });
    for (const staff of page.page) {
      await upsertSnapshot(ctx, staff._id, month, await monthMetrics(ctx, { staff, month, settings }), final);
    }
    if (!page.isDone) await schedule({ month, final, cursor: page.continueCursor, queue });
    else if (queue.length) await schedule({ ...queue[0], cursor: null, queue: queue.slice(1) });
    return null;
  },
});
