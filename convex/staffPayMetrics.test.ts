// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import { READ_BUDGET_DOCUMENTS, readBudget } from './lib/readBudget';
import schema from './schema';
import { metricSettings, monthMetrics, snapshotMonthPage, upsertSnapshot } from './services/private/pay/metrics';
import { PAY_DEFAULTS } from './shared/staffPay/programme';
import { resortDateTime } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';

const modules = import.meta.glob('./**/*.ts');
const at = (date: string, time = '12:00') => resortDateTime(date, time);
/** 00:05 resort time, when the cron runs. */
const cronAt = (date: string) => resortDateTime(date, '00:05');
const HISTORY = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(cronAt('2026-12-16'));
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function setup({ team = 2 } = {}) {
  const t = convexTest(schema, modules);
  const person = (name: string, fields: Partial<Doc<'staff'>> = {}) => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#abc', status: 'active', workingHours: [], breaks: [], createdAt: at('2025-06-01'), updatedAt: at('2025-06-01'), ...fields,
  }));
  const mali = await person('Mali');
  const nok = await person('Nok');
  const former = await person('Former', { status: 'archived', updatedAt: at('2025-08-01') });
  for (let n = 2; n < team; n++) await person(`Team ${n}`);
  const ids = await t.run(async ctx => {
    const serviceId = await ctx.db.insert('services', {
      slug: 'massage', name: 'Massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15, price: 107000, currency: 'THB',
      staffIds: [mali, nok], status: 'active', createdAt: 0, updatedAt: 0,
    });
    const customer = (name: string) => ctx.db.insert('customers', { name, createdBy: 'test', createdAt: 0, updatedAt: 0 });
    return { serviceId, guestA: await customer('Ann'), guestB: await customer('Ben'), guestX: await customer('Xin') };
  });
  let code = 0;
  const visit = (ctx: MutationCtx, staffId: Id<'staff'>, start: number, over: Partial<Doc<'appointments'>> = {}) => insertFixture(ctx, 'appointments', {
    serviceId: ids.serviceId, staffId, start, end: start + 3_600_000, blockedUntil: start + 4_500_000, guestName: 'Guest', guestPhone: '',
    source: 'admin', status: 'completed', paymentStatus: 'paid', price: 107000, currency: 'THB', confirmationCode: `SPA${++code}`,
    accessToken: 'test', createdAt: start, ...over,
  });
  const run = async (date?: string) => {
    if (date) vi.setSystemTime(cronAt(date));
    await t.mutation(internal.services.pay.metricSnapshots.run, { step: 'start', cursor: null, runAt: 0 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const rows = () => t.run(ctx => ctx.db.query('staffMonthMetrics').take(1000));
  const snapshot = (staffId: Id<'staff'>, month: string) => t.run(ctx => ctx.db.query('staffMonthMetrics')
    .withIndex('by_month_and_staffId', q => q.eq('month', month).eq('staffId', staffId)).unique());
  const months = async (staffId: Id<'staff'>) => (await rows()).filter(row => row.staffId === staffId)
    .sort((a, b) => a.month.localeCompare(b.month)).map(row => [row.month, row.final]);
  return { t, mali, nok, former, person, ...ids, visit, run, rows, snapshot, months };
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

  it('back-fills 12 final months and the current month for the people on the team then', async () => {
    const s = await setup({ team: 12 });
    const leaver = await s.person('Leaver', { status: 'archived', updatedAt: at('2026-11-15') });
    const newcomer = await s.person('Newcomer', { createdAt: at('2026-10-10'), updatedAt: at('2026-10-10') });
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-05'));
      await s.visit(ctx, s.mali, at('2026-12-02'), { addOns: [] });
      await s.visit(ctx, s.former, at('2026-12-02'));
      await s.visit(ctx, leaver, at('2026-11-10'));
    });
    await s.run();
    expect(await s.rows()).toHaveLength(12 * 13 + 12 + 3);
    expect(await s.months(s.mali)).toEqual([...HISTORY.map(month => [month, true]), ['2026-12', false]]);
    expect(await s.months(s.former)).toEqual([]);
    expect(await s.months(leaver)).toEqual(HISTORY.map(month => [month, true]));
    expect(await s.months(newcomer)).toEqual([['2026-10', true], ['2026-11', true], ['2026-12', false]]);
    expect(await s.snapshot(leaver, '2026-11')).toMatchObject({ final: true, values: { servicesDone: 1 } });
    expect(await s.snapshot(s.mali, '2026-10')).toMatchObject({ partial: false, values: { servicesDone: 1, serviceSales: 100000, monthsAtShop: 17 } });
    expect((await s.snapshot(s.mali, '2026-12'))?.values).toEqual({ serviceSales: 100000, servicesDone: 1, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 19, retailSales: 0, packagesSold: 0 });
    expect((await s.snapshot(s.mali, '2025-12'))?.values).toMatchObject({ servicesDone: 0, monthsAtShop: 7 });
  });

  it('uses the configured rebook and cancellation windows as of the start of the run', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-11-05'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-12-05'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-12-06'), {
        status: 'cancelled', cancelledBy: 'desk@example.com', cancelledAt: at('2026-12-06', '06:00'),
      });
      await ctx.db.insert('payProgrammeVersions', {
        version: 1, status: 'active', effectiveFrom: '2026-12-10', effectiveAt: at('2026-12-10'),
        programme: { ...PAY_DEFAULTS, metrics: { rebookWindowDays: 14, lateCancelHours: 4 } },
        changes: [], money: false, savedAt: at('2026-12-10'), savedByEmail: 'owner@example.com',
      });
    });
    const page = (runAt: number) => s.t.run(ctx => snapshotMonthPage(ctx, { month: '2026-12', final: false, cursor: null, runAt }));
    await page(at('2026-12-09'));
    expect((await s.snapshot(s.mali, '2026-12'))?.values).toMatchObject({ rebookRate: 10000, lateCancels: 1 });
    await page(at('2026-12-11'));
    expect((await s.snapshot(s.mali, '2026-12'))?.values).toMatchObject({ rebookRate: 0, lateCancels: 0 });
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
    const past = (rows: typeof before) => rows.filter(row => row.month !== '2026-12');
    expect(after).toHaveLength(before.length);
    expect(past(after)).toEqual(past(before));
    const current = await s.snapshot(s.mali, '2026-12');
    expect(current).toMatchObject({ final: false, values: { servicesDone: 1 } });
    expect(current!.computedAt).toBeGreaterThanOrEqual(at('2026-12-16', '09:00'));
  });

  it('keeps last month open to late completions until day 3, then finalizes it for good', async () => {
    const s = await setup();
    await s.run();
    const november = await s.snapshot(s.mali, '2026-11');
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-20')));
    await s.run('2027-01-01');
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ final: false, values: { servicesDone: 1 } });
    expect(await s.snapshot(s.mali, '2027-01')).toMatchObject({ final: false });
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-31', '22:00')));
    await s.run('2027-01-02');
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ final: false, values: { servicesDone: 2 } });
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-30')));
    await s.run('2027-01-03');
    const final = await s.snapshot(s.mali, '2026-12');
    expect(final).toMatchObject({ final: true, values: { servicesDone: 3 } });

    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-29')));
    await s.run('2027-01-04');
    expect(await s.snapshot(s.mali, '2026-12')).toEqual(final);
    expect(await s.snapshot(s.mali, '2026-11')).toEqual(november);
    expect(await s.t.run(ctx => upsertSnapshot(ctx, s.mali, '2026-12', { values: final!.values, partial: false }, true))).toBe('kept');
  });

  it('finalizes last month on a later day when day 3 was missed', async () => {
    const s = await setup();
    await s.run();
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-20')));
    await s.run('2027-01-01');
    await s.run('2027-01-06');
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ final: true, values: { servicesDone: 1 } });
  });

  it("picks up any history month still missing someone's final row, leaving final rows alone", async () => {
    const s = await setup();
    await s.run();
    const april = await s.snapshot(s.mali, '2026-04');
    await s.t.run(async ctx => {
      const march = await ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', '2026-03').eq('staffId', s.mali)).unique();
      await ctx.db.delete(march!._id);
      const november = await ctx.db.query('staffMonthMetrics').withIndex('by_month_and_staffId', q => q.eq('month', '2026-11').eq('staffId', s.nok)).unique();
      await ctx.db.patch(november!._id, { final: false });
      await s.visit(ctx, s.nok, at('2026-11-20'));
    });
    vi.setSystemTime(at('2026-12-16', '09:00'));
    await s.run();
    expect(await s.months(s.mali)).toEqual([...HISTORY.map(month => [month, true]), ['2026-12', false]]);
    expect(await s.snapshot(s.nok, '2026-11')).toMatchObject({ final: true, values: { servicesDone: 1 } });
    expect(await s.snapshot(s.mali, '2026-04')).toEqual(april);
  });

  it('logs a person whose numbers fail and goes on with everyone else', async () => {
    const s = await setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-12-02'));
      await s.visit(ctx, s.nok, at('2026-12-02'), { amountPaid: 1000.5, receiptVatShare: 70 });
    });
    await s.run();
    expect(await s.snapshot(s.nok, '2026-12')).toBeNull();
    expect(await s.snapshot(s.nok, '2026-11')).toMatchObject({ final: true });
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ values: { servicesDone: 1 } });
    expect(log).toHaveBeenCalled();
  });
});

