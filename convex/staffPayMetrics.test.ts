// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { metricSettings, monthMetrics, upsertSnapshot } from './services/private/pay/metrics';
import { resortDateTime } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';

const modules = import.meta.glob('./**/*.ts');
const at = (date: string, time = '12:00') => resortDateTime(date, time);
/** 00:05 resort time, when the cron runs. */
const cronAt = (date: string) => resortDateTime(date, '00:05');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(cronAt('2026-12-16'));
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function setup({ team = 1 } = {}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async ctx => {
    const person = (name: string, status: 'active' | 'archived' = 'active') => ctx.db.insert('staff', {
      name, role: 'Therapist', color: '#abc', status, workingHours: [], breaks: [], createdAt: at('2026-01-05'), updatedAt: at('2026-01-05'),
    });
    const mali = await person('Mali');
    const nok = await person('Nok');
    const archived = await person('Former', 'archived');
    for (let n = 2; n < team; n++) await person(`Team ${n}`);
    const serviceId = await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15, price: 107000, currency: 'THB',
      staffIds: [mali, nok], status: 'active', createdAt: 0, updatedAt: 0,
    });
    const customer = (name: string) => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 0, updatedAt: 0 });
    return { mali, nok, archived, serviceId, guestA: await customer('Ann'), guestB: await customer('Ben') };
  });
  let code = 0;
  const visit = (ctx: MutationCtx, staffId: Id<'staff'>, start: number, over: Partial<Doc<'appointments'>> = {}) => insertFixture(ctx, 'appointments', {
    serviceId: ids.serviceId, staffId, start, end: start + 3_600_000, blockedUntil: start + 4_500_000, guestName: 'Guest', guestPhone: '',
    source: 'admin', status: 'completed', paymentStatus: 'paid', price: 107000, currency: 'THB', confirmationCode: `SPA${++code}`,
    accessToken: 'test', createdAt: start, ...over,
  });
  const run = async () => {
    await t.mutation(internal.services.pay.metricSnapshots.run, { step: 'start', cursor: null, runAt: 0 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const rows = () => t.run(ctx => ctx.db.query('staffMonthMetrics').take(1000));
  const snapshot = (staffId: Id<'staff'>, month: string) => t.run(ctx => ctx.db.query('staffMonthMetrics')
    .withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique());
  return { t, ...ids, visit, run, rows, snapshot };
}

describe('staff pay metric snapshots', () => {
  it('writes nothing while staff pay is off', async () => {
    vi.stubEnv('STAFF_PAY_ENABLED', '');
    const s = await setup();
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-02')));
    await s.run();
    expect(await s.rows()).toEqual([]);
    expect(await s.t.run(ctx => ctx.db.system.query('_scheduled_functions').take(10))).toEqual([]);
  });

  it('back-fills 12 final months and the current month for every active person, skipping archived staff', async () => {
    const s = await setup({ team: 12 });
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-05'));
      await s.visit(ctx, s.mali, at('2026-12-02'), { addOns: [] });
      await s.visit(ctx, s.archived, at('2026-12-02'));
    });
    await s.run();
    const rows = await s.rows();
    expect(rows).toHaveLength(12 * 13);
    expect(rows.filter(row => row.staffId === s.archived)).toEqual([]);
    const mali = rows.filter(row => row.staffId === s.mali).sort((a, b) => a.month.localeCompare(b.month));
    expect(mali.map(row => [row.month, row.final])).toEqual([
      ...['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'].map(month => [month, true]),
      ['2026-12', false],
    ]);
    expect(mali.find(row => row.month === '2026-10')).toMatchObject({ partial: false, values: { servicesDone: 1, serviceSales: 100000, monthsAtShop: 9 } });
    expect(mali.find(row => row.month === '2026-12')?.values).toEqual({ serviceSales: 100000, servicesDone: 1, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 11 });
    expect(mali.find(row => row.month === '2025-12')?.values).toMatchObject({ servicesDone: 0, monthsAtShop: 0 });
  });

  it('only rewrites the current month on a second run the same day', async () => {
    const s = await setup();
    await s.run();
    const before = await s.rows();
    vi.setSystemTime(at('2026-12-16', '09:00'));
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-05'));
      await s.visit(ctx, s.mali, at('2026-12-03'));
    });
    await s.run();
    const after = await s.rows();
    expect(after).toHaveLength(before.length);
    const unchanged = (rows: typeof before) => rows.filter(row => row.month !== '2026-12');
    expect(unchanged(after)).toEqual(unchanged(before));
    const current = await s.snapshot(s.mali, '2026-12');
    expect(current).toMatchObject({ final: false, values: { servicesDone: 1 } });
    expect(current!.computedAt).toBeGreaterThanOrEqual(at('2026-12-16', '09:00'));
    expect(await s.snapshot(s.mali, '2026-10')).toMatchObject({ values: { servicesDone: 0 } });
  });

  it('finalizes last month on the 1st and never rewrites it afterwards', async () => {
    const s = await setup();
    await s.run();
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-20')));
    vi.setSystemTime(cronAt('2027-01-01'));
    await s.run();
    const final = await s.snapshot(s.mali, '2026-12');
    expect(final).toMatchObject({ final: true, values: { servicesDone: 1 } });
    expect(await s.snapshot(s.mali, '2027-01')).toMatchObject({ final: false });

    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-21')));
    vi.setSystemTime(cronAt('2027-01-02'));
    await s.run();
    expect(await s.snapshot(s.mali, '2026-12')).toEqual(final);
    expect(await s.t.run(async ctx => upsertSnapshot(ctx, s.mali, '2026-12', { values: final!.values, partial: false }, false))).toBe('kept');
  });

  it('finalizes last month on a later day when the 1st was missed', async () => {
    const s = await setup();
    await s.run();
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-20')));
    vi.setSystemTime(cronAt('2027-01-03'));
    await s.run();
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ final: true, values: { servicesDone: 1 } });
  });
});

