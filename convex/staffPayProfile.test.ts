// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import schema from './schema';
import type { PlanChange } from './shared/staffPay/plans';
import { PAY_DEFAULTS, SALE_TYPES, type PayProgramme, type SaleType } from './shared/staffPay/programme';
import { resortDateTime } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const at = (date: string, time = '12:00') => resortDateTime(date, time);
/** My pay opens on last month until it is paid: these read December, the month so far. */
const DEC = { month: '2026-12' };
const none = { kind: 'none' } as const;
const pct = (bps: number) => ({ kind: 'percent', bps }) as const;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at('2026-12-16'));
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const PROGRAMME: PayProgramme = {
  ...PAY_DEFAULTS,
  groups: [
    ...PAY_DEFAULTS.groups,
    { id: 'therapist', name: 'Therapist rates', rates: { service: pct(1000), product: pct(1000), package: pct(500), session: { kind: 'fixed', amount: 10_000 }, stayAddon: none },
      overrides: [{ saleType: 'service', scope: 'item', refId: 'ritual', label: 'Signature ritual', rate: { kind: 'fixed', amount: 35_000 } }] },
    { id: 'senior', name: 'Senior rates', rates: { service: pct(1200), product: pct(1000), package: pct(500), session: { kind: 'fixed', amount: 12_000 }, stayAddon: none }, overrides: [] },
  ],
  levels: [
    { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'therapist' },
    { id: 'senior', name: 'Senior', metal: 'gold', salary: 1_812_345, groupId: 'senior' },
  ],
  rules: [{ id: 'up', kind: 'up', fromLevelId: 'therapist', toLevelId: 'senior', match: 'all', months: 3,
    conditions: [{ metric: 'rebookRate', op: 'gte', value: 4_000 }], groupChange: 'auto' }],
  challenges: [{ id: 'dec', month: '2026-12', title: 'Sell 5 packages', metric: 'packagesSold', target: 5, amount: 100_000,
    who: { kind: 'everyone' }, mode: 'each' }],
  staffView: { selfView: true, leaderboard: 'top3', leaderboardMetric: 'rebookRate' },
};

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  const invite = async (email: string, role: 'manager' | 'cashier') => {
    await owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email, role, branchIds: [branchId] });
    const who = t.withIdentity({ emailVerified: true, email, tokenIdentifier: `issuer|${email}` });
    await who.mutation(api.auth.staffAccess.claimInvite, {});
    return who;
  };
  const manager = await invite('manager@example.com', 'manager');
  const kanyaLogin = await invite('kanya@example.com', 'cashier');
  const yingLogin = await invite('ying@example.com', 'cashier');

  let version = 0;
  const setProgramme = (programme: PayProgramme) => t.run(ctx => ctx.db.insert('payProgrammeVersions', {
    version: ++version, programme, effectiveAt: Date.now() - 1, effectiveFrom: '2020-01-01', status: 'active', changes: [],
    money: false, savedAt: Date.now() - 1, savedByEmail: 'owner@example.com',
  }));
  await setProgramme(PROGRAMME);

  const addStaff = (name: string, fields: Partial<Doc<'staff'>> = {}) => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', status: 'active', workingHours: [], breaks: [],
    createdAt: at('2025-03-03'), updatedAt: at('2025-03-03'), hireDate: '2025-03-03', ...fields,
  }));
  const plan = (staffId: Id<'staff'>, effectiveFrom: string, change: PlanChange, extra: Partial<Doc<'staffPayPlans'>> = {}) =>
    t.run(ctx => ctx.db.insert('staffPayPlans', {
      staffId, effectiveFrom, recordedAt: Date.now(), change, source: 'manual', reason: 'Set up', status: 'active', actor: 'owner@example.com', ...extra,
    }));
  const entry = (staffId: Id<'staff'>, saleType: SaleType, amount: number, date: string, extra: Partial<Doc<'commissionEntries'>> = {}) =>
    t.run(ctx => ctx.db.insert('commissionEntries', {
      staffId, month: date.slice(0, 7), saleType, sourceKey: `test:${Math.random()}`, label: 'Thai massage · 90 min',
      base: amount * 10, units: 1, amount, rate: pct(1000), rateScope: 'group', planRate: pct(1000), planScope: 'group',
      groupId: 'therapist', programmeVersion: 1, shareBps: 10_000, reason: 'paid', eventAt: at(date), paidAt: at(date), createdAt: at(date), ...extra,
    }));
  const link = (staffId: Id<'staff'>, email: string) => owner.mutation(api.services.intake.setFulfillmentAccount, { staffId, email });

  const kanya = await addStaff('Kanya Srisuk');
  const ying = await addStaff('Ying Panya');
  await plan(kanya, '2025-06-01', { levelId: 'therapist', group: { follow: 'level' }, salary: { kind: 'monthly', amount: 1_500_000 } });
  await plan(ying, '2025-06-01', { levelId: 'therapist', group: { groupId: 'senior' }, salary: { kind: 'monthly', amount: 2_345_600 } });

  // Kanya: December 28,000 + 6,900 (+ a refund that takes 1,000 back); November 16,000 by the 16th and 9,000 after.
  await entry(kanya, 'service', 28_000, '2026-12-16');
  await entry(kanya, 'product', 6_900, '2026-12-15');
  await entry(kanya, 'service', -1_000, '2026-12-16', { base: -10_000, units: 0, reason: 'refund' });
  await entry(kanya, 'service', 16_000, '2026-11-10');
  await entry(kanya, 'service', 9_000, '2026-11-20');
  // Ying: amounts that must never reach Kanya.
  await entry(ying, 'service', 777_123, '2026-12-14');
  await entry(ying, 'package', 55_432, '2026-11-14');

  const metric = (staffId: Id<'staff'>, month: string, rebookRate: number, serviceSales: number) => t.run(ctx => ctx.db.insert('staffMonthMetrics', {
    staffId, month, values: { serviceSales, servicesDone: 12, addOnRate: 2_000, rebookRate, lateCancels: 0, monthsAtShop: 20, packagesSold: 2 },
    final: month < '2026-12', partial: false, computedAt: Date.now(),
  }));
  await metric(kanya, '2026-12', 3_700, 6_666_601);
  await metric(ying, '2026-12', 4_800, 9_999_901);

  return { t, owner, manager, kanyaLogin, yingLogin, kanya, ying, plan, entry, link, setProgramme, branchId };
}