describe('reads within the budget', () => {
  it('stops before a person who would overrun the budget and continues in the next call', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      for (const day of [1, 2]) await s.visit(ctx, s.mali, at(`2026-12-0${day}`));
      for (const day of [1, 2, 3, 4, 5]) await s.visit(ctx, s.nok, at(`2026-12-0${day}`));
    });
    const page = (cursor: string | null, used?: number) => s.t.run(async ctx => {
      if (used !== undefined) readBudget(ctx).documents = used;
      return snapshotMonthPage(ctx, { month: '2026-12', final: false, cursor });
    });
    // Mali reads her record and 2 visits; Nok's first visit tips the budget over.
    const cursor = await page(null, READ_BUDGET_DOCUMENTS - 4);
    expect(cursor).not.toBeNull();
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ partial: false, values: { servicesDone: 2 } });
    expect(await s.snapshot(s.nok, '2026-12')).toBeNull();
    expect(await page(cursor)).toBeNull();
    expect(await s.snapshot(s.nok, '2026-12')).toMatchObject({ partial: false, values: { servicesDone: 5 } });
  });

  it('defers a person whose budget was spent skipping an already final row', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.nok, at('2026-11-11'));
      const result = await monthMetrics(ctx, { staff: (await ctx.db.get(s.mali))!, month: '2026-11', settings: await metricSettings(ctx) });
      await upsertSnapshot(ctx, s.mali, '2026-11', result, true);
    });
    const cursor = await s.t.run(async ctx => {
      readBudget(ctx).documents = READ_BUDGET_DOCUMENTS - 3;
      return snapshotMonthPage(ctx, { month: '2026-11', final: true, cursor: null });
    });
    expect(cursor).not.toBeNull();
    expect(await s.snapshot(s.nok, '2026-11')).toBeNull();
    await s.t.run(ctx => snapshotMonthPage(ctx, { month: '2026-11', final: true, cursor }));
    expect(await s.snapshot(s.nok, '2026-11')).toMatchObject({ final: true, partial: false, values: { servicesDone: 1 } });
  });

  it("writes a call's first person as partial when the budget is already spent", async () => {
    const s = await setup();
    await s.t.run(ctx => s.visit(ctx, s.mali, at('2026-12-02')));
    const cursor = await s.t.run(async ctx => {
      readBudget(ctx).documents = READ_BUDGET_DOCUMENTS;
      return snapshotMonthPage(ctx, { month: '2026-12', final: false, cursor: null });
    });
    expect(cursor).not.toBeNull();
    expect(await s.snapshot(s.mali, '2026-12')).toMatchObject({ partial: true, values: { servicesDone: 0 } });
    expect(await s.snapshot(s.nok, '2026-12')).toBeNull();
  });
});

