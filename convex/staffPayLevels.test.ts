// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx } from './_generated/server';
import schema from './schema';
import { challengeProgressFor, evaluateStaffMember, leaderboardFor, progressFor } from './services/private/pay/levels';
import { payPlanAt, writePlanRow } from './services/private/pay/plans';
import { payProgrammeAt } from './services/private/pay/programme';
import type { PlanChange } from './shared/staffPay/plans';
import type { Group, PayProgramme } from './shared/staffPay/programme';
import { resortDateTime, resortTodayIso } from './shared/time';
import { insertFixture } from './testing/completeFixture.test-support';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const modules = import.meta.glob('./**/*.ts');
const at = (date: string, time = '00:20') => resortDateTime(date, time);
const none = { kind: 'none' } as const;
const noRates = (): Group['rates'] => ({ service: none, product: none, package: none, session: none, stayAddon: none });
const monthly = (amount: number) => ({ kind: 'monthly', amount }) as const;

const GOOD = { serviceSales: 6_500_000, servicesDone: 45, addOnRate: 3_000, rebookRate: 4_500, lateCancels: 0, monthsAtShop: 12 };
const LOW = { serviceSales: 3_000_000, servicesDone: 20, addOnRate: 1_500, rebookRate: 2_500, lateCancels: 0, monthsAtShop: 12 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at('2026-12-03', '00:20'));
  vi.stubEnv('STAFF_PAY_ENABLED', 'true');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function buildProgramme(base: PayProgramme, over: Partial<PayProgramme> = {}): PayProgramme {
  return {
    ...base,
    groups: [
      { id: 'starter', name: 'Starter', rates: noRates(), overrides: [] },
      { id: 'therapist', name: 'Therapist', rates: noRates(), overrides: [] },
      { id: 'senior', name: 'Senior', rates: noRates(), overrides: [] },
      { id: 'special', name: 'Special', rates: noRates(), overrides: [] },
      ...base.groups,
    ],
    levels: [
      { id: 'trainee', name: 'Trainee', metal: 'bronze', salary: 1_200_000, groupId: 'starter' },
      { id: 'therapist', name: 'Therapist', metal: 'silver', salary: 1_500_000, groupId: 'therapist' },
      { id: 'senior', name: 'Senior', metal: 'gold', salary: 1_800_000, groupId: 'senior' },
    ],
    rules: [
      {
        id: 'therapist-senior',
        kind: 'up',
        fromLevelId: 'therapist',
        toLevelId: 'senior',
        match: 'all',
        months: 3,
        conditions: [
          { metric: 'serviceSales', op: 'gte', value: 6_000_000 },
          { metric: 'rebookRate', op: 'gte', value: 4_000 },
          { metric: 'lateCancels', op: 'lte', value: 1 },
        ],
        groupChange: 'auto',
      },
      {
        id: 'keep-senior',
        kind: 'keep',
        levelId: 'senior',
        match: 'all',
        graceMonths: 1,
        conditions: [{ metric: 'serviceSales', op: 'gte', value: 4_500_000 }],
      },
      {
        id: 'keep-trainee',
        kind: 'keep',
        levelId: 'trainee',
        match: 'all',
        graceMonths: 1,
        conditions: [{ metric: 'serviceSales', op: 'gte', value: 4_500_000 }],
      },
    ],
    ...over,
  };
}

