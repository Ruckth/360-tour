import { v, type Infer } from 'convex/values';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import { internalMutation } from '../auth/model';
import { PROFIT_RULES, REPORT_RULES, type ReportSource } from '../shared/reportSources';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { olderRecordsPlace, reportGapSource, reportSource as source } from '../shared/marketingReport';
import { filled, NOTE_MS, readState } from './private/reportHealth';
import { expand, listFailed, remakeSource, type Difference } from './private/reportRows';

/**
 * Work on the stored report rows that people don't start. `remake` runs inside the mutation that changed a bill, stay,
 * visit or customer (auth/private/reportSources), as a nested mutation, so a failure undoes the rows alone and the money stands.
 * What it can't make waits in `reportGaps`. `fill` makes everything once; `check` runs every night.
 */
const REPORTS = ['marketing', 'missingSeller', 'profit'] as const;
const difference = v.object({ sourceId: source, report: v.union(...REPORTS.map(name => v.literal(name))), was: v.number(), now: v.number() });

export const remake = internalMutation({
  args: { sources: v.array(source) },
  returns: v.array(difference),
  handler: async (ctx, { sources }): Promise<Difference[]> => {
    const found: Difference[] = [];
    for (const id of sources) found.push(...await remakeSource(ctx, id));
    return found;
  },
});

/** Notes what still has to be made and starts the job for it. */
export const putOff = internalMutation({
  args: { sources: v.array(reportGapSource) },
  returns: v.null(),
  handler: async (ctx, { sources }): Promise<null> => {
    const gapId = await ctx.db.insert('reportGaps', { waiting: sources });
    await ctx.scheduler.runAfter(0, internal.marketing.reportRows.makeGap, { gapId });
    return null;
  },
});

/** Sources made in one transaction, each in a nested one of its own. */
const PAGE = 25;
/** Makes one source in a transaction of its own. If that fails it is listed, so that the reports name it until it is made. */
async function tryRemake(ctx: MutationCtx, id: ReportSource): Promise<Difference[]> {
  try {
    return await ctx.runMutation(internal.marketing.reportRows.remake, { sources: [id] });
  } catch (error) {
    console.error('Reports: rows not made', id, error instanceof Error ? error.name : 'error');
    await listFailed(ctx, id);
    return [];
  }
}

export const makeGap = internalMutation({
  args: { gapId: v.id('reportGaps') },
  returns: v.null(),
  handler: async (ctx, { gapId }): Promise<null> => {
    const gap = await ctx.db.get(gapId);
    if (!gap) return null;
    if (gap.failed) { await tryRemake(ctx, gap.failed); return null; }
    const waiting = gap.waiting ?? [];
    const ids = [...new Set((await Promise.all(waiting.slice(0, PAGE).map(item => expand(ctx, item)))).flat())];
    for (const id of ids.slice(0, PAGE)) await tryRemake(ctx, id);
    const rest = [...ids.slice(PAGE).map(id => ({ id })), ...waiting.slice(PAGE)];
    if (!rest.length) await ctx.db.delete(gapId);
    else {
      await ctx.db.patch(gapId, { waiting: rest });
      await ctx.scheduler.runAfter(0, internal.marketing.reportRows.makeGap, { gapId });
    }
    return null;
  },
});

const TABLES = ['orders', 'bookings', 'appointments'] as const;
const table = v.union(...TABLES.map(name => v.literal(name)));
/** A fill is thought lost after this long without a new page. */
const FILL_LOST_MS = 30 * 60_000;
/** How often a fill says that it goes on. Whoever opens Profitability reads that row, and a write to it makes them start over. */
const FILL_SIGN_MS = 5 * 60_000;

/**
 * Makes the rows of every bill, stay and visit, a page at a time. Operator command after the deploy that adds the
 * tables or raises REPORT_RULES or PROFIT_RULES; the nightly check starts it too when nobody did. Safe while people work
 * and safe to run again. Until its last page the reports whose rows were not made by today's rules show no figures.
 */