describe('month metrics from appointments', () => {
  it('looks back for the same guest with the same person, and counts late cancels by the team', async () => {
    const s = await setup();
    const result = await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-20'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-10'), { attendeeId: s.guestA, addOns: [] });
      await s.visit(ctx, s.nok, at('2026-11-01'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-08-01'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-12'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-20', '15:00'), { status: 'cancelled', paymentStatus: 'unpaid', cancelledAt: at('2026-11-20', '12:00'), cancelledBy: 'desk@example.com' });
      await s.visit(ctx, s.mali, at('2026-11-21', '15:00'), { status: 'cancelled', paymentStatus: 'unpaid', cancelledAt: at('2026-11-21', '12:00'), cancelledBy: 'guest' });
      const staff = (await ctx.db.get(s.mali))!;
      return monthMetrics(ctx, { staff, month: '2026-11', settings: await metricSettings(ctx) });
    });
    expect(result).toEqual({ partial: false, values: { serviceSales: 200000, servicesDone: 2, addOnRate: 0, rebookRate: 5000, lateCancels: 1, monthsAtShop: 10 } });
  });

  it('sets partial beyond the read bounds and stores it on the snapshot', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.nok, at('2026-11-05'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-01'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-10'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-11'), { attendeeId: s.guestB });
    });
    const measure = (bounds: Parameters<typeof monthMetrics>[1]['bounds']) => s.t.run(async ctx =>
      monthMetrics(ctx, { staff: (await ctx.db.get(s.mali))!, month: '2026-11', settings: await metricSettings(ctx), bounds }));
    expect(await measure(undefined)).toMatchObject({ partial: false, values: { servicesDone: 3 } });
    expect(await measure({ appointments: 2 })).toMatchObject({ partial: true, values: { servicesDone: 2 } });
    expect(await measure({ lookbacks: 1 })).toMatchObject({ partial: true, values: { servicesDone: 3 } });
    expect(await measure({ lookbackRows: 1 })).toMatchObject({ partial: true });
    expect(await measure({ lookbackRows: 2 })).toMatchObject({ partial: false });
    const cut = await measure({ appointments: 2 });
    await s.t.run(ctx => upsertSnapshot(ctx, s.mali, '2026-11', cut, false));
    expect(await s.snapshot(s.mali, '2026-11')).toMatchObject({ partial: true, final: false });
  });
});