async function setup(over: Partial<PayProgramme> = {}) {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'issuer|owner' });
  const branchId = await owner.run(ctx => seedTestBranch(ctx));
  await owner.mutation(api.auth.staffAccess.setGrant, {
    expectedGrant: null,
    email: 'manager@example.com',
    role: 'manager',
    branchIds: [branchId],
  });
  const manager = t.withIdentity({ emailVerified: true, email: 'manager@example.com', tokenIdentifier: 'issuer|manager' });
  await manager.mutation(api.auth.staffAccess.claimInvite, {});

  const saveProgramme = async (mutate: (p: PayProgramme) => PayProgramme, reason?: string) => {
    const current = await owner.query(api.services.pay.programme.current, {});
    if (!current.enabled) throw new Error('Staff pay is off');
    return owner.mutation(api.services.pay.programme.save, {
      expectedVersion: current.version,
      expectedInForce: current.inForceVersion,
      expectedScheduled: current.scheduled.map(row => row.version),
      programme: mutate(current.programme),
      ...(reason ? { reason } : {}),
    });
  };

  await saveProgramme(base => buildProgramme(base, over));

  const addStaff = (name: string, fields: Partial<Doc<'staff'>> = {}) => t.run(ctx => ctx.db.insert('staff', {
    name,
    role: 'Therapist',
    color: '#336699',
    status: 'active',
    workingHours: [],
    breaks: [],
    createdAt: at('2025-06-01'),
    updatedAt: at('2025-06-01'),
    ...fields,
  }));

  const setPlan = async (staffId: Id<'staff'>, change: PlanChange, extra: { effectiveFrom?: string; reason?: string; writtenConsent?: boolean } = {}) => {
    const view = await owner.query(api.services.pay.plans.forStaff, { staffId });
    return owner.mutation(api.services.pay.plans.set, {
      staffId,
      expectedLatestRowId: view!.current.latestRowId,
      expectedCancellations: view!.current.cancellations,
      change,
      effectiveFrom: extra.effectiveFrom ?? resortTodayIso(Date.now()),
      reason: extra.reason ?? 'Initial plan',
      ...(extra.writtenConsent ? { writtenConsent: true } : {}),
    });
  };

  const putMetric = (
    staffId: Id<'staff'>,
    month: string,
    values: Doc<'staffMonthMetrics'>['values'],
    opts: { final?: boolean; partial?: boolean } = {},
  ) => t.run(ctx => ctx.db.insert('staffMonthMetrics', {
    staffId,
    month,
    values,
    final: opts.final ?? true,
    partial: opts.partial ?? false,
    computedAt: Date.now(),
  }));

  const runEvaluate = async (date?: string) => {
    if (date) vi.setSystemTime(at(date, '00:20'));
    await t.mutation(internal.services.pay.levels.evaluate, { cursor: null });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };

  const allRequests = () => t.run(ctx => ctx.db.query('payChangeRequests').take(200));
  const evaluations = () => t.run(ctx => ctx.db.query('payEvaluations').take(50));
  const planOn = (staffId: Id<'staff'>, date: string) =>
    t.run(async ctx => payPlanAt(ctx, staffId, date, (await payProgrammeAt(ctx, Date.now())).programme));
  const planRowsOf = (staffId: Id<'staff'>) =>
    t.run(ctx => ctx.db.query('staffPayPlans').withIndex('by_staffId_and_effectiveFrom', q => q.eq('staffId', staffId)).take(100));

  return {
    t, owner, manager, saveProgramme, addStaff, setPlan, putMetric, runEvaluate,
    allRequests, evaluations, planOn, planRowsOf,
  };
}

