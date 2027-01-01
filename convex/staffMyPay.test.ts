// @vitest-environment edge-runtime
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import type { PlanChange } from './shared/staffPay/plans';
import type { PayProgramme } from './shared/staffPay/programme';
import { resortDateTime } from './shared/time';
import { commissionSetup, nextMonth, resetCommission } from './testing/staffCommission.test-support';

vi.setConfig({ testTimeout: 60_000 });
afterEach(resetCommission);
const { me, months } = api.services.pay;
const DEC = '2026-12', JAN = '2027-01';
const NO = 'My pay is not available.';

/** December with one sale by Bee (฿1,000 before VAT at 5%) and one by Mali, both with a salary and a login of their own. */
async function payDays() {
  const s = await commissionSetup();
  const plan = (staffId: Id<'staff'>, change: PlanChange, effectiveFrom = '2026-12-01') => s.t.run(ctx => ctx.db.insert('staffPayPlans', {
    staffId, effectiveFrom, recordedAt: Date.now() + 1, change, source: 'manual', reason: 'Opening terms', status: 'active', actor: 'owner@example.com',
  }));
  await plan(s.a, { salary: { kind: 'monthly', amount: 1_500_000 } });
  await plan(s.b, { salary: { kind: 'monthly', amount: 2_345_600 } });
  const save = async (change: (programme: PayProgramme) => Partial<PayProgramme>, reason: string) => {
    const current = await s.owner.query(api.services.pay.programme.current, {});
    if (!current.enabled) throw new Error('Staff pay is off');
    await s.owner.mutation(api.services.pay.programme.save, { expectedVersion: current.version, expectedInForce: current.inForceVersion,
      expectedScheduled: current.scheduled.map(row => row.version), reason, programme: { ...current.programme, ...change(current.programme) } });
  };
  await save(({ staffView }) => ({ staffView: { ...staffView, selfView: true } }), 'Show My pay');
  await save(() => ({ challenges: [{ id: 'dec', month: DEC, title: 'Do a service', metric: 'servicesDone', target: 1, amount: 100_000,
    who: { kind: 'people', staffIds: [s.a] }, mode: 'each' }] }), 'December challenge');
  const branch = (await s.t.run(ctx => ctx.db.query('branches').first()))!._id;
  /** A therapist's login: their own work only, no till. */
  const login = async (staffId: Id<'staff'>, name: string) => {
    const identity = { emailVerified: true, email: `${name}@example.com`, tokenIdentifier: `issuer|${name}` };
    await s.t.run(async ctx => {
      await ctx.db.insert('staffGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: 'cashier', branchIds: [branch],
        displayName: null, customerAccess: ['treat', 'noTill'], createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
      await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier: identity.tokenIdentifier });
    });
    return s.t.withIdentity(identity);
  };
  const bee = await login(s.a, 'bee'), mali = await login(s.b, 'mali');
  const sale = await s.walkIn(), other = await s.walkIn();
  await s.owner.mutation(api.pos.commands.updateLine.updateLine, { lineId: other.lineId, staffId: s.b });
  for (const { orderId } of [sale, other]) await s.pay(orderId);
  await s.drain();
  await s.t.run(async ctx => {
    for (const [staffId, servicesDone] of [[s.a, 1], [s.b, 1]] as const) {
      await ctx.db.insert('staffMonthMetrics', { staffId, month: DEC, final: true, partial: false, computedAt: nextMonth,
        values: { serviceSales: 0, servicesDone, addOnRate: 0, rebookRate: 0, lateCancels: 0, monthsAtShop: 1 } });
    }
  });
  const refund = (amount: number, idempotencyKey: string) => s.owner.mutation(api.pos.commands.refundLine.refundLine, {
    orderId: sale.orderId, lineId: sale.lineId, amount, method: 'cash', currency: 'THB', reason: 'Partial refund', idempotencyKey });
  const archive = (staffId: Id<'staff'>, at: number) => s.t.run(ctx => ctx.db.patch(staffId, { status: 'archived', archivedAt: at }));
  return { ...s, plan, bee, mali, sale, refund, archive };
}