describe('staff profile (owner)', () => {
  it('is owner only, and empty while staff pay is off', async () => {
    const s = await setup();
    await expect(s.manager.query(api.services.pay.profile.profile, { staffId: s.kanya })).rejects.toThrow();
    await expect(s.kanyaLogin.query(api.services.pay.profile.profile, { staffId: s.kanya })).rejects.toThrow();
    await expect(s.t.query(api.services.pay.profile.profile, { staffId: s.kanya })).rejects.toThrow();
    await expect(s.manager.query(api.services.pay.profile.history, { staffId: s.kanya })).rejects.toThrow();
    vi.stubEnv('STAFF_PAY_ENABLED', 'false');
    expect(await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya })).toEqual({ enabled: false });
    expect(await s.owner.query(api.services.pay.profile.history, { staffId: s.kanya })).toEqual({ enabled: false });
  });

  it('totals the ledger, prorates nothing for a full month, and draws this month and last month by day', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    const view = await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya });
    if (!view.enabled || !view.found) throw new Error('expected a profile');
    expect(view.header).toMatchObject({ name: 'Kanya Srisuk', hireDate: '2025-03-03', tenureText: '1 yr 9 mo', loginEmail: 'kanya@example.com' });
    expect(view.business).toBeTruthy();
    expect(view.month).toMatchObject({
      month: '2026-12',
      salary: { kind: 'monthly', amount: 1_500_000, monthFigure: 1_500_000 },
      commission: { service: 27_000, product: 6_900, package: 0, session: 0, stayAddon: 0 },
      commissionTotal: 33_900,
      paySoFar: 1_533_900,
      lastMonthSamePoint: 16_000,
    });
    expect(view.month.challenge).toMatchObject([{ id: 'dec', mode: 'each', target: 5, amount: 100_000 }]);
    expect(view.lastMonth).toEqual({ month: '2026-11', total: 1_525_000, status: 'open' });
    expect(view.daily).toHaveLength(30 + 16);
    expect(view.daily[45]).toEqual({ date: '2026-12-16', parts: [27_000, 0, 0, 0, 0] });
    expect(view.daily.reduce((sum, day) => sum + day.parts.reduce((a, b) => a + b, 0), 0)).toBe(33_900 + 25_000);
    expect(view.subtitles.service).toBe('1 treatment · ฿2,700 after discounts');
    expect(view.subtitles.package).toBe('None this month');
    expect(view.rates).toMatchObject({ groupId: 'therapist', groupName: 'Therapist rates', rates: { service: pct(1000) },
      overrides: [{ saleType: 'service', label: 'Signature ritual', rate: { kind: 'fixed', amount: 35_000 } }] });
    expect(view.level).toMatchObject({ current: { id: 'therapist', name: 'Therapist', metal: 'silver' }, since: '2025-06-01', heldIndex: 0,
      next: { id: 'senior' }, monthsNeeded: 3, conditions: [{ id: 'rebookRate', op: 'gte', target: 4_000 }] });
    expect(view.level.ladder).toEqual([{ id: 'therapist', name: 'Therapist', metal: 'silver' }, { id: 'senior', name: 'Senior', metal: 'gold' }]);

    // Last month follows payMonths: closed = owed, paid = paid.
    await s.t.run(ctx => ctx.db.insert('payMonths', { month: '2026-11', status: 'closed', revision: 1 }));
    expect((await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya }) as { lastMonth: { status: string } }).lastMonth.status).toBe('closed');

    // No login: null; personLines (the bill table) matches the totals.
    const ying = await s.owner.query(api.services.pay.profile.profile, { staffId: s.ying });
    expect(ying.enabled && ying.found && ying.header.loginEmail).toBeNull();
    const lines = await s.owner.query(api.services.pay.commission.personLines, { staffId: s.kanya, month: '2026-12', saleType: 'service' });
    expect(lines.enabled && lines.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(27_000);
  });

  it('draws days that add up to the month and to last month at the same day, whenever an entry was written', async () => {
    const s = await setup();
    // A seller put right today on a bill paid on 20 November counts in November; November's own refund, closed by then, in December.
    await s.entry(s.kanya, 'product', 4_321, '2026-11-20', { eventAt: at('2026-12-16'), createdAt: at('2026-12-16'), reason: 'seller_change' });
    await s.entry(s.kanya, 'product', -1_234, '2026-12-03', { eventAt: at('2026-11-12'), paidAt: at('2026-11-02'), reason: 'refund' });
    const view = await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya });
    if (!view.enabled || !view.found) throw new Error('expected a profile');
    const sum = (from: string, to: string) => view.daily.filter(day => day.date >= from && day.date <= to).flatMap(day => day.parts).reduce((a, b) => a + b, 0);
    expect(sum('2026-12-01', '2026-12-16')).toBe(view.month.commissionTotal);
    expect(view.month.commissionTotal).toBe(33_900 - 1_234);
    expect(sum('2026-11-01', '2026-11-16')).toBe(view.month.lastMonthSamePoint);
    expect(sum('2026-11-01', '2026-11-30')).toBe(25_000 + 4_321);
    expect(view.daily.find(day => day.date === '2026-12-03')!.parts[1]).toBe(-1_234);
    expect(view.daily.find(day => day.date === '2026-11-20')!.parts[1]).toBe(4_321);
  });

  it('shows the month salary and total Pay › Month shows, with bonuses and deductions, and a closed last month as stored', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    await s.link(s.ying, 'ying@example.com');
    const months = api.services.pay.months;
    const monthRow = async (month: string, staffId: Id<'staff'>) => {
      const report = await s.owner.query(months.report, { month });
      if (!report.enabled) throw new Error('Staff pay is off');
      return report.people.find(person => person.staffId === staffId)!;
    };
    const views = async () => {
      const profile = await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya });
      if (!profile.enabled || !profile.found) throw new Error('expected a profile');
      return { profile, mine: await s.kanyaLogin.query(api.services.pay.me.summary, DEC) };
    };
    // A raise on the 16th (15 days at ฿15,000 and 16 at ฿18,600 of 31) and a bonus by hand; Ying has one too.
    await s.plan(s.kanya, '2026-12-16', { salary: { kind: 'monthly', amount: 1_860_000 } });
    await s.owner.mutation(months.addAdjustment, { staffId: s.kanya, month: '2026-12', amount: 50_000, label: 'Sunday cover', reason: 'Extra shift' });
    await s.owner.mutation(months.addAdjustment, { staffId: s.ying, month: '2026-12', amount: 43_210, label: 'Private thanks', reason: 'Owner only' });

    const december = await monthRow('2026-12', s.kanya);
    expect(december).toMatchObject({ salary: { kind: 'monthly', amount: 1_860_000, monthFigure: 1_685_806 }, adjustments: 50_000, total: 1_769_706 });
    const { profile, mine } = await views();
    for (const month of [profile.month, mine.month]) {
      expect(month).toMatchObject({ salary: december.salary, bonus: 0, topUp: 0, adjustments: 50_000, paySoFar: december.total });
    }
    expect(profile.payLines).toEqual([{ id: expect.any(String), kind: 'adjustment', label: 'Sunday cover', amount: 50_000, reason: 'Extra shift' }]);
    expect(mine.payLines).toEqual([{ id: profile.payLines[0]!.id, kind: 'adjustment', label: 'Sunday cover', amount: 50_000 }]);
    expect(JSON.stringify(mine)).not.toMatch(/Private thanks|43210|Owner only|Extra shift|owner@example.com/);

    // Last month while open matches the report; once closed it is read as stored, whatever changes later.
    const november = await monthRow('2026-11', s.kanya);
    expect(profile.lastMonth).toEqual({ month: '2026-11', total: november.total, status: 'open' });
    await s.owner.mutation(months.close, { month: '2026-11', expectedRevision: 0 });
    await s.plan(s.kanya, '2026-11-01', { salary: { kind: 'monthly', amount: 9_000_000 } });
    const later = await views();
    expect(later.profile.lastMonth).toEqual({ month: '2026-11', total: 1_525_000, status: 'closed' });
    expect((await s.kanyaLogin.query(api.services.pay.me.summary, { month: '2026-11' })).month).toMatchObject({ month: '2026-11', paySoFar: 1_525_000, status: 'closed' });

    // A leaver's profile shows the salary the report pays: through the archive day.
    await s.t.run(ctx => ctx.db.patch(s.ying, { status: 'archived', archivedAt: at('2026-12-10', '18:00') }));
    const ying = await s.owner.query(api.services.pay.profile.profile, { staffId: s.ying });
    if (!ying.enabled || !ying.found) throw new Error('expected a profile');
    const yingRow = await monthRow('2026-12', s.ying);
    expect(yingRow.salary.monthFigure).toBe(756_645);
    expect(ying.month).toMatchObject({ salary: yingRow.salary, paySoFar: yingRow.total });
  });

  it('merges plan changes, decided requests and the hire date in its history', async () => {
    const s = await setup();
    await s.plan(s.kanya, '2026-03-01', { salary: { kind: 'monthly', amount: 1_600_000 } }, { reason: 'Yearly review' });
    await s.t.run(ctx => ctx.db.insert('payChangeRequests', {
      staffId: s.kanya, kind: 'level_up', ruleId: 'up', fromLevelId: 'therapist', toLevelId: 'senior', effectiveFrom: '2026-10-01',
      months: [{ month: '2026-07', values: {}, met: true }, { month: '2026-08', values: {}, met: true }],
      groupChange: 'ask', applied: false, salary: null, status: 'declined',
      decision: { reason: 'Not yet', by: 'owner@example.com', at: at('2026-09-04') }, programmeVersion: 1, createdAt: at('2026-09-03'),
    }));
    const history = await s.owner.query(api.services.pay.profile.history, { staffId: s.kanya });
    if (!history.enabled) throw new Error('expected history');
    expect(history.rows.map(row => [row.date, row.what])).toEqual([
      ['2026-09-04', 'Level-up Therapist → Senior declined'],
      ['2026-03-01', 'Salary ฿15,000 → ฿16,000'],
      ['2025-06-01', 'Level set to Therapist'],
      ['2025-06-01', 'Commission group No commission → Therapist rates'],
      ['2025-06-01', 'Salary set to ฿15,000'],
      ['2025-03-03', 'Started as Therapist'],
    ]);
    expect(history.rows[0]!.why).toBe('Rule met in Jul and Aug · declined by owner@example.com');
    await s.plan(s.kanya, '2027-01-01', { salary: { kind: 'monthly', amount: 1_800_000 } });
    const next = await s.owner.query(api.services.pay.profile.history, { staffId: s.kanya });
    expect(next.enabled && next.rows.filter(row => row.scheduled).map(row => row.what)).toEqual(['Salary ฿16,000 → ฿18,000']);
  });

  it('names the receipt that sold a visit on its commission lines: linked, checked out, or none yet', async () => {
    const s = await setup();
    const serviceId = await s.t.run(ctx => ctx.db.insert('services', {
      slug: 'thai', name: 'Thai massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15,
      price: 280_000, currency: 'THB', staffIds: [s.kanya], status: 'active', createdAt: 0, updatedAt: 0,
    }));
    const visit = (code: string) => s.t.run(ctx => insertFixture(ctx, 'appointments', {
      serviceId, staffId: s.kanya, start: at('2026-12-12'), end: at('2026-12-12', '13:00'), blockedUntil: at('2026-12-12', '13:15'),
      guestName: 'Ann', guestPhone: '', source: 'admin', status: 'completed', paymentStatus: 'paid', price: 280_000,
      currency: 'THB', confirmationCode: code, accessToken: 'test', createdAt: at('2026-12-12', '09:00'),
    }));
    const bill = async (status: Doc<'orders'>['status'], receiptNumber: number, line: Partial<Doc<'orderLines'>>) => s.t.run(async ctx => {
      const orderId = await insertFixture(ctx, 'orders', { status, receiptNumber, hasItems: true, itemCount: 1, total: 280_000,
        currency: 'THB', revision: 1, createdBy: 'test', createdAt: 0, updatedAt: 0 });
      const lineId = await insertFixture(ctx, 'orderLines', { orderId, kind: 'appointment', name: 'Thai massage', qty: 1, unitPrice: 280_000,
        currency: 'THB', createdAt: 0, ...line });
      return { orderId, lineId };
    });
    const [checkedOut, linked, unbilled] = [await visit('SPA1'), await visit('SPA2'), await visit('SPA3')];
    // Checked out on a bill that was voided, then on a new one.
    const paid = await bill('paid', 1201, { appointmentId: checkedOut });
    await bill('void', 1200, { appointmentId: checkedOut });
    // Linked to a receipt that sold it as a walk-in service.
    const walkIn = await bill('paid', 1202, { kind: 'service', serviceId });
    await s.t.run(ctx => ctx.db.insert('orderLineLinks', { ...walkIn, kind: 'appointment', appointmentId: linked, amount: 280_000, currency: 'THB',
      status: 'active', effectiveAt: 0, reason: 'Linked', linkedAt: 0, linkedBy: 'test', sequence: 1 }));
    for (const appointmentId of [checkedOut, linked, unbilled]) await s.entry(s.kanya, 'service', 28_000, '2026-12-12', { appointmentId });

    const result = await s.owner.query(api.services.pay.commission.personLines, { staffId: s.kanya, month: '2026-12', saleType: 'service' });
    if (!result.enabled) throw new Error('expected lines');
    expect(result.lines.filter(line => line.appointmentId).map(line => [line.confirmationCode, line.receiptNumber, line.orderId]).sort()).toEqual([
      ['SPA1', 1201, paid.orderId], ['SPA2', 1202, walkIn.orderId], ['SPA3', undefined, undefined],
    ]);
  });

  it('says last month is still being checked until the 3rd, on the profile and My pay', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    const settling = async () => {
      const view = await s.owner.query(api.services.pay.profile.profile, { staffId: s.kanya });
      if (!view.enabled || !view.found) throw new Error('expected a profile');
      const mine = await s.kanyaLogin.query(api.services.pay.me.summary, DEC);
      expect(mine.level?.settling).toBe(view.level.settling);
      return view.level.settling;
    };
    expect(await settling()).toBe(false);
    vi.setSystemTime(at('2027-01-02'));
    expect(await settling()).toBe(true);
    vi.setSystemTime(at('2027-01-03'));
    expect(await settling()).toBe(false);
  });
});