describe('monthly level evaluation', () => {
  it('waits until METRICS_FINAL_DAY (the 3rd), then creates requests and applies auto level-ups', async () => {
    vi.setSystemTime(at('2026-12-01', '00:20'));
    const s = await setup();
    const ying = await s.addStaff('Ying Panya');
    const explicit = await s.addStaff('Nok Srisuk');
    const hourly = await s.addStaff('Bee Lert');

    await s.setPlan(ying, { levelId: 'therapist', salary: monthly(1_500_000) });
    await s.setPlan(explicit, { levelId: 'therapist', group: { groupId: 'special' }, salary: monthly(1_500_000) });
    await s.setPlan(hourly, { levelId: 'therapist', salary: { kind: 'hourly', amount: 30_000 } });

    for (const staffId of [ying, explicit, hourly]) {
      for (const month of ['2026-09', '2026-10', '2026-11']) {
        await s.putMetric(staffId, month, GOOD);
      }
    }

    // Days 1 and 2 must not evaluate because last month only finalizes on day 3.
    await s.runEvaluate('2026-12-01');
    await s.runEvaluate('2026-12-02');
    expect(await s.allRequests()).toEqual([]);
    expect(await s.evaluations()).toEqual([]);

    // Day 3 evaluates November and schedules effectiveFrom = 2027-01-01.
    await s.runEvaluate('2026-12-03');
    expect(await s.evaluations()).toEqual([expect.objectContaining({ month: '2026-11', requests: 3 })]);

    const yingReqs = await s.owner.query(api.services.pay.levels.forStaff, { staffId: ying });
    expect(yingReqs).toMatchObject({
      enabled: true,
      requests: [expect.objectContaining({
        kind: 'level_up',
        fromLevelId: 'therapist',
        toLevelId: 'senior',
        effectiveFrom: '2027-01-01',
        groupChange: 'auto',
        applied: true,
        salary: { current: 1_500_000, suggested: 1_800_000 },
        status: 'pending',
      })],
    });

    // Auto writes the level row effective 2027-01-01; follower group moves, explicit group stays.
    expect(await s.planOn(ying, '2026-12-31')).toMatchObject({ levelId: 'therapist', groupId: 'therapist', salary: monthly(1_500_000) });
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'senior', groupId: 'senior', followsLevel: true, salary: monthly(1_500_000) });
    expect(await s.planOn(explicit, '2027-01-01')).toMatchObject({ levelId: 'senior', groupId: 'special', followsLevel: false });

    // Non-monthly salary + auto is born approved with decision.by = 'rule'.
    const hourlyReqs = await s.owner.query(api.services.pay.levels.forStaff, { staffId: hourly });
    expect(hourlyReqs).toMatchObject({
      enabled: true,
      requests: [expect.objectContaining({
        status: 'approved',
        applied: true,
        salary: null,
        decision: expect.objectContaining({ by: 'rule' }),
      })],
    });
    expect(await s.planOn(hourly, '2027-01-01')).toMatchObject({ levelId: 'senior', groupId: 'senior' });

    // Record history was written under staffPayRequest.
    const history = await s.owner.query(api.settings.recordHistory.list, {
      entityType: 'staffPayRequest',
      entityId: ying,
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(history.page).toHaveLength(1);
    expect(history.page[0]).toMatchObject({ actor: 'rule', kind: 'created' });
  });

  it('respects ask rules, prevents duplicates on reruns, catches up missed days, and waits for final non-partial complete data', async () => {
    const s = await setup();
    await s.saveProgramme(p => ({
      ...p,
      rules: p.rules.map(rule => (rule.id === 'therapist-senior' && rule.kind === 'up' ? { ...rule, groupChange: 'ask' } : rule)),
    }));
    const ying = await s.addStaff('Ying');
    const partialPerson = await s.addStaff('Partial');
    const gappedPerson = await s.addStaff('Gapped');

    for (const id of [ying, partialPerson, gappedPerson]) {
      await s.setPlan(id, { levelId: 'therapist', salary: monthly(1_500_000) });
    }

    // Ying has Nov still non-final -> evaluation must not run yet.
    await s.putMetric(ying, '2026-09', GOOD);
    await s.putMetric(ying, '2026-10', GOOD);
    const yingNov = await s.putMetric(ying, '2026-11', GOOD, { final: false });

    // Partial person has partial: true in Oct -> must never trigger.
    await s.putMetric(partialPerson, '2026-09', GOOD);
    await s.putMetric(partialPerson, '2026-10', GOOD, { partial: true });
    await s.putMetric(partialPerson, '2026-11', GOOD);

    // Gapped person is missing Oct -> must never trigger.
    await s.putMetric(gappedPerson, '2026-08', GOOD);
    await s.putMetric(gappedPerson, '2026-09', GOOD);
    await s.putMetric(gappedPerson, '2026-11', GOOD);

    await s.runEvaluate('2026-12-03');
    expect(await s.allRequests()).toEqual([]);
    expect(await s.evaluations()).toEqual([]);

    // Finalize Ying's Nov row; missed day 4 catches up on day 5.
    await s.t.run(ctx => ctx.db.patch(yingNov, { final: true }));
    await s.runEvaluate('2026-12-05');

    const requests = await s.allRequests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      staffId: ying,
      groupChange: 'ask',
      applied: false,
      status: 'pending',
      effectiveFrom: '2027-01-01',
    });
    // Ask writes nothing to plans before approval.
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'therapist', groupId: 'therapist' });

    // Rerunning same day or directly re-evaluating the staff member produces no duplicate.
    await s.runEvaluate('2026-12-05');
    await s.t.run(async ctx => {
      const staff = (await ctx.db.get(ying))!;
      const inForce = await payProgrammeAt(ctx, Date.now());
      return evaluateStaffMember(ctx, {
        staff,
        evaluatedMonth: '2026-11',
        today: '2026-12-05',
        effectiveFrom: '2027-01-01',
        inForce,
        now: Date.now(),
      });
    });
    expect(await s.allRequests()).toHaveLength(1);
  });

  it('pages through more than 20 active staff and writes one evaluation row', async () => {
    const s = await setup();
    const ids: Id<'staff'>[] = [];
    for (let i = 0; i < 23; i++) {
      const id = await s.addStaff(`Staff ${i}`);
      ids.push(id);
      await s.setPlan(id, { levelId: 'therapist', salary: { kind: 'none', amount: 0 } });
      for (const month of ['2026-09', '2026-10', '2026-11']) {
        await s.putMetric(id, month, i < 2 ? GOOD : LOW);
      }
    }
    await s.runEvaluate('2026-12-03');
    expect(await s.allRequests()).toHaveLength(2);
    expect(await s.evaluations()).toEqual([expect.objectContaining({ month: '2026-11', requests: 2 })]);
  });
});