type World = Awaited<ReturnType<typeof payDays>>;
const summary = (login: World['bee'], month?: string) => login.query(me.summary, month ? { month } : {});
/** Salary, commission and every line shown add up to the total shown. */
const addsUp = (view: Awaited<ReturnType<typeof summary>>) =>
  expect((view.month.salary.monthFigure ?? 0) + view.month.commissionTotal + view.payLines.reduce((sum, line) => sum + line.amount, 0)).toBe(view.month.paySoFar);

describe('My pay, this month and last month', () => {
  it('opens on last month until it is paid, then on this one, and on no other month', async () => {
    const s = await payDays();
    // In December there is no November to look at: nobody was paid by this system then.
    expect(await summary(s.bee)).toMatchObject({ months: [{ month: DEC, status: 'open' }], month: { month: DEC } });
    vi.setSystemTime(nextMonth);
    const open = await summary(s.bee);
    expect(open).toMatchObject({ months: [{ month: DEC, status: 'open' }, { month: JAN, status: 'open' }], month: { month: DEC, status: 'open' }, rates: null, challenge: [], leaderboard: null });
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    expect((await summary(s.bee)).month).toMatchObject({ month: DEC, status: 'closed', closedAt: nextMonth, paySoFar: 1_605_000 });
    await s.owner.mutation(months.markPaid, { month: DEC, expectedRevision: 1 });
    expect(await summary(s.bee)).toMatchObject({ months: [{ month: DEC, status: 'paid' }, { month: JAN, status: 'open' }], month: { month: JAN }, rates: { groupId: 'junior' } });
    expect((await summary(s.bee, DEC)).month).toMatchObject({ month: DEC, status: 'paid', paidAt: nextMonth, paySoFar: 1_605_000 });
    for (const month of ['2026-11', '2027-02', 'last', '']) {
      await expect(s.bee.query(me.summary, { month }), month).rejects.toThrow('Choose this month or the one before.');
      await expect(s.bee.query(me.lines, { month, saleType: 'service' }), month).rejects.toThrow('Choose this month or the one before.');
    }
  });

  it('shows the same total as the owner sees while last month is open, and lists what closing adds', async () => {
    const s = await payDays();
    await s.plan(s.a, { floor: 1_700_000 });
    vi.setSystemTime(nextMonth);
    const view = await summary(s.bee);
    addsUp(view);
    expect(view.payLines).toEqual([
      { id: 'top-up', kind: 'top_up', label: 'Top-up to guaranteed minimum', amount: 195_000, atClose: true },
      { id: 'dec', kind: 'bonus', label: 'Do a service', amount: 100_000, atClose: true },
    ]);
    const report = await s.owner.query(months.report, { month: DEC });
    expect(report.enabled && report.people.find(p => p.staffId === s.a)?.total).toBe(view.month.paySoFar);
  });

  it('shows a closed month as it was closed, whatever changes afterwards', async () => {
    const s = await payDays();
    await s.owner.mutation(months.addAdjustment, { staffId: s.a, month: DEC, amount: 25_000, label: 'Sunday cover', reason: 'Extra shift' });
    vi.setSystemTime(nextMonth);
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    const closed = await summary(s.bee, DEC), closedLines = await s.bee.query(me.lines, { month: DEC, saleType: 'service' });
    addsUp(closed);
    expect(closed.month).toMatchObject({ commission: { service: 5_000 }, commissionTotal: 5_000, bonus: 100_000, adjustments: 25_000, paySoFar: 1_630_000 });
    // New terms from before the month, and money given back on a December bill.
    await s.plan(s.a, { salary: { kind: 'monthly', amount: 9_000_000 }, group: { groupId: 'senior' } });
    await s.refund(53_500, 'after-close');
    await s.drain();
    expect(await summary(s.bee, DEC)).toEqual(closed);
    expect(await s.bee.query(me.lines, { month: DEC, saleType: 'service' })).toEqual(closedLines);
    expect(JSON.stringify([closed, closedLines])).not.toMatch(/Extra shift|owner@example.com|2345600|Mali/);
  });

  it('shows day pay once the owner has added it, without the reason, and only to the person themselves', async () => {
    const s = await payDays();
    await s.plan(s.b, { salary: { kind: 'daily', amount: 60_000 } });
    vi.setSystemTime(nextMonth);
    expect((await summary(s.mali)).payLines).toEqual([]);
    await s.owner.mutation(months.addDayPayLine, { staffId: s.b, month: DEC, stretches: [{ from: '2026-12-01', unit: 'day', rate: 60_000, quantity: 1650 }] });
    const view = await summary(s.mali);
    addsUp(view);
    expect(view.payLines).toEqual([{ id: expect.any(String), kind: 'adjustment', label: 'Day pay · 16.5 days', amount: 990_000, origin: 'roster' }]);
    expect(view.month.salary).toEqual({ kind: 'daily', amount: 60_000, monthFigure: null });
    expect((await summary(s.bee)).payLines).toMatchObject([{ kind: 'bonus' }]);
  });

  it('is paid for the person once they are ticked, before the others are', async () => {
    const s = await payDays();
    vi.setSystemTime(nextMonth);
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    await s.owner.mutation(months.markPersonPaid, { month: DEC, staffId: s.a, closedAt: nextMonth });
    expect(await summary(s.bee)).toMatchObject({ months: [{ month: DEC, status: 'paid' }, { month: JAN, status: 'open' }], month: { month: JAN } });
    expect((await summary(s.bee, DEC)).month).toMatchObject({ status: 'paid', paidAt: nextMonth });
    expect((await summary(s.mali)).month).toMatchObject({ month: DEC, status: 'closed' });
  });

  it('says which month a correction belongs to', async () => {
    const s = await payDays();
    vi.setSystemTime(nextMonth);
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    await s.refund(53_500, 'after-close');
    await s.drain();
    expect((await s.bee.query(me.lines, { month: JAN, saleType: 'service' })).lines).toMatchObject([{ day: '2027-01-10', from: DEC, amount: -2_500 }]);
    expect((await s.bee.query(me.lines, { month: DEC, saleType: 'service' })).lines.map(line => Object.keys(line).sort()))
      .toEqual([['amount', 'base', 'day', 'id', 'label', 'rate', 'ref']]);
  });

  it('gives both dates when the treatment and its payment fall in different months', async () => {
    const s = await payDays();
    const visit = await s.visit({ start: resortDateTime('2026-12-30', '14:00'), status: 'completed', paymentStatus: 'paid', paidAt: resortDateTime('2027-01-02', '10:00') });
    vi.setSystemTime(resortDateTime('2027-01-02', '10:00'));
    await s.sync(`appointment:${visit}`);
    // The month is the payment's, as before.
    expect((await s.bee.query(me.lines, { month: JAN, saleType: 'service' })).lines).toMatchObject([{ day: '2027-01-02', treated: '2026-12-30', counted: '2027-01-02', amount: 5_000 }]);
    expect((await s.bee.query(me.lines, { month: DEC, saleType: 'service' })).lines).toHaveLength(1);
    const owners = await s.owner.query(api.services.pay.commission.personLines, { staffId: s.a, month: JAN, saleType: 'service' });
    expect(owners.enabled && owners.lines).toMatchObject([{ treated: '2026-12-30', counted: '2027-01-02' }]);
  });
});

