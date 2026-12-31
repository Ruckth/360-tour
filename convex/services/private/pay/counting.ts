import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { monthWindow } from '../../../shared/staffPay/metrics';
import { linkedVisit, lineSource, orderRows, visitSource } from './ledger';
import { readCapped } from './metrics';
import { checkMonth } from './months';

/**
 * Since when staff pay counts bills. Commission is counted from the moment staff pay is switched on, plus the two days
 * before; a month it started in misses the bills paid earlier, and one it was switched off in misses those of the pause.
 * Pay › Month says so. Nothing here counts anything.
 */

/** Runs read for one month: a run ends only when staff pay was off for more than two days. */
const RUNS = 50;
/** Bills, and visits paid without one, looked at for the note; past it the number is "at least". */
const SALES = 60;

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

const everCounted = async (ctx: QueryCtx, sourceKey: string) =>
  await ctx.db.query('commissionEntries').withIndex('by_sourceKey', q => q.eq('sourceKey', sourceKey)).first() !== null;

/** Whether a visit somebody did, and was paid for, never came to a commission line. */
async function visitMissing(ctx: QueryCtx, id: Id<'appointments'>) {
  const visit = await ctx.db.get(id);
  return !!visit && !!await visitSource(ctx, visit) && !await everCounted(ctx, `appointment:${id}`);
}

/** The same of a paid bill: any line of it that somebody sold or did. What was given back in full has nobody to pay. `seen`: the visits on it. */
async function billMissing(ctx: QueryCtx, order: Doc<'orders'>, seen: Set<string>) {
  let missing = false;
  for (const line of await orderRows(ctx, order._id)) {
    const visit = await linkedVisit(ctx, line);
    if (visit) seen.add(visit);
    missing ||= visit ? await visitMissing(ctx, visit) : !!(await lineSource(ctx, order, line))?.staffId && !await everCounted(ctx, `line:${line._id}`);
  }
  return missing;
}

/**
 * The stretches of a month that weren't counted, and how many paid bills and visits that left out; null when all of it was.
 * A visit pays without a bill too: taken on the calendar, or with a session of a package.
 */
export async function countingGaps(ctx: QueryCtx, month: string) {
  checkMonth(month);
  const window = monthWindow(month);
  const runs = await ctx.db.query('payCounting').withIndex('by_from').order('desc').take(RUNS);
  const spans = gaps(runs.reverse(), window);
  if (!spans.length) return null;
  let missing = 0, left = SALES;
  const seen = new Set<string>();
  /** The first rows of a stretch that still fit; false once there are more. */
  const each = async <T>(range: AsyncIterable<T>, isMissing: (row: T) => Promise<boolean>) => {
    const { rows, cut } = await readCapped(ctx, range, left);
    left -= rows.length;
    for (const row of rows) if (await isMissing(row)) missing++;
    return !cut;
  };
  const once = async (id: Id<'appointments'>) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return visitMissing(ctx, id);
  };
  for (const { from, to } of spans) {
    const all = await each(ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', from).lt('paymentEffectiveAt', to)), async order => order.status === 'paid' && await billMissing(ctx, order, seen))
      && await each(ctx.db.query('appointments').withIndex('by_paidAt', q => q.gte('paidAt', from).lt('paidAt', to)), visit => once(visit._id))
      && await each(ctx.db.query('sessionUses').withIndex('by_kind_and_createdAt', q => q.eq('kind', 'use').gte('createdAt', from).lt('createdAt', to)), async use => !!use.activeAppointmentId && await once(use.activeAppointmentId));
    if (!all) return { spans, missing, more: true };
  }
  return { spans, missing, more: false };
}