describe('approve, decline, stale plan guards, keep rules and supersede', () => {
  it('preserves scheduled level changes before evaluation and after a request is raised', async () => {
    const s = await setup();
    const before = await s.addStaff('Bee');
    const after = await s.addStaff('Noi');
    for (const id of [before, after]) {
      await s.setPlan(id, { levelId: 'therapist', salary: monthly(1_500_000) });
      for (const month of ['2026-09', '2026-10', '2026-11']) await s.putMetric(id, month, GOOD);
    }
    await s.setPlan(before, { levelId: 'trainee' }, { effectiveFrom: '2027-01-01' });
    await s.runEvaluate();
    const requests = await s.allRequests();
    expect(requests).toMatchObject([{ staffId: after, applied: true }]);
    expect((await s.planOn(before, '2027-01-01')).levelId).toBe('trainee');
    vi.setSystemTime(at('2026-12-05'));
    await s.setPlan(after, { levelId: 'trainee' }, { effectiveFrom: '2027-01-01' });
    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: requests[0]._id, salary: 1_800_000, reason: 'Old request',
    })).rejects.toThrow('level changed');
    expect(await s.planOn(after, '2027-01-01')).toMatchObject({ levelId: 'trainee', salary: monthly(1_500_000) });
  });

  it('approves with salary guards, equal-means-unchanged, future-only start dates, and stale-plan protection', async () => {
    const s = await setup();
    await s.saveProgramme(p => ({
      ...p,
      rules: p.rules.map(rule => (rule.id === 'therapist-senior' && rule.kind === 'up' ? { ...rule, groupChange: 'ask' } : rule)),
    }));
    const ying = await s.addStaff('Ying');
    const kanya = await s.addStaff('Kanya');
    const late = await s.addStaff('Late');
    const stale = await s.addStaff('Stale');

    for (const id of [ying, kanya, late, stale]) {
      await s.setPlan(id, { levelId: 'therapist', salary: monthly(1_500_000) });
      for (const month of ['2026-09', '2026-10', '2026-11']) await s.putMetric(id, month, GOOD);
    }

    await s.runEvaluate('2026-12-03');
    const byStaff = async (staffId: Id<'staff'>) => (await s.allRequests()).find(r => r.staffId === staffId)!;

    // 1. Salary below current is refused; higher salary writes level + salary on effectiveFrom.
    const yingReq = await byStaff(ying);
    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: yingReq._id,
      salary: 1_400_000,
      reason: 'Lower attempt',
    })).rejects.toThrow("Salary can't go below the current salary");

    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: yingReq._id,
      salary: 1_800_000,
      reason: '   ',
    })).rejects.toThrow('1–300');

    const approved = await s.owner.mutation(api.services.pay.levels.approve, {
      requestId: yingReq._id,
      salary: 1_800_000,
      reason: 'Rule met: Sep, Oct, Nov',
    });
    expect(approved).toEqual({ effectiveFrom: '2027-01-01', salaryChanged: true, salary: 1_800_000 });
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'senior', groupId: 'senior', salary: monthly(1_800_000) });
    // Cannot approve twice.
    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: yingReq._id,
      salary: 1_800_000,
      reason: 'Duplicate',
    })).rejects.toThrow('already been handled');

    // 2. Equal salary writes level row only (no salary row).
    const kanyaReq = await byStaff(kanya);
    const kanyaBefore = (await s.planRowsOf(kanya)).length;
    const kanyaResult = await s.owner.mutation(api.services.pay.levels.approve, {
      requestId: kanyaReq._id,
      salary: 1_500_000,
      reason: 'Keep current salary',
    });
    expect(kanyaResult).toEqual({ effectiveFrom: '2027-01-01', salaryChanged: false, salary: 1_500_000 });
    const kanyaAfter = await s.planRowsOf(kanya);
    expect(kanyaAfter).toHaveLength(kanyaBefore + 1);
    expect(kanyaAfter.some(row => row.source === 'request' && row.change.salary !== undefined)).toBe(false);
    expect(await s.planOn(kanya, '2027-01-01')).toMatchObject({ levelId: 'senior', salary: monthly(1_500_000) });

    // 3. Stale plan change: owner manually raised salary to 2,000,000 before approving.
    await s.setPlan(stale, { salary: monthly(2_000_000) }, { effectiveFrom: '2026-12-10', reason: 'Counter-offer' });
    const staleReq = await byStaff(stale);
    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: staleReq._id,
      salary: 1_800_000,
      reason: 'Stale approval',
    })).rejects.toThrow("Salary can't go below the current salary");

    // 4. Direct writePlanRow guard refuses salary decreases for non-manual sources.
    await expect(s.t.run(ctx => writePlanRow(ctx, {
      staffId: stale,
      change: { salary: monthly(1_800_000) },
      effectiveFrom: '2027-02-01',
      source: 'request',
      reason: 'Should fail',
      actor: 'owner@example.com',
    }))).rejects.toThrow('never lowers a salary');

    // 5. After effectiveFrom has passed, approval schedules on the 1st of next month (never back-dated).
    vi.setSystemTime(at('2027-01-10', '10:00'));
    const lateReq = await byStaff(late);
    const lateRes = await s.owner.mutation(api.services.pay.levels.approve, {
      requestId: lateReq._id,
      salary: 1_800_000,
      reason: 'Approved in Jan',
    });
    expect(lateRes.effectiveFrom).toBe('2027-02-01');
    expect(await s.planOn(late, '2027-01-31')).toMatchObject({ levelId: 'therapist', salary: monthly(1_500_000) });
    expect(await s.planOn(late, '2027-02-01')).toMatchObject({ levelId: 'senior', salary: monthly(1_800_000) });
  });

  it('keeps an auto-applied level when the owner declines the salary request', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    await s.setPlan(ying, { levelId: 'therapist', salary: monthly(1_500_000) });
    for (const month of ['2026-09', '2026-10', '2026-11']) await s.putMetric(ying, month, GOOD);

    await s.runEvaluate('2026-12-03');
    const req = (await s.allRequests())[0]!;
    expect(req.applied).toBe(true);
    expect(req.status).toBe('pending');

    await s.owner.mutation(api.services.pay.levels.decline, { requestId: req._id, reason: 'Review salary in March' });
    const updated = (await s.allRequests())[0]!;
    expect(updated.status).toBe('declined');
    expect(updated.decision).toMatchObject({ reason: 'Review salary in March', by: 'owner@example.com' });
    // Auto-applied level stays; salary remains unchanged.
    expect(await s.planOn(ying, '2027-01-01')).toMatchObject({ levelId: 'senior', groupId: 'senior', salary: monthly(1_500_000) });
  });

  it('creates step-down requests after grace, leaves salary untouched, skips bottom level, and supersedes older pending requests', async () => {
    const s = await setup();
    const somsri = await s.addStaff('Somsri');
    const fah = await s.addStaff('Fah');

    await s.setPlan(somsri, { levelId: 'senior', salary: monthly(1_800_000) });
    await s.setPlan(fah, { levelId: 'trainee', salary: monthly(1_200_000) });

    // Older pending request for Somsri should be superseded when a new request arrives.
    const oldPending = await s.t.run(ctx => ctx.db.insert('payChangeRequests', {
      staffId: somsri,
      kind: 'step_down',
      ruleId: 'keep-senior',
      fromLevelId: 'senior',
      toLevelId: 'therapist',
      effectiveFrom: '2026-12-01',
      months: [{ month: '2026-09', values: LOW, met: false }, { month: '2026-10', values: LOW, met: false }],
      groupChange: 'ask',
      applied: false,
      salary: null,
      status: 'pending',
      programmeVersion: 1,
      createdAt: at('2026-11-03'),
    }));

    for (const staffId of [somsri, fah]) {
      await s.putMetric(staffId, '2026-10', LOW);
      await s.putMetric(staffId, '2026-11', LOW);
    }

    await s.runEvaluate('2026-12-03');

    // Bottom level (trainee) never gets a step-down request.
    const fahReqs = await s.owner.query(api.services.pay.levels.forStaff, { staffId: fah });
    expect(fahReqs).toEqual({ enabled: true, requests: [] });

    const somsriReqs = await s.owner.query(api.services.pay.levels.forStaff, { staffId: somsri });
    expect(somsriReqs.enabled).toBe(true);
    if (!somsriReqs.enabled) throw new Error('expected enabled');
    const newest = somsriReqs.requests.find(r => r._id !== oldPending)!;
    const older = somsriReqs.requests.find(r => r._id === oldPending)!;
    expect(older.status).toBe('superseded');
    expect(newest).toMatchObject({
      kind: 'step_down',
      fromLevelId: 'senior',
      toLevelId: 'therapist',
      groupChange: 'ask',
      applied: false,
      salary: null,
      status: 'pending',
    });

    // Step-down refuses salary arg; approving moves level + group down and leaves salary untouched.
    await expect(s.owner.mutation(api.services.pay.levels.approve, {
      requestId: newest._id,
      salary: 1_500_000,
      reason: 'Cannot touch salary',
    })).rejects.toThrow('does not change salary');

    await s.owner.mutation(api.services.pay.levels.approve, {
      requestId: newest._id,
      reason: 'Below keep bar for Oct and Nov',
    });
    expect(await s.planOn(somsri, '2027-01-01')).toMatchObject({
      levelId: 'therapist',
      groupId: 'therapist',
      salary: monthly(1_800_000),
    });
  });
});