describe('My pay after someone left', () => {
  const LEFT = resortDateTime('2027-01-02', '09:00');

  it('stays open until their last month is paid, on their own rows only', async () => {
    const s = await payDays();
    vi.setSystemTime(LEFT);
    // Their salary ended with the year, so December is their last month.
    await s.plan(s.a, { salary: { kind: 'none', amount: 0 } }, '2027-01-01');
    await s.archive(s.a, LEFT);
    vi.setSystemTime(nextMonth);
    expect(await s.bee.query(me.available, {})).toBe(true);
    const open = await summary(s.bee);
    addsUp(open);
    expect(open).toMatchObject({ staffId: s.a, months: [{ month: DEC }], month: { month: DEC, paySoFar: 1_605_000 }, level: null, rates: null, challenge: [], leaderboard: null });
    await expect(summary(s.bee, JAN)).rejects.toThrow('Choose this month or the one before.');
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    expect((await summary(s.bee)).month).toMatchObject({ status: 'closed', paySoFar: 1_605_000 });
    const lines = await s.bee.query(me.lines, { month: DEC, saleType: 'service' });
    expect(lines.lines).toHaveLength(1);
    expect(JSON.stringify([open, lines])).not.toMatch(/2345600|Mali/);
    await s.owner.mutation(months.markPaid, { month: DEC, expectedRevision: 1 });
    expect(await s.bee.query(me.available, {})).toBe(false);
    await expect(summary(s.bee)).rejects.toThrow(NO);
    await expect(s.bee.query(me.lines, { month: DEC, saleType: 'service' })).rejects.toThrow(NO);
  });

  it('counts the days they were paid for in the month they left as their last month', async () => {
    const s = await payDays();
    vi.setSystemTime(LEFT);
    await s.archive(s.a, LEFT);
    vi.setSystemTime(resortDateTime('2027-02-01', '09:00'));
    await s.owner.mutation(months.close, { month: DEC, expectedRevision: 0 });
    await s.owner.mutation(months.markPaid, { month: DEC, expectedRevision: 1 });
    // Two days of January at ฿15,000 are still owed.
    expect(await summary(s.bee)).toMatchObject({ months: [{ month: DEC, status: 'paid' }, { month: JAN, status: 'open' }], month: { month: JAN, paySoFar: 96_774 } });
  });

  it('ends after 60 days at the latest, and as soon as the login itself is closed', async () => {
    const s = await payDays();
    vi.setSystemTime(LEFT);
    await s.archive(s.a, LEFT);
    vi.setSystemTime(LEFT + 60 * 86_400_000 - 1);
    expect(await s.bee.query(me.available, {})).toBe(true);
    vi.setSystemTime(LEFT + 60 * 86_400_000);
    expect(await s.bee.query(me.available, {})).toBe(false);
    await expect(summary(s.bee)).rejects.toThrow(NO);
    vi.setSystemTime(nextMonth);
    expect(await s.bee.query(me.available, {})).toBe(true);
    await s.t.run(async ctx => {
      const grant = await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'bee@example.com')).unique();
      await ctx.db.delete(grant!._id);
    });
    expect(await s.bee.query(me.available, {})).toBe(false);
    await expect(summary(s.bee)).rejects.toThrow(NO);
  });

  it('gives nothing to someone who left before there was a date, or with nothing to be paid', async () => {
    const s = await payDays();
    vi.setSystemTime(nextMonth);
    await s.t.run(ctx => ctx.db.patch(s.a, { status: 'archived', archivedAt: undefined }));
    expect(await s.bee.query(me.available, {})).toBe(false);
    await s.archive(s.c, LEFT);
    await s.t.run(async ctx => {
      const link = await ctx.db.query('serviceStaffIdentities').withIndex('by_staffId', q => q.eq('staffId', s.b)).unique();
      await ctx.db.patch(link!._id, { staffId: s.c });
    });
    expect(await s.mali.query(me.available, {})).toBe(false);
  });

  it('opens nothing else: no other person, calendar, roster, booking or own visit list', async () => {
    const s = await payDays();
    await s.visit({ start: nextMonth + 3_600_000 });
    vi.setSystemTime(LEFT);
    const seen = { from: LEFT, to: LEFT + 86_400_000 };
    const others = () => [
      s.bee.query(months.report, { month: DEC }),
      s.bee.query(months.exportRows, { month: DEC }),
      s.bee.query(api.services.pay.profile.profile, { staffId: s.a }),
      s.bee.query(api.services.pay.commission.personLines, { staffId: s.b, month: DEC }),
      s.bee.query(api.services.pay.plans.forStaff, { staffId: s.b }),
      s.bee.query(api.services.admin.listSchedule, seen),
      s.bee.query(api.services.admin.listStaff, {}),
      s.bee.query(api.services.roster.getWeek, { weekStart: '2026-12-28' }),
      s.bee.query(api.bookings.admin.searchBookings, { query: 'Guest' }),
    ];
    const refused = async () => (await Promise.allSettled(others())).map(result => result.status);
    const before = await refused();
    expect(new Set(before)).toEqual(new Set(['rejected']));
    expect(await s.bee.query(api.services.intake.listAssignedFulfillment, {})).toHaveLength(1);
    await s.archive(s.a, LEFT);
    expect(await s.bee.query(me.available, {})).toBe(true);
    expect(await refused()).toEqual(before);
    expect(await s.bee.query(api.services.intake.listAssignedFulfillment, {})).toBeNull();
  });
});
