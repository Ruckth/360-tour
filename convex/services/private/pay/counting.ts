import type { Doc } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { saleTypeOfLine } from '../../../shared/staffPay/lines';
import { monthWindow } from '../../../shared/staffPay/metrics';
import { linkedVisit, orderRows } from './ledger';
import { readCapped } from './metrics';
import { checkMonth } from './months';

/**
 * Since when staff pay counts bills. Commission is counted from the moment staff pay is switched on, plus the two days
 * before; a month it started in misses the bills paid earlier, and one it was switched off in misses those of the pause.
 * Pay › Month says so. Nothing here counts anything.
 */

/** Runs read for one month: a run ends only when staff pay was off for more than two days. */
const RUNS = 50;
/** Bills looked at for the note; past it the number is "more than". */
const BILLS = 60;

/** Called as the nightly check starts: bills paid from `start` on are counted by `now`. */
export async function noteCounting(ctx: MutationCtx, start: number, now: number) {
  const last = await ctx.db.query('payCounting').withIndex('by_from').order('desc').first();
  if (last && start <= last.through) {
    await ctx.db.patch(last._id, { from: Math.min(last.from, start), through: Math.max(last.through, now) });
    return;
  }
  // Staff pay already on when this started to be kept: it has counted at least since its first line.
  const first = last ? null : await ctx.db.query('commissionEntries').first();
  await ctx.db.insert('payCounting', { from: Math.min(start, first?.createdAt ?? start), through: now });
}

type Span = { from: number; to: number };

/** The parts of [from, to) no run covers, given the runs in time order. The last run is still going on. */
function gaps(runs: readonly Pick<Doc<'payCounting'>, 'from' | 'through'>[], { from, to }: Span): Span[] {
  const found: Span[] = [];
  let at = from;
  runs.forEach((run, index) => {
    if (run.from > at && at < to) found.push({ from: at, to: Math.min(run.from, to) });
    at = Math.max(at, index === runs.length - 1 ? to : run.through);
  });
  return found;
}

/** A paid bill with a line somebody sold or did that never came to a commission line. */
async function notCounted(ctx: QueryCtx, order: Doc<'orders'>) {
  for (const line of await orderRows(ctx, order._id)) {
    const visit = await linkedVisit(ctx, line), type = saleTypeOfLine(line);
    if (!visit && !(type && (type === 'service' ? line.staffId : line.sellerId))) continue;
    const key = visit ? `appointment:${visit}` : `line:${line._id}`;
    if (!await ctx.db.query('commissionEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', key)).first()) return true;
  }
  return false;
}

/** The stretches of a month that weren't counted, and how many of its bills that left out; null when all of it was. */
export async function countingGaps(ctx: QueryCtx, month: string) {
  checkMonth(month);
  const window = monthWindow(month);
  const runs = await ctx.db.query('payCounting').withIndex('by_from').order('desc').take(RUNS);
  const spans = gaps(runs.reverse(), window);
  if (!spans.length) return null;
  let bills = 0, left = BILLS, more = false;
  for (const { from, to } of spans) {
    const { rows, cut } = await readCapped(ctx, ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', from).lt('paymentEffectiveAt', to)), left);
    left -= rows.length;
    more ||= cut;
    for (const order of rows) if (order.status === 'paid' && await notCounted(ctx, order)) bills++;
    if (cut) break;
  }
  return { spans, bills, more };
}