describe('access control and switch-off gates', () => {
  it('refuses managers on all endpoints and gates everything when STAFF_PAY_ENABLED is off', async () => {
    const s = await setup();
    const ying = await s.addStaff('Ying');
    await s.setPlan(ying, { levelId: 'therapist', salary: monthly(1_500_000) });
    for (const month of ['2026-09', '2026-10', '2026-11']) await s.putMetric(ying, month, GOOD);
    await s.runEvaluate('2026-12-03');
    const reqId = (await s.allRequests())[0]!._id;

    // Manager refused on every endpoint.
    await expect(s.manager.query(api.services.pay.levels.pending, {})).rejects.toThrow();
    await expect(s.manager.query(api.services.pay.levels.forStaff, { staffId: ying })).rejects.toThrow();
    await expect(s.manager.query(api.services.pay.levels.challenges, { month: '2026-12' })).rejects.toThrow();
    await expect(s.manager.query(api.services.pay.levels.progress, { staffId: ying })).rejects.toThrow();
    await expect(s.manager.mutation(api.services.pay.levels.approve, { requestId: reqId, reason: 'No' })).rejects.toThrow();
    await expect(s.manager.mutation(api.services.pay.levels.decline, { requestId: reqId, reason: 'No' })).rejects.toThrow();

    // Switch off: queries return { enabled: false }, mutations refuse, cron is a no-op.
    vi.stubEnv('STAFF_PAY_ENABLED', '');
    expect(await s.owner.query(api.services.pay.levels.pending, {})).toEqual({ enabled: false });
    expect(await s.owner.query(api.services.pay.levels.forStaff, { staffId: ying })).toEqual({ enabled: false });
    expect(await s.owner.query(api.services.pay.levels.challenges, { month: '2026-12' })).toEqual({ enabled: false });
    expect(await s.owner.query(api.services.pay.levels.progress, { staffId: ying })).toEqual({ enabled: false });
    await expect(s.owner.mutation(api.services.pay.levels.approve, { requestId: reqId, reason: 'Off' })).rejects.toThrow('Staff pay is switched off');
    await expect(s.owner.mutation(api.services.pay.levels.decline, { requestId: reqId, reason: 'Off' })).rejects.toThrow('Staff pay is switched off');

    await s.runEvaluate('2027-01-03');
    expect((await s.evaluations()).some(row => row.month === '2026-12')).toBe(false);
  });
});

