import { v, type Infer } from 'convex/values';
import { internal } from '../../_generated/api';
import type { QueryCtx } from '../../_generated/server';
import { internalMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { monthOf, shiftMonth } from '../../shared/calendar';
import { METRICS_FINAL_DAY } from '../../shared/staffPay/metrics';
import { resortTodayIso } from '../../shared/time';
import { monthsMissingFinal, snapshotMonthPage } from '../private/pay/metrics';

/** Months of history kept final, so rules that need "N months running" work from launch. */
const HISTORY_MONTHS = 12;

const queueItem = v.object({ month: v.string(), final: v.boolean() });
type QueueItem = Infer<typeof queueItem>;

/**
 * The months to snapshot today (resort time), oldest first: each of the 12 months before this one
 * where someone on the team then has no final row (the first run back-fills them all, and a run that
 * stopped part-way is picked up again); last month again, not final, before `METRICS_FINAL_DAY`; and
 * the current month, not final.
 */
async function snapshotQueue(ctx: Pick<QueryCtx, 'db'>, runAt: number): Promise<QueueItem[]> {
  const today = resortTodayIso(runAt);
  const current = monthOf(today);
  const previous = shiftMonth(current, -1);
  const settling = Number(today.slice(8)) < METRICS_FINAL_DAY;
  const history = Array.from({ length: HISTORY_MONTHS }, (_, index) => shiftMonth(current, index - HISTORY_MONTHS))
    .filter(month => !(settling && month === previous));
  const missing = new Set(await monthsMissingFinal(ctx, history));
  return [
    ...history.filter(month => missing.has(month)).map(month => ({ month, final: true })),
    ...(settling ? [{ month: previous, final: false }] : []),
    { month: current, final: false },
  ];
}

/**
 * Daily at 00:05 resort time (crons.ts): snapshots each person's metrics. `start` builds the month
 * queue; each `month` call works through the people within the read budget, then schedules itself
 * from where it stopped, or the next queued month. `runAt` (0 from the cron) is fixed at the start so
 * every call uses the same day. Idempotent: snapshots are keyed by month and person, and final rows
 * are never rewritten. A month that fails is logged and the queue goes on. A no-op while staff pay is off.
 */
export const run = internalMutation({
  args: {
    step: v.union(v.literal('start'), v.literal('month')),
    month: v.optional(v.string()),
    final: v.optional(v.boolean()),
    /** `month` steps: the last person handled (`_creationTime`), null to start the month. */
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
    let next: string | null = null;
    try {
      next = await snapshotMonthPage(ctx, { month, final, runAt, cursor: args.cursor });
    } catch (error) {
      console.error(`Staff pay metrics: ${month} stopped; the next run picks it up again`, error);
    }
    if (next !== null) await schedule({ month, final, cursor: next, queue });
    else if (queue.length) await schedule({ ...queue[0], cursor: null, queue: queue.slice(1) });
    return null;
  },
});
