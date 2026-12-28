import type { TestConvex } from 'convex-test';
import { internal } from '../_generated/api';
import type { MutationCtx } from '../_generated/server';
import { watchReportSources } from '../auth/private/reportSources';
import { remakeSource } from '../marketing/private/reportRows';
import { PROFIT_RULES, REPORT_RULES } from '../shared/reportSources';
import type schema from '../schema';

type Test = TestConvex<typeof schema>;

/** Finishes what waits for a job. */
export async function makeWaiting(t: Pick<Test, 'run' | 'mutation'>) {
  for (let round = 0; round < 200; round++) {
    const gaps = await t.run(ctx => ctx.db.query('reportGaps').withIndex('by_failed', q => q.eq('failed', undefined)).collect());
    if (!gaps.length) return;
    for (const { _id } of gaps) await t.mutation(internal.marketing.reportRows.makeGap, { gapId: _id });
  }
  throw new Error('Report rows are still waiting');
}

/**
 * A database whose report rows are complete, as after the fill. What a test writes by hand with `t.run` passes no
 * builder of ours, so `run` keeps the rows here in the same way the builders do. `seed`: what was there before,
 * written past that and made in one go, for a test that needs a thousand records.
 */
export async function reportsOn<T extends Test>(t: T, seed?: (ctx: MutationCtx) => Promise<void>): Promise<T> {
  await t.run(async ctx => {
    await ctx.db.insert('reportState', { rules: REPORT_RULES, profitRules: PROFIT_RULES, filledAt: 0 });
    if (!seed) return;
    await seed(ctx as MutationCtx);
    for (const table of ['orders', 'bookings', 'appointments'] as const) for (const { _id } of await ctx.db.query(table).collect()) await remakeSource({ ...ctx } as MutationCtx, _id);
  });
  const run = t.run.bind(t);
  t.run = async handler => {
    const result = await run(async ctx => {
      const { db, remake } = watchReportSources(ctx as MutationCtx);
      const value = await handler({ ...ctx, db });
      await remake();
      return value;
    });
    await makeWaiting({ run, mutation: t.mutation.bind(t) });
    return result;
  };
  return t;
}