export const fill = internalMutation({
  args: { next: v.optional(v.object({ rules: v.number(), profitRules: v.number(), table, cursor: v.union(v.null(), v.string()) })) },
  returns: v.null(),
  handler: async (ctx, { next }): Promise<null> => {
    // Begun by other rules than these: the night, or the command, starts a new one.
    const rules = { rules: REPORT_RULES, profitRules: PROFIT_RULES };
    if (next && (next.rules !== REPORT_RULES || next.profitRules !== PROFIT_RULES)) return null;
    const at = next ?? { ...rules, table: TABLES[0], cursor: null };
    const state = await readState(ctx), now = Date.now();
    const stateId = state?._id ?? await ctx.db.insert('reportState', {});
    const page = await ctx.db.query(at.table).paginate({ numItems: PAGE, cursor: at.cursor });
    for (const row of page.page) await tryRemake(ctx, row._id);
    const following = page.isDone ? TABLES[TABLES.indexOf(at.table) + 1] : at.table;
    if (following) {
      if (!state?.fillStartedAt || state.fillStartedAt <= now - FILL_SIGN_MS) await ctx.db.patch(stateId, { fillStartedAt: now });
      await ctx.scheduler.runAfter(0, internal.marketing.reportRows.fill, { next: { ...rules, table: following, cursor: page.isDone ? null : page.continueCursor } });
    } else await ctx.db.patch(stateId, { ...rules, filledAt: now, fillStartedAt: undefined });
    return null;
  },
});

const LOOK_BACK_MS = 35 * DAY_MS, OLDER_PAGES = 1000 / PAGE;
const STEPS = ['orders', 'orderRefunds', 'returnPayouts', 'bookings', 'bookingPayments', 'bookingRefunds', 'visitPayments', 'visitRefunds', 'visits', 'stored', 'storedLines', 'older'] as const;
const step = v.union(...STEPS.map(name => v.literal(name)));

/**
 * Nightly, in chained pages: makes the rows of everything that moved in the last 35 days again, and of 1,000 older
 * records in turn. Rows that were different are right from then on, and the report says so for 30 days. It is the only
 * thing that sees a change made in the dashboard or by an import, which run no mutation of ours.
 */