describe('progress, challenges and leaderboard reads', () => {
  it('averages fractional service credits and omits incomplete leaderboard rows', async () => {
    const s = await setup();
    await s.saveProgramme(p => ({ ...p, staffView: { ...p.staffView, leaderboard: 'team', leaderboardMetric: 'servicesDone' } }));
    for (const servicesDone of [1.5, 2, 99]) {
      const id = await s.addStaff('Therapist');
      await s.setPlan(id, { levelId: 'therapist' });
      await s.putMetric(id, '2026-12', { ...GOOD, servicesDone }, { final: false, partial: servicesDone === 99 });
      if (servicesDone === 99) expect(await s.t.run(ctx => leaderboardFor(ctx, id, '2026-12')))
        .toMatchObject({ count: 2, total: 3.5, average: 1.75 });
    }
  });

  it('computes live progressFor, each/team challenges, and leaderboard modes without money metrics', async () => {
    vi.setSystemTime(at('2026-12-16', '10:00'));
    const s = await setup();
    const kanya = await s.addStaff('Kanya Srisuk');
    const malee = await s.addStaff('Malee Wong');
    const somsri = await s.addStaff('Somsri Chai');
    const ying = await s.addStaff('Ying Panya');
    const unleveled = await s.addStaff('New Person');
    const idle = await s.addStaff('Idle Person');

    for (const id of [kanya, malee, somsri, ying, idle]) {
      await s.setPlan(id, { levelId: 'therapist', salary: monthly(1_500_000) });
    }

    // Add challenges (each and team) as structural saves.
    await s.saveProgramme(p => ({
      ...p,
      challenges: [
        {
          id: 'dec-each',
          month: '2026-12',
          title: 'Do 2 services',
          metric: 'servicesDone',
          target: 2,
          amount: 100_000,
          who: { kind: 'people', staffIds: [kanya, malee] },
          mode: 'each',
        },
      ],
    }), 'December individual challenge');
    await s.saveProgramme(p => ({
      ...p,
      challenges: [
        ...p.challenges,
        {
          id: 'nov-team',
          month: '2026-11',
          title: 'Team 100 services',
          metric: 'servicesDone',
          target: 100,
          amount: 200_000,
          who: { kind: 'everyone' },
          mode: 'team',
        },
      ],
    }), 'November team challenge');

    // Insert completed appointments in December for live progress and live challenge.
    const serviceId = await s.t.run(ctx => ctx.db.insert('services', {
      slug: 'thai', name: 'Thai massage', description: '', category: 'Wellness', durationMin: 60, bufferMin: 15,
      price: 3_210_000, currency: 'THB', staffIds: [kanya, malee], status: 'active', createdAt: 0, updatedAt: 0,
    }));
    let seq = 0;
    const addVisit = (ctx: MutationCtx, staffId: Id<'staff'>, date: string) => insertFixture(ctx, 'appointments', {
      serviceId,
      staffId,
      start: at(date, '10:00'),
      end: at(date, '11:00'),
      blockedUntil: at(date, '11:15'),
      guestName: 'Guest',
      guestPhone: '',
      source: 'admin',
      status: 'completed',
      paymentStatus: 'paid',
      price: 3_210_000,
      currency: 'THB',
      confirmationCode: `LVL${++seq}`,
      accessToken: 'test',
      createdAt: at(date, '09:00'),
    });
    await s.t.run(async ctx => {
      await addVisit(ctx, kanya, '2026-12-05');
      await addVisit(ctx, kanya, '2026-12-06');
      await addVisit(ctx, malee, '2026-12-07');
    });

    // Kanya met Oct & Nov (2 of 3 final months).
    await s.putMetric(kanya, '2026-10', GOOD);
    await s.putMetric(kanya, '2026-11', { ...GOOD, servicesDone: 60 });
    await s.putMetric(malee, '2026-11', { ...GOOD, servicesDone: 50 });

    // Progress read (owner endpoint + plain helper).
    const progRes = await s.owner.query(api.services.pay.levels.progress, { staffId: kanya });
    expect(progRes.enabled).toBe(true);
    if (!progRes.enabled || !progRes.progress) throw new Error('expected progress');
    expect(progRes.progress.level?.id).toBe('therapist');
    expect(progRes.progress.next?.id).toBe('senior');
    expect(progRes.progress.monthsMet).toBe(2);
    expect(progRes.progress.monthsNeeded).toBe(3);
    expect(progRes.progress.conditions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'serviceSales', now: 6_000_000, target: 6_000_000, met: true }),
      expect.objectContaining({ id: 'rebookRate', now: 0, target: 4_000, met: false }),
      expect.objectContaining({ id: 'lateCancels', now: 0, target: 1, met: true }),
    ]));
    expect(progRes.progress.note).toContain('December');
    expect(progRes.progress.note).toContain('Senior');
    expect(await s.t.run(ctx => progressFor(ctx, kanya))).toEqual(progRes.progress);

    // Challenges: live Dec (each) and final Nov (team).
    const decChallenges = await s.owner.query(api.services.pay.levels.challenges, { month: '2026-12' });
    expect(decChallenges).toMatchObject({
      enabled: true,
      month: '2026-12',
      challenges: [expect.objectContaining({
        mode: 'each',
        people: [
          expect.objectContaining({ staffId: kanya, value: 2, target: 2, met: true }),
          expect.objectContaining({ staffId: malee, value: 1, target: 2, met: false }),
        ],
      })],
    });
    const novChallenges = await s.owner.query(api.services.pay.levels.challenges, { month: '2026-11' });
    expect(novChallenges).toMatchObject({
      enabled: true,
      challenges: [expect.objectContaining({ mode: 'team', total: 110, target: 100, met: true })],
    });
    const kanyaNov = await s.t.run(ctx => challengeProgressFor(ctx, kanya, '2026-11'));
    expect(kanyaNov).toEqual([expect.objectContaining({ id: 'nov-team', mode: 'team', value: 110, ownValue: 60, met: true })]);

    // Leaderboard snapshots for December.
    await s.putMetric(malee, '2026-12', { ...GOOD, rebookRate: 5_200, servicesDone: 10 }, { final: false });
    await s.putMetric(somsri, '2026-12', { ...GOOD, rebookRate: 4_800, servicesDone: 10 }, { final: false });
    await s.putMetric(ying, '2026-12', { ...GOOD, rebookRate: 4_500, servicesDone: 10 }, { final: false });
    await s.putMetric(kanya, '2026-12', { ...GOOD, rebookRate: 3_700, servicesDone: 10 }, { final: false });
    await s.putMetric(unleveled, '2026-12', { ...GOOD, rebookRate: 9_900, servicesDone: 10 }, { final: false });
    await s.putMetric(idle, '2026-12', { ...GOOD, rebookRate: 9_900, servicesDone: 0 }, { final: false });

    // top3 mode (default).
    const top3 = await s.t.run(ctx => leaderboardFor(ctx, kanya, '2026-12'));
    expect(top3).toEqual({
      mode: 'top3',
      month: '2026-12',
      metric: 'rebookRate',
      unit: 'percent',
      top: [
        { rank: 1, firstName: 'Malee', avatarUrl: null, color: '#336699', value: 5_200 },
        { rank: 2, firstName: 'Somsri', avatarUrl: null, color: '#336699', value: 4_800 },
        { rank: 3, firstName: 'Ying', avatarUrl: null, color: '#336699', value: 4_500 },
      ],
      own: { rank: 4, value: 3_700, gapToThird: 800 },
    });
    expect(JSON.stringify(top3)).not.toMatch(/serviceSales|retailSales|salary/i);

    // team mode.
    await s.saveProgramme(p => ({ ...p, staffView: { ...p.staffView, leaderboard: 'team' } }));
    const teamBoard = await s.t.run(ctx => leaderboardFor(ctx, kanya, '2026-12'));
    expect(teamBoard).toEqual({
      mode: 'team',
      month: '2026-12',
      metric: 'rebookRate',
      unit: 'percent',
      count: 4,
      total: 18_200,
      average: 4_550,
    });
    expect(JSON.stringify(teamBoard)).not.toMatch(/Malee|Somsri|serviceSales|salary/i);

    // off mode.
    await s.saveProgramme(p => ({ ...p, staffView: { ...p.staffView, leaderboard: 'off' } }));
    expect(await s.t.run(ctx => leaderboardFor(ctx, kanya, '2026-12'))).toBeNull();
  });

  it('guards level tenure on evaluation, preserves applied salary reviews, and handles consented salary cuts', async () => {
    vi.setSystemTime(at('2026-08-01', '10:00'));
    const s = await setup();
    const ying = await s.addStaff('Ying Tenure');
    const nok = await s.addStaff('Nok Cut');

    // Ying and Nok both start as Therapist in Aug.
    await s.setPlan(ying, { levelId: 'therapist', salary: monthly(1_500_000) }, { effectiveFrom: '2026-08-01' });
    await s.setPlan(nok, { levelId: 'therapist', salary: monthly(1_500_000) }, { effectiveFrom: '2026-08-01' });
    vi.setSystemTime(at('2026-11-15', '10:00'));
    await s.setPlan(ying, { levelId: 'senior', salary: monthly(1_800_000) }, { effectiveFrom: '2026-12-01', reason: 'Promoted' });
    await s.putMetric(ying, '2026-10', LOW);
    await s.putMetric(ying, '2026-11', LOW);

    // Nok earns a level-up request in Dec, then takes a consented cut before approval.
    for (const month of ['2026-09', '2026-10', '2026-11']) await s.putMetric(nok, month, GOOD);

    // On Dec 3, Ying must NOT get a step_down from her pre-Senior Oct/Nov months.
    await s.runEvaluate('2026-12-03');
    const all = await s.allRequests();
    expect(all.filter(r => r.staffId === ying)).toEqual([]);

    const nokReq = all.find(r => r.staffId === nok)!;
    expect(nokReq).toMatchObject({ applied: true, status: 'pending', salary: { current: 1_500_000, suggested: 1_800_000 } });

    // Consented salary cut to ฿12,000 before approving ฿15,000 must still write the ฿15,000 row!
    vi.setSystemTime(at('2026-12-10', '10:00'));
    await s.setPlan(nok, { salary: monthly(1_200_000) }, { effectiveFrom: '2026-12-10', reason: 'Part-time', writtenConsent: true });
    const res = await s.owner.mutation(api.services.pay.levels.approve, {
      requestId: nokReq._id,
      salary: 1_500_000,
      reason: 'Restore full-time salary on Senior',
    });
    expect(res).toEqual({ effectiveFrom: '2027-01-01', salaryChanged: true, salary: 1_500_000 });
    expect(await s.planOn(nok, '2027-01-01')).toMatchObject({ salary: monthly(1_500_000) });

    // Challenges reject lateCancels metric.
    await expect(s.saveProgramme(p => ({
      ...p,
      challenges: [{
        id: 'bad-late', month: '2026-12', title: 'Bad', metric: 'lateCancels',
        target: 2, amount: 100_000, who: { kind: 'everyone' }, mode: 'each',
      }],
    }), 'Bad challenge')).rejects.toThrow('sales, count or rate metric');
  });
});
