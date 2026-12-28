// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countDb } from '../tests/support/count-reads';
import { insertRow } from '../tests/support/schema-rows';
import type { Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { watchReportSources } from './auth/private/reportSources';
import { profitLinesOf } from './marketing/private/profitFacts';
import { visitLines } from './marketing/private/profitRows';
import { remakeSource } from './marketing/private/reportRows';
import { addDays } from './shared/dates';
import type { ReportSource } from './shared/reportSources';
import { resortDateTime } from './shared/time';
import { NOON, visitWorld } from './testing/customerVisit.test-support';
import { oldPagedLines } from './testing/oldProfitability.test-support';
import { reportsOn } from './testing/reports.test-support';

const modules = import.meta.glob('./**/*.ts');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOON }); vi.stubEnv('STAFF_PAY_ENABLED', 'true'); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const world = async (seed?: (ctx: MutationCtx) => Promise<void>) => { const made = await visitWorld(modules); await reportsOn(made.t, seed); return made; };
const visit = (ctx: MutationCtx, end: number, more: Record<string, unknown> = {}) => insertRow(ctx, 'appointments', {
  serviceNameSnapshot: 'Massage', status: 'completed', paymentStatus: 'paid', currency: 'THB', price: 10_700, amountPaid: 10_700, amountRefunded: 0, start: end - 3_600_000, end, paidAt: end, confirmationCode: 'SPA1', ...more });

type Test = Awaited<ReturnType<typeof world>>['t'];
/** A guest's package session taken for a visit and given back, the visit then paid in money. */
const paidInstead = (t: Test, customerId: Id<'customers'>, { end, givenBack, paidAt }: { end: number; givenBack: number; paidAt: number }) => t.run(async ctx => {
  const paid = { status: 'paid', currency: 'THB', paidAt: givenBack, paymentEffectiveAt: givenBack };
  const sold = await insertRow(ctx, 'orders', { ...paid, orderNumber: 1 }), used = await insertRow(ctx, 'orders', { ...paid, orderNumber: 2 });
  const part = Object.fromEntries(Object.entries({ contentKey: 'massage', units: 1, paidShare: 10_700, vatBase: 10_700, vatProfile: 'standard' }).map(([key, value]) => [`saleSnapshot.contents[].${key}`, value]));
  const lineId = await insertRow(ctx, 'orderLines', { orderId: sold, kind: 'package', currency: 'THB', unitPrice: 10_700, qty: 1, 'saleSnapshot.paidShare': 10_700, 'saleSnapshot.vatBase': 10_700, ...part });
  const grantId = await insertRow(ctx, 'sessionGrants', { orderId: sold, lineId, contentKey: 'massage', ownerId: customerId });
  const useId = await insertRow(ctx, 'sessionUses', { kind: 'use', bucket: 'paid', unit: 1, grantId, before: { paid: 1, goodwill: 0 }, after: { paid: 0, goodwill: 0 }, createdAt: Math.min(end, givenBack) - 7_200_000 });
  const appointmentId = await visit(ctx, end, { attendeeId: customerId, restoredCoverageAt: givenBack, paidAt });
  await insertRow(ctx, 'orderLines', { orderId: used, kind: 'appointment', appointmentId, currency: 'THB', unitPrice: 0, qty: 1 });
  await insertRow(ctx, 'orderReturns', { orderId: used, status: 'completed', completedAt: givenBack, 'visitReturns[].appointmentId': appointmentId, 'visitReturns[].restore.useId': useId });
});
type Reader = 'was' | 'now';
const earned = (t: Test, reader: Reader, from: string, to = from) => t.run(async ctx =>
  (await (reader === 'was' ? oldPagedLines : profitLinesOf)({ ...ctx }, from, to)).lines.map(line => [line.day, line.kind, line.revenue] as const));
/** What the days of a period come to, each opened alone. */
const dayByDay = async (t: Test, reader: Reader, from: string, to: string) => {
  let sum = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) for (const [, , revenue] of await earned(t, reader, day)) sum += revenue;
  return sum;
};
const at = (day: string) => resortDateTime(day, '15:00');