export const check = internalMutation({
  args: { next: v.optional(v.object({ step, cursor: v.union(v.null(), v.string()), since: v.number(), pages: v.number(), older: v.optional(olderRecordsPlace) })) },
  returns: v.null(),
  handler: async (ctx, { next }): Promise<null> => {
    const state = await readState(ctx), now = Date.now();
    if (!state || !REPORTS.every(report => filled(state, report))) {
      if (!state?.fillStartedAt || state.fillStartedAt < now - FILL_LOST_MS) await ctx.scheduler.runAfter(0, internal.marketing.reportRows.fill, {});
      return null;
    }
    if (!next) {
      // What is on the list first, each in its own transaction, then a moment for it to finish.
      for (const gap of await ctx.db.query('reportGaps').take(200)) await ctx.scheduler.runAfter(0, internal.marketing.reportRows.makeGap, { gapId: gap._id });
      for (const report of REPORTS)
        for (const old of await ctx.db.query('reportFixes').withIndex('by_report_and_at', q => q.eq('report', report).lt('at', now - NOTE_MS)).take(200)) await ctx.db.delete(old._id);
      await ctx.scheduler.runAfter(60_000, internal.marketing.reportRows.check, { next: { step: STEPS[0], cursor: null, since: now - LOOK_BACK_MS, pages: 0 } });
      return null;
    }
    const page = next.step === 'older' ? await olderPage(ctx, next.older ?? state.older) : await recentPage(ctx, next.step, next.since, next.cursor);
    // One that waits for the job is not wrong, only not made yet.
    const waiting = new Set((await ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', undefined)).take(200)).flatMap(row => (row.waiting ?? []).flatMap(item => 'id' in item ? [item.id] : [])));
    for (const id of new Set(page.ids)) {
      if (waiting.has(id)) continue;
      for (const item of await tryRemake(ctx, id)) {
        console.error('Reports: corrected', item.report, item.sourceId);
        await ctx.db.insert('reportFixes', { ...item, at: now });
      }
    }
    const pages = next.step === 'older' ? next.pages + 1 : 0;
    const more = next.step === 'older' ? pages < OLDER_PAGES && !page.isDone : !page.isDone;
    const following = more ? next.step : STEPS[STEPS.indexOf(next.step) + 1];
    if (following) await ctx.scheduler.runAfter(0, internal.marketing.reportRows.check, { next: { step: following, cursor: more ? page.cursor : null, since: next.since, pages, ...(page.older ? { older: page.older } : {}) } });
    // Once, at the end: whoever opens Profitability reads this row.
    else await ctx.db.patch(state._id, { checkedAt: now, ...(page.older ? { older: page.older } : {}) });
    return null;
  },
});

type Place = Infer<typeof olderRecordsPlace>;
type Page = { ids: ReportSource[]; isDone: boolean; cursor: string | null; /** Where the older records go on. */ older?: Place };
async function recentPage(ctx: MutationCtx, name: Exclude<typeof STEPS[number], 'older'>, since: number, cursor: string | null): Promise<Page> {
  const opts = { numItems: PAGE, cursor }, from = resortTodayIso(since);
  const of = <T>(page: { page: T[]; isDone: boolean; continueCursor: string }, ids: (row: T) => (ReportSource | undefined)[]): Page =>
    ({ ids: page.page.flatMap(ids).filter(id => id !== undefined), isDone: page.isDone, cursor: page.continueCursor });
  switch (name) {
    case 'orders': return of(await ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', since)).paginate(opts), row => [row._id]);
    case 'orderRefunds': return of(await ctx.db.query('orderRefunds').withIndex('by_businessDate', q => q.gte('businessDate', from)).paginate(opts), row => [row.orderId]);
    case 'returnPayouts': return of(await ctx.db.query('returnPayouts').withIndex('by_businessDate', q => q.gte('businessDate', from)).paginate(opts), row => [row.orderId]);
    case 'bookings': return of(await ctx.db.query('bookings').withIndex('by_createdAt', q => q.gte('createdAt', since)).paginate(opts), row => [row._id]);
    case 'bookingPayments': return of(await ctx.db.query('bookingPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', since)).paginate(opts), row => [row.bookingId, row.orderId]);
    case 'bookingRefunds': return of(await ctx.db.query('bookingRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', since)).paginate(opts), row => [row.bookingId]);
    case 'visitPayments': return of(await ctx.db.query('appointmentPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', since)).paginate(opts), row => [row.appointmentId]);
    case 'visitRefunds': return of(await ctx.db.query('appointmentRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', since)).paginate(opts), row => [row.appointmentId, row.orderId]);
    case 'visits': return of(await ctx.db.query('appointments').withIndex('by_status_and_end', q => q.eq('status', 'completed').gte('end', since)).paginate(opts), row => [row._id]);
    // Rows whose record is gone or no longer a sale or a delivery.
    case 'storedLines': return of(await ctx.db.query('profitLines').withIndex('by_day', q => q.gte('day', from)).paginate(opts), row => [row.sourceId]);
    case 'stored': return of(await ctx.db.query('reportSales').withIndex('by_day', q => q.gte('day', from)).paginate(opts), row => [row.sourceId]);
  }
}
/** A page of the oldest records not looked at yet; at the end of one kind the next, and round again. */
async function olderPage(ctx: MutationCtx, { table: name, after }: Place = { table: TABLES[0], after: 0 }): Promise<Page> {
  const rows = await ctx.db.query(name).withIndex('by_creation_time', q => q.gt('_creationTime', after)).take(PAGE);
  const last = rows.length < PAGE, following = TABLES[(TABLES.indexOf(name) + 1) % TABLES.length]!;
  // Once round everything is enough for a night.
  return {
    ids: rows.map(row => row._id as Id<'orders'> | Id<'bookings'> | Id<'appointments'>), isDone: last && following === TABLES[0], cursor: null,
    older: last ? { table: following, after: 0 } : { table: name, after: rows[rows.length - 1]!._creationTime },
  };
}