describe('My pay', () => {
  it('tells anyone whether the page exists: only the staff pay switch', async () => {
    const s = await setup();
    expect(await s.t.query(api.services.pay.me.enabled, {})).toBe(true);
    vi.stubEnv('STAFF_PAY_ENABLED', 'false');
    expect(await s.t.query(api.services.pay.me.enabled, {})).toBe(false);
  });

  it('is unavailable for an unlinked login, with self-view off, or with staff pay off', async () => {
    const s = await setup();
    expect(await s.kanyaLogin.query(api.services.pay.me.available, {})).toBe(false);
    await expect(s.kanyaLogin.query(api.services.pay.me.summary, {})).rejects.toThrow('My pay is not available.');
    await expect(s.kanyaLogin.query(api.services.pay.me.lines, { ...DEC, saleType: 'service' })).rejects.toThrow('My pay is not available.');
    await s.link(s.kanya, 'kanya@example.com');
    expect(await s.kanyaLogin.query(api.services.pay.me.available, {})).toBe(true);
    // The owner has no linked staff record.
    expect(await s.owner.query(api.services.pay.me.available, {})).toBe(false);
    await expect(s.t.query(api.services.pay.me.available, {})).rejects.toThrow();
    vi.stubEnv('STAFF_PAY_ENABLED', 'false');
    expect(await s.kanyaLogin.query(api.services.pay.me.available, {})).toBe(false);
    vi.stubEnv('STAFF_PAY_ENABLED', 'true');
    await s.setProgramme({ ...PROGRAMME, staffView: { ...PROGRAMME.staffView, selfView: false } });
    expect(await s.kanyaLogin.query(api.services.pay.me.available, {})).toBe(false);
    await expect(s.kanyaLogin.query(api.services.pay.me.summary, {})).rejects.toThrow('My pay is not available.');
  });

  it('shows two linked people only their own pay, rates and lines', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    await s.link(s.ying, 'ying@example.com');
    const kanya = await s.kanyaLogin.query(api.services.pay.me.summary, DEC);
    expect(kanya).toMatchObject({
      staffId: s.kanya, name: 'Kanya Srisuk', celebrate: null,
      month: { commissionTotal: 33_900, paySoFar: 1_533_900, salary: { monthFigure: 1_500_000 }, subtitles: { service: '1 treatment · ฿2,700 after discounts' } },
      months: [{ month: '2026-11', status: 'open' }, { month: '2026-12', status: 'open' }],
      rates: { groupId: 'therapist' },
      level: { current: { id: 'therapist' }, conditions: [{ id: 'rebookRate', info: 'Guests you treated this month who had also seen you in the last 60 days.' }] },
    });
    const kanyaLines = await Promise.all(SALE_TYPES.map(saleType => s.kanyaLogin.query(api.services.pay.me.lines, { ...DEC, saleType })));
    const ying = await s.yingLogin.query(api.services.pay.me.summary, DEC);
    expect(ying).toMatchObject({ staffId: s.ying, month: { commissionTotal: 777_123 }, rates: { groupId: 'senior' } });

    const seenByKanya = JSON.stringify([kanya, kanyaLines]);
    for (const secret of ['777123', '55432', '2345600', 'Senior rates', '1812345', '9999901', s.ying]) {
      expect(seenByKanya, secret).not.toContain(secret);
    }
    const seenByYing = JSON.stringify(ying);
    for (const secret of ['33900', '1500000', 'Therapist rates', 'Signature ritual', '6666601', s.kanya]) {
      expect(seenByYing, secret).not.toContain(secret);
    }
  });

  it('lists own lines with the bill or appointment code and no guest names', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    const serviceId = await s.t.run(ctx => ctx.db.insert('services', {
      slug: 'thai', name: 'Thai massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15,
      price: 280_000, currency: 'THB', staffIds: [s.kanya], status: 'active', createdAt: 0, updatedAt: 0,
    }));
    const appointmentId = await s.t.run(ctx => insertFixture(ctx, 'appointments', {
      serviceId, staffId: s.kanya, start: at('2026-12-12'), end: at('2026-12-12', '13:00'), blockedUntil: at('2026-12-12', '13:15'),
      guestName: 'Somchai Wongsa', guestPhone: '0812345678', source: 'admin', status: 'completed', paymentStatus: 'paid', price: 280_000,
      currency: 'THB', confirmationCode: 'SPA42', accessToken: 'test', createdAt: at('2026-12-12', '09:00'),
    }));
    await s.entry(s.kanya, 'service', 28_000, '2026-12-12', { appointmentId, label: 'Thai massage' });
    const { lines } = await s.kanyaLogin.query(api.services.pay.me.lines, { ...DEC, saleType: 'service' });
    expect(lines.map(line => Object.keys(line).sort())).toEqual(lines.map(() => ['amount', 'base', 'day', 'id', 'label', 'rate', 'ref']));
    expect(lines.find(line => line.ref === 'SPA42')).toMatchObject({ day: '2026-12-12', label: 'Thai massage', amount: 28_000, rate: pct(1000) });
    expect(JSON.stringify(lines)).not.toMatch(/Somchai|0812345678/);
  });

  it('ranks the leaderboard without money in every mode', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    const top3 = (await s.kanyaLogin.query(api.services.pay.me.summary, DEC)).leaderboard;
    expect(top3).toMatchObject({ mode: 'top3', metric: 'rebookRate', top: [{ rank: 1, firstName: 'Ying', value: 4_800 }, { rank: 2, firstName: 'Kanya' }],
      own: { rank: 2, value: 3_700 } });
    await s.setProgramme({ ...PROGRAMME, staffView: { ...PROGRAMME.staffView, leaderboard: 'team' } });
    const team = (await s.kanyaLogin.query(api.services.pay.me.summary, DEC)).leaderboard;
    expect(team).toMatchObject({ mode: 'team', count: 2 });
    for (const board of [top3, team]) expect(JSON.stringify(board)).not.toMatch(/6666601|9999901|777123|33900/);
    await s.setProgramme({ ...PROGRAMME, staffView: { ...PROGRAMME.staffView, leaderboard: 'off' } });
    expect((await s.kanyaLogin.query(api.services.pay.me.summary, DEC)).leaderboard).toBeNull();
  });

  it('celebrates a level that started in the last 7 days, naming a salary only when one starts that day', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    await s.plan(s.kanya, '2026-12-14', { levelId: 'senior' }, { source: 'request' });
    const promoted = await s.kanyaLogin.query(api.services.pay.me.summary, DEC);
    expect(promoted.celebrate).toEqual({ levelId: 'senior', since: '2026-12-14',
      rates: 'Services now earn 12% and each prepaid session now earns ฿120.', salary: null });
    await s.plan(s.kanya, '2026-12-14', { salary: { kind: 'monthly', amount: 1_800_000 } }, { source: 'request' });
    expect((await s.kanyaLogin.query(api.services.pay.me.summary, DEC)).celebrate?.salary).toEqual({ kind: 'monthly', amount: 1_800_000 });
    vi.setSystemTime(at('2026-12-21'));
    expect((await s.kanyaLogin.query(api.services.pay.me.summary, DEC)).celebrate).toBeNull();
  });

  it('celebrates only a step up: not a step down, nor a first level', async () => {
    const s = await setup();
    await s.link(s.kanya, 'kanya@example.com');
    await s.link(s.ying, 'ying@example.com');
    await s.plan(s.kanya, '2026-11-01', { levelId: 'senior' });
    await s.plan(s.kanya, '2026-12-14', { levelId: 'therapist' }, { source: 'request' });
    const down = await s.kanyaLogin.query(api.services.pay.me.summary, DEC);
    expect(down).toMatchObject({ celebrate: null, level: { current: { id: 'therapist' }, since: '2026-12-14' } });
    // Ying had no level until this week.
    await s.t.run(async ctx => {
      for (const row of await ctx.db.query('staffPayPlans').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', s.ying)).collect()) await ctx.db.delete(row._id);
    });
    await s.plan(s.ying, '2026-12-14', { levelId: 'therapist' });
    expect(await s.yingLogin.query(api.services.pay.me.summary, DEC)).toMatchObject({ celebrate: null, level: { since: '2026-12-14' } });
  });
});