describe('a visit paid on another day than its own counts on the day it took place', () => {
  it('paid in advance: as the old reader had it', async () => {
    const { t, customerId } = await world();
    await t.run(ctx => visit(ctx, at('2026-12-02'), { attendeeId: customerId, paidAt: at('2026-11-28') }));
    for (const reader of ['was', 'now'] as const) {
      expect(await earned(t, reader, '2026-11-01', '2026-11-30')).toEqual([]);
      for (const [from, to] of [['2026-12-02', '2026-12-02'], ['2026-12-01', '2026-12-31'], ['2026-11-28', '2026-12-02']] as const) expect(await earned(t, reader, from, to)).toEqual([['2026-12-02', 'Service', 10_000]]);
      expect(await dayByDay(t, reader, '2026-11-25', '2026-12-05')).toBe(10_000);
    }
  });

  it('paid in advance after its package session was given back: the old reader lost it unless both days were in the period', async () => {
    const { t, customerId } = await world();
    await paidInstead(t, customerId, { end: at('2026-12-02'), givenBack: at('2026-11-28') - 3_600_000, paidAt: at('2026-11-28') });
    const delivered = [['2026-12-02', 'Service', 10_000], ['2026-12-02', 'Refund', -10_000]] as const;
    for (const [from, to] of [['2026-12-02', '2026-12-02'], ['2026-12-01', '2026-12-31'], ['2026-11-28', '2026-12-02']] as const) expect(await earned(t, 'now', from, to)).toEqual([...delivered, ['2026-12-02', 'Settlement', 10_000]]);
    expect(await earned(t, 'now', '2026-11-01', '2026-11-30')).toEqual([]);
    expect(await dayByDay(t, 'now', '2026-11-25', '2026-12-05')).toBe(10_000);
    // Neither month had it, nor any day.
    expect(await earned(t, 'was', '2026-11-28', '2026-12-02')).toEqual([...delivered, ['2026-11-28', 'Settlement', 10_000]]);
    expect(await earned(t, 'was', '2026-12-01', '2026-12-31')).toEqual(delivered);
    expect(await earned(t, 'was', '2026-11-01', '2026-11-30')).toEqual([]);
    expect(await dayByDay(t, 'was', '2026-11-25', '2026-12-05')).toBe(0);
  });

  it('its session given back and paid the month after: each on its own day, as the old reader had it', async () => {
    const { t, customerId } = await world();
    await paidInstead(t, customerId, { end: at('2026-11-28'), givenBack: at('2026-12-02'), paidAt: at('2026-12-03') });
    for (const reader of ['was', 'now'] as const) {
      const later = [['2026-12-02', 'Refund', -10_000], ['2026-12-03', 'Settlement', 10_000]];
      expect(await earned(t, reader, '2026-11-01', '2026-11-30')).toEqual([['2026-11-28', 'Service', 10_000]]);
      expect(await earned(t, reader, '2026-12-01', '2026-12-31')).toEqual(later);
      expect(await earned(t, reader, '2026-11-28', '2026-12-03')).toEqual([['2026-11-28', 'Service', 10_000], ...later]);
      expect(await dayByDay(t, reader, '2026-11-25', '2026-12-05')).toBe(10_000);
    }
  });
});

