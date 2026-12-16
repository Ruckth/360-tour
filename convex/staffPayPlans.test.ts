// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import schema from './schema';
import { payPlanAt, writePlanRow } from './services/private/pay/plans';
import { payProgrammeAt } from './services/private/pay/programme';
import { addDays } from './shared/dates';
import type { PlanChange } from './shared/staffPay/plans';
import type { Group } from './shared/staffPay/programme';
import { resortTodayIso } from './shared/time';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
/** 10:00 at the resort on 16 Dec 2026. */
const START = Date.parse('2026-12-16T03:00:00Z');
let clock = START;

beforeEach(() => {
  clock = START;
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const none = { kind: 'none' } as const;
const noRates = (): Group['rates'] => ({ service: none, product: none, package: none, session: none, stayAddon: none });
const monthly = (amount: number) => ({ kind: 'monthly', amount }) as const;
const today = () => resortTodayIso(clock);

async function setup() {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  // Trainee earns in Starter, Therapist in Therapist.
  const programme = (await owner.query(api.services.pay.programme.current, {}));
  if (!programme.enabled) throw new Error('Staff pay is off');
  await owner.mutation(api.services.pay.programme.save, {
    expectedVersion: 0, expectedInForce: 0, expectedScheduled: [],
    programme: {
      ...programme.programme,
      groups: [
        { id: 'starter', name: 'Starter', rates: noRates(), overrides: [] },
        { id: 'therapist', name: 'Therapist', rates: noRates(), overrides: [] },
        ...programme.programme.groups,
      ],
      levels: [
        { id: 'trainee', name: 'Trainee', metal: 'bronze', salary: 1_200_000, groupId: 'starter' },
        { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'therapist' },
      ],
    },
  });
  const addStaff = (name: string) => t.run(ctx => ctx.db.insert('staff', {
    name, role: 'Therapist', color: '#336699', status: 'active', workingHours: [], breaks: [], createdAt: clock, updatedAt: clock,
  }));
  const plan = (staffId: Id<'staff'>) => owner.query(api.services.pay.plans.forStaff, { staffId });
  /** A change made on the plan as it reads now. */
  const set = async (staffId: Id<'staff'>, change: PlanChange, extra: { effectiveFrom?: string; reason?: string; writtenConsent?: boolean } = {}) => {
    const now = await plan(staffId);
    return owner.mutation(api.services.pay.plans.set, {
      staffId, expectedLatestRowId: now!.current.latestRowId, expectedCancellations: now!.current.cancellations, change, ...extra, reason: extra.reason ?? 'Agreed at review',
    });
  };
  const team = (includeArchived?: boolean) => owner.query(api.services.pay.plans.team, includeArchived ? { includeArchived } : {});
  const planOn = (staffId: Id<'staff'>, date: string) =>
    t.run(async ctx => payPlanAt(ctx, staffId, date, (await payProgrammeAt(ctx, Date.now())).programme));
  return { t, owner, addStaff, plan, set, team, planOn };
}

describe('staff pay plans', () => {
  it('lets a first change start on the 1st of this month, and later changes only from today', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    await expect(s.set(ying, { levelId: 'trainee' }, { effectiveFrom: '2026-11-30' })).rejects.toThrow('Start this month');
    await s.set(ying, { levelId: 'trainee', salary: monthly(1_200_000) }, { effectiveFrom: '2026-12-01' });
    await expect(s.set(ying, { floor: 1_000_000 }, { effectiveFrom: '2026-12-01' })).rejects.toThrow('Start today');
    await expect(s.set(ying, { floor: 1_000_000 }, { effectiveFrom: addDays(today(), 366) })).rejects.toThrow('Start today');
    await s.set(ying, { floor: 1_000_000 }, { effectiveFrom: today() });
    const view = (await s.plan(ying))!;
    expect(view.current).toMatchObject({
      levelId: 'trainee', levelName: 'Trainee', groupId: 'starter', groupName: 'Starter', followsLevel: true,
      salary: monthly(1_200_000), floor: 1_000_000,
    });
    expect(view.rows.map(row => [row.effectiveFrom, row.status, row.reason])).toEqual([
      [today(), 'active', 'Agreed at review'], ['2026-12-01', 'active', 'Agreed at review'],
    ]);
    expect(view.scheduled).toEqual([]);

    await expect(s.set(ying, { floor: null }, { reason: '  ' })).rejects.toThrow('1–300');
    await expect(s.set(ying, {})).rejects.toThrow('Change the level, group, salary or guaranteed minimum.');
    await expect(s.set(ying, { levelId: 'master' })).rejects.toThrow('Pick a level that exists');
    await expect(s.set(ying, { group: { groupId: 'desk' } })).rejects.toThrow('Pick a commission group that exists');
    await expect(s.set(ying, { salary: monthly(100_000_001) })).rejects.toThrow('A monthly salary is ฿1–1,000,000.');
    await expect(s.set(ying, { salary: { kind: 'none', amount: 5 } })).rejects.toThrow('No salary has no amount.');
    await expect(s.set(ying, { floor: 50 })).rejects.toThrow('guaranteed minimum');
  });

  it('schedules a change for the 1st of next month, folds it in from that day and cancels it before then', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    await s.set(ying, { levelId: 'trainee', salary: monthly(1_200_000) }, { effectiveFrom: today() });
    const { rowId } = await s.set(ying, { levelId: 'therapist', salary: monthly(1_500_000) });
    const view = (await s.plan(ying))!;
    expect(view.current).toMatchObject({ levelId: 'trainee', groupId: 'starter', salary: monthly(1_200_000), latestRowId: rowId });
    expect(view.scheduled).toEqual([expect.objectContaining({ rowId, effectiveFrom: '2027-01-01', status: 'active', source: 'manual' })]);
    expect(await s.planOn(ying, '2026-12-31')).toMatchObject({ levelId: 'trainee', groupId: 'starter', salary: monthly(1_200_000) });
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'therapist', groupId: 'therapist', followsLevel: true, salary: monthly(1_500_000) });
    expect((await s.team()).find(person => person.staffId === ying)!.next).toMatchObject({ rowId, effectiveFrom: '2027-01-01' });

    const started = view.rows[view.rows.length - 1]!.rowId;
    await expect(s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId: started, reason: 'Oops' })).rejects.toThrow('hasn’t started');
    await expect(s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId, reason: '' })).rejects.toThrow('1–300');
    await s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId, reason: 'Review moved to March' });
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'trainee', salary: monthly(1_200_000) });
    expect((await s.plan(ying))!.rows[0]).toMatchObject({ rowId, status: 'cancelled' });
    expect((await s.team()).find(person => person.staffId === ying)!.next).toBeNull();

    const audit = await s.owner.query(api.settings.recordHistory.list, { entityType: 'staffPayPlan', entityId: ying, paginationOpts: { numItems: 10, cursor: null } });
    expect(audit.page.map(row => row.kind)).toEqual(['cancelled', 'scheduled', 'saved']);
  });

  it('refuses a salary cut without written consent, and never lets a rule or a new row cause one', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    await s.set(ying, { salary: monthly(1_500_000) }, { effectiveFrom: today() });
    await expect(s.set(ying, { salary: monthly(1_400_000) })).rejects.toThrow('written agreement');
    await expect(s.set(ying, { salary: { kind: 'daily', amount: 100_000 } })).rejects.toThrow('written agreement');
    const { rowId } = await s.set(ying, { salary: monthly(1_400_000) }, { writtenConsent: true, reason: 'Fewer days, agreed in writing' });
    expect(await s.t.run(ctx => ctx.db.get(rowId))).toMatchObject({ writtenConsent: true, source: 'manual', status: 'active' });
    // Raises need no consent, and consent on a raise isn't stored.
    const raise = await s.set(ying, { salary: monthly(1_600_000) }, { effectiveFrom: '2027-02-01', writtenConsent: true });
    expect((await s.t.run(ctx => ctx.db.get(raise.rowId)))!.writtenConsent).toBeUndefined();
    await expect(s.t.run(ctx => writePlanRow(ctx, {
      staffId: ying, change: { salary: monthly(1_000_000) }, effectiveFrom: '2027-03-01', source: 'rule', reason: 'Rule', actor: 'system', writtenConsent: true,
    }))).rejects.toThrow('never lowers a salary');

    // A sooner raise would turn the February salary into a cut.
    const fah = await s.addStaff('Fah');
    await s.set(fah, { salary: monthly(1_500_000) }, { effectiveFrom: today() });
    await s.set(fah, { salary: monthly(1_800_000) }, { effectiveFrom: '2027-02-01', writtenConsent: true });
    await expect(s.set(fah, { salary: monthly(2_000_000) }, { effectiveFrom: '2027-01-01' })).rejects.toThrow('A later salary change would then lower the salary');
    // Cancelling an agreed January cut would turn February's raise from it into a cut.
    const mali = await s.addStaff('Mali');
    await s.set(mali, { salary: monthly(1_500_000) }, { effectiveFrom: today() });
    const janCut = await s.set(mali, { salary: monthly(1_000_000) }, { effectiveFrom: '2027-01-01', writtenConsent: true });
    await s.set(mali, { salary: monthly(1_200_000) }, { effectiveFrom: '2027-02-01' });
    await expect(s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId: janCut.rowId, reason: 'Not needed' })).rejects.toThrow('A later salary change');
  });

  it('keeps the plan readable when the history reaches its limit', async () => {
    const s = await setup();
    const staffId = await s.addStaff('Ying');
    await s.t.run(async ctx => {
      for (let i = 0; i < 499; i++) {
        await ctx.db.insert('staffPayPlans', {
          staffId, effectiveFrom: today(), recordedAt: clock, status: 'active', change: { floor: 100 + i },
          source: 'manual', reason: 'Review', actor: 'owner@example.com',
        });
      }
    });
    await s.set(staffId, { floor: 600 }, { effectiveFrom: today() });
    await expect(s.set(staffId, { floor: 700 })).rejects.toMatchObject({ data: { code: 'TOO_MANY_PLAN_ROWS' } });
    expect((await s.plan(staffId))!.current.floor).toBe(600);
  });

  it('lists the team with names, hire dates, logins and groups that follow the level', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    const fah = await s.addStaff('Fah');
    await s.set(ying, { levelId: 'trainee' }, { effectiveFrom: today() });
    await s.set(fah, { levelId: 'trainee', group: { groupId: 'therapist' } }, { effectiveFrom: today() });
    const row = async (staffId: Id<'staff'>) => (await s.team()).find(person => person.staffId === staffId)!;
    expect((await s.team()).map(p => [p.name, p.current.levelName, p.current.groupName, p.current.followsLevel, p.hireDate, p.loginEmail])).toEqual([
      ['Ying', 'Trainee', 'Starter', true, today(), null], ['Fah', 'Trainee', 'Therapist', false, today(), null],
    ]);

    // The level moves to another group (a rate change, here from today): its followers move with it.
    const now = await s.owner.query(api.services.pay.programme.current, {});
    if (!now.enabled) throw new Error('Staff pay is off');
    await s.owner.mutation(api.services.pay.programme.save, {
      expectedVersion: now.version, expectedInForce: now.inForceVersion, expectedScheduled: now.scheduled.map(row => row.version), reason: 'Trainees earn as therapists', effectiveFrom: today(),
      programme: { ...now.programme, levels: now.programme.levels.map(level => (level.id === 'trainee' ? { ...level, groupId: 'therapist' } : level)) },
    });
    expect((await row(ying)).current).toMatchObject({ groupId: 'therapist', groupName: 'Therapist' });
    // A person moved up follows their new level's group.
    await s.set(ying, { levelId: 'therapist' }, { effectiveFrom: today() });
    expect((await row(ying)).current).toMatchObject({ levelId: 'therapist', groupId: 'therapist', followsLevel: true });

    const mali = await s.addStaff('Mali');
    expect((await row(mali)).current).toMatchObject({ levelId: null, levelName: null, groupId: 'none', groupName: 'No commission', latestRowId: null, floor: null });
    await s.t.run(ctx => ctx.db.insert('serviceStaffIdentities', { staffId: ying, tokenIdentifier: 'issuer|owner' }));
    expect((await row(ying)).loginEmail).toBe('owner@example.com');
    await s.t.run(ctx => ctx.db.patch(fah, { status: 'archived' }));
    expect((await s.team()).map(p => p.name)).toEqual(['Ying', 'Mali']);
    expect((await s.team(true)).map(p => p.name)).toEqual(['Ying', 'Mali', 'Fah']);
  });

  it('corrects only tenure in final snapshots and preserves the archive date on older profiles', async () => {
    const s = await setup();
    const staffId = await s.addStaff('Mali');
    const left = Date.parse('2026-11-18T00:00:00Z');
    const values = { monthsAtShop: 0, serviceSales: 50000, servicesDone: 1, addOnRate: 0, rebookRate: 0, lateCancels: 0 };
    const id = await s.t.run(async ctx => {
      await ctx.db.patch(staffId, { status: 'archived', updatedAt: left });
      return ctx.db.insert('staffMonthMetrics', { staffId, month: '2026-11', values, computedAt: left, partial: false, final: true });
    });
    await s.owner.mutation(api.services.pay.plans.setHireDate, { staffId, hireDate: '2026-01-01' });
    expect(await s.t.run(ctx => ctx.db.get(staffId))).toMatchObject({ archivedAt: left });
    expect(await s.t.run(ctx => ctx.db.get(id))).toMatchObject({ final: true, computedAt: left, values: { ...values, monthsAtShop: 11 } });
  });

  it('rejects an edit made before cancellation of an older row, even when the latest ID did not change', async () => {
    const s = await setup();
    const staffId = await s.addStaff('Mali');
    const earlier = await s.set(staffId, { levelId: 'trainee' });
    const latest = await s.set(staffId, { floor: 90000 });
    await s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId: earlier.rowId, reason: 'Postponed' });
    await expect(s.owner.mutation(api.services.pay.plans.set, {
      staffId, expectedLatestRowId: latest.rowId, expectedCancellations: 0, change: { floor: 95000 }, reason: 'Minimum',
    })).rejects.toThrow('This pay plan changed');
    await s.set(staffId, { floor: 95000 });
  });

  it('sets a hire date from 1990 to today and logs it on the staff record', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    const setHire = (hireDate: string) => s.owner.mutation(api.services.pay.plans.setHireDate, { staffId: ying, hireDate });
    await expect(setHire('1989-12-31')).rejects.toThrow('between 1 Jan 1990 and today');
    await expect(setHire(addDays(today(), 1))).rejects.toThrow('between 1 Jan 1990 and today');
    await expect(setHire('2024-02-30')).rejects.toThrow('between 1 Jan 1990 and today');
    await setHire('1990-01-01');
    await setHire('2024-03-01');
    expect((await s.plan(ying))!.staff.hireDate).toBe('2024-03-01');
    const audit = await s.t.run(ctx => ctx.db.query('recordChanges')
      .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'staff').eq('entityId', ying)).take(5));
    expect(audit).toMatchObject([
      { kind: 'updated', before: { hireDate: today() }, after: { hireDate: '1990-01-01' } },
      { kind: 'updated', before: { hireDate: '1990-01-01' }, after: { hireDate: '2024-03-01' } },
    ]);
  });

  it('refuses a change made on a plan that changed since it was read', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    const stale = (await s.plan(ying))!.current.latestRowId;
    expect(stale).toBeNull();
    await s.set(ying, { levelId: 'trainee' }, { effectiveFrom: today() });
    await expect(s.owner.mutation(api.services.pay.plans.set, {
      staffId: ying, expectedLatestRowId: stale, change: { floor: 1_000_000 }, reason: 'Minimum',
    })).rejects.toThrow('This pay plan changed');
  });

  it('is owner-only, and reads nothing and refuses every change while the switch is off', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    const { rowId } = await s.set(ying, { levelId: 'trainee' });
    const branchId = await s.owner.run(ctx => seedTestBranch(ctx));
    await s.owner.mutation(api.auth.staffAccess.setGrant, { expectedGrant: null, email: 'manager@example.com', role: 'manager', branchIds: [branchId] });
    const manager = s.t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
    await manager.mutation(api.auth.staffAccess.claimInvite, {});
    const change = { staffId: ying, expectedLatestRowId: rowId, change: { floor: 1_000_000 }, reason: 'Minimum' };
    await expect(manager.query(api.services.pay.plans.team, {})).rejects.toThrow('Not authorized');
    await expect(manager.query(api.services.pay.plans.forStaff, { staffId: ying })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.services.pay.plans.set, change)).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.services.pay.plans.cancelScheduled, { rowId, reason: 'No' })).rejects.toThrow('Not authorized');
    await expect(manager.mutation(api.services.pay.plans.setHireDate, { staffId: ying, hireDate: '2024-01-01' })).rejects.toThrow('Not authorized');

    vi.stubEnv('STAFF_PAY_ENABLED', 'false');
    expect(await s.team()).toEqual([]);
    expect(await s.plan(ying)).toBeNull();
    await expect(s.owner.mutation(api.services.pay.plans.set, change)).rejects.toThrow('Staff pay is switched off.');
    await expect(s.owner.mutation(api.services.pay.plans.cancelScheduled, { rowId, reason: 'No' })).rejects.toThrow('Staff pay is switched off.');
    await expect(s.owner.mutation(api.services.pay.plans.setHireDate, { staffId: ying, hireDate: '2024-01-01' })).rejects.toThrow('Staff pay is switched off.');
    const rows = await s.t.run(ctx => ctx.db.query('staffPayPlans').take(5));
    expect(rows.map(row => row.status)).toEqual(['active']);
    expect((await s.t.run(ctx => ctx.db.get(ying)))!.hireDate).toBeUndefined();
  });
});