describe('month metrics from appointments', () => {
  const measure = (s: Awaited<ReturnType<typeof setup>>, bounds?: Parameters<typeof monthMetrics>[1]['bounds']) => s.t.run(async ctx =>
    monthMetrics(ctx, { staff: (await ctx.db.get(s.mali))!, month: '2026-11', settings: await metricSettings(ctx), bounds }));

  it('looks back for the same guest with the same person, and counts late cancels by the team', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-20'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-10'), { attendeeId: s.guestA, addOns: [] });
      await s.visit(ctx, s.nok, at('2026-11-01'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-08-01'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-12'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-20', '15:00'), { status: 'cancelled', paymentStatus: 'unpaid', cancelledAt: at('2026-11-20', '12:00'), cancelledBy: 'desk@example.com' });
      await s.visit(ctx, s.mali, at('2026-11-21', '15:00'), { status: 'cancelled', paymentStatus: 'unpaid', cancelledAt: at('2026-11-21', '12:00'), cancelledBy: 'guest' });
    });
    expect(await measure(s)).toEqual({ partial: false, values: { serviceSales: 200000, servicesDone: 2, addOnRate: 0, rebookRate: 5000, lateCancels: 1, monthsAtShop: 18, retailSales: 0, packagesSold: 0 } });
  });

  it("counts a rebook however many visits the guest had with others in between", async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-01'), { attendeeId: s.guestA });
      for (let day = 2; day <= 21; day++) await s.visit(ctx, s.nok, at(`2026-10-${String(day).padStart(2, '0')}`), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-10'), { attendeeId: s.guestA });
    });
    expect(await measure(s)).toMatchObject({ partial: false, values: { rebookRate: 10000 } });
  });

  it('sets partial beyond the caps and leaves undecided guests out of the rebook rate', async () => {
    const s = await setup();
    await s.t.run(async ctx => {
      await s.visit(ctx, s.mali, at('2026-10-01'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-10-25'), { attendeeId: s.guestX });
      await s.visit(ctx, s.mali, at('2026-10-28'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-10'), { attendeeId: s.guestA });
      await s.visit(ctx, s.mali, at('2026-11-12'), { attendeeId: s.guestB });
      await s.visit(ctx, s.mali, at('2026-11-14'));
    });
    expect(await measure(s)).toMatchObject({ partial: false, values: { servicesDone: 3, rebookRate: 10000 } });
    expect(await measure(s, { appointments: 2 })).toMatchObject({ partial: true, values: { servicesDone: 2 } });
    // Only Oct 28 and Oct 25 are read: Ben's rebook is found, Ann's window reaches past the cut.
    expect(await measure(s, { lookbackVisits: 2 })).toMatchObject({ partial: true, values: { servicesDone: 3, rebookRate: 10000 } });
    const cut = await measure(s, { appointments: 2 });
    await s.t.run(ctx => upsertSnapshot(ctx, s.mali, '2026-11', cut, false));
    expect(await s.snapshot(s.mali, '2026-11')).toMatchObject({ partial: true, final: false });
  });
});