describe('a guest who came thousands of times', () => {
  const VISITS = 3000, DAY = 86_400_000;
  /** A visit a day until yesterday, with the rows they have: making those one by one takes a test minutes. */
  const regular = async (run: Awaited<ReturnType<typeof world>>['t']['run'], customerId: Id<'customers'>) => {
    const days: { day: string; amount: number; paid: true }[] = [];
    for (let ago = VISITS; ago > 0; ago -= 500) days.push(...await run(async ctx => {
      const stubs = { serviceId: (await ctx.db.query('services').first())!._id, staffId: (await ctx.db.query('staff').first())!._id }, made = [];
      for (let at = ago; at > ago - 500; at--) {
        const id = await visit(ctx as MutationCtx, NOON - at * DAY, { ...stubs, attendeeId: customerId, confirmationCode: `SPA${at}` });
        for (const row of await visitLines({ ...ctx }, id)) { await ctx.db.insert('profitLines', row); made.push({ day: row.day, amount: row.line!.revenue, paid: true as const }); }
      }
      return made;
    }));
    await run(ctx => ctx.db.insert('customerSpaHistory', { customerId, name: 'Example Customer', days, lastDay: days[days.length - 1]!.day }));
  };
  const history = (ctx: MutationCtx, customerId: Id<'customers'>) => ctx.db.query('customerSpaHistory').withIndex('by_customerId', q => q.eq('customerId', customerId)).unique();
  /** What one change costs with its rows, within Convex's own limits. */
  const costOf = (t: Awaited<ReturnType<typeof world>>['t'], change: (db: MutationCtx['db']) => Promise<unknown>) => t.withIdentity({}).run(async ctx => {
    const { db, stats } = countDb(ctx.db), watched = watchReportSources({ ...ctx, db, runMutation: async (_: unknown, { sources }: { sources: ReportSource[] }) => { for (const id of sources) await remakeSource({ ...ctx, db } as MutationCtx, id); return []; } } as unknown as MutationCtx);
    await change(watched.db);
    await watched.remake();
    return { ranges: stats.ranges, writes: stats.writes };
  });

  it('costs no more to finish a visit for, to merge or to report on than one who came once', async () => {
    const { t, customerId } = await visitWorld(modules, true);
    await reportsOn(t);
    const raw = t.withIdentity({});
    const other = await raw.run(ctx => insertRow(ctx, 'customers', { name: 'Came Once' }));
    await regular(raw.run, customerId);
    const [often, once] = await raw.run(async ctx => [await visit(ctx, NOON, { attendeeId: customerId, status: 'booked' }), await visit(ctx, NOON, { attendeeId: other, status: 'booked' })]);
    const cost = [];
    for (const id of [often, once]) cost.push(await costOf(t, db => db.patch(id, { status: 'completed' })));
    expect(cost[0]).toEqual(cost[1]);
    expect(await raw.run(async ctx => { const row = await history(ctx as MutationCtx, customerId); return [row!.days.length, row!.lastDay, row!.days.reduce((sum, { amount }) => sum + amount, 0)]; })).toEqual([VISITS + 1, '2026-11-10', (VISITS + 1) * 10_000]);

    const report = () => raw.run(async ctx => {
      const { db, stats } = countDb(ctx.db), now = await profitLinesOf({ ...ctx, db } as QueryCtx, '2026-11-04', '2026-11-10');
      return { now, ranges: stats.ranges, was: await oldPagedLines(ctx, '2026-11-04', '2026-11-10') };
    });
    const before = await report();
    expect(before.now.customers).toEqual(expect.arrayContaining(before.was.customers));
    expect(before.now.customers).toContainEqual({ id: customerId, name: 'Example Customer', lifetime: (VISITS + 1) * 10_000, firstDay: '2018-08-24' });
    expect(before.ranges).toBeLessThan(10);

    // Taken for the wrong guest: both histories follow.
    const two = await costOf(t, db => db.patch(often, { attendeeId: other }));
    expect(two.ranges).toBeLessThan(20);
    expect(await raw.run(async ctx => [(await history(ctx as MutationCtx, customerId))!.days.length, (await history(ctx as MutationCtx, other))!.days])).toEqual([VISITS, [{ day: '2026-11-10', amount: 20_000, paid: true }]]);

    // Merged into the other: one small row says so, and the report adds up both.
    expect((await costOf(t, db => db.patch(customerId, { mergedInto: other, mergedAt: NOON }))).ranges).toBeLessThan(12);
    const after = await report();
    expect(after.now.customers).toEqual([{ id: other, name: 'Came Once', lifetime: (VISITS + 2) * 10_000, firstDay: '2018-08-24' }]);
    expect(after.now.customers).toEqual(after.was.customers);
  }, 60_000);
});

it('refuses two profiles merged into each other instead of never ending', async () => {
  const { t, customerId } = await world();
  const other = await t.run(ctx => insertRow(ctx, 'customers', { name: 'Other' }));
  await t.run(async ctx => { await visit(ctx, at('2026-11-05'), { attendeeId: customerId }); await visit(ctx, at('2026-11-06'), { attendeeId: other }); });
  await t.run(async ctx => {
    for (const [from, into] of [[customerId, other], [other, customerId]] as const) await ctx.db.patch((await ctx.db.query('customerSpaHistory').withIndex('by_customerId', q => q.eq('customerId', from)).unique())!._id, { mergedInto: into, mergedAt: at('2026-11-07') });
  });
  await expect(t.run(ctx => profitLinesOf(ctx, '2026-11-01', '2026-11-30'))).rejects.toThrow('merge history');
});
